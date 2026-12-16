---
"@usync/oauth2": minor
---

Add a generic `oidc` provider, exported as `OidcAuthorizer` from the `@usync/oauth2/oidc` entry point so it is only bundled when used with issuer discovery via `.well-known/openid-configuration`, PKCE, ID token claim validation, and configurable token endpoint client authentication. Configure it with `issuer`, `discoveryUrl`, or both.
