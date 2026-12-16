import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { configSchema, discoverySchema, type ProviderSettings } from "./schemas";
import { readJsonFile, withFileLock, writeJsonFile } from "./storage";

export function getDefaultConfigFile() {
  return path.resolve(process.env.USYNC_OAUTH2_CONFIG || "oauth2-config.json");
}

export async function readConfig(file = getDefaultConfigFile()) {
  const config = await readJsonFile(file, configSchema);
  if (!config) throw new Error(`OAuth2 config file not found: ${file}`);
  return config;
}

/**
 * Requires `openid` and either `email` or `profile`, although providers differ:
 *
 * - Google and Microsoft only return the ID token that identifies an account for
 *   `openid`. Dropbox returns an account ID without it, and `OidcAuthorizer` adds
 *   `openid` by itself.
 * - Google and Dropbox document that `openid` must come with `email` or `profile`.
 *   Microsoft and the OpenID Connect spec do not require either.
 *
 * Enforcing the strictest rule for all of them keeps configs consistent and avoids
 * provider-specific checks. When both `email` and `profile` are missing, `setup`
 * adds `email` so that accounts can be selected by it.
 *
 * Refs:
 * - https://developers.google.com/identity/openid-connect/openid-connect
 * - https://docs.dropboxapi.com/dropbox-api/docs/oidc
 * - https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc
 * - https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest
 */
function getMissingScopes({ config }: ProviderSettings) {
  const scopes = config.scope.split(/\s+/);
  const missing: string[] = [];
  if (!scopes.includes("openid")) missing.push("openid");
  if (!scopes.includes("email") && !scopes.includes("profile")) missing.push("email");
  return missing;
}

/** Adds the scopes needed to identify accounts and returns the added ones. */
export function addMissingScopes(settings: ProviderSettings) {
  const missing = getMissingScopes(settings);
  if (missing.length) {
    const scopes = settings.config.scope.split(/\s+/).filter(Boolean);
    settings.config.scope = [...new Set(["openid", ...missing, ...scopes])].join(" ");
  }
  return missing;
}

export function assertRequiredScopes(name: string, settings: ProviderSettings) {
  const missing = getMissingScopes(settings);
  if (missing.length) {
    throw new Error(
      `Provider "${name}" is missing scopes needed to identify accounts: ${missing.join(", ")}. Add them to "scope" in the config.`,
    );
  }
}

export async function readDiscovery(file: string) {
  const document = await readJsonFile(file, discoverySchema);
  if (!document) throw new Error(`OIDC discovery file not found: ${file}`);
  return document;
}

export async function writeProvider(
  file: string,
  name: string,
  settings: ProviderSettings,
  force: boolean,
  dummy = false,
) {
  await withFileLock(path.resolve(file), async () => {
    const existing = await readJsonFile(file, configSchema);
    const providers = existing?.providers ?? {};
    const previous = Object.prototype.hasOwnProperty.call(providers, name)
      ? providers[name]
      : undefined;
    if (previous && dummy) {
      throw new Error(
        `Provider "${name}" already exists in ${file}. Use a new name for a template.`,
      );
    }
    if (previous && !force) {
      throw new Error(`Provider "${name}" already exists in ${file}. Use --force to replace it.`);
    }
    const id = previous ? (previous.id ?? name) : randomUUID();
    await writeJsonFile(
      file,
      configSchema.parse({ providers: { ...providers, [name]: { ...settings, id } } }),
    );
  });
}

export async function renameProvider(file: string, name: string, newName: string) {
  await withFileLock(path.resolve(file), async () => {
    const { providers } = await readConfig(file);
    if (!Object.prototype.hasOwnProperty.call(providers, name)) {
      throw new Error(`Unknown provider instance "${name}" in ${file}`);
    }
    if (Object.prototype.hasOwnProperty.call(providers, newName)) {
      throw new Error(`Provider "${newName}" already exists in ${file}`);
    }
    const { [name]: entry, ...otherProviders } = providers;
    await writeJsonFile(
      file,
      configSchema.parse({
        providers: { ...otherProviders, [newName]: { ...entry, id: entry.id ?? name } },
      }),
    );
  });
}

export function expandEnv(value: string) {
  return value.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const resolved = process.env[name];
    if (resolved === undefined) throw new Error(`Environment variable ${name} is not set`);
    return resolved;
  });
}
