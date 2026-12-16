import { afterEach, expect, it, vi } from "vitest";
import type { z } from "zod";
import { login } from "./auth";
import type { CallbackServerOptions } from "./callback-server";
import type { OAuth2DataFile } from "./schemas";

const store = vi.hoisted(() => ({ config: {}, data: { accounts: {} } as OAuth2DataFile }));

vi.mock("./storage", () => ({
  readJsonFile: async (_file: string, schema: z.ZodType) => schema.parse(store.config),
  readData: async () => structuredClone(store.data),
  writeData: async (data: OAuth2DataFile) => void (store.data = data),
  withDataLock: (_file: string, fn: () => unknown) => fn(),
}));

// Authorizes right away, as if the user had signed in.
vi.mock("./callback-server", () => ({
  startCallbackServer: ({ redirectUrl, state, onAuthorize }: CallbackServerOptions) => ({
    get authorized() {
      return onAuthorize(new URL(`${redirectUrl}?code=abc&state=${state}`));
    },
    close() {},
  }),
}));

afterEach(() => vi.unstubAllGlobals());

function runLogin(scope?: string, refreshToken?: string) {
  store.config = { providers: { work: { type: "google", config: { clientId: "client", scope } } } };
  const onAuthUrl = vi.fn((url: string) => {
    const claims = { sub: "user", nonce: new URL(url).searchParams.get("nonce") };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    vi.stubGlobal("fetch", async () =>
      Response.json({
        access_token: "access",
        refresh_token: refreshToken,
        expires_in: 3600,
        id_token: `e30.${payload}.sig`,
      }),
    );
  });
  const result = login({ provider: "work", configFile: "config", dataFile: "data", onAuthUrl });
  return { result, onAuthUrl };
}

it("keeps the stored refresh token when login does not return one", async () => {
  const getStored = () => store.data.accounts["work:user"].refreshToken?.token;
  await runLogin(undefined, "first").result;
  await runLogin().result;
  expect(getStored()).toBe("first");
  await runLogin(undefined, "second").result;
  expect(getStored()).toBe("second");
});

it("rejects missing scopes before opening the browser", async () => {
  const { result, onAuthUrl } = runLogin("files");
  await expect(result).rejects.toThrow("is missing scopes");
  expect(onAuthUrl).not.toHaveBeenCalled();
});
