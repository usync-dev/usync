import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface CallbackServerOptions {
  redirectUrl: string;
  /** Ignore callbacks whose `state` differs, so stray requests cannot end the login. */
  state?: string;
  onAuthorize: (url: URL) => void | Promise<void>;
  timeoutMs?: number;
}

export interface CallbackServer {
  listening: Promise<void>;
  authorized: Promise<void>;
  close: () => void;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

function htmlPage(title: string, message: string) {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1><p>${message}</p>`;
}

export function startCallbackServer(options: CallbackServerOptions): CallbackServer {
  const { redirectUrl, state, onAuthorize } = options;
  const url = new URL(redirectUrl);
  if (url.protocol !== "http:") {
    throw new Error(
      `The callback server only supports http:// redirect URLs, got: ${redirectUrl}. Use --manual for other redirect URLs.`,
    );
  }
  const port = url.port ? Number(url.port) : 80;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const expectedPath = url.pathname || "/";

  let settleListening: (() => void) | undefined;
  let rejectListening: ((err: unknown) => void) | undefined;
  let settleAuthorized: (() => void) | undefined;
  let rejectAuthorized: ((err: unknown) => void) | undefined;
  let settled = false;
  let authorizing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;

  const listening = new Promise<void>((resolve, reject) => {
    settleListening = resolve;
    rejectListening = reject;
  });
  const authorized = new Promise<void>((resolve, reject) => {
    settleAuthorized = resolve;
    rejectAuthorized = reject;
  });
  // Avoid unhandled rejections when errors happen before callers await them.
  listening.catch(() => {});
  authorized.catch(() => {});

  let server: ReturnType<typeof createServer>;

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    server?.close();
  };

  const succeed = () => {
    if (settled) return;
    settled = true;
    cleanup();
    settleAuthorized?.();
  };

  const fail = (err: unknown) => {
    if (settled) return;
    settled = true;
    cleanup();
    rejectAuthorized?.(err);
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const target = req.url || "/";
    const requestUrl = URL.canParse(target, url.origin) ? new URL(target, url.origin) : undefined;
    if (requestUrl?.pathname !== expectedPath) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end("Not found");
      return;
    }
    if (state !== undefined && requestUrl.searchParams.get("state") !== state) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end("This callback does not match the current login.");
      return;
    }
    const error = requestUrl.searchParams.get("error");
    if (error && !authorizing) {
      const description = requestUrl.searchParams.get("error_description");
      const message = description ? `${error}: ${description}` : error;
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end(`Authorization failed: ${message}`);
      fail(new Error(`Authorization failed: ${message}`));
      return;
    }
    try {
      // Codes are single-use, so repeated callbacks share the first attempt's result.
      authorizing ??= Promise.resolve(onAuthorize(requestUrl));
      await authorizing;
    } catch (err) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end("Authorization failed.");
      fail(err);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", connection: "close" });
    res.end(htmlPage("Authorization complete", "You can close this window."));
    succeed();
  };

  server = createServer((req, res) => {
    handler(req, res).catch((err) => {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end("Internal error");
      fail(err);
    });
  });

  server.once("error", (err: NodeJS.ErrnoException) => {
    if (!settled) {
      const message =
        err.code === "EADDRINUSE"
          ? `Callback port ${port} is already in use. Change redirectUrl in the config or use --manual.`
          : err.message;
      const wrapped = new Error(message);
      rejectListening?.(wrapped);
      fail(wrapped);
    }
  });

  server.listen(port, hostname, () => {
    if (settled) return;
    settleListening?.();
    timer = setTimeout(() => {
      fail(new Error(`Timed out waiting for OAuth2 callback on ${redirectUrl}`));
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  });

  return {
    listening,
    authorized,
    close() {
      if (!settled) {
        settled = true;
        cleanup();
      }
    },
  };
}
