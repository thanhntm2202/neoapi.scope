export type NonJsonResponseKind =
  | 'rate_limit'
  | 'html_interstitial'
  | 'proxy_error'
  | 'invalid_json';

export class ApiResponseError extends Error {
  readonly status: number;
  readonly kind: NonJsonResponseKind | 'http_error';
  readonly retryable: boolean;
  readonly rawSnippet: string;

  constructor(
    message: string,
    opts: {
      status: number;
      kind: NonJsonResponseKind | 'http_error';
      retryable: boolean;
      rawSnippet?: string;
    },
  ) {
    super(message);
    this.name = 'ApiResponseError';
    this.status = opts.status;
    this.kind = opts.kind;
    this.retryable = opts.retryable;
    this.rawSnippet = opts.rawSnippet || '';
  }
}

export function classifyNonJsonBody(
  bodyText: string,
  status: number,
): {
  kind: NonJsonResponseKind;
  retryable: boolean;
  message: string;
} {
  const trimmed = bodyText.trim();
  const lower = trimmed.toLowerCase();

  if (status === 429 || lower.startsWith('rate exceeded') || lower.includes('too many requests')) {
    return {
      kind: 'rate_limit',
      retryable: true,
      message:
        'Máy chủ/proxy tạm thời giới hạn tần suất truy cập (HTTP 429 · Rate exceeded). Vui lòng đợi vài giây rồi thử lại.',
    };
  }

  if (lower.startsWith('<!doctype') || lower.startsWith('<html') || lower.startsWith('<')) {
    const authHint =
      status === 401 || status === 403 || status === 302
        ? 'Phiên đăng nhập preview có thể đã hết hạn; hãy tải lại trang để làm mới phiên.'
        : 'Proxy/CDN đã trả về trang HTML thay vì JSON (thường do hết phiên preview hoặc máy chủ đang khởi động lại).';
    return {
      kind: 'html_interstitial',
      retryable: status === 502 || status === 503 || status === 504 || status === 429,
      message: `${authHint} (HTTP ${status || 'N/A'})`,
    };
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.startsWith('the page c') ||
    lower.includes('upstream') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable')
  ) {
    return {
      kind: 'proxy_error',
      retryable: true,
      message: `Cổng kết nối/máy chủ đang bận hoặc vừa khởi động lại (HTTP ${status || 503} · "${trimmed.slice(0, 40)}").`,
    };
  }

  return {
    kind: 'invalid_json',
    retryable: false,
    message: `Phản hồi máy chủ không đúng định dạng JSON (HTTP ${status || 'N/A'}).`,
  };
}

export async function parseApiJsonResponse<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  const trimmed = text.trim();
  let parsed: any = undefined;
  let jsonOk = false;

  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed);
      jsonOk = true;
    } catch {
      jsonOk = false;
    }
  }

  if (jsonOk) {
    if (!response.ok) {
      const serverErr =
        parsed && typeof parsed === 'object' && typeof parsed.error === 'string'
          ? parsed.error
          : `Máy chủ trả lỗi HTTP ${response.status}`;
      const retryable =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      throw new ApiResponseError(serverErr, {
        status: response.status,
        kind: 'http_error',
        retryable,
      });
    }
    return parsed as T;
  }

  const classified = classifyNonJsonBody(text, response.status);
  throw new ApiResponseError(classified.message, {
    status: response.status,
    kind: classified.kind,
    retryable: classified.retryable,
    rawSnippet: trimmed.slice(0, 120),
  });
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(15_000, Math.round(secs * 1000));
  }
  const ts = Date.parse(headerVal);
  if (Number.isFinite(ts)) {
    const delta = ts - Date.now();
    if (delta > 0) return Math.min(15_000, delta);
  }
  return null;
}

function waitWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface FetchJsonWithRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
}

export async function fetchJsonWithRetry<T = any>(
  url: string,
  init?: RequestInit,
  opts: FetchJsonWithRetryOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 900;
  const fetchFn = opts.fetchImpl ?? fetch;
  const sleepFn = opts.sleepImpl ?? waitWithAbort;

  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (init?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    let retryAfterMs: number | null = null;
    try {
      const response = await fetchFn(url, init);
      retryAfterMs = parseRetryAfterMs(response.headers?.get?.('Retry-After') ?? null);
      return await parseApiJsonResponse<T>(response);
    } catch (err: any) {
      if (err?.name === 'AbortError' || init?.signal?.aborted) {
        throw err;
      }
      lastError = err;
      const isRetryable =
        err instanceof ApiResponseError
          ? err.retryable
          : err instanceof TypeError; // network error / connection reset

      if (!isRetryable || attempt >= maxRetries) {
        throw err;
      }

      const backoffMs = Math.min(8000, baseDelayMs * 2 ** attempt);
      const delayMs = retryAfterMs !== null ? Math.max(backoffMs, retryAfterMs) : backoffMs;
      await sleepFn(delayMs, init?.signal);
    }
  }

  throw lastError;
}
