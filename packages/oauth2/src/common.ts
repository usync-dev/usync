export const OAUTH2_NEED_REFRESH = 1;
export const OAUTH2_AUTH_ERROR = 2;
export const OAUTH2_UNAUTHORIZED = 3;

export class OAuth2Error extends Error {
  constructor(
    public code: number,
    message?: string,
  ) {
    super(message || `OAuth2Error: code=${code}`);
  }
}

/** The token endpoint rejected a request. `data` is the parsed response body. */
export class OAuth2ResponseError extends OAuth2Error {
  constructor(
    public status: number,
    public data: unknown,
  ) {
    const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const detail = [body.error, body.error_description]
      .filter((value) => typeof value === "string" && value)
      .join(": ");
    super(OAUTH2_AUTH_ERROR, `OAuth2 token request failed (${status})${detail && `: ${detail}`}`);
  }
}
