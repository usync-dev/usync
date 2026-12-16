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

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

// The icon conveys the result without relying on the text.
function sendPage(res: ServerResponse, status: number, title: string, message: string) {
  const ok = status === 200;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", connection: "close" });
  res.end(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${ok ? "✅" : "❌"} ${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { min-height: 100vh; margin: 0; display: grid; place-content: center; justify-items: center; text-align: center; font-family: system-ui, sans-serif; }
  svg { width: 128px; animation: pop 0.4s ease-out; }
  h1 { margin: 24px 0 8px; font-size: 24px; }
  p { max-width: 480px; margin: 0; padding: 0 16px; opacity: 0.7; overflow-wrap: anywhere; }
  @keyframes pop { from { transform: scale(0.5); } }
  @media (prefers-reduced-motion: reduce) { svg { animation: none; } }
</style>
<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <circle cx="12" cy="12" r="12" fill="${ok ? "#16a34a" : "#dc2626"}"/>
  <path d="${ok ? "m7 12.5 3.5 3.5 6.5-7.5" : "m8 8 8 8m0-8-8 8"}" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
<h1>${title}</h1>
<p>${escapeHtml(message)}</p>
</html>
`);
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
      sendPage(res, 400, "Authorization failed", "This page is not from the current login.");
      return;
    }
    const error = requestUrl.searchParams.get("error");
    if (error && !authorizing) {
      const description = requestUrl.searchParams.get("error_description");
      const message = description ? `${error}: ${description}` : error;
      sendPage(res, 400, "Authorization failed", message);
      fail(new Error(`Authorization failed: ${message}`));
      return;
    }
    try {
      // Codes are single-use, so repeated callbacks share the first attempt's result.
      authorizing ??= Promise.resolve(onAuthorize(requestUrl));
      await authorizing;
    } catch (err) {
      sendPage(res, 403, "Authorization failed", "See the terminal for details.");
      fail(err);
      return;
    }
    sendPage(res, 200, "Authorization complete", "You can close this window.");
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
