import { OAUTH2_AUTH_ERROR, OAuth2Error, OAuth2ResponseError } from "../common.ts";
import type { IdTokenClaims } from "../types.ts";
import { OAuth2Authorizer } from "./base.ts";

const DROPBOX_URL_AUTHORIZE = "https://www.dropbox.com/oauth2/authorize";
const DROPBOX_URL_TOKEN = "https://api.dropbox.com/oauth2/token";

export class DropboxAuthorizer extends OAuth2Authorizer {
  private accountId?: string;

  getAccountId() {
    return this.accountId;
  }

  override getAccountIdentity() {
    return this._idToken ? super.getAccountIdentity() : { id: this.accountId, email: undefined };
  }

  /**
   * Ref: https://www.dropbox.com/developers/documentation/http/documentation
   */
  static Scopes = {
    account: "account_info.read",
  };

  async buildAuthUrl() {
    this.accountId = undefined;
    this._idToken = null;
    return this.authorizationUrl(DROPBOX_URL_AUTHORIZE, false, this.options.scope, {
      token_access_type: this.options.provider?.dropbox?.tokenAccessType ?? "offline",
    });
  }

  async finishAuth(url: URL) {
    if (!this.session || this.session.state !== url.searchParams.get("state"))
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, `state doesn't match`);
    const code = url.searchParams.get("code");
    if (!code) throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid code");
    const payload = new URLSearchParams();
    Object.entries({
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      code,
      code_verifier: this.session.codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: this.options.redirectUrl,
    }).forEach(([key, value]) => {
      if (value != null) payload.append(key, value);
    });
    const res = await fetch(DROPBOX_URL_TOKEN, {
      method: "POST",
      body: payload,
    });
    const data = (await res.json()) as {
      access_token: string;
      expires_in: number;
      token_type: "bearer";
      scope: string;
      refresh_token: string;
      account_id: string;
      id_token?: string;
      uid: string;
    };
    if (!res.ok) throw new OAuth2ResponseError(res.status, data);
    this.accountId = data.account_id;
    this._idToken = data.id_token ?? null;
    if (this._idToken) this.getClaims();
    if (data.refresh_token) {
      this._updateRefreshToken({
        token: data.refresh_token,
        scope: data.scope,
      });
    }
    this._updateAccessToken({
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    });
    return data.access_token;
  }

  async refreshToken() {
    const payload = new URLSearchParams();
    const refreshToken = this.getRefreshToken();
    Object.entries({
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }).forEach(([key, value]) => {
      if (value != null) payload.append(key, value);
    });
    const res = await fetch(DROPBOX_URL_TOKEN, {
      method: "POST",
      body: payload,
    });
    const data = (await res.json()) as {
      access_token: string;
      expires_in: number;
      token_type: "bearer";
    };
    if (!res.ok) throw new OAuth2ResponseError(res.status, data);
    this._updateAccessToken({
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    });
    return data.access_token;
  }

  override getClaims(): IdTokenClaims {
    const claims = super.getClaims();
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      claims.iss !== "https://www.dropbox.com" ||
      !audiences.includes(this.options.clientId) ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= Date.now() / 1000 ||
      (this.accountId && claims.sub !== this.accountId)
    ) {
      throw new OAuth2Error(OAUTH2_AUTH_ERROR, "Invalid Dropbox ID token claims");
    }
    return claims;
  }
}
