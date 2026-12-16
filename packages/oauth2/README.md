# @usync/oauth2

[![NPM](https://img.shields.io/npm/v/@usync/oauth2.svg)](https://npmx.dev/package/@usync/oauth2)
![License](https://img.shields.io/npm/l/@usync/oauth2.svg)

OAuth2 support for provider-based authorization flows and token management.

This package focuses on the moving parts around OAuth2: turning provider configuration into authorizers, refreshing access tokens when needed, and completing interactive login flows when a user has not yet authorized access.

The design keeps authorization state and token handling separate from drive or sync logic, so storage adapters can reuse the same auth machinery without duplicating protocol code.

## Providers

Built-in providers are `dropbox`, `google`, and `microsoft`.

The generic `oidc` provider is a separate entry point, `@usync/oauth2/oidc`, so it is only
bundled when imported. It is not part of `OAuth2Authorizers`; register it where an
authorizer map is accepted, e.g. `connectDrive(config, { authorizers: { oidc: OidcAuthorizer } })`.

It discovers endpoints from the OpenID Provider's
`.well-known/openid-configuration` document. Configure it with the issuer URL:

```ts
import { OidcAuthorizer } from "@usync/oauth2/oidc";

const authorizer = new OidcAuthorizer({
  clientId,
  clientSecret,
  redirectUrl,
  scope: "openid profile email offline_access",
  provider: {
    oidc: {
      issuer: "https://idp.example.com",
    },
  },
});
```

Provide `issuer`, `discoveryUrl`, or a pre-fetched `discovery` document (nothing is
fetched in that case, so the caller controls the HTTP client, retries and caching). When only `issuer` is set, the
discovery URL is derived as `<issuer>/.well-known/openid-configuration`. When
both are set, the discovered issuer is verified against `issuer`. Token endpoint
client authentication is selected from `token_endpoint_auth_methods_supported`
(`client_secret_basic`, `client_secret_post`, or `none` for public clients), and
can be overridden with `tokenEndpointAuthMethod`.
