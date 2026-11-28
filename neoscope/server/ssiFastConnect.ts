import type { NeoScopeSettings } from './config.ts';

export interface SsiCredentialStatus {
  provider: 'SSI' | 'NEO' | 'SYNTHETIC';
  mode: 'SYNTHETIC' | 'LIVE';
  apiUrl: string;
  streamingUrl: string;
  rateLimitRps: number;
  hasApiKey: boolean;
  hasApiSecret: boolean;
  readyForLiveRest: boolean;
  neoBackupReady: boolean;
}

export interface SsiConnectionTestResult {
  ok: boolean;
  checkedAtVn: string;
  statusCode: number | null;
  latencyMs: number;
  stage: 'CREDENTIALS' | 'RATE_LIMIT' | 'AUTH_TOKEN' | 'SECURITIES';
  message: string;
  apiVersion?: 'v3' | 'v2';
  sampleSecuritiesCount?: number;
}

export interface SsiAuthOutcome {
  ok: boolean;
  accessToken: string | null;
  expiresAtMs: number | null;
  statusCode: number | null;
  apiVersion: 'v3' | 'v2';
  baseUrl: string;
  message: string;
}

/**
 * SSI FastConnect API v3 published quote examples report bid/ask prices in thousand-VND
 * while trade tick messages report prices in canonical VND.
 */
const SSI_PRICE_SENTINELS = new Set(['ATO', 'ATC', 'MP', 'MTL', 'MOK', 'MAK', 'PLO']);

export function scaleSsiQuotePrice(rawPrice: unknown): number | null {
  if (rawPrice === null || rawPrice === undefined || rawPrice === '') return null;
  const num = typeof rawPrice === 'number' ? rawPrice : Number(String(rawPrice).replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return num < 1000 ? Math.round(num * 1000 * 100) / 100 : num;
}

export function preserveSsiQuotePriceOrSentinel(rawPrice: unknown): number | string | null {
  if (rawPrice === null || rawPrice === undefined || rawPrice === '') return null;
  if (typeof rawPrice === 'string') {
    const trimmed = rawPrice.trim().toUpperCase();
    if (SSI_PRICE_SENTINELS.has(trimmed)) return trimmed;
  }
  return scaleSsiQuotePrice(rawPrice);
}

export function scaleSsiTradePrice(rawPrice: unknown): number | null {
  if (rawPrice === null || rawPrice === undefined || rawPrice === '') return null;
  const num = typeof rawPrice === 'number' ? rawPrice : Number(String(rawPrice).replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

export class TokenBucketLimiter {
  private tokens: number;
  private lastRefillMs: number;
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(rps: number, nowFn: () => number = () => Date.now()) {
    this.capacity = Math.max(1, rps);
    this.tokens = this.capacity;
    this.refillPerMs = this.capacity / 1000;
    this.nowFn = nowFn;
    this.lastRefillMs = nowFn();
  }

  private readonly nowFn: () => number;

  tryConsume(cost = 1): boolean {
    const now = this.nowFn();
    const elapsed = Math.max(0, now - this.lastRefillMs);
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
      this.lastRefillMs = now;
    }
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }

  availableTokens(): number {
    return this.tokens;
  }
}

export function inspectProviderReadiness(settings: NeoScopeSettings): SsiCredentialStatus {
  const ssiCfg = (settings.data.ssi_api || {}) as Record<string, unknown>;
  const apiUrl = process.env.SSI_BASE_URL?.trim() || String(ssiCfg.api_url || 'https://api.ssi.com.vn');
  const streamingUrl =
    process.env.SSI_STREAM_URL?.trim() || String(ssiCfg.streaming_url || 'wss://stream.ssi.com.vn/ws/v3');
  const hasApiKey = Boolean(process.env.SSI_API_KEY?.trim());
  const hasApiSecret = Boolean(process.env.SSI_API_SECRET?.trim());
  const neoReady = Boolean(process.env.NEO_USERNAME?.trim() && process.env.NEO_PASSWORD?.trim());

  return {
    provider: settings.provider,
    mode: settings.mode,
    apiUrl,
    streamingUrl,
    rateLimitRps: Number(ssiCfg.rate_limit_rps || 5),
    hasApiKey,
    hasApiSecret,
    readyForLiveRest: hasApiKey && hasApiSecret,
    neoBackupReady: neoReady,
  };
}

let sharedSsiLimiter: TokenBucketLimiter | null = null;

function extractTokenAndExpiry(payload: Record<string, any>): { token: string | null; expiresAtMs: number | null } {
  const nested = payload?.data && typeof payload.data === 'object' ? (payload.data as Record<string, any>) : payload;
  const rawTok = nested?.accessToken ?? nested?.access_token ?? nested?.token ?? payload?.accessToken ?? null;
  const token = rawTok ? String(rawTok) : null;
  const expiresAt = Number(nested?.expiresAt ?? payload?.expiresAt ?? NaN);
  const expiresIn = Number(nested?.expiresIn ?? nested?.expires_in ?? payload?.expiresIn ?? NaN);
  let expiresAtMs: number | null = null;
  if (Number.isFinite(expiresAt) && expiresAt > 0) {
    expiresAtMs = expiresAt >= 1e10 ? expiresAt : expiresAt * 1000;
  } else if (Number.isFinite(expiresIn) && expiresIn > 0) {
    expiresAtMs = Date.now() + expiresIn * 1000;
  }
  return { token, expiresAtMs };
}

export async function authenticateSsiToken(
  settings: NeoScopeSettings,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<SsiAuthOutcome> {
  const apiKey = process.env.SSI_API_KEY?.trim() || '';
  const apiSecret = process.env.SSI_API_SECRET?.trim() || '';
  const otp = process.env.SSI_OTP?.trim() || '';
  const status = inspectProviderReadiness(settings);
  const ssiCfg = (settings.data.ssi_api || {}) as Record<string, unknown>;
  const restCfg = (ssiCfg.rest || {}) as Record<string, unknown>;
  const configuredBaseUrl = status.apiUrl.replace(/\/+$/, '');
  const configuredAuthPath = String(restCfg.auth_path || 'api/v3/auth/token').replace(/^\/+/, '');
  const isV2Configured =
    configuredBaseUrl.includes('fc-data.ssi.com.vn') ||
    configuredAuthPath.toLowerCase().includes('v2/market/accesstoken') ||
    process.env.SSI_API_VERSION?.trim().toLowerCase() === 'v2';

  const attempts: Array<{
    version: 'v3' | 'v2';
    baseUrl: string;
    authPath: string;
    body: Record<string, string>;
  }> = isV2Configured
    ? [
        {
          version: 'v2',
          baseUrl: configuredBaseUrl.includes('fc-data') ? configuredBaseUrl : 'https://fc-data.ssi.com.vn',
          authPath: configuredAuthPath.toLowerCase().includes('v2') ? configuredAuthPath : 'api/v2/Market/AccessToken',
          body: { consumerID: apiKey, consumerSecret: apiSecret },
        },
      ]
    : [
        {
          version: 'v3',
          baseUrl: configuredBaseUrl,
          authPath: configuredAuthPath,
          body: otp ? { apiKey, apiSecret, otp } : { apiKey, apiSecret },
        },
        // Automatic fallback to SSI FastConnect Data v2 if user issued v2 consumerID/Secret keys
        ...(process.env.SSI_BASE_URL?.trim()
          ? []
          : [
              {
                version: 'v2' as const,
                baseUrl: 'https://fc-data.ssi.com.vn',
                authPath: 'api/v2/Market/AccessToken',
                body: { consumerID: apiKey, consumerSecret: apiSecret },
              },
            ]),
      ];

  let lastStatusCode: number | null = null;
  let lastErrorMsg = 'Không xác thực được SSI FastConnect.';

  for (const attempt of attempts) {
    try {
      const res = await fetchImpl(`${attempt.baseUrl}/${attempt.authPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(attempt.body),
        signal,
      });
      lastStatusCode = res.status;
      if (!res.ok) {
        let errDetail = '';
        try {
          const errJson = (await res.json()) as Record<string, any>;
          errDetail = String(errJson?.message || errJson?.msg || '');
        } catch {
          // ignore non-JSON body
        }
        lastErrorMsg = `SSI FastConnect ${attempt.version} trả mã HTTP ${res.status}${errDetail ? ` (${errDetail})` : ''}. Kiểm tra lại SSI_API_KEY, SSI_API_SECRET hoặc quyền Market Data.`;
        // Only try next fallback when first attempt was 404 or 401/400 (wrong key version / route)
        if (attempts.length > 1 && attempt === attempts[0] && [400, 401, 403, 404].includes(res.status)) {
          continue;
        }
        return {
          ok: false,
          accessToken: null,
          expiresAtMs: null,
          statusCode: res.status,
          apiVersion: attempt.version,
          baseUrl: attempt.baseUrl,
          message: lastErrorMsg,
        };
      }

      const payload = (await res.json()) as Record<string, any>;
      const { token, expiresAtMs } = extractTokenAndExpiry(payload);
      if (token) {
        return {
          ok: true,
          accessToken: token,
          expiresAtMs,
          statusCode: res.status,
          apiVersion: attempt.version,
          baseUrl: attempt.baseUrl,
          message: `Xác thực OAuth2 SSI FastConnect ${attempt.version} thành công.`,
        };
      }
      lastErrorMsg = String(payload?.message || payload?.msg || 'Phản hồi SSI thiếu trường accessToken — kiểm tra hợp đồng API.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErrorMsg = `Lỗi kết nối tới SSI FastConnect (${msg}). Không để ứng dụng treo.`;
      if (attempts.length > 1 && attempt === attempts[0]) {
        continue;
      }
    }
  }

  return {
    ok: false,
    accessToken: null,
    expiresAtMs: null,
    statusCode: lastStatusCode,
    apiVersion: isV2Configured ? 'v2' : 'v3',
    baseUrl: configuredBaseUrl,
    message: lastErrorMsg,
  };
}

export async function testSsiFastConnectConnection(
  settings: NeoScopeSettings,
  fetchImpl: typeof fetch = fetch,
): Promise<SsiConnectionTestResult> {
  const t0 = Date.now();
  const vnNow = new Date(t0 + 7 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' (UTC+7)';
  const status = inspectProviderReadiness(settings);

  if (!status.readyForLiveRest) {
    const missing: string[] = [];
    if (!status.hasApiKey) missing.push('SSI_API_KEY');
    if (!status.hasApiSecret) missing.push('SSI_API_SECRET');
    return {
      ok: false,
      checkedAtVn: vnNow,
      statusCode: null,
      latencyMs: Date.now() - t0,
      stage: 'CREDENTIALS',
      message: `Chưa cấu hình biến môi trường SSI FastConnect v3 (${missing.join(', ')}). Hệ thống giữ nguyên chế độ an toàn và không treo.`,
    };
  }

  if (!sharedSsiLimiter) {
    sharedSsiLimiter = new TokenBucketLimiter(status.rateLimitRps);
  }
  if (!sharedSsiLimiter.tryConsume(1)) {
    return {
      ok: false,
      checkedAtVn: vnNow,
      statusCode: 429,
      latencyMs: Date.now() - t0,
      stage: 'RATE_LIMIT',
      message: `Vượt ngưỡng giới hạn tần suất nội bộ (${status.rateLimitRps} req/giây) của SSI FastConnect v3. Vui lòng thử lại sau giây lát.`,
    };
  }

  const ssiCfg = (settings.data.ssi_api || {}) as Record<string, unknown>;
  const timeoutMs = Number(ssiCfg.timeout_ms || 8000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const authOutcome = await authenticateSsiToken(settings, fetchImpl, controller.signal);
    const elapsed = Date.now() - t0;
    return {
      ok: authOutcome.ok,
      checkedAtVn: vnNow,
      statusCode: authOutcome.statusCode,
      latencyMs: elapsed,
      stage: 'AUTH_TOKEN',
      apiVersion: authOutcome.apiVersion,
      message: authOutcome.ok
        ? `Xác thực OAuth2 SSI FastConnect ${authOutcome.apiVersion} thành công (${elapsed} ms). Kênh REST Market Data sẵn sàng.`
        : authOutcome.message,
    };
  } finally {
    clearTimeout(timer);
  }
}
