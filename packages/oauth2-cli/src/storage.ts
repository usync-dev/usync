import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import { dataFileSchema, type OAuth2DataFile } from "./schemas";

// Names are user input, so keep names like "constructor" from resolving to prototype members.
function createRecord<T>(value: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null), value);
}

const DEFAULT_DATA_FILE = "oauth2-data.json";
const LOCK_STALE_MS = 30_000;
const LOCK_TIMEOUT_MS = 10_000;

export function getDefaultDataFile() {
  return path.resolve(process.env.USYNC_OAUTH2_DATA || DEFAULT_DATA_FILE);
}

export async function readJsonFile<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in ${file}`);
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new Error(`Invalid ${file}\n${z.prettifyError(result.error)}`);
  return result.data;
}

export async function writeJsonFile(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmpPath = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(tmpPath, 0o600).catch(() => {});
    await fs.rename(tmpPath, file);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function readData(file = getDefaultDataFile()): Promise<OAuth2DataFile> {
  const data = (await readJsonFile(file, dataFileSchema)) ?? { accounts: {} };
  return { accounts: createRecord(data.accounts) };
}

export function writeData(data: OAuth2DataFile, file = getDefaultDataFile()) {
  return writeJsonFile(file, data);
}

export async function withFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = `${file}.lock`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let handle: fs.FileHandle | undefined;
  while (true) {
    try {
      handle = await fs.open(lockPath, "wx", 0o600);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const stat = await fs.stat(lockPath).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        await fs.unlink(lockPath).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for OAuth2 lock: ${lockPath}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    await handle.writeFile(`${process.pid}\n`);
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    await fs.unlink(lockPath).catch(() => {});
  }
}

export { withFileLock as withDataLock };
