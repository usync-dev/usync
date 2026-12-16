#!/usr/bin/env node
import { runCli } from "./cli-run";

async function main() {
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`usync-oauth2: ${message}\n`);
    process.exitCode = 1;
  }
}

main();
