import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import {
  buildQualityFlagMatrix,
  type QualityHeatmapCell,
  type QualityRowInput,
} from '../lib/qualityHeatmapMath';

interface QualityFlagHeatmapProps {
  quality: QualityRowInput[];
  sessions: string[];
  flagDescriptions: Record<string, string>;
}

const SEVERITY_BADGE: Record<string, { label: string; cls: string }> = {
  critical: { label: 'Nghiêm trọng', cls: 'qhm-sev-critical' },
  warn: { label: 'Cảnh báo', cls: 'qhm-sev-warn' },
  info: { label: 'Định kỳ', cls: 'qhm-sev-info' },
};

function cellStyle(cell: QualityHeatmapCell): React.CSSProperties {
  if (cell.tone === 'empty') {
    return {};
  }
  const alpha = (0.16 + cell.intensity * 0.44).toFixed(2);
  const borderAlpha = (0.35 + cell.intensity * 0.45).toFixed(2);
  if (cell.tone === 'red') {
    return {
      background: `rgba(248, 113, 113, ${alpha})`,
      borderColor: `rgba(248, 113, 113, ${borderAlpha})`,
      color: '#fee2e2',
    };
  }
  if (cell.tone === 'amber') {
    return {
      background: `rgba(251, 191, 36, ${alpha})`,
      borderColor: `rgba(251, 191, 36, ${borderAlpha})`,
      color: '#fef3c7',
    };
  }
  return {
    background: `rgba(56, 189, 248, ${alpha})`,
    borderColor: `rgba(56, 189, 248, ${borderAlpha})`,
    color: '#e0f2fe',
  };
}

export const QualityFlagHeatmap: React.FC<QualityFlagHeatmapProps> = ({
  quality,
  sessions,
  flagDescriptions,
}) => {
  const matrix = useMemo(
    () => buildQualityFlagMatrix(quality, sessions, flagDescriptions),
    [quality, sessions, flagDescriptions],
  );

  const defaultInspected = useMemo(() => {
    for (const row of matrix.rows) {
      const hot = row.cells.find((c) => c.tone === 'red' || c.tone === 'amber');
      if (hot) return hot;
    }
    for (const row of matrix.rows) {
      const anyNonZero = row.cells.find((c) => c.count > 0);
      if (anyNonZero) return anyNonZero;
    }
    return matrix.rows[0]?.cells[0] ?? null;
  }, [matrix]);

  const [hoveredCell, setHoveredCell] = useState<QualityHeatmapCell | null>(null);
  const [pinnedCell, setPinnedCell] = useState<QualityHeatmapCell | null>(null);
  const activeCell = hoveredCell ?? pinnedCell ?? defaultInspected;

  if (!matrix.rows.length || !matrix.sessions.length) {
    return null;
  }

  return (
    <section className="card-panel qhm-panel" id="quality-flag-heatmap-card" aria-label="Bản đồ nhiệt cờ chất lượng dữ liệu">
      <div className="qhm-header-row">
        <div>
          <div className="narrative-head" style={{ marginBottom: 4 }}>
            <span className="narrative-badge">
              <ShieldAlert size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
              Giám sát chất lượng chủ động
            </span>
            <h4 className="narrative-title">
              Bản đồ nhiệt Quality Flags theo phiên giao dịch
            </h4>
          </div>
          <p className="small-caption" style={{ margin: 0 }}>
            Đã phát hiện &amp; cô lập{' '}
            <strong className="mono" style={{ color: '#fbbf24' }}>
              {matrix.totalFlaggedRecords.toLocaleString('en-US')}
            </strong>{' '}
            bản ghi mang cờ chất lượng trên{' '}
            <strong className="mono" style={{ color: '#38bdf8' }}>
              {matrix.sessionsWithIssues}/{matrix.sessions.length}
            </strong>{' '}
            phiên. Di chuột hoặc chọn ô bất kỳ để xem nguyên nhân và cơ chế xử lý an toàn.
          </p>
        </div>

        <div className="qhm-legend" aria-label="Chú giải mức độ màu bản đồ nhiệt">
          <span className="qhm-legend-item">
            <span className="qhm-swatch empty" /> 0 · Sạch
          </span>
          <span className="qhm-legend-item">
            <span className="qhm-swatch cyan" /> Thấp / Định kỳ
          </span>
          <span className="qhm-legend-item">
            <span className="qhm-swatch amber" /> Cảnh báo (Amber)
          </span>
          <span className="qhm-legend-item">
            <span className="qhm-swatch red" /> Cao / Lỗi nặng (Red)
          </span>
        </div>
      </div>

      <div className="qhm-grid-scroll">
        <table className="qhm-grid-table" id="quality-flag-heatmap-grid" role="grid">
          <thead>
            <tr>
              <th className="qhm-flag-col">Cờ chất lượng (Flag)</th>
              {matrix.sessions.map((sd) => {
                const short = sd.slice(8, 10) + '/' + sd.slice(5, 7);
                return (
                  <th key={sd} className="qhm-sess-col" title={sd}>
                    {short}
                  </th>
                );
              })}
              <th className="qhm-total-col">Tổng</th>
            </tr>
          </thead>
          <tbody>
            {matrix.rows.map((row) => {
              const sev = SEVERITY_BADGE[row.severity] || SEVERITY_BADGE.info;
              return (
                <tr key={row.flag}>
                  <th scope="row" className="qhm-flag-cell">
                    <div className="qhm-flag-name-row">
                      <span className="mono qhm-flag-code">{row.flag}</span>
                      <span className={`qhm-sev-pill ${sev.cls}`}>{sev.label}</span>
                    </div>
                  </th>
                  {row.cells.map((cell) => {
                    const isSelected =
                      activeCell?.flag === cell.flag && activeCell?.sessionDate === cell.sessionDate;
                    return (
                      <td key={cell.sessionDate} className="qhm-td">
                        <button
                          type="button"
                          className={`qhm-cell-btn tone-${cell.tone} ${isSelected ? 'is-active' : ''}`}
                          style={cellStyle(cell)}
                          data-flag={cell.flag}
                          data-session={cell.sessionDate}
                          data-tone={cell.tone}
                          aria-label={cell.tooltipHeadline}
                          onMouseEnter={() => setHoveredCell(cell)}
                          onMouseLeave={() => setHoveredCell(null)}
                          onFocus={() => setHoveredCell(cell)}
                          onBlur={() => setHoveredCell(null)}
                          onClick={() => setPinnedCell(cell)}
                        >
                          {cell.count > 0 ? cell.count.toLocaleString('en-US') : '0'}
                        </button>
                      </td>
                    );
                  })}
                  <td className="qhm-total-cell mono">{row.total.toLocaleString('en-US')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {activeCell && (
        <div
          id="quality-heatmap-tooltip"
          className={`qhm-inspector tone-${activeCell.tone}`}
          role="status"
          aria-live="polite"
        >
          <div className="qhm-inspector-top">
            <div className="qhm-inspector-title-row">
              {activeCell.tone === 'red' || activeCell.tone === 'amber' ? (
                <AlertTriangle size={16} color={activeCell.tone === 'red' ? '#f87171' : '#fbbf24'} />
              ) : activeCell.count === 0 ? (
                <CheckCircle2 size={16} color="#34d399" />
              ) : (
                <Info size={16} color="#38bdf8" />
              )}
              <span className="mono qhm-inspector-flag">{activeCell.flag}</span>
              <span className="qhm-inspector-session">Phiên {activeCell.sessionDate}</span>
            </div>
            <span className="mono qhm-inspector-count">
              {activeCell.count.toLocaleString('en-US')} bản ghi
            </span>
          </div>

          <div className="qhm-inspector-headline">{activeCell.tooltipHeadline}</div>
          <div className="qhm-inspector-action">
            <strong>Cơ chế xử lý:</strong> {activeCell.tooltipAction}
          </div>

          {activeCell.bySymbol.length > 0 && (
            <div className="qhm-inspector-symbols">
              <span className="qhm-sym-label">Phân bổ theo mã:</span>
              {activeCell.bySymbol.map((item) => (
                <span key={item.symbol} className="qhm-sym-chip mono">
                  {item.symbol}: {item.count.toLocaleString('en-US')}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
