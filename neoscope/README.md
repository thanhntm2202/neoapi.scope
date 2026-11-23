# NeoScope

NeoScope is a market microstructure research and decision-support product for Vietnamese equities. It turns timestamped order-book and trade data into liquidity diagnostics, simulated execution-cost estimates, anomaly alerts, and walk-forward validation results.

**Live provider:** SSI FastConnect API v3 by default. VPBankS NEO API is retained as an explicit backup source. **No real order entry is implemented.** Synthetic mode remains available without broker credentials and is always labeled as synthetic.

## Research questions

1. How do quoted spread, displayed depth, imbalance, and intraday volatility vary across liquid and thinner Vietnamese equities?
2. How well do observable book conditions explain simulated market-impact and execution cost at different order sizes?
3. Do calibrated liquidity scores and alerts retain useful performance on later sessions under a leakage-resistant walk-forward design?

The product is designed as a reproducible research lab, not a trading recommendation system. Simulation, calibration, and predictive claims must be read with their data coverage and validation limits.

## Learning and research outcomes

The product makes the revised Bloom progression observable in deliverables:

| Level | User action | Product evidence |
|---|---|---|
| Remember | Identify provider topics, canonical fields, units, and limitations | Interactive Glossary (`?`), NEO/SSI provider mappings, and Data Dictionary |
| Understand | Explain why spread, depth, imbalance, and intraday U-shape matter | Research dashboard, 3-Step Workflow Guide, and 15-minute Intraday U-Shape Effective vs Quoted Spread profile |
| Apply | Capture a session, probe dual APIs, and reproduce normalized measures | Provider recorder (`SSI` primary + `NEO` backup), SSI REST Context (`Securities` + `DailyOHLCHistory`), SHA-256 manifest, and curated pipeline |
| Analyze | Compare liquidity regimes, foreign room risk, systemic commonality, and portfolio stress | LHS, Liquidity Beta Commonality (Chordia et al. 2000), Foreign Room & Flow Radar (5/10/20% bands with SSI provenance gate), Portfolio Stress Check, Failure Case Explorer, and paper simulator |
| Evaluate | Judge stability, post-alert real impact, uncertainty calibration, and fault resilience | Walk-forward folds, cluster bootstrap, Post-Alert Event Study (SYNTHETIC & LIVE without ground truth), Multi-Confidence Calibration Curve (50/80/90/95%), Chaos Fault Injection Lab, Provider Contract Reconciliation Matrix, System Self-Check, and `Audit Evidence (.json)` export |
| Create | Synthesize optimal Almgren-Chriss execution frontiers and calibrate new alert rule protocols | Optimal Execution Frontier (`1/2/4/8/12` slices U-curve + fee/ρ/replenishment/λ sliders), Execution Playbook `.md`/`.csv` synthesizer, and Alert Rule & Threshold Lab (`z`/percentile/persistence/cooldown sweep + `.json` protocol export) |

Scores and alerts support investigation; they do not substitute for a researcher's interpretation or independent validation.

## Start

Python 3.11 or later is required.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
neoscope --mode SYNTHETIC all --force
neoscope --mode SYNTHETIC app
```

The explicit mode flag takes precedence over a machine-level `NEOSCOPE_MODE`, so the offline demo still works when the shell is configured for LIVE. The synthetic banner and manifest identify simulated data; never cite these outputs as market evidence.

### Interactive Web Research Terminal (Node.js / Express + React / Vite)

Besides the Python/Streamlit CLI (`neoscope app`), NeoScope includes an Express + React/TypeScript web application on port `3000` with TradingView-style dark theming, interactive Plotly diagnostics, Threshold Lab, Portfolio Stress Check, Execution Playbook export, Chaos Lab, and live SSI/NEO health probes:

```bash
npm install
npm run dev      # Express API + Vite SPA on http://localhost:3000
npm test         # 58 TypeScript unit tests (liquidity math, portfolio stress, U-shape, beta, calibration, alert lab, event study, Almgren-Chriss frontier, chaos/security)
npm run build    # Production Vite bundle
```

## Live provider selection

SSI FastConnect v3 is the primary live provider. Create an SSI Market Data key and add `SSI_API_KEY` and `SSI_API_SECRET` to `.env`. Set `NEOSCOPE_MODE=LIVE`; `NEOSCOPE_PROVIDER=SSI` is the default.

The instructor confirmed that SSI may fully replace NEO when NEO API is unavailable. NeoScope therefore uses SSI as its default live source and retains NEO as an optional alternative. Add `NEO_USERNAME` and `NEO_PASSWORD` to `.env` to select NEO; `NEO_DEVICE_ID` is optional. If a provider is unavailable, stop its recorder, select the other provider, and restart. Selection is explicit; the application never silently switches providers within a session. This preserves a visible source boundary and avoids combining vendor feeds with different field and timing semantics.

### Course requirement and approved source exception

The supplied course brief names NEO API as the default core source and explicitly allows SSI FastConnect to replace it completely if NEO API is unavailable; the instructor confirmed this interpretation. NeoScope uses SSI as its default live source, while retaining NEO as an optional provider. Attach the instructor's confirmation to the submission for rubric review. See the [course brief](docs/de-bai/De-thi-cuoi-ky-NEO-API.docx) and [as-built product dossier](docs/as-built-product-dossier.md).

Start the selected source during a market session:

```powershell
neoscope --mode LIVE record
neoscope process
neoscope analyze
neoscope validate
neoscope --mode LIVE app
```

SSI depth is collected through its quote stream. SSI FastConnect v3 **REST** is also integrated (market-data only, OAuth2 token + token-bucket rate limit): `DailyOHLCHistory` for long-run OHLC context and `Securities` for watchlist validation — see `src/neoscope/ssi_api/rest.py` and [docs/ssi_fastconnect.md](docs/ssi_fastconnect.md). Fetch history for the watchlist with `neoscope history --from-date 2026-01-01 --to-date 2026-11-16`. The NEO recorder can also take a REST snapshot with `neoscope snapshot`. Each recorder start gets a unique capture directory beginning `LIVE_SSI_<date>_...` or `LIVE_NEO_<date>_...`; live results are separated by provider under `data/results/`. Do not treat sessions from different providers as one uninterrupted time series without a documented reconciliation study.

Stop a recorder with Ctrl+C before processing so it can write its final manifest. `neoscope process` ignores finalized captures without `stockInfo` and reports an actionable error if no usable capture remains; captures without a manifest are still considered incomplete and are not processed.

If an SSI recorder was interrupted and left an incomplete capture, `neoscope --mode LIVE recover --session <LIVE_SSI_capture_directory>` creates a separate recovered copy for inspection and processing. The original RAW directory is preserved. Recovery validates JSONL records, records discarded truncated tails and gzip streams without trailers in the recovered manifest, and refuses interior JSON corruption; recovered data must not be treated as a complete, uninterrupted feed.

SSI's published quote examples express book prices in VND thousands while trade messages express prices in VND. Its adapter scales quote-book and market-band prices by 1,000 into canonical VND. SDK-decoded, provider-shaped messages are retained for audit; these are not packet-level copies of original wire bytes. Foreign buy/sell fields stay in SSI RAW messages until SSI confirms their counter semantics. Provider-specific missing fields remain null.

## Product flow

```text
SSI primary / NEO backup ───────┐
                               ├─ source-isolated RAW → normalization & quality flags
Reproducible synthetic stream ─┘          → microstructure indicators → 1m bars
                                              → alerts / LHS / execution simulator
                                              → session-clustered walk-forward validation
                                              → Streamlit research dashboard
```

The dashboard is organized into seven pages under **Analysis** and **Research administration**, implemented in React/TypeScript + Express (`server.ts`, `src/pages/*`) alongside the original Python pipeline (`src/neoscope/`). The **overview** opens with a hero banner and status pills (provider/mode/session/freshness/timezone), KPI cards with session-over-session deltas, an Alert Pulse feed, paired market-breadth/liquidity-rank charts, a per-symbol **intraday liquidity tape**, and a watchlist table with **LHS sparklines** plus CSV export. Across the workflow: **Liquidity** adds an LHS gauge, two-symbol **Liquidity Radar**, weight-sensitivity robustness, **Intraday U-Shape 15' Profile (Effective vs Quoted Spread)**, **Liquidity Beta Commonality**, **Portfolio Stress Check**, and **Foreign Room & Flow Radar** (5%/10%/20% thresholds with SSI provenance gating); **Execution** shows the cost model, 3-level DOM, 50M–5B VND cost curve, **Optimal Execution Frontier (`1/2/4/8/12` slices Almgren-Chriss U-curve + fee/ρ/replenishment/λ sensitivity)**, Head-to-Head comparator, **Execution Playbook (.md/.csv)** synthesizer, and the paper simulator; **Alerts** adds KPI cards, timeline, full evidence drill-down, ground-truth P/R, the interactive **Alert Rule & Threshold Lab** (`neoscope.alert_protocol.v1` JSON export), and the **Post-Alert Event Study** (`ΔSpread`, `% Depth`, `|Log-Return|` on both `SYNTHETIC` and `LIVE`); **Validation** presents walk-forward MAE, session-cluster bootstrap CIs, **Multi-Confidence Calibration Curve (50/80/90/95%)**, Failure Case Explorer, Live vs Synthetic Benchmark readiness, and OOS CSV export; **Data Quality** adds Dual SSI + NEO API probes, **SSI REST Context (`Securities` + `DailyOHLCHistory`)**, **Chaos Fault Injection Lab**, **VPBankS NEO vs SSI FastConnect v3 Contract Reconciliation Matrix**, **System Self-Check** with downloadable **`neoscope_audit_evidence.json`**, quality-flag heatmaps, and SHA-256 manifests. A shared `?` **Microstructure Glossary & 3-Step Bloom Workflow** modal remains accessible throughout. Empty, stale, and unavailable-data states explain what the user can check next. The paper matching engine is isolated from all provider clients.

## Reproducibility and safety

- Each RAW session records source/provider metadata, local arrival timestamps, sequence numbers, configuration hash, message counts, and SHA-256 digests.
- Original provider messages are retained beside canonical records; derived data can be rebuilt with `neoscope process`.
- Credentials are read only from environment variables. Do not commit `.env`, API keys, or live captures.
- NEO, SSI, and synthetic data use separate session directories and result namespaces.
- All prices used by analytics are canonical VND; source-unit conversion is recorded in the manifest.
- Execution costs are simulated estimates with explicit assumptions, not broker quotes or guarantees.

## Main commands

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
| `neoscope app` | Open the dashboard |

See [docs/provider_contracts.md](docs/provider_contracts.md) for provider roles and fallback steps, [docs/ssi_fastconnect.md](docs/ssi_fastconnect.md) for SSI's primary provider contract, [docs/methodology.md](docs/methodology.md) for measures and assumptions, and [docs/limitations.md](docs/limitations.md) for research limitations.
