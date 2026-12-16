import { createInterface } from "node:readline";
import {
  OAUTH2_NEED_REFRESH,
  OAUTH2_UNAUTHORIZED,
  OAuth2Authorizers,
  OAuth2Error,
  type OAuth2Config,
  type TokenData,
} from "@usync/oauth2";
import { OidcAuthorizer } from "@usync/oauth2/oidc";
import { startCallbackServer } from "./callback-server";
import { assertRequiredScopes, expandEnv, getDefaultConfigFile, readConfig } from "./config";
import type { OAuth2Account, OAuth2ConfigFile, OAuth2TokenState } from "./schemas";
import { getDefaultDataFile, readData, withDataLock, writeData } from "./storage";

const authorizers = { ...OAuth2Authorizers, oidc: OidcAuthorizer };
export type OAuth2Provider = keyof typeof authorizers;

export function isOAuth2Provider(value: string): value is OAuth2Provider {
  return Object.prototype.hasOwnProperty.call(authorizers, value);
}

export function getOAuth2Providers(): OAuth2Provider[] {
  return Object.keys(authorizers).filter(isOAuth2Provider);
}

function createAuthorizer(
  provider: OAuth2Provider,
  config: OAuth2Config,
  tokens?: OAuth2TokenState,
  onUpdateToken?: (kind: "access" | "refresh", value: TokenData | null) => void,
) {
  const Authorizer = authorizers[provider];
  return new Authorizer(
    {
      ...config,
      onSetAccessToken: (value) => onUpdateToken?.("access", value),
      onSetRefreshToken: (value) => onUpdateToken?.("refresh", value),
    },
    {
      accessToken: tokens?.accessToken,
      refreshToken: tokens?.refreshToken,
    },
  );
}

async function readCallbackUrl() {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      // Unlike `question`, these also settle when the input ends without a newline or an answer.
      rl.once("line", resolve);
      rl.once("close", () => reject(new Error("No callback URL provided")));
      rl.setPrompt("\nPaste the callback URL: ");
      rl.prompt();
    });
    const value = answer.trim();
    if (!value) throw new Error("No callback URL provided");
    return new URL(value);
  } finally {
    rl.close();
  }
}

export interface FileOptions {
  /** Provider instances. Defaults to `oauth2-config.json`. */
  configFile?: string;
  /** Account tokens. Defaults to `oauth2-data.json`. */
  dataFile?: string;
}

function resolveProvider(provider: OAuth2ConfigFile["providers"][string]) {
  const { clientId, clientSecret } = provider.config;
  return {
    type: provider.type,
    config: {
      ...provider.config,
      clientId: expandEnv(clientId),
      clientSecret: clientSecret === undefined ? undefined : expandEnv(clientSecret),
    },
  };
}

function findProvider(providers: OAuth2ConfigFile["providers"], name: string, file: string) {
  if (!Object.prototype.hasOwnProperty.call(providers, name)) {
    throw new Error(`Unknown provider instance "${name}" in ${file}`);
  }
  return providers[name];
}

export interface LoginOptions extends FileOptions {
  /** Name of the provider instance to authorize against. */
  provider: string;
  /** Skip the local callback server and read the callback URL from stdin instead. */
  manual?: boolean;
  timeoutMs?: number;
  onAuthUrl?: (url: string) => void | Promise<void>;
}

export async function login(options: LoginOptions): Promise<OAuth2Account & { account: string }> {
  const { provider } = options;
  const dataFile = options.dataFile ?? getDefaultDataFile();
  const configFile = options.configFile ?? getDefaultConfigFile();
  const { providers } = await readConfig(configFile);
  const entry = findProvider(providers, provider, configFile);
  assertRequiredScopes(provider, entry);
  const providerId = entry.id ?? provider;
  const { type, config } = resolveProvider(entry);
  let accessToken: TokenData | null | undefined;
  let refreshToken: TokenData | null | undefined;
  const authorizer = createAuthorizer(type, config, undefined, (kind, value) => {
    if (kind === "access") accessToken = value;
    else refreshToken = value;
  });
  const authUrl = await authorizer.buildAuthUrl();

  const finishAuth = async (callbackUrl: URL) => {
    await authorizer.finishAuth(callbackUrl);
    const { id, email } = authorizer.getAccountIdentity();
    if (typeof id !== "string" || !id.trim()) {
      throw new Error(`Provider "${provider}" did not return an account ID`);
    }
    const account = `${encodeURIComponent(providerId)}:${id}`;
    const saved: OAuth2Account = {
      provider: providerId,
      email: typeof email === "string" ? email.trim() || undefined : undefined,
      accessToken: accessToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    };
    await withDataLock(dataFile, async () => {
      const data = await readData(dataFile);
      const existing = data.accounts[account];
      if (existing && existing.provider !== providerId) {
        throw new Error(`Account "${account}" already belongs to ${existing.provider}`);
      }
      // Providers may only return a refresh token the first time an account is authorized.
      saved.refreshToken ??= existing?.refreshToken;
      await writeData({ accounts: { ...data.accounts, [account]: saved } }, dataFile);
    });
    return { ...saved, account };
  };

  if (options.manual) {
    await options.onAuthUrl?.(authUrl);
    const callbackUrl = await readCallbackUrl();
    return finishAuth(callbackUrl);
  }

  let savedAccount: Awaited<ReturnType<typeof finishAuth>> | undefined;
  const server = startCallbackServer({
    redirectUrl: config.redirectUrl,
    state: authorizer.session?.state,
    timeoutMs: options.timeoutMs,
    onAuthorize: async (callbackUrl) => {
      savedAccount = await finishAuth(callbackUrl);
    },
  });
  try {
    await server.listening;
    await options.onAuthUrl?.(authUrl);
    await server.authorized;
    if (!savedAccount) throw new Error("OAuth2 callback completed without saving tokens");
    return savedAccount;
  } finally {
    server.close();
  }
}

function resolveAccountKey(
  accounts: Record<string, OAuth2Account>,
  selector: string,
  providerId?: string,
) {
  const exact = accounts[selector];
  if (exact)
    return providerId === undefined || exact.provider === providerId ? selector : undefined;
  const email = selector.toLowerCase();
  const matches = Object.entries(accounts)
    .filter(
      ([, account]) =>
        account.email?.toLowerCase() === email &&
        (providerId === undefined || account.provider === providerId),
    )
    .map(([key]) => key);
  if (matches.length > 1) {
    throw new Error(
      `Email "${selector}" matches multiple accounts. Use an account key: ${matches.join(", ")}`,
    );
  }
  return matches[0];
}

export interface GetAccessTokenOptions extends FileOptions {
  account: string;
  /** Limit lookup to this configured provider instance name. */
  provider?: string;
}

export async function getAccessToken(options: GetAccessTokenOptions): Promise<string> {
  const { account, provider } = options;
  const dataFile = options.dataFile ?? getDefaultDataFile();
  const configFile = options.configFile ?? getDefaultConfigFile();
  const { providers } = await readConfig(configFile);
  const providerId =
    provider === undefined
      ? undefined
      : (findProvider(providers, provider, configFile).id ?? provider);
  const providersById = new Map(
    Object.entries(providers).map(([name, entry]) => [entry.id ?? name, entry]),
  );
  return withDataLock(dataFile, async () => {
    const data = await readData(dataFile);
    const key = resolveAccountKey(data.accounts, account, providerId);
    const stored = key === undefined ? undefined : data.accounts[key];
    if (!stored) {
      throw new Error(
        `No account "${account}"${provider === undefined ? "" : ` for provider "${provider}"`} in ${dataFile}. Stored accounts: ${Object.keys(data.accounts).join(", ") || "(none)"}`,
      );
    }
    const entry = providersById.get(stored.provider);
    if (!entry) {
      throw new Error(
        `No provider configured for account "${key}". Log in again with a configured provider.`,
      );
    }
    const { type, config } = resolveProvider(entry);
    let updated = false;
    const authorizer = createAuthorizer(type, config, stored, (kind, value) => {
      if (kind === "access") stored.accessToken = value ?? undefined;
      else stored.refreshToken = value ?? undefined;
      updated = true;
    });

    let token: string;
    try {
      token = authorizer.getAccessToken();
    } catch (err) {
      if (!(err instanceof OAuth2Error)) throw err;
      if (err.code === OAUTH2_NEED_REFRESH) {
        token = await authorizer.refreshToken();
      } else if (err.code === OAUTH2_UNAUTHORIZED) {
        authorizer.getRefreshToken();
        token = await authorizer.refreshToken();
      } else {
        throw err;
      }
    }
    if (updated) {
      await writeData(data, dataFile);
    }
    return token;
  });
}

export type LogoutOptions = GetAccessTokenOptions;

/** Removes an account's tokens. The provider instance stays for other accounts. */
export async function logout(options: LogoutOptions): Promise<boolean> {
  const { account, provider } = options;
  const dataFile = options.dataFile ?? getDefaultDataFile();
  const configFile = options.configFile ?? getDefaultConfigFile();
  const { providers } = await readConfig(configFile);
  const providerId =
    provider === undefined
      ? undefined
      : (findProvider(providers, provider, configFile).id ?? provider);
  return withDataLock(dataFile, async () => {
    const data = await readData(dataFile);
    const key = resolveAccountKey(data.accounts, account, providerId);
    if (key === undefined) return false;
    delete data.accounts[key];
    await writeData(data, dataFile);
    return true;
  });
}
