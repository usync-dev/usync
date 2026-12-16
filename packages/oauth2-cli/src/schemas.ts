import { isExtraAuthorizationParam } from "@usync/oauth2";
import { z } from "zod";

export const nonEmptyString = z.string().min(1);
const httpUrl = z.url({ protocol: /^https?$/ });
const authConfig = {
  clientId: nonEmptyString,
  clientSecret: z.string().optional(),
  redirectUrl: httpUrl.default("http://localhost:5678/callback"),
  scope: z.string().default("openid email"),
  authorizationParams: z
    .record(
      z.string().refine(isExtraAuthorizationParam, "Invalid extra authorization parameter"),
      z.string(),
    )
    .optional(),
};

export const discoverySchema = z.looseObject({
  issuer: httpUrl,
  authorization_endpoint: httpUrl,
  token_endpoint: httpUrl,
  userinfo_endpoint: httpUrl.optional(),
  jwks_uri: httpUrl.optional(),
  scopes_supported: z.array(z.string()).optional(),
  response_types_supported: z.array(z.string()).optional(),
  grant_types_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
});

const accessType = z.enum(["online", "offline"]);
const dropboxOptions = z.strictObject({ tokenAccessType: accessType.optional() });
// Google only issues refresh tokens for offline access.
const googleOptions = z.strictObject({
  accessType: accessType.default("offline"),
  prompt: z.string().optional(),
});
const microsoftOptions = z.strictObject({
  accountType: z.enum(["common", "consumers"]).optional(),
});
const oidcOptions = z.strictObject({
  issuer: httpUrl.optional(),
  discoveryUrl: httpUrl.optional(),
  discovery: discoverySchema.optional(),
  tokenEndpointAuthMethod: z.enum(["client_secret_basic", "client_secret_post", "none"]).optional(),
});

const identity = { id: nonEmptyString.optional() };

export const providerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...identity,
    type: z.literal("dropbox"),
    config: z.strictObject({
      ...authConfig,
      provider: z.strictObject({ dropbox: dropboxOptions }).optional(),
    }),
  }),
  z.strictObject({
    ...identity,
    type: z.literal("google"),
    config: z.strictObject({
      ...authConfig,
      provider: z
        .strictObject({ google: googleOptions })
        .default({ google: { accessType: "offline" } }),
    }),
  }),
  z.strictObject({
    ...identity,
    type: z.literal("microsoft"),
    config: z.strictObject({
      ...authConfig,
      // Microsoft only issues refresh tokens for the offline_access scope.
      scope: z.string().default("openid email offline_access"),
      provider: z.strictObject({ microsoft: microsoftOptions }).optional(),
    }),
  }),
  z.strictObject({
    ...identity,
    type: z.literal("oidc"),
    config: z.strictObject({
      ...authConfig,
      provider: z.strictObject({
        oidc: oidcOptions.refine(
          ({ issuer, discoveryUrl, discovery }) => issuer || discoveryUrl || discovery,
          {
            message: "Provide issuer, discoveryUrl, or discovery",
          },
        ),
      }),
    }),
  }),
]);

export const providerNameSchema = nonEmptyString.refine((name) => name !== "__proto__");
export const configSchema = z
  .strictObject({ providers: z.record(providerNameSchema, providerSchema) })
  .refine(
    ({ providers }) => {
      const ids = Object.entries(providers).map(([name, entry]) => entry.id ?? name);
      return new Set(ids).size === ids.length;
    },
    { path: ["providers"], message: "Provider IDs must be unique" },
  );
export type OAuth2ConfigFile = z.infer<typeof configSchema>;

export type ProviderSettings = z.infer<typeof providerSchema>;

const tokenSchema = z.object({
  token: z.string(),
  expiresAt: z.number().optional(),
  scope: z.string().optional(),
});
const tokenStateSchema = z.object({
  accessToken: tokenSchema.optional(),
  refreshToken: tokenSchema.optional(),
});
const accountSchema = tokenStateSchema.extend({
  provider: z.string(),
  email: z.string().optional(),
});
export const dataFileSchema = z.object({ accounts: z.record(z.string(), accountSchema) });

export type OAuth2TokenState = z.infer<typeof tokenStateSchema>;
/** An account's tokens and the ID of its provider instance. */
export type OAuth2Account = z.infer<typeof accountSchema>;
/** Saved accounts, indexed by account key. */
export type OAuth2DataFile = z.infer<typeof dataFileSchema>;
