import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { startCallbackServer } from "./callback-server";

let listener: (req: IncomingMessage, res: ServerResponse) => void;

vi.mock("node:http", () => ({
  createServer: (handler: typeof listener) => {
    listener = handler;
    return { once() {}, listen() {}, close() {} };
  },
}));

function request(url: string) {
  return new Promise<number>((resolve) => {
    let status = 0;
    const res = { writeHead: (code: number) => (status = code), end: () => resolve(status) };
    listener({ url } as IncomingMessage, res as unknown as ServerResponse);
  });
}

describe("startCallbackServer", () => {
  const onAuthorize = vi.fn(async () => {});
  let server: ReturnType<typeof startCallbackServer>;

  beforeEach(() => {
    onAuthorize.mockClear();
    server = startCallbackServer({
      redirectUrl: "http://localhost:5678/callback",
      state: "expected",
      onAuthorize,
    });
  });

  it("ignores requests that do not match the login", async () => {
    await expect(request("/other")).resolves.toBe(404);
    await expect(request("/callback?error=access_denied")).resolves.toBe(400);
    await expect(request("/callback?code=abc&state=other")).resolves.toBe(400);
    expect(onAuthorize).not.toHaveBeenCalled();
    await expect(request("/callback?code=abc&state=expected")).resolves.toBe(200);
    await expect(server.authorized).resolves.toBeUndefined();
  });

  it("handles repeated callbacks once", async () => {
    const url = "/callback?code=abc&state=expected";
    await expect(Promise.all([request(url), request(url)])).resolves.toEqual([200, 200]);
    expect(onAuthorize).toHaveBeenCalledTimes(1);
  });

  it("fails when the provider denies the login", async () => {
    await request("/callback?error=access_denied&state=expected");
    await expect(server.authorized).rejects.toThrow("Authorization failed: access_denied");
  });
});
