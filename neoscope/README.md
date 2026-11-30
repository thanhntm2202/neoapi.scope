# NeoScope

**NeoScope** là bàn làm việc nghiên cứu vi cấu trúc thị trường và hỗ trợ ra quyết định thanh khoản cho cổ phiếu Việt Nam (sàn HOSE). Hệ thống chuyển hóa dữ liệu sổ lệnh (Order Book) và giao dịch theo dấu thời gian thành các chỉ số đo lường thanh khoản (LHS), ước tính chi phí thực thi mô phỏng theo Implementation Shortfall (cả cận dưới lý tưởng lẫn phát lại TWAP tuần tự trên dữ liệu lịch sử thực tế), cảnh báo bất thường hai tầng (MAD thích nghi + luật ngưỡng tùy chỉnh), phát lại luồng RAW trực tiếp qua SSE, phân tích dòng vốn ngoại & tốc độ cạn room, và kiểm chứng ngoài mẫu chống rò rỉ dữ liệu (walk-forward validation).

**Nguồn dữ liệu Live:** Mặc định sử dụng **SSI FastConnect API v3**. **VPBankS NEO API** được duy trì làm nguồn dự phòng chọn lọc chủ động (`GET /stock/stockDetail` probe + WebSocket adapter). **Hệ thống tuyệt đối chỉ đọc — không triển khai bất kỳ endpoint đặt/sửa/hủy lệnh thật nào.** Chế độ mô phỏng (`SYNTHETIC`) hoạt động độc lập không cần khóa API và luôn gắn nhãn mô phỏng tường minh trên giao diện.

---

## Câu hỏi nghiên cứu

1. Chênh lệch giá mua/bán (spread), độ sâu sổ lệnh hiển thị, độ mất cân bằng sổ lệnh (OBI) và biến động nội ngày biến thiên như thế nào giữa nhóm cổ phiếu thanh khoản cao (VN30) và nhóm Midcap thanh khoản mỏng trên HOSE?
2. Trạng thái sổ lệnh quan sát được giải thích tốt đến mức nào chi phí tác động thị trường và chi phí thực thi ở các quy mô lệnh (`50 triệu – 5 tỷ VND`), và **khoảng cách hồi phục sổ lệnh (Replenishment Gap, $\Delta$ bps)** giữa chia nhỏ lệnh lý tưởng (hồi sổ 100%) với thực thi tuần tự trên snapshot lịch sử thực tế ($t_0 + i\cdot\Delta t$) lớn ra sao?
3. Tốc độ cạn kiệt room sở hữu nước ngoài diễn ra nhanh thế nào so với trung bình 10 phiên (`MA10`), và hệ thống cảnh báo MAD thích nghi kết hợp ngưỡng người dùng tự định nghĩa có cô lập được các cú sốc thanh khoản thực sự khi kiểm chứng ngoài mẫu hay không?

Sản phẩm được thiết kế như một phòng thí nghiệm nghiên cứu có khả năng tái lập, **không phải hệ thống khuyến nghị đầu tư**. Mọi kết quả mô phỏng, hiệu chỉnh và dự báo đều phải được đọc kèm phạm vi dữ liệu và giới hạn phương pháp.

---

## Mức độ đáp ứng theo thang đo Bloom

| Bậc Bloom | Hành động của người dùng | Bằng chứng trong sản phẩm |
|---|---|---|
| **Nhớ** | Nhận diện kênh dữ liệu, trường chuẩn hóa, đơn vị quy đổi và giới hạn | Từ điển thuật ngữ tương tác (`?`), bảng đối chiếu hợp đồng NEO vs SSI và Từ điển dữ liệu chuẩn |
| **Hiểu** | Giải thích ý nghĩa spread, độ sâu, OBI và hiệu ứng chữ U nội ngày | Bảng điều khiển tổng quan, Hướng dẫn quy trình 3 bước, và biểu đồ chữ U 15 phút (Effective vs Quoted Spread) |
| **Vận dụng** | Thu thập/phát lại phiên, thăm dò song song 2 API, đối chiếu WS vs REST và chuẩn hóa luồng | Bộ ghi dữ liệu (`SSI` chính + `NEO` dự phòng), **Phát lại luồng RAW SSE (`5× / 20× / 50×`)** qua 4 trạm (RAW Packet → 12 Bẫy dữ liệu → DOM 3 mức → Toast MAD), **Luồng Tin tức RSS SSE (`/api/news/stream`)**, SSI REST Context (`Securities` + `DailyOHLCHistory`), manifest SHA-256 và pipeline chuẩn hóa |
| **Phân tích** | So sánh chế độ thanh khoản, đối chiếu giữa các phiên, phân tích rủi ro room ngoại, ngưỡng tùy chỉnh & tâm lý tin tức | LHS 5 cấu phần + What-If Sandbox (Spearman $\rho$), Liquidity Beta Commonality, **So sánh trực quan 2 phiên giao dịch**, **Theo dõi Dòng vốn & Room ngoại so với MA10** (`5%/10%/20%` + dòng tiền SSI xác nhận/`DERIVED_ROOM`), **Cảnh báo tùy chỉnh**, **Xu hướng tâm lý tin tức 7 ngày & lọc mã/từ khóa**, kiểm tra danh mục, Failure Case Explorer và mô phỏng lệnh giấy |
| **Đánh giá** | Đánh giá độ ổn định, độ phủ đa nguồn, Benchmark TWAP đa thời điểm, tác động sau cảnh báo và khả năng chịu lỗi | Walk-forward theo số phiên sẵn có, bootstrap theo cụm phiên, phân loại sẵn sàng độ phủ PI90 (`assessPiCoverage`: phân biệt `undercovered` vs `below-target-inconclusive`), **Đối chiếu chéo WS Curated vs REST DailyOHLC (`Δ Price bps`, `% Volume Coverage`)**, **Batch TWAP Benchmark (30–50 điểm `LO_AM`/`LO_PM`)**, **Cảnh báo cạn Room**, **TWAP Replay tuần tự (`t₀ + i·Δt`) vs Lý tưởng**, Post-Alert Event Study (`SYNTHETIC` & `LIVE`), đường cong hiệu chỉnh (`50/80/90/95%`), Chaos Fault Injection Lab, System Self-Check và xuất `neoscope_audit_evidence.json`. Snapshot kết quả ngày `2026-11-30` có 5 ngày test LIVE_SSI (từ 7 phiên curated); xem summary/báo cáo để biết ngày chốt và độ phủ thực tế. |
| **Sáng tạo** | Thiết kế biên thực thi tối ưu Almgren-Chriss, giao thức cảnh báo riêng và kịch bản thực thi | Biên tối ưu Almgren-Chriss (`1/2/4/8/12` đợt + thanh trượt phí/$\rho$/hồi sổ/$\lambda$ + xuất Playbook `.md`/`.csv`), Alert Rule & Threshold Lab (xuất `neoscope.alert_protocol.v1.json`) và trình dựng Cảnh báo tùy chỉnh (`localStorage` + `POST /api/alerts/custom-eval`) |

Điểm số và cảnh báo chỉ hỗ trợ quá trình điều tra định lượng; không thay thế nhận định chuyên môn của nhà nghiên cứu.

---

## Hướng dẫn khởi chạy

### 1. Giao diện nghiên cứu Web tương tác (Node.js / Express + React / Vite)

Bàn làm việc web chạy tại cổng `3000` (giao diện dark neon-tech lấy cảm hứng từ TradingView/FireAnt với biểu đồ Recharts & Plotly, phát lại RAW SSE, tin tức RSS SSE, đối chiếu chéo WS vs REST, TWAP Replay tuần tự/hàng loạt, Chaos Lab và thăm dò trạng thái SSI/NEO trực tiếp):

```bash
npm install
npm run dev      # Khởi chạy Express API + Vite SPA tại http://localhost:3000
npm test         # Chạy bộ kiểm thử TypeScript (snapshot hiện tại: 187/187 PASS qua node:test / tsx --test)
npm run build    # Đóng gói bản production với Vite
npm run lint     # Kiểm tra kiểu TypeScript nghiêm ngặt (tsc --noEmit)
```

> **Tự động cập nhật kết quả `LIVE_SSI`:** `LiveAutoValidationCoordinator` (`server/liveResultsBuilder.ts`) tự động phát hiện phiên `LIVE_SSI` mới hoặc sổ lệnh vừa cập nhật để tính lại toàn bộ kiểm chứng walk-forward OOS, LHS IC, OBI và cảnh báo bằng TypeScript/Node.js khi khởi động server, định kỳ mỗi 5 phút và ngay khi nhấn đồng bộ (`POST /api/live-sync`) mà không cần `.venv` Python. Lệnh thủ công `npm run build:live-results` vẫn được giữ lại khi cần ép chạy từ CLI.

### 2. Pipeline dữ liệu & phân tích Python (CLI + Streamlit)

Cần Python 3.11 trở lên để thu thập RAW từ socket, dựng lại tệp Parquet, chạy kiểm chứng Python hoặc bộ kiểm thử `pytest` (`tests/`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
neoscope --mode SYNTHETIC all --force
pytest
neoscope --mode SYNTHETIC app
```

Tham số `--mode` truyền trực tiếp sẽ ghi đè biến môi trường `NEOSCOPE_MODE`, giúp chạy demo offline ở chế độ `SYNTHETIC` an toàn ngay cả khi máy đang cấu hình `LIVE`. Banner và manifest luôn ghi rõ nguồn dữ liệu; tuyệt đối không trích dẫn kết quả `SYNTHETIC` như bằng chứng thị trường thật.

---

## Lựa chọn nguồn dữ liệu Live

**SSI FastConnect API v3** là nguồn dữ liệu Live chính mặc định. Tạo khóa SSI Market Data và điền `SSI_API_KEY`, `SSI_API_SECRET` vào tệp `.env`, sau đó đặt `NEOSCOPE_MODE=LIVE` (`NEOSCOPE_PROVIDER=SSI` là mặc định).

### Yêu cầu đề bài và phương án thay thế nguồn được chấp thuận

Đề bài gốc nêu VPBankS NEO API là nguồn mặc định và cho phép dùng SSI FastConnect API thay thế hoàn toàn khi NEO API gặp lỗi hoặc không khả dụng; giảng viên hướng dẫn đã xác nhận cách áp dụng này cho đồ án. Vì vậy, NeoScope sử dụng SSI v3 làm nguồn Live chính và giữ NEO làm adapter dự phòng (`GET /stock/stockDetail` probe + WS). Hai nguồn được lưu và phân tích ở thư mục/namespace tách biệt, **tuyệt đối không trộn lẫn dữ liệu** giữa hai nhà cung cấp trong cùng một phiên. Khi nộp bài, cần đính kèm xác nhận của giảng viên để phục vụ đối chiếu rubric. Xem thêm [đề học phần](docs/de-bai/De-thi-cuoi-ky-NEO-API.docx) và [hồ sơ sản phẩm chi tiết](docs/as-built-product-dossier.md).

Quy trình thu thập và xử lý trong phiên giao dịch bằng CLI Python:

```powershell
neoscope --mode LIVE record
neoscope process
neoscope analyze
neoscope validate
neoscope --mode LIVE app
```

**Lưu ý đơn vị giá & dòng vốn ngoại SSI:** Tài liệu mẫu quote của SSI biểu diễn giá sổ lệnh theo đơn vị *nghìn VND* trong khi thông điệp khớp lệnh (`trade`) biểu diễn theo *VND*. Adapter của NeoScope tự động nhân `1,000` cho giá sổ lệnh và biên độ giá về chuẩn VND thống nhất. Khi stream dòng vốn ngoại, hệ thống ưu tiên đọc bộ đếm lũy kế `buy_value`/`sell_value` (`CONFIRMED`, như phiên `2026-11-27_MERGED` hoặc từ REST summary) và tự động nội suy `DERIVED_ROOM = -Δf_remain × Mid` ở các phiên chỉ stream room (`2026-11-19` → `2026-11-26`), giữ minh bạch nguồn gốc (`provenance`) thay vì gán bằng 0. Xem chi tiết tại [docs/ssi_fastconnect.md](docs/ssi_fastconnect.md).

---

## Kiến trúc luồng xử lý & các API chính

```text
SSI (chính) / NEO (dự phòng) ────┐
                                 ├─ RAW cô lập nguồn (*.jsonl.gz) ─▶ SSE Live RAW Replay (/api/stream/replay)
Luồng Synthetic theo seed ───────┘          │
                                            ▼
                              Chuẩn hóa & 12 bẫy chất lượng (scaleUnit ×1000, ATO/ATC→null)
                                            │
                                            ▼
                              Curated Parquet + Đối chiếu WS vs REST DailyOHLC
                                            │
                                            ▼
                              Engine định lượng (LHS, MAD + Cảnh báo tùy chỉnh, IS & TWAP tuần tự,
                                                 Dòng vốn ngoại MA10 & Cạn Room, Walk-Forward)
                                            │
                                            ▼
                              Express API (:3000) ─▶ Bàn làm việc React + Recharts + Plotly (8 Trang)
```

### Luồng 8 trang trên Giao diện Web
1. **Tổng quan (`1` · `/`):** KPI tổng hợp kèm biến động so với phiên trước, **Phát lại luồng RAW trực tiếp qua SSE (`5× / 20× / 50×`)** qua 4 trạm xử lý, **Theo dõi Dòng tiền & Room ngoại** (nội ngày + **MA10** 10 phiên + **Cảnh báo cạn Room**), biểu đồ VNINDEX & độ rộng watchlist, **Heatmap Thanh khoản** mật độ cao kèm tooltip, bảng băng nội phiên và danh sách mã với đường xu hướng LHS + xuất CSV.
2. **Thanh khoản (`2` · `/liquidity`):** Đồng hồ 5 cấu phần LHS, Radar so sánh 2 mã, **What-If Sandbox** (trọng số + Spearman $\rho$), Hồ sơ thanh khoản chữ U theo khung 15 phút, Liquidity Beta Commonality, kiểm tra áp lực danh mục và **Radar Room & Dòng vốn ngoại**.
3. **Mô phỏng chi phí (`3` · `/execution`):** Mô hình Implementation Shortfall, bậc sổ lệnh DOM 3 mức, **So sánh trực quan 2 phiên (`SessionComparisonPanel`)**, đường cong chi phí `50M–5B VND`, Biên tối ưu Almgren-Chriss (`1/2/4/8/12` đợt), **TWAP Replay tuần tự (`t₀ + i·Δt`)** và **Batch TWAP Benchmark đa thời điểm (30–50 mẫu `LO_AM`/`LO_PM`)** báo cáo trung vị/p90 `replenishmentGapBps` & tỷ lệ chưa khớp, kèm xuất Execution Playbook (`.md`/`.csv`).
4. **Cảnh báo (`4` · `/alerts`):** Thẻ KPI MAD thích nghi, dòng thời gian, bằng chứng chi tiết từng cảnh báo, Precision/Recall đối chiếu nhãn gốc, **Cảnh báo tùy chỉnh (`localStorage` + `POST /api/alerts/custom-eval`)** với bảng vi phạm riêng và nút nhảy `Mô phỏng →`, Alert Rule & Threshold Lab, Post-Alert Event Study (trên cả `SYNTHETIC` và `LIVE`), và **Trung tâm Thông báo Cảnh báo qua Email** (tối đa 5 người nhận, 4 hồ sơ nhanh, lọc mã/loại/ưu tiên `P1–P3`, khung giờ HOSE/24-7, cooldown & giới hạn ngày, xem trước mẫu HTML thực tế, kiểm tra bắt tay SMTP, nhật ký gửi & xuất CSV).
5. **Kiểm chứng (`5` · `/validation`):** Sai số walk-forward và số fold tự động thay đổi theo phiên dữ liệu sẵn có, bootstrap theo cụm phiên, đường cong hiệu chỉnh đa mức tin cậy (`50/80/90/95%`), đánh giá trạng thái sẵn sàng độ phủ PI90 theo cận trên Wilson (`assessPiCoverage`), Failure Case Explorer, mức độ sẵn sàng Live vs Synthetic và xuất CSV báo cáo OOS. Đọc PI90 vượt sổ và Wilson CI; không diễn giải độ phủ toàn mẫu là hiệu năng khi nhóm in-book có khoảng dự báo suy biến.
6. **Tin tức (`6` · `/news`):** Tổng hợp RSS tài chính Việt Nam từ server (`VnExpress`, `CafeF`, `Tuổi Trẻ`, `VietnamNet` có bảo vệ SSRF + conditional HTTP cache), cập nhật **SSE thời gian thực (`/api/news/stream`, chu kỳ 30s)**, **Biểu đồ xu hướng tâm lý 7 ngày (Recharts)**, huy hiệu tâm lý 25 tiêu đề gần nhất, lọc chuyên mục (`Vĩ mô`, `Doanh nghiệp`, `Thị trường`) và tìm kiếm tức thời không phân biệt dấu theo từ khóa/mã cổ phiếu.
7. **Dữ liệu & chất lượng (`7` · `/data-quality`):** Thăm dò trực tiếp song song SSI + NEO (`GET /stock/stockDetail`), ngữ cảnh SSI REST, **Bảng đối chiếu đa nguồn WS Curated vs SSI REST `DailyOHLCHistory` (`Δ Price bps`, `% Volume Coverage`)**, Chaos Fault Injection Lab, Ma trận hợp đồng nhà cung cấp, System Self-Check (`6/6 PASS`) + xuất `neoscope_audit_evidence.json`, bản đồ nhiệt cờ chất lượng và manifest SHA-256.
8. **Phương pháp & giới hạn (`8` · `/methodology`):** Trình bày minh bạch toàn bộ công thức toán học, giả định mô hình và các giới hạn nghiên cứu.

### Các nhóm Express API chính (`server.ts`)
- **Cơ bản & Phiên giao dịch:** `GET /api/health`, `POST /api/refresh`, `GET /api/bootstrap`, `GET /api/trends`, `GET /api/session/:date`, `GET /api/tape/:date/:symbol`, `GET /api/docs/:filename`
- **Luồng RAW & Thời gian thực (SSE):** `GET /api/stream/replay`, `GET /api/realtime/state`, `GET /api/realtime/stream`, `POST /api/realtime/control`
- **Thực thi, So sánh & Benchmark TWAP:** `GET /api/execution/timestamps`, `POST /api/execution/estimate`, `POST /api/execution/estimate-live`, `POST /api/execution/compare-sessions`, `POST /api/execution/simulate`, `POST /api/execution/twap-replay`, `POST /api/execution/twap-batch`
- **Cảnh báo, Email & Event Study:** `POST /api/alerts/custom-eval`, `POST /api/alerts/lab`, `GET /api/alerts/context`, `GET /api/alerts/spread-2sigma`, `GET /api/alerts/event-study`, `GET /api/alerts/email-config`, `PUT /api/alerts/email-config`, `POST /api/alerts/email-test`, `POST /api/alerts/email-preview`, `POST /api/alerts/email-verify`, `DELETE /api/alerts/email-logs`
- **Thanh khoản & Dòng vốn ngoại:** `GET /api/liquidity/profile`, `GET /api/liquidity/price-tiers`, `GET /api/liquidity/lhs-history`, `GET /api/foreign/history`, `POST /api/portfolio/stress`
- **Tin tức RSS & Tâm lý thời gian thực:** `GET /api/news`, `POST /api/news/refresh`, `GET /api/news/health`, `GET /api/news/sources`, `GET /api/news/stream` (SSE; biến môi trường tùy chọn `NEWS_TTL_MS`, `NEWS_POLL_MS`, `NEWS_DISABLED_FEEDS`, `NEWS_EXTRA_FEEDS`)
- **Kiểm chứng, Đối chiếu & Kiểm toán:** `GET /api/validation/extra`, `GET /api/data-quality/reconciliation`, `GET /api/live-status`, `POST /api/live-sync`, `GET /api/live-sync/auto-status`, `GET /api/provider/status`, `POST /api/provider/probe`, `GET /api/provider/rest-context`, `POST /api/system/chaos-demo`, `GET /api/system/self-check`, `GET /api/system/audit-evidence`

---

## Tính tái lập và An toàn hệ thống

- Mỗi phiên RAW lưu đầy đủ metadata nguồn cung cấp, dấu thời gian đến cục bộ (`Asia/Ho_Chi_Minh UTC+7`), số thứ tự gói tin (`seq`), mã băm cấu hình (`config_hash`), số lượng bản ghi và mã kiểm tra toàn vẹn `SHA-256`.
- Khóa bí mật (`SSI_API_KEY`, `SSI_API_SECRET`, `NEO_USERNAME`, `NEO_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) **chỉ đọc từ biến môi trường phía server (`process.env`)**, không bao giờ gửi về trình duyệt hay ghi vào manifest/YAML/log. Nếu chưa khai báo thông số `SMTP_*`, tính năng thông báo email tự động chuyển sang chế độ xem trước cục bộ an toàn mà không gửi thư ra ngoài. Tuyệt đối không commit tệp `.env` hoặc dữ liệu capture riêng tư.
- Dữ liệu `NEO`, `SSI` và `SYNTHETIC` được lưu ở thư mục và namespace kết quả tách biệt hoàn toàn.
- Mọi giá dùng trong phân tích đều quy đổi về VND chuẩn; tỷ lệ quy đổi đơn vị nguồn được ghi rõ trong manifest.
- Chi phí khớp lệnh (cả mô hình cận dưới lý tưởng lẫn TWAP Replay tuần tự) đều là ước tính mô phỏng có giả định tường minh, không phải báo giá hay cam kết khớp lệnh của công ty chứng khoán.

---

## Các lệnh Python CLI chính

| Lệnh | Chức năng |
|---|---|
| `neoscope synth` | Sinh dữ liệu phiên mô phỏng xác định theo seed |
| `neoscope process` | Chuẩn hóa dữ liệu RAW và dựng bảng Parquet (`snapshots`, `bars`, `indices`, `quality`) |
| `neoscope analyze` | Tính chỉ số LHS, cảnh báo bất thường và ước tính chi phí khớp lệnh |
| `neoscope validate` | Chạy đánh giá walk-forward và các kiểm định chẩn đoán |
| `neoscope all` | Chạy toàn bộ pipeline cho dữ liệu mô phỏng (hoặc các bước xử lý cho dữ liệu LIVE) |
| `neoscope record` | Ghi dữ liệu trực tiếp từ nhà cung cấp đã chọn (`SSI` mặc định; `NEO` dự phòng) |
| `neoscope snapshot` | Lấy nhanh snapshot chi tiết mã từ NEO REST |
| `neoscope history` | LIVE SSI: tải lịch sử OHLC ngày qua FastConnect v3 REST |
| `neoscope app` | Mở bảng điều khiển Streamlit gốc (`:8501`) |

Xem thêm tài liệu chi tiết tại:
- [Hợp đồng nguồn dữ liệu (`docs/provider_contracts.md`)](docs/provider_contracts.md)
- [Đặc tả SSI FastConnect (`docs/ssi_fastconnect.md`)](docs/ssi_fastconnect.md)
- [Phương pháp định lượng (`docs/methodology.md`)](docs/methodology.md)
- [Giới hạn nghiên cứu (`docs/limitations.md`)](docs/limitations.md)
- [Hồ sơ sản phẩm triển khai (`docs/as-built-product-dossier.md`)](docs/as-built-product-dossier.md)
- [Báo cáo đồ án cuối kỳ (`report/BaoCao_DoAn_NeoScope.md`)](report/BaoCao_DoAn_NeoScope.md)
