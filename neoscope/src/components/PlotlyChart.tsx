import React, { useEffect, useRef } from 'react';
import Plotly from 'plotly.js-dist-min';
import { C_GRID, C_TEXT } from '../lib/format';

interface PlotlyChartProps {
  data: any[];
  layout?: Record<string, any>;
  height?: number;
  title?: string | null;
  alt?: string;
  crosshair?: boolean;
  onHoverX?: (xVal: string | null) => void;
  onClickPoint?: (point: {
    x: any;
    y: any;
    customdata?: any;
    curveNumber?: number;
    pointIndex?: number;
  }) => void;
}

export const PlotlyChart: React.FC<PlotlyChartProps> = ({
  data,
  layout = {},
  height = 360,
  title = null,
  alt,
  crosshair = false,
  onHoverX,
  onClickPoint,
}) => {
  const elRef = useRef<HTMLDivElement | null>(null);
  const isMountedRef = useRef(true);
  const renderPromiseRef = useRef<Promise<any> | null>(null);
  const lastRenderSigRef = useRef<{
    dataJson: string;
    layoutJson: string;
    height: number;
    title: string | null;
    crosshair: boolean;
  } | null>(null);
  const lastPlotTimeRef = useRef<number>(0);
  const onHoverRef = useRef(onHoverX);
  onHoverRef.current = onHoverX;
  const onClickRef = useRef(onClickPoint);
  onClickRef.current = onClickPoint;

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    let dataJson = '';
    let layoutJson = '';
    try {
      dataJson = JSON.stringify(data);
      layoutJson = JSON.stringify(layout);
    } catch {
      dataJson = String(Math.random());
      layoutJson = String(Math.random());
    }
    const prevSig = lastRenderSigRef.current;
    if (
      prevSig &&
      prevSig.dataJson === dataJson &&
      prevSig.layoutJson === layoutJson &&
      prevSig.height === height &&
      prevSig.title === title &&
      prevSig.crosshair === crosshair
    ) {
      return;
    }
    lastRenderSigRef.current = { dataJson, layoutJson, height, title, crosshair };
    let cancelled = false;

    const spikeOpts = crosshair
      ? {
          showspikes: true,
          spikemode: 'across' as const,
          spikesnap: 'cursor' as const,
          spikecolor: 'rgba(56, 189, 248, 0.55)',
          spikethickness: 1,
          spikedash: 'dot' as const,
        }
      : {};

    const hasTitle = Boolean(title);
    const hasCustomMargin = Boolean(layout.margin);
    const mergedLayout: Record<string, any> = {
      template: 'plotly_dark',
      height,
      margin: { l: 56, r: 28, t: hasTitle ? 76 : 34, b: 44 },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: 'rgba(7, 11, 20, 0.35)',
      font: {
        family: "'Plus Jakarta Sans', 'Segoe UI', sans-serif",
        size: 12,
        color: C_TEXT,
      },
      title: hasTitle
        ? {
            text: title,
            font: { size: 13.5, color: '#f8fafc', family: "'Plus Jakarta Sans', sans-serif" },
            x: 0.01,
            y: 0.97,
            yanchor: 'top',
            pad: { b: 6 },
          }
        : undefined,
      legend: {
        orientation: 'h',
        yanchor: 'bottom',
        y: hasTitle ? 1.02 : 1.01,
        x: 0,
        font: { size: 11, color: '#cbd5e1' },
        bgcolor: 'rgba(11, 17, 32, 0.78)',
        bordercolor: 'rgba(56, 189, 248, 0.18)',
        borderwidth: 1,
      },
      hoverlabel: {
        font: { size: 11.5, color: '#f8fafc', family: "'JetBrains Mono', monospace" },
        bgcolor: '#0b1120',
        bordercolor: 'rgba(56, 189, 248, 0.42)',
      },
      ...(crosshair ? { hovermode: 'x' as const } : {}),
      ...layout,
      ...(hasTitle && !hasCustomMargin && layout.legend?.y && layout.legend.y > 1.08
        ? { margin: { l: 56, r: 28, t: 84, b: 44 } }
        : {}),
      xaxis: {
        gridcolor: 'rgba(148, 163, 184, 0.10)',
        zerolinecolor: C_GRID,
        linecolor: 'rgba(148, 163, 184, 0.18)',
        automargin: true,
        tickfont: { family: "'JetBrains Mono', monospace", size: 10.5, color: '#8b99b0' },
        title: layout.xaxis?.title
          ? { text: layout.xaxis.title, font: { size: 11.5, color: '#94a3b8' }, standoff: 8 }
          : undefined,
        ...spikeOpts,
        ...(layout.xaxis || {}),
      },
      yaxis: {
        gridcolor: 'rgba(148, 163, 184, 0.10)',
        zerolinecolor: C_GRID,
        linecolor: 'rgba(148, 163, 184, 0.18)',
        automargin: true,
        tickfont: { family: "'JetBrains Mono', monospace", size: 10.5, color: '#8b99b0' },
        ...spikeOpts,
        ...(layout.yaxis || {}),
      },
    };

    if (layout.yaxis2) {
      mergedLayout.yaxis2 = {
        gridcolor: C_GRID,
        zerolinecolor: C_GRID,
        linecolor: 'rgba(148, 163, 184, 0.18)',
        automargin: true,
        tickfont: { family: "'JetBrains Mono', monospace", size: 10.5, color: '#8b99b0' },
        ...spikeOpts,
        ...layout.yaxis2,
      };
    }

    if (layout.yaxis3) {
      mergedLayout.yaxis3 = {
        gridcolor: C_GRID,
        zerolinecolor: C_GRID,
        linecolor: 'rgba(148, 163, 184, 0.18)',
        automargin: true,
        tickfont: { family: "'JetBrains Mono', monospace", size: 10.5, color: '#8b99b0' },
        ...layout.yaxis3,
      };
    }

    const plotlyEl = el as any;
    const handleHover = (ev: any) => {
      if (cancelled || !isMountedRef.current || !onHoverRef.current) return;
      const pt = ev?.points?.[0];
      if (pt && pt.x !== undefined && pt.x !== null) {
        onHoverRef.current(String(pt.x));
      }
    };
    const handleUnhover = () => {
      if (cancelled || !isMountedRef.current) return;
      onHoverRef.current?.(null);
    };
    const handleClick = (ev: any) => {
      if (cancelled || !isMountedRef.current || !onClickRef.current) return;
      const pt = ev?.points?.[0];
      if (!pt) return;
      onClickRef.current({
        x: pt.x,
        y: pt.y,
        customdata: pt.customdata,
        curveNumber: pt.curveNumber,
        pointIndex: pt.pointIndex,
      });
    };

    const runPlot = () => {
      if (cancelled || !isMountedRef.current || !el.isConnected) return;
      lastPlotTimeRef.current = performance.now();
      try {
        const plotPromise = Promise.resolve(
          Plotly.react(el, data, mergedLayout, {
            responsive: true,
            displayModeBar: 'hover',
            displaylogo: false,
            modeBarButtonsToRemove: ['lasso2d', 'select2d'],
          }),
        )
          .then(() => {
            if (!cancelled && isMountedRef.current && el.isConnected && typeof plotlyEl.on === 'function') {
              if (typeof plotlyEl.removeListener === 'function') {
                plotlyEl.removeListener('plotly_hover', handleHover);
                plotlyEl.removeListener('plotly_unhover', handleUnhover);
                plotlyEl.removeListener('plotly_click', handleClick);
              }
              plotlyEl.on('plotly_hover', handleHover);
              plotlyEl.on('plotly_unhover', handleUnhover);
              plotlyEl.on('plotly_click', handleClick);
            }
          })
          .catch(() => {
            // Ignore transient Plotly abort during rapid unmount
          });
        renderPromiseRef.current = plotPromise;
      } catch {
        // Ignore synchronous Plotly guard error during unmount
      }
    };

    let rafId: number | null = null;
    let throttleTimer: number | null = null;
    const elapsed = performance.now() - lastPlotTimeRef.current;
    const minIntervalMs = 2500;
    if (lastPlotTimeRef.current === 0 || elapsed >= minIntervalMs) {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        runPlot();
      });
    } else {
      throttleTimer = window.setTimeout(() => {
        throttleTimer = null;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          runPlot();
        });
      }, Math.max(80, minIntervalMs - elapsed));
    }

    let lastWidth = el.clientWidth;
    let resizeTimer: number | null = null;
    const safeResize = () => {
      if (
        cancelled ||
        !isMountedRef.current ||
        !el ||
        !el.isConnected ||
        el.offsetParent === null ||
        el.clientWidth <= 0 ||
        el.clientHeight <= 0
      ) {
        return;
      }
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        if (cancelled || !isMountedRef.current || !el.isConnected) return;
        try {
          Promise.resolve(Plotly.Plots.resize(el)).catch(() => {});
        } catch {
          // Ignore resize during teardown
        }
      }, 150);
    };

    const ro = new ResizeObserver(safeResize);
    ro.observe(el);
    window.addEventListener('resize', safeResize);

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (throttleTimer !== null) {
        window.clearTimeout(throttleTimer);
        throttleTimer = null;
      }
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      ro.disconnect();
      window.removeEventListener('resize', safeResize);
      if (typeof plotlyEl.removeListener === 'function') {
        plotlyEl.removeListener('plotly_hover', handleHover);
        plotlyEl.removeListener('plotly_unhover', handleUnhover);
        plotlyEl.removeListener('plotly_click', handleClick);
      }
    };
  }, [data, layout, height, title, crosshair]);

  useEffect(() => {
    isMountedRef.current = true;
    const el = elRef.current;
    return () => {
      isMountedRef.current = false;
      lastRenderSigRef.current = null;
      const pending = renderPromiseRef.current;
      const purgeSafely = () => {
        if (!el || isMountedRef.current) return;
        try {
          Plotly.purge(el);
        } catch {
          // Ignore purge if DOM node was already cleaned up
        }
      };
      if (pending) {
        Promise.resolve(pending).finally(purgeSafely);
      } else {
        purgeSafely();
      }
    };
  }, []);

  return (
    <div
      ref={elRef}
      aria-label={alt || title || 'Plotly chart'}
      style={{ width: '100%', maxWidth: '100%', minHeight: `${height}px`, overflow: 'hidden' }}
    />
  );
};
