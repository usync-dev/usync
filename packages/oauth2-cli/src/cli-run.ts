import { isExtraAuthorizationParam } from "@usync/oauth2";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { z } from "zod";
import { getAccessToken, getOAuth2Providers, login, logout } from "./auth";
import {
  addMissingScopes,
  assertRequiredScopes,
  getDefaultConfigFile,
  readConfig,
  readDiscovery,
  renameProvider,
  writeProvider,
} from "./config";
import { nonEmptyString, providerNameSchema, providerSchema } from "./schemas";
import { getDefaultDataFile } from "./storage";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const providers = getOAuth2Providers();
const accountDescription = "Account key or email printed by login";

interface FileFlags {
  config: string;
  data: string;
}

interface AccountFlags extends FileFlags {
  provider?: string;
}

interface SetupFlags {
  config: string;
  type: string;
  clientId?: string;
  clientSecret?: string;
  redirectUrl?: string;
  scope?: string;
  authParam?: Record<string, string>;
  tokenAccessType?: string;
  accessType?: string;
  prompt?: string;
  accountType?: string;
  issuer?: string;
  discoveryUrl?: string;
  discoveryFile?: string;
  tokenAuthMethod?: string;
  force?: boolean;
  dummy?: boolean;
}

function collectAuthorizationParam(value: string, params: Record<string, string> = {}) {
  const separator = value.indexOf("=");
  if (separator < 1) throw new InvalidArgumentError("Expected NAME=VALUE");
  const name = value.slice(0, separator);
  if (!isExtraAuthorizationParam(name)) {
    throw new InvalidArgumentError(`Invalid extra authorization parameter: ${name}`);
  }
  return { ...params, [name]: value.slice(separator + 1) };
}

function configOption() {
  return new Option(
    "--config <path>",
    "Provider and client config file (also USYNC_OAUTH2_CONFIG)",
  ).default(getDefaultConfigFile());
}

function dataOption() {
  return new Option("--data <path>", "Account tokens file (also USYNC_OAUTH2_DATA)").default(
    getDefaultDataFile(),
  );
}

function createProgram(io: CliIo) {
  const program = new Command()
    .name("usync-oauth2")
    .description("Authorize OAuth2 accounts and print access tokens.")
    .showHelpAfterError()
    .configureOutput({
      writeOut: (text) => io.stdout(text),
      writeErr: (text) => io.stderr(text),
      outputError: (text, write) => write(`usync-oauth2: ${text.replace(/^error: /, "")}`),
    })
    .exitOverride()
    .addHelpText("after", `\nProviders: ${providers.join(", ")}\n`);

  function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    return program.error(z.prettifyError(result.error), { exitCode: 2 });
  }

  program
    .command("setup")
    .description("Write a named provider instance to the config file.")
    .argument("<name>", "Provider instance name, e.g. google1")
    .addOption(
      new Option("--type <type>", "OAuth2 provider type").choices(providers).makeOptionMandatory(),
    )
    .option("--client-id <id>", "OAuth2 client ID (required unless using --dummy)")
    .option("--client-secret <secret>", "Client secret or {env:NAME} reference")
    .option("--redirect-url <url>", "Redirect URL (defaults to http://localhost:5678/callback)")
    .option("--scope <scopes>", "Space-separated OAuth2 scopes")
    .option(
      "--auth-param <name=value>",
      "Extra authorization parameter (repeatable)",
      collectAuthorizationParam,
    )
    .option("--token-access-type <type>", "Dropbox token access type: online or offline (default)")
    .option("--access-type <type>", "Google access type: online or offline")
    .option("--prompt <prompt>", "Google authorization prompt")
    .option("--account-type <type>", "Microsoft account type: common or consumers")
    .option("--issuer <url>", "OIDC issuer URL")
    .option("--discovery-url <url>", "OIDC discovery URL")
    .option("--discovery-file <path>", "Pre-fetched OIDC discovery document (JSON)")
    .option("--token-auth-method <method>", "OIDC token authentication method")
    .option("--dummy", "Create a new provider template with placeholder values")
    .option("-f, --force", "Replace an existing provider instance's settings")
    .addOption(configOption())
    .action(async (name: string, options: SetupFlags) => {
      const instance = parse(providerNameSchema, name);
      const file = parse(nonEmptyString, options.config);
      const {
        type,
        clientId,
        clientSecret,
        redirectUrl,
        scope,
        tokenAccessType,
        accessType,
        prompt,
        accountType,
        issuer,
        discoveryUrl,
        discoveryFile,
        tokenAuthMethod,
        authParam,
        force,
        dummy,
      } = options;
      if (clientId === undefined && !dummy) {
        program.error("--client-id is required unless using --dummy", { exitCode: 2 });
      }
      const provider: Record<string, unknown> = {};
      if (tokenAccessType !== undefined || (dummy && type === "dropbox")) {
        provider.dropbox = { tokenAccessType: tokenAccessType ?? "offline" };
      }
      if (accessType !== undefined || prompt !== undefined || (dummy && type === "google")) {
        provider.google = { accessType, prompt };
      }
      if (accountType !== undefined || (dummy && type === "microsoft")) {
        provider.microsoft = { accountType: accountType ?? "common" };
      }
      const oidcTemplate = dummy && type === "oidc";
      if (
        oidcTemplate ||
        [issuer, discoveryUrl, discoveryFile, tokenAuthMethod].some((value) => value !== undefined)
      ) {
        provider.oidc = {
          issuer:
            oidcTemplate && !discoveryUrl && discoveryFile === undefined
              ? (issuer ?? "https://issuer.example.com")
              : issuer,
          discoveryUrl,
          tokenEndpointAuthMethod: tokenAuthMethod,
          discovery: discoveryFile === undefined ? undefined : await readDiscovery(discoveryFile),
        };
      }
      const settings = parse(providerSchema, {
        type,
        config: {
          clientId: clientId ?? (dummy ? "{env:OAUTH_CLIENT_ID}" : undefined),
          clientSecret: clientSecret ?? (dummy ? "{env:OAUTH_CLIENT_SECRET}" : undefined),
          redirectUrl,
          scope,
          authorizationParams: authParam,
          provider: Object.keys(provider).length ? provider : undefined,
        },
      });
      const addedScopes = addMissingScopes(settings);
      await writeProvider(file, instance, settings, force === true, dummy === true);
      io.stdout(
        dummy
          ? `Created a template for ${instance} in ${file}\n`
          : `Configured ${instance} in ${file}\n`,
      );
      if (addedScopes.length) {
        io.stderr(`Added scopes needed to identify accounts: ${addedScopes.join(", ")}\n`);
      }
    });

  program
    .command("rename")
    .description("Rename a provider instance without changing its accounts.")
    .argument("<old-name>")
    .argument("<new-name>")
    .addOption(configOption())
    .action(async (oldName: string, newName: string, options: Record<string, unknown>) => {
      const file = parse(nonEmptyString, options.config);
      await renameProvider(
        file,
        parse(providerNameSchema, oldName),
        parse(providerNameSchema, newName),
      );
      io.stdout(`Renamed ${oldName} to ${newName} in ${file}\n`);
    });

  program
    .command("validate")
    .description("Validate the OAuth2 config file.")
    .addOption(configOption())
    .action(async (options: Record<string, unknown>) => {
      const file = parse(nonEmptyString, options.config);
      const config = await readConfig(file);
      for (const [name, entry] of Object.entries(config.providers))
        assertRequiredScopes(name, entry);
      io.stdout(`Config is valid: ${file}\n`);
    });

  program
    .command("login")
    .description("Authorize an account with OAuth2 and store its tokens.")
    .argument("<provider>", "Provider instance from the config file")
    .option("--manual", "Do not start a local callback server; paste the callback URL")
    .addOption(configOption())
    .addOption(dataOption())
    .action(async (provider: string, options: FileFlags & { manual?: boolean }) => {
      const { account, email, refreshToken } = await login({
        provider: parse(nonEmptyString, provider),
        configFile: parse(nonEmptyString, options.config),
        dataFile: parse(nonEmptyString, options.data),
        manual: options.manual,
        onAuthUrl: (url) => {
          io.stderr(`\nOpen this URL in your browser to authorize:\n\n${url}\n`);
          if (!options.manual) io.stderr("\nWaiting for the callback...\n");
        },
      });
      io.stderr(
        `\nAuthorization complete. Tokens saved for ${account}${email ? ` (${email})` : ""}.\n`,
      );
      if (!refreshToken) {
        io.stderr(
          "No refresh token was returned, so you will need to log in again when the access token expires.\n",
        );
      }
    });

  program
    .command("token")
    .description("Print a valid access token for an account, refreshing it if needed.")
    .argument("<account>", accountDescription)
    .option("--provider <name>", "Limit lookup to a configured provider instance")
    .addOption(configOption())
    .addOption(dataOption())
    .action(async (account: string, options: AccountFlags) => {
      const token = await getAccessToken({
        account: parse(nonEmptyString, account),
        provider: options.provider,
        configFile: parse(nonEmptyString, options.config),
        dataFile: parse(nonEmptyString, options.data),
      });
      io.stdout(`${token}\n`);
    });

  program
    .command("logout")
    .description("Remove an account's stored tokens.")
    .argument("<account>", accountDescription)
    .option("--provider <name>", "Limit lookup to a configured provider instance")
    .addOption(configOption())
    .addOption(dataOption())
    .action(async (account: string, options: AccountFlags) => {
      const removed = await logout({
        account: parse(nonEmptyString, account),
        provider: options.provider,
        configFile: parse(nonEmptyString, options.config),
        dataFile: parse(nonEmptyString, options.data),
      });
      io.stderr(
        removed ? `Removed stored tokens for ${account}.\n` : `No stored tokens for ${account}.\n`,
      );
    });

  return program;
}

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const program = createProgram(io);
  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode === 0 ? 0 : 2;
    throw err;
  }
}
