import { setTimeout as sleep } from 'node:timers/promises';

export const API_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const INITIAL_RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 5_000;
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_FETCH_ERRORS = new Set(['TypeError', 'TimeoutError', 'AbortError']);

export type CommentRequest = (
  url: string,
  init?: RequestInit,
) => Promise<{ response: Response; attempts: number }>;

export interface RetryHooks {
  sleep?: (delayMs: number) => Promise<void>;
  now?: () => number;
}

export function isRateLimited(response: Response): boolean {
  return (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.has('retry-after') ||
        response.headers.get('x-ratelimit-remaining') === '0'))
  );
}

function isTransientCommentResponse(response: Response): boolean {
  return TRANSIENT_STATUSES.has(response.status) || isRateLimited(response);
}

function retryAfterMs(header: string | null, now: () => number): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  if (!/^[a-z]{3},? /i.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now()) : null;
}

/** Retry reads and updates that replace a known comment's body. A create can
 * have committed even when the response is lost, so it gets one attempt. */
export function commentRequest(
  fetchImpl: typeof fetch,
  timeoutMs: number,
  hooks: RetryHooks = {},
): CommentRequest {
  const wait = hooks.sleep ?? sleep;
  const now = hooks.now ?? Date.now;
  return async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const attempts = method === 'GET' || method === 'PATCH' || method === 'PUT' ? MAX_ATTEMPTS : 1;
    for (let attempt = 1; ; attempt++) {
      const retryDelay = INITIAL_RETRY_DELAY_MS * 2 ** (attempt - 1);
      let response: Response;
      try {
        // Keep credentials on the original API URL and start a fresh timeout.
        response = await fetchImpl(url, {
          ...init,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (
          attempt === attempts ||
          !(error instanceof Error) ||
          !TRANSIENT_FETCH_ERRORS.has(error.name)
        ) {
          throw error;
        }
        await wait(retryDelay);
        continue;
      }
      const result = { response, attempts: attempt };
      if (attempt === attempts || !isTransientCommentResponse(response)) return result;
      const retryAfter = retryAfterMs(response.headers.get('retry-after'), now);
      if (retryAfter === null && response.status === 403) return result;
      const delay = retryAfter ?? retryDelay;
      // Give up when the requested wait exceeds the budget rather than retrying early.
      if (delay > MAX_RETRY_DELAY_MS) return result;
      void response.body?.cancel().catch(() => {});
      await wait(delay);
    }
  };
}
