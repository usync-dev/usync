import { b64encode } from "@usync/util";
import { OAUTH2_AUTH_ERROR, OAuth2Error } from "../common.ts";
import type {
  IdTokenClaims,
  OidcDiscoveryDocument,
  OidcTokenEndpointAuthMethod,
} from "../types.ts";
import { decodeJwtPayload } from "../util.ts";
import { OAuth2Authorizer } from "./base.ts";

interface OidcTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
}

function normalizeIssuer(value: string) {
  return value.replace(/\/+$/, "");
}

function validateUrl(value: string, label: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuth2Error(OAUTH2_AUTH_ERROR, `Invalid OIDC ${label}: ${value}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new OAuth2Error(OAUTH2_AUTH_ERROR, `Unsupported OIDC ${label} protocol: ${value}`);
  }
  return url.href;
}

function encodeClientCredential(value: string) {
  return new URLSearchParams([["v", value]]).toString().slice(2);
}

export function resolveOidcDiscoveryUrl(issuer?: string, discoveryUrl?: string) {
  const normalizedIssuer = issuer?.trim() ? normalizeIssuer(issuer.trim()) : undefined;
  const resolved =
    discoveryUrl?.trim() ||
    (normalizedIssuer ? `${normalizedIssuer}/.well-known/openid-configuration` : undefined);
  if (!resolved) {
    throw new OAuth2Error(
      OAUTH2_AUTH_ERROR,
      "OIDC provider requires an issuer, discoveryUrl, or discovery",
    );
  }
  return validateUrl(resolved, "discovery URL");
}

export function parseOidcDiscoveryDocument(
  metadata: unknown,
  expectedIssuer?: string,
): OidcDiscoveryDocument {
  if (!metadata || typeof metadata !== "object") {
    throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid OIDC discovery document");
  }
  const doc = metadata as Partial<OidcDiscoveryDocument>;
  if (
    typeof doc.issuer !== "string" ||
    typeof doc.authorization_endpoint !== "string" ||
    typeof doc.token_endpoint !== "string"
  ) {
    throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid OIDC discovery document");
  }
  const issuer = expectedIssuer?.trim() ? normalizeIssuer(expectedIssuer.trim()) : undefined;
  if (issuer && normalizeIssuer(doc.issuer) !== issuer) {
    throw new OAuth2Error(
      OAUTH2_AUTH_ERROR,
      `OIDC issuer mismatch: expected ${issuer}, got ${doc.issuer}`,
    );
  }
  validateUrl(doc.authorization_endpoint, "authorization endpoint");
  validateUrl(doc.token_endpoint, "token endpoint");
  return doc as OidcDiscoveryDocument;
}

/**
 * Generic OpenID Connect provider using issuer discovery.
 *
 * Ref: https://openid.net/specs/openid-connect-discovery-1_0.html
 */
export class OidcAuthorizer extends OAuth2Authorizer {
  private discoveryPromise?: Promise<OidcDiscoveryDocument>;

  private get issuer() {
    const issuer = this.options.provider?.oidc?.issuer?.trim();
    return issuer ? normalizeIssuer(issuer) : undefined;
  }

  private get normalizedScope() {
    const scopes = (this.options.scope || "openid").split(/\s+/).filter(Boolean);
    if (!scopes.includes("openid")) scopes.unshift("openid");
    return scopes.join(" ");
  }

  protected getDiscovery() {
    if (!this.discoveryPromise) {
      this.discoveryPromise = this.fetchDiscovery().catch((err) => {
        this.discoveryPromise = undefined;
        throw err;
      });
    }
    return this.discoveryPromise;
  }

  private async fetchDiscovery(): Promise<OidcDiscoveryDocument> {
    const oidc = this.options.provider?.oidc;
    const issuer = this.issuer;
    if (oidc?.discovery) return parseOidcDiscoveryDocument(oidc.discovery, issuer);
    const discoveryUrl = resolveOidcDiscoveryUrl(issuer, oidc?.discoveryUrl);

    const res = await fetch(discoveryUrl, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new OAuth2Error(
        OAUTH2_AUTH_ERROR,
        `Failed to fetch OIDC discovery document (${res.status}): ${discoveryUrl}`,
      );
    }
    let metadata: unknown;
    try {
      metadata = await res.json();
    } catch {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid OIDC discovery document");
    }
    return parseOidcDiscoveryDocument(metadata, issuer);
  }

  private resolveAuthMethod(metadata: OidcDiscoveryDocument): OidcTokenEndpointAuthMethod {
    const configured = this.options.provider?.oidc?.tokenEndpointAuthMethod;
    if (configured) {
      if (configured !== "none" && !this.options.clientSecret) {
        throw new OAuth2Error(
          OAUTH2_AUTH_ERROR,
          `clientSecret is required for token endpoint auth method: ${configured}`,
        );
      }
      return configured;
    }
    if (!this.options.clientSecret) return "none";
    const supported = metadata.token_endpoint_auth_methods_supported;
    if (supported?.length) {
      if (supported.includes("client_secret_basic")) return "client_secret_basic";
      if (supported.includes("client_secret_post")) return "client_secret_post";
      if (supported.includes("none")) return "none";
    }
    return "client_secret_basic";
  }

  private async requestToken(metadata: OidcDiscoveryDocument, params: Record<string, string>) {
    const method = this.resolveAuthMethod(metadata);
    const body = new URLSearchParams(params);
    const headers: Record<string, string> = { accept: "application/json" };
    if (method === "client_secret_basic") {
      const credentials = `${encodeClientCredential(this.options.clientId)}:${encodeClientCredential(
        this.options.clientSecret!,
      )}`;
      headers.authorization = `Basic ${b64encode(new TextEncoder().encode(credentials))}`;
    } else if (method === "client_secret_post") {
      body.set("client_id", this.options.clientId);
      body.set("client_secret", this.options.clientSecret!);
    } else {
      body.set("client_id", this.options.clientId);
    }

    const res = await fetch(metadata.token_endpoint, {
      method: "POST",
      headers,
      body,
    });
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, `Invalid OIDC token response (${res.status})`);
    }
    const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    if (!res.ok || typeof record.error === "string") {
      const error = typeof record.error === "string" ? record.error : undefined;
      const description =
        typeof record.error_description === "string" ? record.error_description : undefined;
      const detail = [error, description].filter(Boolean).join(": ") || String(res.status);
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, `OIDC token request failed: ${detail}`);
    }
    if (typeof record.access_token !== "string" || !record.access_token) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid OIDC token response");
    }
    const expiresIn = Number(record.expires_in);
    return {
      access_token: record.access_token,
      token_type: typeof record.token_type === "string" ? record.token_type : undefined,
      expires_in: Number.isFinite(expiresIn) ? expiresIn : undefined,
      refresh_token: typeof record.refresh_token === "string" ? record.refresh_token : undefined,
      scope: typeof record.scope === "string" ? record.scope : undefined,
      id_token: typeof record.id_token === "string" ? record.id_token : undefined,
    } satisfies OidcTokenResponse;
  }

  private validateIdToken(idToken: string, metadata: OidcDiscoveryDocument) {
    let claims: IdTokenClaims;
    try {
      claims = decodeJwtPayload(idToken) as IdTokenClaims;
    } catch {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid OIDC id_token");
    }
    if (!claims.iss || normalizeIssuer(claims.iss) !== normalizeIssuer(metadata.issuer)) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "OIDC id_token issuer mismatch");
    }
    const audience = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
    if (!audience.includes(this.options.clientId)) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "OIDC id_token audience mismatch");
    }
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "OIDC id_token expired");
    }
    if (this.session?.nonce && claims.nonce !== this.session.nonce) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "OIDC id_token nonce mismatch");
    }
    this._idToken = idToken;
  }

  private storeTokens(data: OidcTokenResponse) {
    const scope = data.scope ?? this.normalizedScope;
    if (data.refresh_token) {
      this._updateRefreshToken({ token: data.refresh_token, scope });
    }
    this._updateAccessToken({
      token: data.access_token,
      expiresAt: data.expires_in != null ? Date.now() + data.expires_in * 1000 : undefined,
      scope,
    });
    return data.access_token;
  }

  async buildAuthUrl() {
    const metadata = await this.getDiscovery();
    return this.authorizationUrl(metadata.authorization_endpoint, true, this.normalizedScope);
  }

  async finishAuth(url: URL) {
    if (!this.session || this.session.state !== url.searchParams.get("state"))
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, `state doesn't match`);
    const error = url.searchParams.get("error");
    if (error) {
      const description = url.searchParams.get("error_description");
      throw new OAuth2Error(
        OAUTH2_AUTH_ERROR,
        `OIDC authorization failed: ${[error, description].filter(Boolean).join(": ")}`,
      );
    }
    const code = url.searchParams.get("code");
    if (!code) throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid code");
    const metadata = await this.getDiscovery();
    const data = await this.requestToken(metadata, {
      code,
      code_verifier: this.session.codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: this.options.redirectUrl,
    });
    if (!data.id_token) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "OIDC response did not include an id_token");
    }
    this.validateIdToken(data.id_token, metadata);
    return this.storeTokens(data);
  }

  async refreshToken() {
    const refreshToken = this.getRefreshToken();
    const metadata = await this.getDiscovery();
    const data = await this.requestToken(metadata, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      scope: this.normalizedScope,
    });
    return this.storeTokens(data);
  }
}
