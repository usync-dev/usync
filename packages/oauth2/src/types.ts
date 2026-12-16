import { OAuth2Authorizers } from "./providers";

export interface TokenData {
  token: string;
  expiresAt?: number;
  scope?: string;
}

export interface IdTokenClaims {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  nonce?: string;
  email?: string;
  name?: string;
  picture?: string;
  given_name?: string;
  family_name?: string;
  email_verified?: boolean;
}

export type OidcTokenEndpointAuthMethod = "client_secret_basic" | "client_secret_post" | "none";

export interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri?: string;
  scopes_supported?: string[];
  response_types_supported?: string[];
  grant_types_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface OAuth2Config {
  clientId: string;
  /** clientSecret may be absent for client-side apps. */
  clientSecret?: string;
  redirectUrl: string;
  scope?: string;
  /** Extra authorization URL parameters, such as `prompt` or `access_type`. */
  authorizationParams?: Record<string, string>;

  provider?: {
    dropbox?: {
      /** `offline` requests a refresh token; `online` requests only an access token. Defaults to `offline`. */
      tokenAccessType?: "online" | "offline";
    };
    oidc?: {
      /**
       * OpenID Provider issuer URL used for discovery, e.g.
       * `https://accounts.example.com`. Required unless `discoveryUrl` or
       * `discovery` is set.
       */
      issuer?: string;
      /**
       * Discovery document URL. Defaults to
       * `<issuer>/.well-known/openid-configuration` when only `issuer` is set.
       */
      discoveryUrl?: string;
      /**
       * A discovery document fetched by the caller. When set, nothing is fetched
       * and `discoveryUrl` is ignored. It is still validated, and its `issuer`
       * must match `issuer` if that is set too.
       */
      discovery?: OidcDiscoveryDocument;
      /**
       * How to authenticate with the token endpoint. By default it is selected
       * from `token_endpoint_auth_methods_supported` in the discovery document,
       * falling back to `client_secret_basic` for confidential clients and
       * `none` for public clients.
       */
      tokenEndpointAuthMethod?: OidcTokenEndpointAuthMethod;
    };
    google?: {
      /**
       * Whether your application can refresh access tokens when the user is not present at the browser.
       * See https://developers.google.com/identity/protocols/oauth2/web-server#offline
       *
       * Default as `online`.
       */
      accessType?: "online" | "offline";
      /**
       * A space-delimited, case-sensitive list of prompts to present the user.
       * See https://developers.google.com/identity/openid-connect/openid-connect#prompt
       */
      prompt?: string;
    };
    microsoft?: {
      /**
       * Must match the account type of the application registered in https://portal.azure.com/.
       * `common` for all accounts, `consumers` for personal accounts only.
       *
       * Default as `common`.
       */
      accountType?: "common" | "consumers";
    };
  };
}

export interface OAuth2AuthorizerOptions extends OAuth2Config {
  onSetAccessToken?: (value: TokenData | null) => void;
  onSetRefreshToken?: (value: TokenData | null) => void;
}

export interface IOAuth2Account {
  provider: keyof typeof OAuth2Authorizers | "oidc";
  user: string;
}
