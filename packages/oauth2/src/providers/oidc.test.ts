import { afterEach, describe, expect, it, vi } from "vitest";
import { OidcAuthorizer, parseOidcDiscoveryDocument, resolveOidcDiscoveryUrl } from "./oidc";

describe("resolveOidcDiscoveryUrl", () => {
  it("derives the discovery URL from the issuer", () => {
    expect(resolveOidcDiscoveryUrl("https://idp.example.com")).toBe(
      "https://idp.example.com/.well-known/openid-configuration",
    );
  });

  it("normalizes whitespace and trailing slashes in the issuer", () => {
    expect(resolveOidcDiscoveryUrl(" https://idp.example.com/// ")).toBe(
      "https://idp.example.com/.well-known/openid-configuration",
    );
  });

  it("prefers an explicit discovery URL", () => {
    expect(
      resolveOidcDiscoveryUrl(
        "https://idp.example.com",
        " https://idp.example.com/custom/discovery ",
      ),
    ).toBe("https://idp.example.com/custom/discovery");
  });

  it("rejects missing issuer and discovery URL", () => {
    expect(() => resolveOidcDiscoveryUrl()).toThrow(
      "OIDC provider requires an issuer, discoveryUrl, or discovery",
    );
  });

  it("rejects invalid and non-http discovery URLs", () => {
    expect(() => resolveOidcDiscoveryUrl(undefined, "not a url")).toThrow(
      "Invalid OIDC discovery URL",
    );
    expect(() => resolveOidcDiscoveryUrl("ftp://idp.example.com")).toThrow(
      "Unsupported OIDC discovery URL protocol",
    );
  });
});

describe("parseOidcDiscoveryDocument", () => {
  const metadata = {
    issuer: "https://idp.example.com",
    authorization_endpoint: "https://idp.example.com/oauth/authorize",
    token_endpoint: "https://idp.example.com/oauth/token",
  };

  it("returns discovered endpoints", () => {
    expect(parseOidcDiscoveryDocument(metadata)).toEqual(metadata);
  });

  it("normalizes trailing slashes when matching the issuer", () => {
    expect(
      parseOidcDiscoveryDocument(
        { ...metadata, issuer: "https://idp.example.com/" },
        "https://idp.example.com/",
      ),
    ).toEqual({ ...metadata, issuer: "https://idp.example.com/" });
  });

  it("rejects an issuer mismatch", () => {
    expect(() => parseOidcDiscoveryDocument(metadata, "https://other.example.com")).toThrow(
      "OIDC issuer mismatch: expected https://other.example.com, got https://idp.example.com",
    );
  });

  it("rejects non-object and incomplete documents", () => {
    expect(() => parseOidcDiscoveryDocument(null)).toThrow("Invalid OIDC discovery document");
    expect(() => parseOidcDiscoveryDocument({ ...metadata, token_endpoint: undefined })).toThrow(
      "Invalid OIDC discovery document",
    );
  });

  it("rejects invalid endpoint URLs", () => {
    expect(() =>
      parseOidcDiscoveryDocument({
        ...metadata,
        authorization_endpoint: "not a url",
      }),
    ).toThrow("Invalid OIDC authorization endpoint");
    expect(() =>
      parseOidcDiscoveryDocument({
        ...metadata,
        token_endpoint: "file:///token",
      }),
    ).toThrow("Unsupported OIDC token endpoint protocol");
  });
});

describe("OidcAuthorizer with a provided discovery document", () => {
  const discovery = {
    issuer: "https://idp.example.com",
    authorization_endpoint: "https://idp.example.com/oauth/authorize",
    token_endpoint: "https://idp.example.com/oauth/token",
  };
  const base = { clientId: "client", redirectUrl: "http://localhost:5678/callback" };

  it("builds the authorization URL from the document without fetching", async () => {
    const authorizer = new OidcAuthorizer({ ...base, provider: { oidc: { discovery } } });
    const url = new URL(await authorizer.buildAuthUrl());
    expect(url.origin + url.pathname).toBe(discovery.authorization_endpoint);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("nonce")).toBeTruthy();
    expect(url.searchParams.get("scope")).toBe("openid");
  });

  it("rejects a document whose issuer does not match", async () => {
    const authorizer = new OidcAuthorizer({
      ...base,
      provider: { oidc: { issuer: "https://other.example.com", discovery } },
    });
    await expect(authorizer.buildAuthUrl()).rejects.toThrow("OIDC issuer mismatch");
  });
});

describe("OidcAuthorizer token requests", () => {
  const discovery = {
    issuer: "https://idp.example.com",
    authorization_endpoint: "https://idp.example.com/oauth/authorize",
    token_endpoint: "https://idp.example.com/oauth/token",
  };
  const redirectUrl = "http://localhost:5678/callback";

  afterEach(() => vi.unstubAllGlobals());

  function idToken(claims: Record<string, unknown>) {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${encode({ alg: "none" })}.${encode(claims)}.sig`;
  }

  async function authorize(claims: Record<string, unknown> = {}, clientSecret?: string) {
    const authorizer = new OidcAuthorizer({
      clientId: "client",
      clientSecret,
      redirectUrl,
      provider: { oidc: { discovery } },
    });
    const { searchParams } = new URL(await authorizer.buildAuthUrl());
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3600,
        id_token: idToken({
          iss: discovery.issuer,
          aud: "client",
          sub: "user",
          exp: Date.now() / 1000 + 60,
          nonce: searchParams.get("nonce"),
          ...claims,
        }),
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const callback = new URL(`${redirectUrl}?code=abc&state=${searchParams.get("state")}`);
    return { authorizer, callback, fetchMock };
  }

  it("exchanges the code and stores the tokens", async () => {
    const { authorizer, callback, fetchMock } = await authorize();
    await expect(authorizer.finishAuth(callback)).resolves.toBe("access");
    expect(authorizer.getRefreshToken()).toBe("refresh");
    expect(authorizer.getAccountIdentity().id).toBe("user");
    const body = fetchMock.mock.calls[0][1].body as URLSearchParams;
    expect(body.get("code")).toBe("abc");
    expect(body.get("code_verifier")).toBe(authorizer.session?.codeVerifier);
    expect(body.get("client_id")).toBe("client");
  });

  it("uses basic authentication for confidential clients", async () => {
    const { authorizer, callback, fetchMock } = await authorize({}, "s:cret");
    await authorizer.finishAuth(callback);
    const { headers, body } = fetchMock.mock.calls[0][1];
    expect(headers).toMatchObject({ authorization: `Basic ${btoa("client:s%3Acret")}` });
    expect((body as URLSearchParams).has("client_secret")).toBe(false);
  });

  it.each([
    ["issuer", { iss: "https://other.example.com" }, "issuer mismatch"],
    ["audience", { aud: ["other"] }, "audience mismatch"],
    ["expiry", { exp: 1 }, "expired"],
    ["nonce", { nonce: "other" }, "nonce mismatch"],
  ])("rejects an id_token with a bad %s", async (_name, claims, message) => {
    const { authorizer, callback } = await authorize(claims);
    await expect(authorizer.finishAuth(callback)).rejects.toThrow(message);
    expect(() => authorizer.getAccessToken()).toThrow();
  });

  it("rejects a mismatched state", async () => {
    const { authorizer, fetchMock } = await authorize();
    await expect(
      authorizer.finishAuth(new URL(`${redirectUrl}?code=abc&state=other`)),
    ).rejects.toThrow("state doesn't match");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores a rotated refresh token", async () => {
    const authorizer = new OidcAuthorizer(
      { clientId: "client", redirectUrl, provider: { oidc: { discovery } } },
      { refreshToken: { token: "old" } },
    );
    vi.stubGlobal("fetch", async () =>
      Response.json({ access_token: "access", refresh_token: "new" }),
    );
    await expect(authorizer.refreshToken()).resolves.toBe("access");
    expect(authorizer.getRefreshToken()).toBe("new");
  });
});
