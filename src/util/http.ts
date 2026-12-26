import { xhr, type Headers } from 'request-light';
import { CancelledError, type CancelToken } from './cancel';

export const DEFAULT_USER_AGENT = 'osu-wiki-helper (VS Code extension)';

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * GET a text resource. Uses request-light so VS Code proxy settings
 * (`http.proxy`, `http.proxyStrictSSL`) are honoured.
 *
 * In addition to request-light's own timeout, a local timer guarantees that
 * the returned promise settles within `timeoutMs`, and an optional cancel
 * token aborts waiting immediately (the progress notification can then close).
 */
export function httpGetText(url: string, headers: Headers = {}, timeoutMs = 20_000, token?: CancelToken): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (token?.cancelled) {
      reject(new CancelledError());
      return;
    }

    let settled = false;
    let offCancel: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      offCancel?.();
      action();
    };

    timer = setTimeout(() => {
      finish(() => reject(new HttpError(`Timed out after ${timeoutMs} ms while fetching ${url}`)));
    }, timeoutMs);

    if (token) {
      offCancel = token.onCancel(() => finish(() => reject(new CancelledError())));
    }

    try {
      xhr({
        url,
        headers: { 'User-Agent': DEFAULT_USER_AGENT, ...headers },
        timeout: timeoutMs,
      }).then(
        (res) => {
          if (res.status < 200 || res.status >= 300) {
            finish(() => reject(new HttpError(`HTTP ${res.status} while fetching ${url}`, res.status)));
            return;
          }
          finish(() => resolve(res.responseText));
        },
        (err: unknown) => {
          const e = err as { status?: number; message?: string } | undefined;
          if (e && typeof e.status === 'number' && e.status >= 400) {
            finish(() => reject(new HttpError(`HTTP ${e.status} while fetching ${url}`, e.status)));
            return;
          }
          finish(() => reject(new HttpError(`${e?.message ?? String(err)} (${url})`)));
        },
      );
    } catch (err) {
      finish(() => reject(err instanceof Error ? err : new Error(String(err))));
    }
  });
}

export async function httpGetJson<T>(url: string, headers: Headers = {}, timeoutMs = 20_000, token?: CancelToken): Promise<T> {
  const text = await httpGetText(url, { Accept: 'application/json', ...headers }, timeoutMs, token);
  return JSON.parse(text) as T;
}
