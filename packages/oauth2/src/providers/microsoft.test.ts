import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuth2ResponseError } from "../common";
import { MicrosoftAuthorizer } from "./microsoft";

const options = { clientId: "client", redirectUrl: "http://localhost:5678/callback" };

describe("MicrosoftAuthorizer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("stores the refresh token after authorization", async () => {
    const authorizer = new MicrosoftAuthorizer(options);
    const state = new URL(await authorizer.buildAuthUrl()).searchParams.get("state");
    vi.stubGlobal("fetch", async () =>
      Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 }),
    );
    await authorizer.finishAuth(new URL(`${options.redirectUrl}?code=abc&state=${state}`));
    expect(authorizer.getRefreshToken()).toBe("refresh");
  });

  it.each([
    ["stores a replacement", "new", "new"],
    ["keeps the current one without a replacement", undefined, "old"],
  ])("%s refresh token on refresh", async (_name, returned, expected) => {
    const authorizer = new MicrosoftAuthorizer(options, { refreshToken: { token: "old" } });
    vi.stubGlobal("fetch", async () =>
      Response.json({ access_token: "access", refresh_token: returned, expires_in: 3600 }),
    );
    await authorizer.refreshToken();
    expect(authorizer.getRefreshToken()).toBe(expected);
  });

  it("describes token endpoint errors", async () => {
    const authorizer = new MicrosoftAuthorizer(options, { refreshToken: { token: "old" } });
    const data = { error: "invalid_grant", error_description: "Token revoked" };
    vi.stubGlobal("fetch", async () => Response.json(data, { status: 400 }));
    const err = await authorizer.refreshToken().catch((reason: unknown) => reason);
    expect(err).toBeInstanceOf(OAuth2ResponseError);
    expect(err).toMatchObject({
      status: 400,
      data,
      message: "OAuth2 token request failed (400): invalid_grant: Token revoked",
    });
  });
});
