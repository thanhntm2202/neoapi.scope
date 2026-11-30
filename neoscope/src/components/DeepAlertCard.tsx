import React from 'react';
import { CandlestickChart, ChevronDown, ChevronRight, FileSearch, ShieldAlert, Zap } from 'lucide-react';
import type { DeepAlertCardData } from '../lib/alertCards';

interface DeepAlertCardProps {
  card: DeepAlertCardData;
  expanded: boolean;
  onToggle: () => void;
  onSimulate?: (symbol: string, tsMs: number, sessionDate: string) => void;
  onInspectEvidence?: () => void;
}

const SOURCE_BADGE: Record<DeepAlertCardData['sourceKind'], string> = {
  STATISTICAL: 'Bất thường thống kê',
  CUSTOM: 'Ngưỡng tùy chỉnh',
  LIVE: 'Trực tiếp SSE',
};

export const DeepAlertCard: React.FC<DeepAlertCardProps> = ({
  card,
  expanded,
  onToggle,
  onSimulate,
  onInspectEvidence,
}) => {
  return (
    <article
      className={`alert-deep-card prio-${card.priority.toLowerCase()} ${expanded ? 'is-expanded' : ''}`}
      data-alert-card-id={card.id}
    >
      <button
        type="button"
        className="alert-deep-card-head"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <div className="alert-deep-head-left">
          <span className={`tag ${card.priority.toLowerCase()}`}>{card.priority}</span>
          <span className="alert-deep-sym mono">{card.symbol}</span>
          <span className="alert-deep-title">{card.eventText}</span>
        </div>
        <div className="alert-deep-head-right">
          <span className="alert-deep-source">{SOURCE_BADGE[card.sourceKind]}</span>
          <span className="mono alert-deep-time">
            {card.sessionDate} · {card.timeLabel}
          </span>
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </div>
      </button>

      {expanded && (
        <div className="alert-deep-card-body">
          <div className="alert-deep-sections">
            <div className="alert-deep-section event">
              <div className="alert-deep-sec-label">
                <Zap size={13} />
                <span>Sự kiện</span>
              </div>
              <div className="alert-deep-sec-text">{card.eventText}</div>
            </div>

            <div className="alert-deep-section evidence">
              <div className="alert-deep-sec-label">
                <ShieldAlert size={13} />
                <span>Bằng chứng</span>
              </div>
              <div className="alert-deep-sec-text">{card.evidenceText}</div>
            </div>

            <div className="alert-deep-section action">
              <div className="alert-deep-sec-label">
                <CandlestickChart size={13} />
                <span>Hành động</span>
              </div>
              <div className="alert-deep-action-row">
                {onSimulate && (
                  <button
                    type="button"
                    className="btn btn-primary alert-deep-sim-btn"
                    onClick={() => onSimulate(card.symbol, card.tsMs, card.sessionDate)}
                  >
                    <CandlestickChart size={14} />
                    {card.actionLabel}
                  </button>
                )}
                {onInspectEvidence && (
                  <button
                    type="button"
                    className="btn"
                    onClick={onInspectEvidence}
                  >
                    <FileSearch size={14} />
                    Soi biểu đồ truy nguyên
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </article>
  );
};
