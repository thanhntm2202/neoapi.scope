import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Download,
  Minus,
  Newspaper,
  Radio,
  Search,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type { NewsItem } from '../../server/news/types';
import { extractTopViewTickers, filterNewsInView } from './newsFilter';
import { buildDailySentimentTrend7d, summarizeHeadlineSentiment } from './newsSentiment';
import { SentimentTrendMiniChart } from './SentimentTrendMiniChart';
import { useNews, type NewsCategoryFilter, type NewsSentimentFilter } from './useNews';
import './news.css';

const TABS: Array<{ id: NewsCategoryFilter; label: string; hint: string }> = [
  { id: 'all', label: 'Tất cả', hint: 'Hiển thị toàn bộ chuyên mục' },
  { id: 'macro', label: 'Vĩ mô', hint: 'Macro — lãi suất, tỷ giá, NHNN, chính sách' },
  { id: 'corp', label: 'Doanh nghiệp', hint: 'Corporate — kết quả kinh doanh, cổ tức, hợp đồng' },
  { id: 'market', label: 'Thị trường', hint: 'Market Data — VN-Index, khối ngoại, thanh khoản' },
];

const CATEGORY_LABEL: Record<string, string> = {
  macro: 'VĨ MÔ',
  corp: 'DOANH NGHIỆP',
  market: 'THỊ TRƯỜNG',
};

const SENTIMENT_LABEL: Record<string, string> = {
  pos: 'TÍCH CỰC',
  neg: 'TIÊU CỰC',
  neu: 'TRUNG TÍNH',
};

function safeExternalHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function relativeTime(ts: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return 'vừa xong';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ngày trước`;
  return absoluteTime(ts);
}

function absoluteTime(ts: number): string {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
  }).format(new Date(ts));
}

function timeHms(ts: number): string {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

function exportJson(items: NewsItem[]): void {
  const payload = {
    exportedAt: new Date().toISOString(),
    count: items.length,
    items: items.map((item) => ({
      title: item.title,
      link: item.link,
      source: item.sourceName,
      domain: item.domain,
      category: item.category,
      sentiment: item.sentiment,
      sentimentScore: item.sentimentScore,
      tickers: item.tickers,
      publishedAt: new Date(item.publishedAt).toISOString(),
      summary: item.summary,
    })),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `neoscope-news-${Date.now()}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export interface NewsPanelProps {
  endpoint?: string;
  title?: string;
  knownSymbols?: string[];
  onSelectTicker?: (symbol: string) => void;
}

export const NewsPanel: React.FC<NewsPanelProps> = ({
  endpoint,
  title = 'Tin tức & Sự kiện thị trường',
  knownSymbols = [],
  onSelectTicker,
}) => {
  const {
    data,
    filters,
    patch,
    toggleCategory,
    loading,
    syncing,
    liveConnected,
    lastLiveAt,
    lastNewCount,
    error,
    counts: hookCounts,
    reload,
  } = useNews({ endpoint, realtime: true });
  const [openId, setOpenId] = useState<string>('');

  const knownSet = useMemo(() => new Set(knownSymbols.map((s) => s.toUpperCase())), [knownSymbols]);
  const okSources = data.health.filter((h) => h.ok).length;
  const failed = data.health.filter((h) => !h.ok);
  const latestTimestamp = lastLiveAt || data.fetchedAt;

  // Dynamic instant filtering within the current view by keywords or tickers
  const visibleItems = useMemo(
    () => filterNewsInView(data.items, filters.q),
    [data.items, filters.q],
  );

  const topViewTickers = useMemo(
    () => extractTopViewTickers(data.items, 8),
    [data.items],
  );

  const tabCounts = useMemo(() => {
    if (data.counts) return data.counts;
    return hookCounts;
  }, [data.counts, hookCounts]);

  const headlineSentiment = useMemo(
    () => summarizeHeadlineSentiment(visibleItems, 25),
    [visibleItems],
  );

  const sentimentTrend7d = useMemo(
    () => buildDailySentimentTrend7d(visibleItems),
    [visibleItems],
  );

  const sentimentIcon =
    headlineSentiment.dominantSentiment === 'pos' ? (
      <TrendingUp size={14} />
    ) : headlineSentiment.dominantSentiment === 'neg' ? (
      <TrendingDown size={14} />
    ) : (
      <Minus size={14} />
    );

  const netIntensityText =
    headlineSentiment.netIntensity > 0
      ? `+${headlineSentiment.netIntensity}`
      : String(headlineSentiment.netIntensity);

  return (
    <section className="ns-news neon-page-stack" aria-label={title}>
      <header className="ns-head">
        <div className="ns-head-left">
          <div className="ns-title-row">
            <span className="ns-title-icon" aria-hidden="true">
              <Newspaper size={16} />
            </span>
            <h3 className="ns-title">{title}</h3>
            <span className={`ns-live-badge ${liveConnected ? 'live' : 'reconnecting'}`}>
              <Radio size={12} />
              <span>
                {liveConnected
                  ? syncing
                    ? 'Đang đồng bộ tin mới…'
                    : 'Trực tiếp · Tự động mỗi 30s'
                  : 'Đang kết nối luồng tin…'}
              </span>
            </span>
            {lastNewCount > 0 && (
              <span className="ns-arrival-tag mono">+{lastNewCount} tin mới</span>
            )}
          </div>
          <span className="ns-sub">
            RSS thật từ máy chủ · {okSources}/{data.health.length || data.sources.length} nguồn OK
            {latestTimestamp ? ` · Cập nhật lúc ${timeHms(latestTimestamp)} (UTC+7)` : ''}
          </span>
        </div>
        <div className="ns-head-actions">
          <button
            type="button"
            className="ns-btn"
            onClick={() => exportJson(visibleItems)}
            disabled={!visibleItems.length}
          >
            <Download size={14} /> Xuất JSON
          </button>
        </div>
      </header>

      <div className="ns-status-row">
        {data.health.length > 0 && (
          <div className="ns-health" aria-live="polite">
            {data.health.map((h) => (
              <span
                key={h.sourceId}
                className={`ns-fh ${h.ok ? 'ok' : 'fail'}`}
                title={h.error ?? `${h.httpStatus ?? 'OK'} · ${h.latencyMs}ms`}
              >
                <span className="ns-fh-name">{h.sourceName.split(' · ')[0]}</span>
                <b>{h.ok ? `${h.itemCount} tin` : 'lỗi'}</b>
              </span>
            ))}
          </div>
        )}

        {headlineSentiment.sampleCount > 0 && (
          <div
            className={`ns-sentiment-summary tone-${headlineSentiment.tone}`}
            role="status"
            aria-label="Tóm tắt sắc thái tiêu đề mới nhất"
            title="Tổng hợp sắc thái từ khóa tài chính trên tối đa 25 tiêu đề mới nhất trong khung xem"
          >
            <span className="ns-sentiment-pill">
              {sentimentIcon}
              <span>
                Tâm lý {headlineSentiment.sampleCount} tin mới: {headlineSentiment.label}
              </span>
            </span>
            <span className="ns-sentiment-metrics">
              <span className="ns-intensity-val mono">Cường độ {netIntensityText}</span>
              <span aria-hidden="true">·</span>
              <span className="mono">{headlineSentiment.posCount} tích cực</span>
              <span aria-hidden="true">·</span>
              <span className="mono">{headlineSentiment.neuCount} trung tính</span>
              <span aria-hidden="true">·</span>
              <span className="mono">{headlineSentiment.negCount} tiêu cực</span>
            </span>
            <span className="ns-sentiment-bar" aria-hidden="true">
              <span className="seg-pos" style={{ width: `${headlineSentiment.posSharePct}%` }} />
              <span className="seg-neu" style={{ width: `${headlineSentiment.neuSharePct}%` }} />
              <span className="seg-neg" style={{ width: `${headlineSentiment.negSharePct}%` }} />
            </span>
          </div>
        )}
      </div>

      <SentimentTrendMiniChart trend={sentimentTrend7d} filterQuery={filters.q} />

      {error && (
        <div className="ns-banner bad">
          <AlertTriangle size={15} />
          <div>
            <b>Mất kết nối tạm thời tới API tin tức.</b> {error} — hệ thống sẽ tự đồng bộ lại qua luồng SSE.
          </div>
          <button type="button" className="ns-btn" onClick={() => void reload('get', false)}>
            Kết nối lại
          </button>
        </div>
      )}

      {!error && failed.length > 0 && (
        <div className="ns-banner warn">
          <AlertTriangle size={15} />
          <div>
            <b>{failed.length} nguồn lỗi:</b>{' '}
            {failed.map((f) => `${f.sourceName} (${f.error ?? '—'})`).join(' · ')} — các nguồn còn lại vẫn tự cập nhật bình thường.
          </div>
        </div>
      )}

      <div className="ns-toolbar">
        <div className="ns-tabs" role="group" aria-label="Bật tắt nhóm tin (Macro, Corporate, Market Data)">
          {TABS.map((tab) => {
            const isSelected =
              tab.id === 'all'
                ? filters.categories.length === 0
                : filters.categories.includes(tab.id);
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={isSelected}
                title={tab.hint}
                className={`ns-chip ${isSelected ? 'on' : ''}`}
                onClick={() => toggleCategory(tab.id)}
              >
                {tab.id !== 'all' && isSelected && <Check size={12} className="ns-chip-check" />}
                <span>{tab.label}</span>
                <span className="ns-count">{tabCounts[tab.id] ?? 0}</span>
              </button>
            );
          })}
        </div>

        <div className="ns-search">
          <Search size={14} />
          <input
            type="text"
            inputMode="search"
            value={filters.q}
            placeholder="Tìm từ khóa hoặc mã CK (FPT, HPG...)"
            onChange={(event) => patch({ q: event.target.value })}
            aria-label="Lọc tin theo từ khóa hoặc mã chứng khoán"
          />
          {filters.q && (
            <button
              type="button"
              className="ns-clear"
              onClick={() => patch({ q: '' })}
              aria-label="Xoá từ khóa lọc"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <select
          className="ns-select"
          value={filters.source}
          onChange={(event) => patch({ source: event.target.value })}
          aria-label="Lọc theo nguồn"
        >
          <option value="all">Mọi nguồn</option>
          {data.sources.map((source) => (
            <option key={source.id} value={source.id}>
              {source.name}
            </option>
          ))}
        </select>

        <select
          className="ns-select"
          value={filters.sentiment}
          onChange={(event) => patch({ sentiment: event.target.value as NewsSentimentFilter })}
          aria-label="Lọc sắc thái"
        >
          <option value="all">Mọi sắc thái</option>
          <option value="pos">Tích cực</option>
          <option value="neg">Tiêu cực</option>
          <option value="neu">Trung tính</option>
        </select>

        <select
          className="ns-select"
          value={filters.sort}
          onChange={(event) => patch({ sort: event.target.value as 'new' | 'old' })}
          aria-label="Sắp xếp"
        >
          <option value="new">Mới nhất</option>
          <option value="old">Cũ nhất</option>
        </select>
      </div>

      {topViewTickers.length > 0 && (
        <div className="ns-ticker-bar" aria-label="Lọc nhanh theo mã chứng khoán nổi bật">
          <span className="ns-ticker-bar-label">Mã nổi bật:</span>
          {topViewTickers.map(({ ticker, count }) => {
            const active = filters.q.trim().toUpperCase() === ticker;
            return (
              <button
                key={ticker}
                type="button"
                className={`ns-ticker-btn ${active ? 'active' : ''} ${knownSet.has(ticker) ? 'in-watchlist' : ''}`}
                aria-pressed={active}
                onClick={() => patch({ q: active ? '' : ticker })}
                title={active ? `Bỏ lọc mã ${ticker}` : `Lọc tin liên quan đến ${ticker}`}
              >
                <span className="mono">{ticker}</span>
                <span className="ns-ticker-cnt mono">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {loading && !data.items.length && (
        <div className="ns-list">
          {[0, 1, 2].map((index) => (
            <div key={index} className="ns-card ns-skeleton">
              <span style={{ width: '30%' }} />
              <span style={{ width: '86%' }} />
              <span style={{ width: '58%' }} />
            </div>
          ))}
        </div>
      )}

      {!loading && !visibleItems.length && !error && (
        <div className="ns-empty">
          <Activity size={26} />
          <p>
            Không có tin nào khớp bộ lọc hiện tại{filters.q ? ` ("${filters.q}")` : ''}.
          </p>
          {filters.q && (
            <button type="button" className="ns-btn" onClick={() => patch({ q: '' })}>
              Xoá từ khóa lọc
            </button>
          )}
        </div>
      )}

      <div className="ns-list">
        {visibleItems.map((item) => {
          const open = openId === item.id;
          const safeLink = safeExternalHref(item.link);
          const matchedTickers = item.tickers.filter((t) => knownSet.has(t.toUpperCase()));
          const intensitySuffix =
            item.sentimentScore > 0
              ? ` (+${item.sentimentScore})`
              : item.sentimentScore < 0
                ? ` (${item.sentimentScore})`
                : '';
          return (
            <article key={item.id} className={`ns-card ${open ? 'open' : ''}`}>
              <button
                type="button"
                className="ns-card-head"
                aria-expanded={open}
                onClick={() => setOpenId(open ? '' : item.id)}
              >
                <span className="ns-card-main">
                  <span className="ns-badges">
                    <span className="ns-src">{item.domain}</span>
                    <span className={`ns-cat ${item.category}`}>{CATEGORY_LABEL[item.category]}</span>
                    <span
                      className={`ns-sent ${item.sentiment}`}
                      title={`Sắc thái suy ra từ từ khoá tài chính (cường độ ${item.sentimentScore >= 0 ? `+${item.sentimentScore}` : item.sentimentScore})`}
                    >
                      {SENTIMENT_LABEL[item.sentiment]}
                      {intensitySuffix}
                    </span>
                    {item.tickers.map((ticker) => (
                      <span
                        key={ticker}
                        className={`ns-ticker ${knownSet.has(ticker.toUpperCase()) ? 'in-watchlist' : ''}`}
                        title={
                          knownSet.has(ticker.toUpperCase())
                            ? `${ticker} có trong danh sách theo dõi NeoScope`
                            : ticker
                        }
                      >
                        {ticker}
                      </span>
                    ))}
                  </span>
                  <span className="ns-card-title">{item.title}</span>
                  <span className="ns-meta">
                    <span>{relativeTime(item.publishedAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{absoluteTime(item.publishedAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.sourceName}</span>
                  </span>
                </span>
                <span className="ns-chev" aria-hidden="true">
                  <ChevronDown size={16} />
                </span>
              </button>

              {open && (
                <div className="ns-card-body">
                  <p className="ns-summary">{item.summary || 'RSS không kèm tóm tắt.'}</p>
                  <div className="ns-prov">
                    <div>
                      <span>Nguồn</span>
                      <b>{item.sourceName}</b>
                    </div>
                    <div>
                      <span>Điểm phân loại (VM / DN / TT)</span>
                      <b className="mono">
                        {item.scores.macro} / {item.scores.corp} / {item.scores.market}
                      </b>
                    </div>
                    <div>
                      <span>Kéo về lúc</span>
                      <b className="mono">{absoluteTime(item.fetchedAt)}</b>
                    </div>
                  </div>
                  <div className="ns-card-actions">
                    {safeLink && (
                      <a
                        className="ns-link"
                        href={safeLink}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Mở bài gốc
                        <ArrowUpRight size={13} />
                      </a>
                    )}
                    {onSelectTicker &&
                      matchedTickers.map((sym) => (
                        <button
                          key={sym}
                          type="button"
                          className="ns-btn"
                          onClick={() => onSelectTicker(sym)}
                        >
                          Xem vi cấu trúc {sym} →
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <footer className="ns-foot">
        <span>
          Hiển thị {visibleItems.length} / {data.matched} tin khớp lọc · tổng cache {data.total}
        </span>
        <span>
          Phân loại &amp; sắc thái bằng từ khoá — tự động, có thể sai. Không phải khuyến nghị đầu tư.
        </span>
      </footer>
    </section>
  );
};
