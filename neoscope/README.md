# NeoScope

NeoScope is a market microstructure research and decision-support workbench for Vietnamese equities (HOSE). It turns timestamped order-book and trade data into liquidity diagnostics, simulated execution-cost estimates (both idealized and real sequential historical TWAP replay), anomaly alerts (adaptive MAD + manual custom threshold rules), live RAW stream replay, foreign flow/room exhaustion diagnostics, and leakage-resistant walk-forward validation results.

**Live provider:** SSI FastConnect API v3 by default. VPBankS NEO API is retained as an explicit backup source (`GET /stock/stockDetail` probe + WS adapter). **No real order entry is implemented.** Synthetic mode remains available without broker credentials and is always labeled as synthetic.

## Research questions

1. How do quoted spread, displayed depth, imbalance, and intraday volatility vary across liquid (VN30) and thinner midcap Vietnamese equities?
2. How well do observable book conditions explain simulated market-impact and execution cost across order sizes, and how large is the **replenishment gap ($\Delta$ bps)** between idealized 100%-replenishment slicing and sequential execution on real historical snapshots ($t_0 + i\cdot\Delta t$)?
3. How rapidly does foreign ownership room decay relative to 10-session moving averages (`MA10`), and do adaptive MAD alerts plus user-defined threshold rules isolate genuine liquidity stress under walk-forward validation?

The product is designed as a reproducible research lab, not a trading recommendation system. Simulation, calibration, and predictive claims must be read with their data coverage and validation limits.

## Learning and research outcomes (Bloom's Taxonomy)

| Level | User action | Product evidence |
|---|---|---|
| Remember | Identify provider topics, canonical fields, units, and limitations | Interactive Glossary (`?`), NEO/SSI provider mappings, and Canonical Data Dictionary |
| Understand | Explain why spread, depth, imbalance, and intraday U-shape matter | Research dashboard, 3-Step Workflow Guide, and 15-minute Intraday U-Shape Effective vs Quoted Spread profile |
| Apply | Capture/replay a session, probe dual APIs, reconcile WS vs REST, and normalize streams | Provider recorder (`SSI` primary + `NEO` backup), **Live RAW Stream Replay SSE (`5× / 20× / 50×`)** across RAW Packet → 12 Traps → 3-Level DOM → MAD Toasts, **Real-Time RSS News SSE (`/api/news/stream`)**, SSI REST Context (`Securities` + `DailyOHLCHistory`), SHA-256 manifest, and curated pipeline |
| Analyze | Compare liquidity regimes, cross-session behavior, foreign room risk, custom thresholds, and news sentiment | LHS (5 dimensions + What-If Spearman $\rho$), Liquidity Beta Commonality, **Cross-Session Comparison** (Execution tab), **Foreign Flow & Room Tracker vs 10-Session MA10** (`5%/10%/20%` bands + full SSI flow & `−Δf_remain × Mid` `DERIVED_ROOM` parity), **Custom Alerts (`Cảnh báo tùy chỉnh`)**, **7-Day News Sentiment Trend & Keyword/Ticker Filter**, Portfolio Stress Check, Failure Case Explorer, and paper simulator |
| Evaluate | Judge stability, cross-source coverage, batch TWAP replenishment gaps, post-alert impact, and fault resilience | Walk-forward folds, session-cluster bootstrap, **Cross-Source Reconciliation (WS Curated vs REST DailyOHLC: `Δ Price bps`, `% Volume Coverage`)**, **Multi-Timepoint Batch TWAP Benchmark (30–50 points in `LO_AM`/`LO_PM`, median/p90 `replenishmentGapBps`, unfilled %)**, **Room Exhaustion Alert**, **Sequential TWAP Replay Simulator (`t₀ + i·Δt`) vs Idealized Slicing**, Post-Alert Event Study (`SYNTHETIC` & `LIVE`), Multi-Confidence Calibration Curve (`50/80/90/95%`), Chaos Fault Injection Lab, Provider Contract Reconciliation Matrix, System Self-Check, and `neoscope_audit_evidence.json` export |
| Create | Synthesize optimal Almgren-Chriss execution frontiers, custom alert protocols, and execution playbooks | Optimal Execution Frontier (`1/2/4/8/12` slices U-curve + fee/$\rho$/replenishment/$\lambda$ sliders + Sequential TWAP Playbook `.md`/`.csv`), Alert Rule & Threshold Lab (`neoscope.alert_protocol.v1` JSON export), and persistent Custom Alerts rule builder (`localStorage` + `POST /api/alerts/custom-eval`) |

Scores and alerts support investigation; they do not substitute for a researcher's interpretation or independent validation.

## Start

### 1. Interactive Web Research Terminal (Node.js / Express + React / Vite)

The web workbench runs on port `3000` with a TradingView/FireAnt-inspired neon-tech dark glass UI (custom Bull/Bear candlestick logo, high-density emerald/coral liquidity heatmaps), interactive Recharts & Plotly diagnostics, Live RAW Stream Replay via SSE, Real-Time RSS News SSE + 7-Day Sentiment Trend, Foreign Flow MA10 & Room Exhaustion Alert, Sequential & Batch TWAP Replay, Cross-Session Comparison, Cross-Source Reconciliation, Custom Alerts, Chaos Lab, and live SSI/NEO health probes:

```bash
npm install
npm run dev      # Express API + Vite SPA on http://localhost:3000
npm test         # 154 TypeScript unit test cases (154/154 PASS via node:test / tsx --test)
npm run build    # Production Vite bundle
npm run lint     # TypeScript strict check (tsc --noEmit)
```

### 2. Python Data & Analytics Pipeline (CLI + Streamlit)

Python 3.11 or later is required for running RAW capture, Parquet regeneration, walk-forward validation, or the original Python `pytest` suite (`tests/`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
neoscope --mode SYNTHETIC all --force
pytest
neoscope --mode SYNTHETIC app
```

The explicit mode flag takes precedence over a machine-level `NEOSCOPE_MODE`, so the offline demo still works when the shell is configured for `LIVE`. The synthetic banner and manifest identify simulated data; never cite these outputs as market evidence.

## Live provider selection

SSI FastConnect v3 is the primary live provider. Create an SSI Market Data key and add `SSI_API_KEY` and `SSI_API_SECRET` to `.env`. Set `NEOSCOPE_MODE=LIVE`; `NEOSCOPE_PROVIDER=SSI` is the default.

The instructor confirmed that SSI may fully replace NEO when NEO API is unavailable. NeoScope therefore uses SSI as its default live source and retains NEO as an optional alternative (including a REST `GET /stock/stockDetail` diagnostic probe). Add `NEO_USERNAME` and `NEO_PASSWORD` to `.env` to select NEO; `NEO_DEVICE_ID` is optional. If a provider is unavailable, stop its recorder, select the other provider, and restart. Selection is explicit; the application never silently switches providers within a session.

### Course requirement and approved source exception

The supplied course brief names NEO API as the default core source and explicitly allows SSI FastConnect to replace it completely if NEO API is unavailable; the instructor confirmed this interpretation. Attach the instructor's confirmation to the submission for rubric review. See the [course brief](docs/de-bai/De-thi-cuoi-ky-NEO-API.docx) and [as-built product dossier](docs/as-built-product-dossier.md).

Start the selected source during a market session:

```powershell
neoscope --mode LIVE record
neoscope process
neoscope analyze
neoscope validate
neoscope --mode LIVE app
```

SSI depth is collected through its quote stream. SSI FastConnect v3 **REST** is also integrated (market-data only, OAuth2 token + token-bucket rate limit): `DailyOHLCHistory` for long-run OHLC context and `Securities` for watchlist validation — see `src/neoscope/ssi_api/rest.py` and [docs/ssi_fastconnect.md](docs/ssi_fastconnect.md).

SSI's published quote examples express book prices in VND thousands while trade messages express prices in VND. Its adapter scales quote-book and market-band prices by `1,000` into canonical VND. Because SSI FastConnect v3 is an instructor-approved full replacement source for NEO API, `SsiMarketWS`, `StockNormalizer`, `StreamingRawNormalizer`, and the analytics APIs extract `foreignBuyValue`/`foreignSellValue`/`foreignNetValue` via monotonic deltas and automatically fall back to `−Δf_remain × Mid` (`DERIVED_ROOM`) when only room counters are streamed, giving SSI full parity across Foreign Net Flow, 10-session MA10, Room Exhaustion Alerts, and `FOREIGN_BURST`.

## Product flow & key endpoints

```text
SSI primary / NEO backup ───────┐
                                ├─ source-isolated RAW (*.jsonl.gz) ──▶ SSE Live RAW Replay (/api/stream/replay)
Reproducible synthetic stream ─┘          │
                                          ▼
                              Normalization & 12 Quality Traps (scaleUnit ×1000, ATO/ATC→null)
                                          │
                                          ▼
                              Curated Parquet (snapshots, bars, indices, quality)
                                          │
                                          ▼
                              Quantitative Engines (LHS, MAD + Custom Alerts, IS & Sequential TWAP,
                                                    Foreign MA10 & Room Exhaustion, Walk-Forward)
                                          │
                                          ▼
                              Express API (:3000) ──▶ 8-Tab React + Recharts + Plotly Research Workbench
```

### 8-Page Workbench Workflow
1. **Overview (`/`)**: Hero status KPIs with session-over-session deltas, **Live RAW Stream Replay SSE (`5× / 20× / 50×`)** visualizing **RAW Packet → 12 Traps → 3-Level DOM → MAD Toast Alerts (`persistence_n = 3`)**, **Foreign Flow & Room Tracker** (intraday & 10-session **MA10** net-flow + **Room Exhaustion Alert**), VNINDEX + Watchlist Breadth/Rank charts, high-density neon **Watchlist Liquidity Heatmap** with impact/change tooltips, intraday tape, and LHS sparkline watchlist with CSV export.
2. **Liquidity (`/liquidity`)**: LHS 5-component gauge, two-symbol Radar, What-If Weight Sensitivity Sandbox (Spearman $\rho$), Intraday U-Shape 15' Profile, Liquidity Beta Commonality, Portfolio Stress Check, and **Foreign Room & Flow Radar** (Recharts Dual-Axis Foreign Net Flow vs 10-session MA10 overlay + Room Exhaustion speed alerts + full SSI/NEO parity).
3. **Execution (`/execution`)**: Implementation Shortfall model, 3-level DOM ladder, **Visual Cross-Session Comparison (`SessionComparisonPanel`)**, 50M–5B VND cost curve, Almgren-Chriss Optimal Execution Frontier (`1/2/4/8/12` slices), **Sequential Historical TWAP Replay Simulator (`t₀ + i·Δt`)** and **Multi-Timepoint Batch TWAP Benchmark (30–50 sample timestamps in `LO_AM`/`LO_PM` for VN30 & Midcaps)** reporting `replenishmentGapBps` median/p90/unfilled %, slice trace inspector, and `.md`/`.csv` Playbook export.
4. **Alerts (`/alerts`)**: Adaptive MAD KPI cards, timeline, full evidence drill-down, ground-truth Precision/Recall, **Custom Alerts (`Cảnh báo tùy chỉnh`)** builder (`LHS < x`, `σ > x bps`, `Spread > x bps`, `Depth < x tỷ đ`, `|OBI| > x`, `Room < x%` persisted in `localStorage`, evaluated via `POST /api/alerts/custom-eval`) with a separate violations table and `Mô phỏng →` jump, Alert Rule & Threshold Lab, and Post-Alert Event Study (`SYNTHETIC` & `LIVE`).
5. **Validation (`/validation`)**: Walk-forward 5-fold MAE, session-cluster bootstrap CIs, Multi-Confidence Calibration Curve (`50/80/90/95%`), Failure Case Explorer, Live vs Synthetic readiness, and OOS CSV export.
6. **News (`Tin tức`)**: Server-aggregated Vietnamese financial RSS feed (`VnExpress`, `CafeF`, `Tuổi Trẻ`, `VietnamNet` with SSRF protection + conditional HTTP caching), continuous **Real-Time SSE updates (`/api/news/stream`, 30s scheduler)**, **Recharts 7-Day Sentiment Trend Mini-Chart**, 25-headline keyword intensity sentiment summary badge, multi-category toggles (`Vĩ mô`, `Doanh nghiệp`, `Thị trường`), and instant diacritic-insensitive keyword/ticker search + active ticker quick-filters.
7. **Data Quality (`Dữ liệu & chất lượng`)**: Dual SSI + NEO (`GET /stock/stockDetail`) live probes, SSI REST Context, **Cross-Source Reconciliation Table** (WS Curated vs SSI REST `DailyOHLCHistory` with `Δ Price bps` and `% Volume Coverage`), Chaos Fault Injection Lab, Provider Contract Reconciliation Matrix, System Self-Check + `neoscope_audit_evidence.json` export, quality-flag heatmaps, and SHA-256 manifests.
8. **Methodology (`Phương pháp & giới hạn`)**: Transparent assumptions, mathematical formulations, and research limitations.

### Express API Endpoints (`server.ts`)
- **Core & Session:** `GET /api/health`, `POST /api/refresh`, `GET /api/bootstrap`, `GET /api/trends`, `GET /api/session/:date`, `GET /api/tape/:date/:symbol`, `GET /api/docs/:filename`
- **Live RAW & Realtime Streams (SSE):** `GET /api/stream/replay`, `GET /api/realtime/state`, `GET /api/realtime/stream`, `POST /api/realtime/control`
- **Execution, Comparison & TWAP Benchmarks:** `GET /api/execution/timestamps`, `POST /api/execution/estimate`, `POST /api/execution/estimate-live`, `POST /api/execution/compare-sessions`, `POST /api/execution/simulate`, `POST /api/execution/twap-replay`, `POST /api/execution/twap-batch`
- **Alerts & Event Study:** `POST /api/alerts/custom-eval`, `POST /api/alerts/lab`, `GET /api/alerts/context`, `GET /api/alerts/spread-2sigma`, `GET /api/alerts/event-study`
- **Liquidity & Foreign Flow:** `GET /api/liquidity/profile`, `GET /api/liquidity/price-tiers`, `GET /api/liquidity/lhs-history`, `GET /api/foreign/history`, `POST /api/portfolio/stress`
- **Real-Time RSS News & Sentiment:** `GET /api/news`, `POST /api/news/refresh`, `GET /api/news/health`, `GET /api/news/sources`, `GET /api/news/stream` (SSE; optional env vars `NEWS_TTL_MS`, `NEWS_POLL_MS`, `NEWS_DISABLED_FEEDS`, `NEWS_EXTRA_FEEDS`)
- **Validation, Reconciliation & Audit:** `GET /api/validation/extra`, `GET /api/data-quality/reconciliation`, `GET /api/live-status`, `POST /api/live-sync`, `GET /api/provider/status`, `POST /api/provider/probe`, `GET /api/provider/rest-context`, `POST /api/system/chaos-demo`, `GET /api/system/self-check`, `GET /api/system/audit-evidence`

## Reproducibility and safety

- Each RAW session records source/provider metadata, local arrival timestamps, sequence numbers, configuration hash, message counts, and SHA-256 digests.
- Credentials are read only from server-side environment variables (`process.env`). Never commit `.env`, API keys, or live captures.
- NEO, SSI, and synthetic data use separate session directories and result namespaces.
- All prices used by analytics are canonical VND; source-unit conversion is recorded in the manifest.
- Execution costs (both idealized and sequential TWAP replay) are simulated estimates with explicit assumptions, not broker quotes or guarantees.

## Main Python CLI commands

| Command | Purpose |
|---|---|
| `neoscope synth` | Generate deterministic synthetic sessions |
| `neoscope process` | Normalize RAW data and build curated Parquet tables |
| `neoscope analyze` | Calculate scores, alerts, and execution simulation outputs |
| `neoscope validate` | Run walk-forward evaluation and diagnostics |
| `neoscope all` | Run the full synthetic pipeline (or processing stages for LIVE) |
| `neoscope record` | Record selected live provider (SSI default; NEO backup) |
| `neoscope snapshot` | Capture a NEO REST stock-detail snapshot |
| `neoscope history` | LIVE SSI: fetch daily OHLC history via FastConnect v3 REST |
| `neoscope app` | Open the Streamlit dashboard (`:8501`) |

See [docs/provider_contracts.md](docs/provider_contracts.md), [docs/ssi_fastconnect.md](docs/ssi_fastconnect.md), [docs/methodology.md](docs/methodology.md), [docs/limitations.md](docs/limitations.md), and [report/BaoCao_DoAn_NeoScope.md](report/BaoCao_DoAn_NeoScope.md).
