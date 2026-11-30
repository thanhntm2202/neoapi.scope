import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApiResponseError,
  classifyNonJsonBody,
  fetchJsonWithRetry,
  parseApiJsonResponse,
} from './safeFetchJson';

test('classifies proxy "Rate exceeded." as retryable rate_limit error', () => {
  const res = classifyNonJsonBody('Rate exceeded.', 429);
  assert.equal(res.kind, 'rate_limit');
  assert.equal(res.retryable, true);
  assert.match(res.message, /429|Rate exceeded/);
});

test('classifies "<!doctype html>" response as html_interstitial', () => {
  const res200 = classifyNonJsonBody('<!doctype html><html><body>Auth</body></html>', 200);
  assert.equal(res200.kind, 'html_interstitial');
  assert.equal(res200.retryable, false);

  const res502 = classifyNonJsonBody('<!doctype html><html><body>502</body></html>', 502);
  assert.equal(res502.kind, 'html_interstitial');
  assert.equal(res502.retryable, true);
});

test('classifies "The page cannot..." proxy text as retryable proxy_error', () => {
  const res = classifyNonJsonBody('The page cannot be displayed because an internal server error has occurred.', 500);
  assert.equal(res.kind, 'proxy_error');
  assert.equal(res.retryable, true);
});

test('parseApiJsonResponse parses valid JSON and rejects JSON error payloads cleanly', async () => {
  const okRes = new Response(JSON.stringify({ ok: true, count: 3 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const data = await parseApiJsonResponse<{ ok: boolean; count: number }>(okRes);
  assert.deepEqual(data, { ok: true, count: 3 });

  const errRes = new Response(JSON.stringify({ error: 'Thiếu dữ liệu phiên' }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
  await assert.rejects(
    () => parseApiJsonResponse(errRes),
    (err: unknown) =>
      err instanceof ApiResponseError &&
      err.message === 'Thiếu dữ liệu phiên' &&
      err.retryable === false,
  );
});

test('fetchJsonWithRetry retries transient Rate exceeded / 503 responses and succeeds', async () => {
  let calls = 0;
  const delays: number[] = [];
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response('Rate exceeded.', { status: 429 });
    }
    if (calls === 2) {
      return new Response('The page cannot be displayed right now.', { status: 503 });
    }
    return new Response(JSON.stringify({ status: 'recovered' }), { status: 200 });
  };

  const payload = await fetchJsonWithRetry<{ status: string }>(
    '/api/bootstrap',
    undefined,
    {
      maxRetries: 3,
      baseDelayMs: 500,
      fetchImpl: fakeFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert.equal(calls, 3);
  assert.deepEqual(delays, [500, 1000]);
  assert.deepEqual(payload, { status: 'recovered' });
});

test('fetchJsonWithRetry stops immediately on non-retryable HTML auth page', async () => {
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('<!doctype html><html><title>Sign in</title></html>', { status: 200 });
  };

  await assert.rejects(
    () =>
      fetchJsonWithRetry('/api/bootstrap', undefined, {
        maxRetries: 3,
        fetchImpl: fakeFetch,
        sleepImpl: async () => {},
      }),
    (err: unknown) => err instanceof ApiResponseError && err.kind === 'html_interstitial',
  );
  assert.equal(calls, 1);
});

test('fetchJsonWithRetry respects AbortSignal immediately', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(
    () => fetchJsonWithRetry('/api/bootstrap', { signal: ctrl.signal }),
    (err: any) => err?.name === 'AbortError',
  );
});
