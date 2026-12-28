export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function formatUsd(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function formatPct(prob: number): string {
  return `${(prob * 100).toFixed(prob < 0.01 ? 2 : 1)}%`;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** Combine an optional caller signal with a request deadline. */
function composeSignal(signal?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeout]);
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) controller.abort(signal.reason);
  else signal.addEventListener('abort', onAbort, { once: true });
  timeout.addEventListener(
    'abort',
    () => {
      signal.removeEventListener('abort', onAbort);
      controller.abort(timeout.reason);
    },
    { once: true }
  );
  return controller.signal;
}

/**
 * Same-origin API requests use signed HttpOnly cookie sessions; no bearer tokens
 * are stored in JavaScript or browser storage.
 */
export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json');

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'same-origin',
    signal: composeSignal(options.signal),
  });

  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const record =
      typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    const message =
      typeof record.error === 'string'
        ? record.error
        : res.status === 408
          ? 'Request timed out. Please try again.'
          : `Request failed (${res.status})`;
    throw new ApiError(message, res.status, typeof record.code === 'string' ? record.code : undefined);
  }
  return data as T;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}
