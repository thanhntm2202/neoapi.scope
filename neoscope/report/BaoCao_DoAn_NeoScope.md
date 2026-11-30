# BÁO CÁO ĐỒ ÁN CÁ NHÂN CUỐI KỲ
## THỬ THÁCH ĐỔI MỚI CÔNG NGHỆ TÀI CHÍNH VỚI NEO API (CHUYỂN ĐỔI SANG SSI FASTCONNECT DỰ PHÒNG THEO QUY ĐỊNH ĐỀ BÀI)

**Tên sản phẩm:** NeoScope — Bàn làm việc phân tích vi cấu trúc thị trường & mô phỏng chi phí thực thi chứng khoán Việt Nam (HOSE)  
**Chế độ mặc định hiện tại:** `SYNTHETIC` (có sẵn lớp kết nối `LIVE` cho SSI FastConnect API v3 REST + WebSocket và adapter dự phòng VPBankS NEO API)  
**Cấu hình chuẩn tái lập (`config_hash`):** `04c3812c60446fad` · Múi giờ chuẩn: `Asia/Ho_Chi_Minh` (`UTC+7`)

---

## 1. Tóm tắt điều hành (Executive Summary)

Trên thị trường chứng khoán Việt Nam (đặc biệt là sàn HOSE với quy mô lô tối thiểu 100 cổ phiếu và bước giá biến đổi theo mệnh giá), nhà đầu tư cá nhân nâng cao, chuyên viên môi giới tư vấn (broker) và chuyên viên phân tích thường gặp ba khoảng trống thông tin nghiêm trọng:

1. **Ảo giác thanh khoản từ giá khớp gần nhất & giả định hồi sổ lý tưởng:** Khi đặt lệnh quy mô lớn (`500 triệu – 5 tỷ VND`), chi phí thực tế không nằm ở giá khớp gần nhất mà nằm ở việc *quét xuyên qua 3 mức giá hiển thị trên sổ lệnh (Order Book)* và độ trễ hồi phục sổ lệnh giữa các đợt chia nhỏ lệnh (TWAP). Nếu giả định sổ lệnh hồi phục 100% giữa các đợt, mô hình chỉ cho ra **cận dưới lý tưởng** thay vì chi phí khớp tuần tự trên sổ lệnh biến động thật theo thời gian.
2. **Nhiễu cảnh báo thanh khoản nội ngày & thiếu ngưỡng giám sát cá nhân hóa:** Độ rộng chênh lệch giá mua/bán (spread) và độ sâu sổ lệnh trên HOSE biến thiên theo hình chữ U trong phiên và phân hóa mạnh giữa nhóm VN30 với nhóm Midcap thanh khoản mỏng. Ngưỡng cố định gây báo động giả hàng loạt, trong khi nhà quản trị rủi ro vẫn cần đặt thêm các *luật cảnh báo thủ công theo khẩu vị riêng* (ví dụ `LHS < 10`, `σ > 50 bps`, `Room < 10%`).
3. **Điểm mù tốc độ rút cạn Room ngoại & kiểm chứng ngoài giờ giao dịch:** Chỉ xem `% room còn lại` tại một thời điểm không cho biết room đang cạn nhanh hay chậm so với trung bình 10 phiên gần nhất (`MA10`), cũng như không dự phóng được số giờ/phiên còn lại trước khi chạm ngưỡng nguy kịch (`10%`, `5%`, `0%`). Đồng thời, khi thuyết trình ngoài giờ giao dịch HOSE hoặc khi thiếu khóa API trực tiếp, hệ thống cần khả năng phát lại nguyên bản luồng RAW từng gói tin qua Server-Sent Events (SSE) để quan sát trọn vẹn pipeline nhập – bẫy dữ liệu – cập nhật sổ DOM – kích hoạt cảnh báo.

**NeoScope** giải quyết trực diện các vấn đề trên bằng một bàn làm việc phân tích **chỉ đọc (read-only)** theo kiến trúc Full-Stack (Express + React/TypeScript/Recharts/Plotly trên `:3000`, song hành cùng Python CLI/Pipeline `src/neoscope/`), tích hợp lớp logic tài chính định lượng gồm:
- **Chỉ số sức khỏe thanh khoản tổng hợp LHS (0–100)** từ 5 cấu phần vi cấu trúc (`tightness`, `depth`, `immediacy`, `stability`, `balance`), kèm **What-If Sandbox** đo độ ổn định thứ hạng qua Spearman $\rho$, và **Heatmap Thanh khoản & Watchlist mật độ cao** theo giao diện dark neon-tech 3D chuẩn TradingView/FireAnt.
- **Mô hình Implementation Shortfall (IS), So sánh 2 phiên & Bộ mô phỏng TWAP Replay Tuần tự + Batch Benchmark (`runTwapSequentialReplay`, `POST /api/execution/twap-batch`):** So sánh trực tiếp **Cận dưới lý tưởng (hồi phục 100%)** với **Khớp tuần tự qua các snapshot thật $t_0 + i\cdot\Delta t$ ($\Delta t \in \{15\text{s}, 30\text{s}, 60\text{s}\}$)** tại từng thời điểm đơn lẻ hoặc **Batch Benchmark đa thời điểm (30–50 mẫu đều trong `LO_AM`/`LO_PM` cho cả VN30 và Midcap mỏng)** xuất thống kê phân phối `replenishmentGapBps` (trung vị, `p90`, tỷ lệ chưa khớp hết); kèm **So sánh trực quan 2 phiên giao dịch** và xuất **Execution Playbook (.md/.csv)**.
- **Hệ thống cảnh báo hai tầng (Adaptive MAD + Custom Alerts):** Kết hợp cảnh báo thống kê bền vững theo khung 15 phút (`Robust MAD Z-score` với `persistence_n = 3`) với mô-đun **Cảnh báo tùy chỉnh (`Cảnh báo tùy chỉnh`)** cho phép tự cấu hình ngưỡng (`LHS`, `σ 1m`, `Spread`, `Depth`, `|OBI|`, `Room %`), lưu `localStorage`, quét tức thời qua `POST /api/alerts/custom-eval`, hiển thị bảng vi phạm tách biệt và gắn cầu nối `Mô phỏng →` sang chính thời điểm vi phạm.
- **Theo dõi Dòng tiền ngoại & Tốc độ cạn Room (`Foreign Flow & Room Tracker` + `Room Exhaustion Alert`):** Kết hợp chuỗi dòng tiền ròng nội ngày và 10 phiên gần nhất đối chiếu **MA10 (`netFlowMa10Vnd`, `absNetFlowMa10Vnd`)**, tính **tốc độ tiêu thụ room (`đpt/giờ`, `cổ phiếu/giờ`)**, gia tốc cạn room và thời gian dự kiến chạm ngưỡng `10% / 5% / 0%`. Theo chuẩn `README.md`, luồng SSI trích xuất trực tiếp `buy_value`/`sell_value` lũy kế khi được xác nhận (**`CONFIRMED`**, như phiên `2026-11-27_MERGED`) và tự động quy đổi từ biến động room còn lại **`DERIVED_ROOM = -Δf_remain × Mid`** trên các phiên chỉ stream room (`2026-11-19` → `2026-11-26`).
- **Đối chiếu đa nguồn tự động (`Cross-Source Reconciliation`: WS Curated vs REST `DailyOHLCHistory`) & Luồng Tin tức Thị trường Realtime SSE:** Tab *Dữ liệu & chất lượng* đối chiếu giá cuối phiên và tổng KL tích lũy từ WS curated với thanh DailyOHLC chính thức từ SSI REST (`Δ Price bps`, `% Volume Coverage`); tab *Tin tức* (`NewsPanel`) thu thập RSS tài chính Việt Nam đẩy liên tục qua SSE (`/api/news/stream` mỗi 30 giây), hiển thị huy hiệu tâm lý 25 tiêu đề mới nhất, lọc đa chuyên mục (`Vĩ mô`/`Doanh nghiệp`/`Thị trường`), tìm kiếm tức thời theo từ khóa/mã CK và biểu đồ **Xu hướng tâm lý 7 ngày (Recharts)**.

Trên tập kiểm chứng mô phỏng 10 phiên (`216,165` snapshot làm sạch, `1,200` lệnh OOS qua 5 folds), mô hình `full` đạt **MAE `1.92 bps`** (`-1.73 bps` ở nhóm `beyond_book`, PI90 `89.2%`). Đặc biệt, trên **6 phiên `LIVE_SSI` HOSE thật (`2026-11-19` → `2026-11-27`, `327,002` snapshots chuẩn hóa VND, `960` lệnh OOS qua 4 folds)**, mô hình `full` đạt **MAE tổng thể `1.36 bps`** (so với `1.72 bps` của `ladder_only` và `17.97 bps` của `naive_mid`), giảm sai số **`-2.19 bps`** trên tập **vượt sổ** (`n = 155`, CI95 bootstrap `[-2.65, -1.88] bps`), PI90 đạt **`85.8%`** (`[79.4%, 90.4%]`), LHS Forward IC **`-0.636`**, và bộ **164 ca kiểm thử đơn vị TypeScript (`npm test`) đạt `164/164 PASS`** với 0 lỗi biên dịch hoặc trình duyệt.

---

## 2. Bối cảnh và phát biểu bài toán

### 2.1. Vấn đề tài chính có thật tại Việt Nam
Tại HOSE, sổ lệnh công khai chỉ hiển thị tối đa **3 mức giá mua/bán tốt nhất**. Trong các pha thị trường biến động mạnh (tin vĩ mô, bùng nổ thanh khoản, rút thanh khoản đột ngột cuối phiên chiều hoặc áp lực bán khối ngoại kéo dài), khoảng cách giữa *"giá nhìn thấy trên bảng"* và *"VWAP thực tế nhận được khi đi lệnh"* tăng phi tuyến trên các cổ phiếu midcap như `PDR`, `DIG`, `NLG`, `HCM` so với nhóm trụ VN30 như `HPG`, `VCB`, `FPT`, `SSI`.

Ngoài ra, khi chia nhỏ lệnh lớn thành nhiều đợt (TWAP), giả định sổ lệnh hồi phục tức thì 100% giữa các đợt thường quá lạc quan ở nhóm thanh khoản mỏng: phần khối lượng không khớp hết ở đợt trước phải cộng dồn sang đợt sau trong điều kiện thanh khoản thực tế có thể tiếp tục co hẹp.

### 2.2. Đối tượng người dùng mục tiêu & quyết định cần hỗ trợ
- **Chuyên viên môi giới / Tư vấn giao dịch tổ chức nhỏ:** Cần định lượng minh bạch cho khách hàng *sự khác biệt giữa cận dưới lý tưởng và TWAP tuần tự trên sổ lệnh thật theo từng bước thời gian $\Delta t = 15\text{s}/30\text{s}/60\text{s}$*, đồng thời cộng gộp đủ phí CTCK (`0.15%`) và thuế bán (`0.10%`) trước khi thực hiện lệnh.
- **Nhà đầu tư chủ động / Chuyên viên phân tích vi cấu trúc:** Cần theo dõi tốc độ rút cạn room ngoại so với nền `MA10`, thiết lập nhanh các ngưỡng cảnh báo cá nhân (`LHS < 10`, `σ > 50 bps`, `Room < 10%`), kiểm chứng xem cảnh báo có thực sự kéo theo giãn spread hay bốc hơi độ sâu (Post-Alert Event Study), và tái hiện toàn bộ quá trình xử lý RAW stream phục vụ kiểm toán/bảo vệ đồ án.

---

## 3. Thiết kế giải pháp & Ma trận 6 bậc Bloom

### 3.1. Nguyên tắc thiết kế (Định hướng giá trị tài chính trước công nghệ)
1. **Cô lập nguồn dữ liệu & bảo vệ hợp đồng dữ liệu (Data Provenance Gate):** Giao diện gắn nhãn tường minh `DỮ LIỆU MÔ PHỎNG · SYNTHETIC` khi chạy bộ sinh kiểm chứng, tách riêng đường dẫn `LIVE_SSI` / `LIVE_NEO`. Với `SSI`, hệ thống gắn nhãn provenance minh bạch cho dòng vốn ngoại: dùng **`CONFIRMED`** khi nguồn trả counter `buy_value`/`sell_value` lũy kế xác nhận (như `2026-11-27_MERGED` và REST summary) và tự động quy đổi **`DERIVED_ROOM = -Δf_remain × Mid`** trên các phiên chỉ có `f_remain`, không trộn lẫn đơn vị 1000× cũ hay điền số giả.
2. **Tách chế độ trong sổ (`in_book`) và vượt sổ (`beyond_book`) & Khớp tuần tự vs Lý tưởng:** Không dùng lệnh nhỏ nằm gọn trong 3 mức để thổi phồng độ chính xác mô hình; đồng thời đặt phép so sánh trực diện **Cận dưới lý tưởng (100% hồi phục)** cạnh **TWAP Replay tuần tự** trên snapshot thật.
3. **Liên thông quyết định theo ngữ cảnh:** Mọi màn hình đều nối mạch — từ *Live RAW Stream Replay SSE* & *Watchlist tổng quan* → *Foreign Flow MA10 & Room Exhaustion Alert* → *Custom Alerts & MAD Event Study* → nút `Mô phỏng →` nhảy thẳng tới đúng `ts_ms` trên *TWAP Replay & Almgren-Chriss Execution*.

### 3.2. Ma trận đáp ứng đầy đủ 6 bậc thang đo tư duy Bloom (10/10 Readiness)
- **Bậc 1 (Nhớ — Remember):** Chuẩn hóa schema dữ liệu HOSE, giữ nguyên RAW bất biến (`JSONL.gz`) + manifest SHA-256, bảo mật khóa API qua `process.env`, Từ điển Dữ liệu đầy đủ và Bảng thuật ngữ `?`.
- **Bậc 2 (Hiểu — Understand):** Tự động diễn giải trạng thái phiên bằng văn bản định lượng, trực quan hóa đường cong thanh khoản nội ngày chữ U (Effective vs Quoted Spread 15 phút) và bản đồ 12 cờ chất lượng dữ liệu.
- **Bậc 3 (Áp dụng — Apply):** Thu thập & thăm dò song song SSI + NEO (`GET /stock/stockDetail`), **đối chiếu WS Curated vs REST DailyOHLC**, **phát lại luồng RAW SSE (`5× / 20× / 50×`)** qua 4 trạm xử lý, nhận luồng **Tin tức RSS SSE (`/api/news/stream`)**, tính 5 cấu phần LHS, biến động $\sigma$ và lọc tín hiệu tức thời.
- **Bậc 4 (Phân tích — Analyze):** Phát hiện bất thường Robust Z-score (MAD 15 phút), **So sánh trực quan 2 phiên giao dịch** trong Buồng thực thi, chạy **Cảnh báo tùy chỉnh**, tính **Liquidity Beta Commonality**, kiểm tra **Portfolio Stress Check**, phân tích dòng tiền ngoại đối chiếu **MA10**, và theo dõi **Xu hướng tâm lý tin tức 7 ngày (Recharts)**.
- **Bậc 5 (Đánh giá — Evaluate):**
  - Đánh giá **Cross-Source Reconciliation (`GET /api/data-quality/reconciliation`)**: tự động đối chiếu giá đóng cửa (`Δ Price bps`) và tỷ lệ phủ khối lượng (`% Volume Coverage`) giữa WS curated và thanh `DailyOHLCHistory` chính thức từ SSI REST.
  - Đánh giá **Batch TWAP Benchmark đa thời điểm (`POST /api/execution/twap-batch`)**: chạy 30–50 mẫu đều trong `LO_AM`/`LO_PM` cho nhóm VN30 & Midcap mỏng, thống kê phân phối `replenishmentGapBps` (trung vị, `p90`, tỷ lệ chưa khớp hết) để kết luận định lượng khi nào chia nhỏ lệnh bị phản tác dụng.
  - Đánh giá **tốc độ cạn room ngoại (`Room Exhaustion Alert`)** (`đpt/giờ`, `cp/giờ`, gia tốc, ngưỡng `10%/5%/0%`), *walk-forward folds*, *cluster bootstrap*, Calibration `50–95%`, *Post-Alert Event Study*, và *Chaos Fault Injection Lab*.
- **Bậc 6 (Sáng tạo — Create):** Thiết kế **What-If Sandbox** trọng số LHS, **Biên tối ưu Almgren-Chriss (`1/2/4/8/12` đợt)** & Batch Benchmark với xuất **Execution Playbook (.md/.csv)**, **Alert Rule & Threshold Lab** (`neoscope.alert_protocol.v1` JSON), và trình dựng **Cảnh báo tùy chỉnh** (`localStorage`).

---

## 4. Khai thác NEO API, SSI FastConnect & Phát lại luồng Streaming (SSE)

### 4.1. Hợp đồng dữ liệu song song (Dual-Provider Adapter)
Theo quy định đề bài cho phép dùng **SSI FastConnect API** thay thế hoàn toàn khi VPBankS NEO API gặp gián đoạn, NeoScope duy trì kiến trúc **Dual-Provider Adapter** cấu hình trong `config/settings.yaml`:
- **Nguồn chính hiện hành (`LIVE` — được giảng viên chấp thuận thay thế):** `SSI FastConnect API v3` (`https://api.ssi.com.vn`, WebSocket `wss://stream.ssi.com.vn/ws/v3`), gồm OAuth2 (`POST api/v3/Market/AccessToken`), `Securities`, `DailyOHLCHistory` và các kênh streaming (`ssi_quote`, `ssi_trade`, `ssi_room`, `ssi_market`, `ssi_indexsummary`).
- **Nguồn dự phòng / đối ứng theo đề bài (`NEO`):** `VPBankS NEO API` (`https://external.vpbanks.com.vn/auth/token`, REST `https://neoapi.vpbanks.com.vn/neo-api/` với endpoint `GET /stock/stockDetail`, WebSocket `wss://neoapi.vpbanks.com.vn/stock-stream/broker`), xử lý các kênh `stockInfo`, `marketInfo`, `marketVolume`, `marketSession`.
- **Cơ chế Live Probe thực tế (`POST /api/provider/probe`):** Hỗ trợ thăm dò trực tiếp **SSI FastConnect** (AccessToken + Securities), **VPBankS NEO API** (Auth token + `GET /stock/stockDetail`), hoặc chạy kiểm tra song song (`BOTH`) mà không lộ bất kỳ secret nào ra frontend.

| Hạng mục hợp đồng | VPBankS NEO API (Thiết kế gốc) | SSI FastConnect v3 (Thay thế chính thức) | Chuẩn hóa Canonical trong NeoScope |
|---|---|---|---|
| Xác thực & Probe | Bearer Token + REST `GET /stock/stockDetail` | OAuth2 AccessToken (`POST AccessToken`) + `Securities` | Chỉ giữ trong `process.env` server-side |
| Streaming Real-time | `stockInfo, marketInfo, marketVolume, marketSession` | `ssi_quote, ssi_trade, ssi_room, ssi_market, ssi_indexsummary` | Ghi RAW `JSONL.gz` + SHA-256 manifest + SSE Replay |
| Đơn vị giá chào sổ | VND (có chuỗi `ATO/ATC`) | Nghìn VND trên quote (`scaleUnit`), VND trên trade | Nhân `1,000` về VND chuẩn; `ATO/ATC` → `null` + cờ |
| Room & Dòng vốn ngoại | Room ngoại + dòng tiền nếu có | `currentRoom / totalRoom` + `buy_value / sell_value` (trên `ssi_room`) | Ngưỡng `<20%/10%/5%` + `MA10`; trạng thái **`CONFIRMED`** (counter lũy kế) & **`DERIVED_ROOM = -Δf_remain × Mid`** |
| Rate Limit & An toàn | Theo hạn mức NEO | `5 requests/giây` (`TokenBucketLimiter`) | Backoff lũy tiến + **0 endpoint đặt lệnh thật** |

### 4.2. Chuẩn hóa 12 "bẫy dữ liệu" & Trình phát lại Luồng RAW thời gian thực qua SSE
Để phục vụ trình diễn/bảo vệ đồ án ngay cả khi **sàn HOSE đóng cửa hoặc không có API key trực tiếp**, NeoScope bổ sung endpoint **`GET /api/stream/replay`** (`server/rawReplay.ts`) đọc tuần tự từng dòng nén từ `data/raw/<session>/stockInfo.jsonl.gz` ở tốc độ **`5× / 20× / 50×`** (hỗ trợ tạm dừng, đổi mã, chọn phiên RAW), phát liên tục qua **Server-Sent Events (SSE)** qua 4 trạm xử lý trên giao diện Tổng quan:
1. **Trạm 1 — Gói tin RAW gốc (`rawSnippet`):** Hiển thị nguyên bản `seq`, `arrival_ts` (`Asia/Ho_Chi_Minh UTC+7`), giá/khối lượng chưa chuẩn hóa.
2. **Trạm 2 — Chuẩn hóa & 12 Bẫy dữ liệu (`RawTrapFlag`):** Tự động gắn cờ thời gian thực cho `ATO_ATC`, `NULL_FIELD`, `PARSE_FAIL`, `DUPLICATE` (khử trùng lặp cửa sổ trượt MD5), `OUT_OF_ORDER`, `LATE_ARRIVAL`, `COUNTER_RESET`, `STALE_GAP` (`>30s`), `CROSSED_BOOK`, `BEYOND_BAND`, `MISSING_LEVEL`, `NO_BOOK`.
3. **Trạm 3 — Cập nhật Sổ lệnh DOM 3 mức (`bids` / `asks`):** Hiển thị tức thì 3 bước giá mua/bán, thanh khối lượng tương đối, `mid`, `spread_bps` và `OBI`.
4. **Trạm 4 — Kích hoạt Cảnh báo MAD Streaming (`persistence_n = 3`):** Khi đồng thời vượt ngưỡng bền vững trong luồng đang phát, hệ thống bật Toast/Log cảnh báo `SPREAD_WIDEN`, `DEPTH_EVAPORATION`, `OBI_EXTREME` hoặc `TRADE_BURST`.

---

## 5. Logic tài chính & mô hình định lượng

### 5.1. Chỉ số sức khỏe thanh khoản LHS (Liquidity Health Score, 0–100)
Trên cửa sổ trailing 15 phút (`bars` tần suất 60 giây), mỗi cổ phiếu $i$ được chấm điểm theo 5 cấu phần chuẩn hóa hạng (percentile rank trong tập chuẩn tham chiếu):
1. **Độ chặt (`tightness`):** Nghịch đảo $\text{spread\_bps} = \frac{\text{ask}_1 - \text{bid}_1}{\text{mid}} \times 10^4$.
2. **Độ sâu (`depth`):** Tổng giá trị niêm yết 3 mức tốt nhất ở hai phía bid/ask (`depth_bid_vnd + depth_ask_vnd`).
3. **Tính tức thời (`immediacy`):** Nghịch đảo Amihud Illiquidity $\text{ILLIQ} = \frac{|r_{1\text{m}}|}{\text{Volume\_VND}}$.
4. **Độ ổn định (`stability`):** Nghịch đảo độ biến động spread trong cửa sổ 15 phút.
5. **Độ cân bằng (`balance`):** Nghịch đảo $|\text{OBI}|$, với:
   $$\text{OBI} = \frac{\sum_{k=1}^{3} V^{\text{bid}}_k - \sum_{k=1}^{3} V^{\text{ask}}_k}{\sum_{k=1}^{3} V^{\text{bid}}_k + \sum_{k=1}^{3} V^{\text{ask}}_k} \in [-1, 1]$$

Trong **What-If Sandbox**, người dùng thay đổi trọng số $\{w_1,\dots,w_5\}$ (hoặc chọn preset *Lướt sóng nhanh*, *Đi lệnh lớn Block*, *Phòng thủ ổn định*) và theo dõi ngay lập tức **tương quan thứ hạng Spearman $\rho$**.

### 5.2. Implementation Shortfall, Biên Almgren-Chriss & TWAP Replay Tuần tự trên sổ lịch sử
Kế thừa Perold (1988) và Almgren et al. (2005), chi phí kỳ vọng của lệnh quy mô $Q$ tại $t_0$ gồm:
1. **Quét sổ tất định 3 mức (`ladder_only`):** Khớp vào các mức giá chào trên sổ lệnh hiện hữu ($\text{coverage} = \min(1, V_{\text{vis}} / Q)$).
2. **Phần dư vượt sổ (`beyond_book`):** Với $u = 1 - \text{coverage} > 0$, thời gian dự kiến $\tau_s$ (chặn bởi $H = 180\text{s}$, tỷ lệ tham gia $\rho_{\text{part}}$):
   - *Drift có hướng:* $E_{\text{unfilled}} = \text{side} \cdot \kappa_{\text{fold}} \cdot \text{OBI}_0 \cdot \tau_s$
   - *Bất định thời điểm:* $\sigma_{\text{exec}} = Y_{\text{fold}} \cdot \sigma_{1\text{m}} \cdot \sqrt{\tau_s / 60} \cdot u$ → khoảng dự báo 90% $[E[\text{IS}] - 1.6449\,\sigma_{\text{exec}}, \; E[\text{IS}] + 1.6449\,\sigma_{\text{exec}}]$.

**Biên tối ưu Almgren-Chriss (`1/2/4/8/12` đợt):**
$$\min_{K \in \{1,2,4,8,12\}} \; J(K) = \underbrace{E[\text{IS}(q_K, r_{\text{rep}})] + \text{Fee}(\text{CTCK}) + \text{Tax}}_{\text{Chi phí All-in (bps)}} + \underbrace{\lambda \cdot \sigma_{1\text{m}} \cdot \sqrt{\frac{T_K}{3}}}_{\text{Phạt rủi ro thời gian (bps)}}$$
tương tác qua 4 thanh trượt: Phí CTCK (`0.10%–0.35%`), Tỷ lệ tham gia (`5%–30%`), Hệ số hồi sổ $r_{\text{rep}}$ (`40%–100%`), Hệ số ngại rủi ro $\lambda$ (`0.00–2.00`).

**Nâng cấp cốt lõi: Bộ mô phỏng TWAP Replay Tuần tự trên Sổ lệnh Lịch sử (`server/twapReplayMath.ts` + `POST /api/execution/twap-replay`):**
Thay vì giả định sổ lệnh hồi phục 100% giữa các đợt (vốn chỉ là cận dưới lý tưởng), `runTwapSequentialReplay` thực thi từng đợt $i = 0, \dots, K-1$ tại chuỗi thời điểm thực tế $t_i = t_0 + i\cdot\Delta t$ ($\Delta t \in \{15\text{s}, 30\text{s}, 60\text{s}\}$):
- Khớp vào snapshot lịch sử gần nhất không vượt quá $t_i$ (nếu trùng cùng snapshot với đợt trước do dữ liệu thưa, áp dụng cơ chế tiêu hao sổ lệnh hiện hữu *same-snapshot depletion guard* để tránh đếm trùng thanh khoản).
- Phần khối lượng chưa khớp ở đợt $i$ được cộng dồn vào `carryOutQty` sang đợt $i+1$, tính giá VWAP gia quyền thực hiện theo từng đợt (`sliceTrace`) và `sequentialIsBps` so với $P_{\text{mid},0}$.
- Định lượng trực tiếp **Khoảng cách hồi sổ (`replenishmentGapBps = sequentialIsBps - idealizedIsBps`)**, giúp người dùng nhận diện rõ khi nào việc chia quá nhỏ đợt trên cổ phiếu mỏng lại làm tăng rủi ro trôi giá hoặc còn dư khối lượng chưa khớp. Toàn bộ bảng so sánh và trace từng đợt được xuất thẳng vào *Execution Playbook (.md/.csv)*.

### 5.3. Cảnh báo MAD theo khung giờ 15', Event Study & Cảnh báo Tùy chỉnh
- **Tầng 1 — Cảnh báo bất thường thích ứng (`Robust MAD Z-score`):** Chuẩn hóa theo `symbol × bucket 15 phút`:
  $$Z_{\text{MAD}}(x) = \frac{x - \text{median}(x)}{1.4826 \times \text{median}(|x - \text{median}(x)|)}$$
  Kích hoạt khi $|Z_{\text{MAD}}| \ge 3.0$, vượt phân vị $p_{99}$ và bền vững `persistence_n = 3` tick liên tiếp (`cooldown_s = 60s`). Kèm theo **Post-Alert Event Study (`[-5m → +10m]`)** đo $\Delta\text{Spread}$, `% Depth`, và `|log return|` trên cả `SYNTHETIC` và `LIVE`.
- **Tầng 2 — Cảnh báo tùy chỉnh (`Cảnh báo tùy chỉnh`, `src/lib/customAlerts.ts` + `POST /api/alerts/custom-eval`):** Cho phép người dùng tự tạo, bật/tắt, xóa hoặc chọn nhanh preset (`+ LHS < 10`, `+ σ > 50 bps`, `+ Room < 10%`) trên 6 chỉ số (`lhs`, `volatility_bps`, `spread_bps`, `depth_vnd`, `abs_obi`, `foreign_remain_pct`) cho toàn danh mục (`ALL`) hoặc từng mã cụ thể. Quy tắc lưu bền vững trên trình duyệt (`localStorage`), tự động quét qua `bars` (1m) và `snapshots` (5s) của phiên đang chọn, và hiển thị trong **bảng vi phạm riêng biệt** (`#custom-alerts-violations-table`) kèm độ lệch chi tiết và nút `Mô phỏng →`.

### 5.4. Theo dõi Dòng tiền ngoại, Đường MA10 & Cảnh báo Cạn Room (`Foreign Flow & Room Tracker`)
Nhằm đáp ứng trọn vẹn bậc **Đánh giá (Evaluate)** của thang Bloom:
- **Chuỗi đa phiên & Trung bình trượt 10 phiên (`server/foreignHistoryMath.ts` + `GET /api/foreign/history`):** Tổng hợp tối đa 10 phiên lịch sử (`remainShares`, `remainPct`, `remainValueVnd`, `dailyRoomDeltaPctPts`, `foreignNetVnd`, `foreignSharePct`) và tính **`netFlowMa10Vnd`**, **`absNetFlowMa10Vnd`**, **`roomDeltaMa10PctPts`** cùng chuỗi phiên mua/bán ròng liên tiếp.
- **Cảnh báo Cạn Room Ngoại (`computeRoomExhaustionAlert` trong `src/lib/foreignFlow.ts`):** Đo lường chính xác **tốc độ tiêu thụ room** trong phiên (`decaySpeedPctPtsPerHr` theo `đpt/giờ` và `decaySpeedSharesPerHr` theo `cp/giờ`), gia tốc biến động gần nhất (`recentAccelPctPtsPerHr` → `ACCELERATING / STEADY / DECELERATING / REFILLING`), phân loại 7 trạng thái (`EXHAUSTED / CRITICAL / WARNING / WATCH / STABLE / REFILLING / NO_DATA`) và ước tính thời gian/số phiên HOSE (`4.5 giờ/phiên`) chạm ngưỡng **`10%`**, **`5%`**, và **`0%`**.
- **Tính tương đương dòng vốn ngoại trên SSI (`CONFIRMED` & `DERIVED_ROOM` theo `README.md`):** Khi SSI stream/REST cung cấp counter `foreignBuyValue`/`foreignSellValue` lũy kế hợp lệ (ví dụ phiên `2026-11-27_MERGED`), hệ thống dùng chênh lệch đơn điệu làm dòng tiền xác nhận (`CONFIRMED`). Khi phiên lịch sử chỉ có trường `f_remain` (các phiên `2026-11-19` → `2026-11-26`), hệ thống tự động tính `d_f_net_val = -Δf_remain × Mid` (`DERIVED_ROOM`) và công bố rõ nhãn provenance trên UI.

---

## 6. Kiến trúc hệ thống, Từ điển Dữ liệu & Quy trình xử lý

Hệ thống NeoScope vận hành theo mô hình **Full-Stack 7 tầng**, cô lập hoàn toàn tầng thu thập RAW, tầng chuẩn hóa Curated Parquet, máy chủ API bảo mật `:3000` và giao diện neon-tech 3D chuẩn TradingView/FireAnt gồm **8 màn hình chuyên biệt** (kèm logo nến Nhật Bull/Bear neon cách điệu và heatmap mật độ cao):

```text
[1] Ingestion (SSI FastConnect v3 Primary / VPBankS NEO Backup / Synthetic Seed / RSS News)
       │  TokenBucket 5 req/s · OAuth2 server-side · SSRF guard · Zero order-entry
       ▼
[2] Immutable RAW Archive (`data/raw/<NAMESPACE>/*.jsonl.gz` + SHA-256 `manifest.json`)
       │  └─▶ Live SSE Replay (`GET /api/stream/replay` @ 5× / 20× / 50×) + News SSE (`/api/news/stream`)
       ▼
[3] Canonical Normalizer & Quality Gate (`scaleUnit ×1000`, `ATO/ATC→null`, 12 trap flags)
       │
       ▼
[4] Curated Parquet Lake & Cross-Source Reconciliation (WS Curated vs SSI REST `DailyOHLCHistory`)
       │
       ▼
[5] Quantitative Engines (`LHS`, `MAD & Custom Alerts`, `IS + Sequential & Batch TWAP`, `Session Compare`, `Foreign MA10`)
       │
       ▼
[6] Express API Proxy (:3000) (REST + 3 SSE Streams, never leaks secrets)
       │
       ▼
[7] Interactive React + Recharts + Plotly Workbench (8 Tabs · Heatmap · News 7D Trend · Audit Export)
```

### 6.0. Các nhóm API Endpoint chính của Express Server (`server.ts`)
- **Tổng quan & Phiên:** `/api/health`, `/api/bootstrap`, `/api/trends`, `/api/session/:date`, `/api/tape/:date/:symbol`, `/api/stream/replay` (SSE), `/api/realtime/stream` (SSE), `/api/realtime/control`.
- **Thanh khoản & Dòng tiền ngoại:** `/api/liquidity/profile`, `/api/liquidity/price-tiers`, `/api/liquidity/lhs-history`, `/api/foreign/history`, `/api/portfolio/stress`.
- **Thực thi, So sánh phiên & TWAP Benchmark:** `/api/execution/timestamps`, `/api/execution/estimate`, `/api/execution/estimate-live`, `/api/execution/compare-sessions`, `/api/execution/simulate`, `/api/execution/twap-replay`, `/api/execution/twap-batch`.
- **Cảnh báo & Event Study:** `/api/alerts/custom-eval`, `/api/alerts/lab`, `/api/alerts/context`, `/api/alerts/spread-2sigma`, `/api/alerts/event-study`.
- **Tin tức Thị trường Realtime & Tâm lý:** `/api/news`, `/api/news/refresh`, `/api/news/health`, `/api/news/sources`, `/api/news/stream` (SSE).
- **Kiểm chứng, Đối chiếu đa nguồn & Kiểm toán:** `/api/validation/extra`, `/api/data-quality/reconciliation`, `/api/live-status`, `/api/live-sync`, `/api/provider/status`, `/api/provider/probe`, `/api/provider/rest-context`, `/api/system/chaos-demo`, `/api/system/self-check`, `/api/system/audit-evidence`.

*(Xem **Phụ lục A** cho Từ điển Dữ liệu Đầy đủ các bảng Parquet, Results JSON và Payload Web API mới).*

### 6.1. Quy trình demo 8 màn hình cho người chấm
1. Khởi chạy Full-Stack Workbench: `npm install && npm run dev`, truy cập `http://localhost:3000`.
2. Trên **Tổng quan**, bật **Phát lại Luồng RAW (SSE)** ở tốc độ `20×` để quan sát trực tiếp luồng dữ liệu 4 trạm, kiểm tra **Heatmap Watchlist mật độ cao** và **Foreign Flow MA10 & Room Exhaustion Alert**.
3. Trên **Thanh khoản**, kiểm tra What-If Sandbox (Spearman $\rho$), **Heatmap Thanh khoản đa tầng**, Liquidity Beta, Portfolio Stress Check và Foreign Room Radar đa phiên.
4. Trên **Mô phỏng chi phí**, dùng **So sánh trực quan 2 phiên giao dịch**, so sánh Biên tối ưu Almgren-Chriss với **TWAP Replay Tuần tự ($t_0 + i\cdot\Delta t$)**, chạy **Batch TWAP Benchmark đa thời điểm (30–50 mẫu `LO_AM`/`LO_PM`)** và xuất *Playbook* `.md`.
5. Trên **Cảnh báo**, tạo hoặc kích hoạt nhanh luật **Cảnh báo tùy chỉnh** (`+ LHS < 10`, `+ σ > 50 bps`), quan sát bảng vi phạm riêng biệt và nhấn `Mô phỏng →` sang buồng thực thi.
6. Trên **Tin tức**, quan sát luồng **SSE Trực tiếp · Tự động mỗi 30s**, **Biểu đồ Recharts xu hướng tâm lý 7 ngày**, huy hiệu tâm lý 25 tiêu đề, lọc đa chuyên mục (`Vĩ mô`/`Doanh nghiệp`/`Thị trường`) và ô tìm kiếm tức thời theo từ khóa/mã CK.
7. Trên **Kiểm chứng ngoài mẫu** & **Dữ liệu & chất lượng**, kiểm tra Calibration `50–95%`, Failure Cases, bảng **Cross-Source Reconciliation (WS Curated vs REST DailyOHLC)**, chạy **Dual API Probe (SSI + NEO)**, **Chaos Lab**, và tải `neoscope_audit_evidence.json`.

---

## 7. Bảo mật, quản lý khóa & tuân thủ API có trách nhiệm

1. **Quản lý khóa hoàn toàn qua biến môi trường (`.env`, không commit secret):** Với SSI FastConnect v3 dùng `SSI_API_KEY`, `SSI_API_SECRET`; với NEO dự phòng dùng `NEO_USERNAME`, `NEO_PASSWORD`. Tất cả chỉ tồn tại trong `process.env` phía server; `.env.example` chỉ giữ tên biến mẫu.
2. **Giao diện không nhập và không trả về khóa thô:** `GET /api/provider/status` chỉ trả về cờ boolean (`hasSsiApiKey`, `hasSsiSecret`, `neoBackupReady`), URL công khai và rate limit. `POST /api/provider/probe` trả về mã trạng thái HTTP, độ trễ (ms) và thông báo chẩn đoán an toàn, không rò rỉ token.
3. **Tuân thủ giới hạn tần suất (Responsible Rate Limiting):** Mọi request qua `TokenBucket` mặc định **`5 req/s`**, timeout `20s`, tối đa `3` lần retry với backoff (`1.0s`), bộ đệm hữu hạn `10,000` thông điệp.
4. **Phạm vi chỉ đọc (Read-only Market Data):** Không gọi bất kỳ endpoint đặt lệnh thật nào; mọi thao tác khớp lệnh trong NeoScope là mô phỏng trên dữ liệu lịch sử hoặc sổ lệnh chụp lại.

---

## 8. Kết quả thực nghiệm & kiểm chứng

Các số liệu định lượng dưới đây trích xuất trực tiếp từ `data/results/summary.json` (tập kiểm chứng chuẩn với `seed = 20261117`, `config_hash = 04c3812c60446fad`):

### 8.1. Quy mô làm sạch & truy vết dữ liệu
- **Dữ liệu mô phỏng:** `10` phiên (`2026-11-03` đến `2026-11-16`), chia thành `5` phiên tích lũy khởi tạo và `5` phiên kiểm thử ngoài mẫu (`2026-11-10` đến `2026-11-16`).
- **Danh mục 8 mã HOSE:** Nhóm VN30 thanh khoản lớn (`HPG`, `VCB`, `FPT`, `SSI`) và nhóm Midcap mỏng (`PDR`, `DIG`, `NLG`, `HCM`).
- **Chất lượng dữ liệu qua pipeline:** Tổng cộng **`217,049`** bản ghi RAW → **`216,165`** bản ghi Curated sạch (đã nhận diện và loại bỏ chính xác **`884`** bản ghi trùng lặp).
- **6 phiên `LIVE_SSI` HOSE thực tế đã thu thập (`2026-11-19` → `2026-11-27`):** Gồm `2026-11-19`, `2026-11-20`, `2026-11-23`, `2026-11-25`, `2026-11-26` (stream `stockInfo.jsonl.gz` đã chuẩn hóa đơn vị 1000× sang VND canonical) và `2026-11-27_MERGED` (ghép đa kênh `ssi_quote` + `ssi_trade` + `ssi_room` với `buy_value`/`sell_value` lũy kế). Tổng hợp **984,217 bản ghi RAW → 897,065 bản ghi Curated** (khử **87,152** bản ghi lặp), dựng lại thành **327,002 snapshots 5 giây** và **10,733 bars 1 phút** chuẩn VND (`FPT` ~44–47k VND, `DIG` ~9.4–10k VND), sinh **4,085 cảnh báo MAD** và **14,319 resilience episodes**.

### 8.2. Kết quả kiểm chứng mô hình Implementation Shortfall ngoài mẫu (`SYNTHETIC` vs `LIVE_SSI`)

#### A. Kết quả trên `SYNTHETIC` (`10` phiên · `5` folds OOS · `n = 1,200` lệnh test)
| Mô hình | Tập đánh giá | Số lệnh (n) | MAE (bps) | RMSE (bps) | Bias (bps) |
|---|---|---:|---:|---:|---:|
| **Mô hình đầy đủ (`full`)** | Toàn bộ (`ALL`) | 1,200 | **1.92** | **7.33** | **+0.03** |
| Quét sổ tất định (`ladder_only`) | Toàn bộ (`ALL`) | 1,200 | 2.16 | 8.23 | +1.17 |
| Giá giữa ngây thơ (`naive_mid`) | Toàn bộ (`ALL`) | 1,200 | 17.20 | 21.03 | -16.64 |
| **Mô hình đầy đủ (`full`)** | **Vượt sổ (`beyond_book`)** | 167 | **13.78** | **19.66** | **+0.25** |
| Quét sổ tất định (`ladder_only`) | Vượt sổ (`beyond_book`) | 167 | 15.54 | 22.05 | +8.42 |
| Giá giữa ngây thơ (`naive_mid`) | Vượt sổ (`beyond_book`) | 167 | 27.22 | 31.51 | -23.19 |
| Tất cả (`full` / `ladder_only`) | Trong sổ (`in_book`) | 1,033 | 0.00 | 0.00 | 0.00 |

#### B. Kết quả thực nghiệm trên `LIVE_SSI` (`6` phiên HOSE thật · `4` folds OOS `11-23 → 11-27` · `n = 960` lệnh test)
| Mô hình | Tập đánh giá | Số lệnh (n) | MAE (bps) | RMSE (bps) | Bias (bps) |
|---|---|---:|---:|---:|---:|
| **Mô hình đầy đủ (`full`)** | Toàn bộ (`ALL`) | 960 | **1.36** | **5.35** | **+0.13** |
| Quét sổ tất định (`ladder_only`) | Toàn bộ (`ALL`) | 960 | 1.72 | 6.23 | +0.87 |
| Giá giữa ngây thơ (`naive_mid`) | Toàn bộ (`ALL`) | 960 | 17.97 | 22.98 | -17.36 |
| **Mô hình đầy đủ (`full`)** | **Vượt sổ (`beyond_book`)** | 155 | **8.43** | **13.32** | **+0.79** |
| Quét sổ tất định (`ladder_only`) | Vượt sổ (`beyond_book`) | 155 | 10.67 | 15.52 | +5.40 |
| Giá giữa ngây thơ (`naive_mid`) | Vượt sổ (`beyond_book`) | 155 | 20.78 | 27.14 | -17.01 |
| **Mô hình đầy đủ (`full`)** | VN30 (`large`) / Midcap (`thin`) | 480 / 480 | **0.08 / 2.65** | **0.49 / 7.55** | **+0.03 / +0.23** |

#### C. Đối chiếu trực tiếp `SYNTHETIC` vs `LIVE_SSI` (`data/results/summary.json` & `data/results/SSI/summary.json`)
| Chỉ tiêu kiểm chứng OOS | `SYNTHETIC` (`5` folds OOS) | `LIVE_SSI` (`4` folds OOS · 6 phiên thật) |
|---|---:|---:|
| ΔMAE (`full − ladder_only`, `beyond_book`) | **-1.73 bps** (`CI95 [-2.26, -1.27]`, $p=0.0625$) | **-2.19 bps** (`CI95 [-2.65, -1.88]`, $p=0.125$) |
| ΔMAE (`full − naive_mid`, `ALL`) | **-15.28 bps** (`CI95 [-15.52, -15.04]`) | **-16.61 bps** (`CI95 [-17.02, -16.06]`) |
| Độ phủ PI90 (`beyond_book`) | **89.2%** (149/167, Wilson `[83.6%, 93.1%]`) | **85.8%** (133/155, Wilson `[79.4%, 90.4%]`) |
| LHS Forward IC (15' Forward ILLIQ) | **-0.789** | **-0.636** (`-0.490` → `-0.714`) |
| OBI Sức dự báo 1' (`Q5 − Q1`) | **+4.99 bps** (`-2.35` → `+2.64 bps`) | **+5.83 bps** (`-3.20` → `+2.63 bps`) |
| Resilience chưa phục hồi (`large` / `thin`) | `0.44%` / `0.51%` | `2.70%` / `4.84%` (`11,014` / `3,305` eps) |

- **Kiểm định Bootstrap theo cụm phiên (`5` cụm test, `2,000` lần lặp):** $\Delta\text{MAE}(\text{full} - \text{ladder\_only})$ trên nhóm `beyond_book` đạt **`-1.73 bps`**, CI95 **`[-2.26, -1.27] bps`**, $p = 0.0625$ (âm đều qua cả 5 phiên test: `-0.91` đến `-2.54 bps`). So với `naive_mid` trên toàn bộ mẫu: $\Delta\text{MAE} = \mathbf{-15.28\text{ bps}}$ (`CI95 [-15.52, -15.04] bps`).
- **Độ phủ khoảng dự báo 90%:** Nhóm `beyond_book` (`n = 167`) đạt **`89.2%`** (149/167 lệnh, Wilson CI95 **`[83.6%, 93.1%]`**), bề rộng trung bình `65.83 bps`. Toàn bộ mẫu (`ALL`) đạt `98.5%` do `1,033` lệnh trong sổ có PI bề rộng `0.00 bps`.

### 8.3. Giá trị chỉ số LHS, sức dự báo OBI & Độ nhạy trọng số
- **Tương quan LHS với Forward ILLIQ 15 phút:** Spearman trung bình trên 5 phiên test đạt **`-0.789`** (từ `-0.758` đến `-0.815`).
- **Độ ổn định khi xáo trộn trọng số LHS:** Tương quan Spearman thứ hạng giữ ở mức **`0.956 – 0.974`** trên cả 5 chiều trọng số.
- **Sức dự báo hướng giá 1 phút của OBI (`n = 1,784` mỗi ngũ phân vị):** Đơn điệu tăng từ Q1 ($\overline{\text{OBI}} = -0.334$, **`-2.35 bps`**, $P(\text{tăng}) = 35.5\%$) lên Q5 ($\overline{\text{OBI}} = +0.339$, **`+2.64 bps`**, $P(\text{tăng}) = 44.6\%$).

### 8.4. Hiệu năng cảnh báo bất thường & Phục hồi thanh khoản sau cú sốc
- **Precision / Recall theo nhãn ground-truth:** `DEPTH_EVAPORATION` (`P = 97.8%`, `R = 80.0%`), `TRADE_BURST` (`P = 100.0%`, `R = 60.0%`), `SPREAD_WIDEN` (`P = 95.4%`, `R = 53.3%`), `OBI_EXTREME` (`P = 57.1%`, `R = 70.0%`), `FOREIGN_BURST` (`P = 50.0%`, `R = 90.0%`).
- **Phục hồi độ sâu sau cú sốc khối lượng:** VN30 (`4,540` episodes: median `5.0s`, p90 `10.0s`, chưa phục hồi **`0.44%`**) bền vững hơn Midcap (`4,283` episodes: median `5.0s`, p90 `10.0s`, chưa phục hồi **`0.51%`**).

### 8.5. Kiểm thử phần mềm tự động, Kiểm chứng trình duyệt & Bằng chứng kiểm toán
- **173 ca kiểm thử đơn vị TypeScript (`npm test` via `tsx --test`):** Đạt **`173/173 PASS` (0 fail)**, bao phủ toàn bộ logic toán học, đối chiếu đa nguồn, batch TWAP benchmark, pipeline `LIVE_SSI` tự động walk-forward, tin tức RSS realtime, thông báo cảnh báo qua email & an toàn hệ thống (`reconciliationMath`, `twapBatchBenchmark`, `sessionComparisonMath`, `news`, `newsFilter`, `newsSentiment`, `overviewHeatmap`, `liquidityHeatmapMath`, `liveValidationMath`, `liveResultsBuilder`, `emailAlerts`, `liquidityMath`, `orderBookImbalance`, `symbolSignals`, `watchlistHeatmap`, `bivariateHeatmap`, `liquidityBeta`, `intradayUShape`, `portfolioStress`, `calibrationCurve`, `failureCases`, `alertLab`, `alertEventStudyMath`, `almgrenChrissFrontier`, `twapReplayMath`, `customAlerts`, `rawReplay`, `foreignFlow`, `foreignHistoryMath`, `ssiRest`, `neoProbe`, `chaosDemo`, `systemSelfCheck`, `analytics`, `store`).
- **Biên dịch & Kiểm tra tĩnh:** `npm run build` (`vite build`) và `npm run lint` (`tsc --noEmit`) đều hoàn tất với mã thoát `0` (0 lỗi, 0 cảnh báo).
- **Kiểm chứng trình duyệt thật (`playwright-cli`, `1440×900` & `390×844`):** Đã kiểm tra trực quan cả 8 màn hình trên `SYNTHETIC` và `LIVE_SSI` tại `http://localhost:3000`, xác nhận **0 console error, 0 horizontal overflow**, hiển thị chính xác SSE replay, Foreign Flow MA10 + Room Exhaustion Alert, Heatmap thanh khoản neon-tech, So sánh 2 phiên, Batch TWAP Benchmark, Cross-Source Reconciliation, và tab **Tin tức Realtime SSE + Biểu đồ xu hướng tâm lý 7 ngày (Recharts)**.
- **Bộ kiểm thử Python (`pytest` trong `/neoscope/tests/` — 18 tệp `test_*.py`):** Kiểm thử pipeline Python (`test_alerts.py`, `test_calibration.py`, `test_chaos.py`, `test_execution.py`, `test_lhs.py`, `test_liquidity.py`, `test_microstructure.py`, `test_neo_ws.py`, `test_normalize_traps.py`, `test_rate_limiter.py`, `test_replay.py`, `test_safety.py`, `test_simulator.py`, `test_ssi_adapter.py`, `test_ssi_rest.py`, `test_store_and_bars.py`, `test_synth.py`, `test_validation.py`). *(Ghi chú trung thực: Trong container Node.js đánh giá web hiện tại không cài sẵn Python `pytest`/`pandas`, nên bộ `pytest` cần được chạy lại trong môi trường `.venv` Python địa phương trước khi đóng gói hồ sơ nộp cuối cùng — xem Phụ lục B).*
- **Gói Bằng chứng Kiểm toán (`neoscope_audit_evidence.json`):** Xuất trực tiếp từ nút **Tải Audit Evidence (.json)** (`GET /api/system/audit-evidence`).

### 8.6. Giao thức Kiểm thử Người dùng (User Testing Protocol & Observation Template)
> **Cam kết trung thực học thuật:** Hệ thống đã thiết lập quy trình kiểm thử thực tế với người dùng mục tiêu; sinh viên **không tự bịa số liệu khảo sát**. Các ô `[ ]` dưới đây được ghi nhận trực tiếp từ buổi thử nghiệm thực tế trước khi xuất PDF nộp bài.

- **Đối tượng tham gia dự kiến:** 3–5 người dùng thuộc nhóm chuyên viên phân tích / môi giới thực tập / sinh viên Tài chính–Ngân hàng năm cuối.
- **Nhiệm vụ chuẩn (5 Task kịch bản thực tế):**
  1. *Task 1 (Phát lại luồng & Room ngoại):* Chạy **Live RAW Stream Replay SSE** ở tốc độ `20×` trên trang Tổng quan và đánh giá mức cảnh báo của **Room Exhaustion Alert** cùng đường `MA10` ngoại cho mã yếu nhất.
  2. *Task 2 (Thanh khoản & Stress):* Dùng What-If Sandbox kiểm tra Spearman $\rho$ và thực hiện bài test *Portfolio Stress Check*.
  3. *Task 3 (Cảnh báo tùy chỉnh & Event Study):* Tạo quy tắc `LHS < 10` và `σ > 50 bps` trong **Cảnh báo tùy chỉnh**, lọc vi phạm trong bảng riêng và bấm `Mô phỏng →` sang Buồng thực thi.
  4. *Task 4 (TWAP Replay & Almgren-Chriss):* Chọn lệnh bán 1 tỷ VND tại thời điểm vi phạm, bật **TWAP Replay Tuần tự ($\Delta t = 15\text{s}$)** để đo khoảng cách hồi sổ $\Delta\text{ bps}$ so với cận dưới lý tưởng, xác định $K^*$ tối ưu và tải Playbook `.md`.
  5. *Task 5 (Kiểm toán & An toàn):* Chạy Chaos Lab (`RATE_LIMIT_429`), Dual Probe (SSI + NEO) và xuất `neoscope_audit_evidence.json`.

| Người thử | Vai trò | Task hoàn thành (1–5) | Thời gian TB/Task | Nhận xét khó hiểu / Điểm cần cải thiện | Điểm hài lòng (1–5) |
|---|---|---:|---:|---|---:|
| U01 (`[Điền tên/viết tắt]`) | `[ ]` | `[ ] / 5` | `[ ] giây` | `[Ghi chép quan sát thực tế]` | `[ ] / 5` |
| U02 (`[Điền tên/viết tắt]`) | `[ ]` | `[ ] / 5` | `[ ] giây` | `[Ghi chép quan sát thực tế]` | `[ ] / 5` |
| U03 (`[Điền tên/viết tắt]`) | `[ ]` | `[ ] / 5` | `[ ] giây` | `[Ghi chép quan sát thực tế]` | `[ ] / 5` |

---

## 9. Hạn chế và rủi ro (Công bố trung thực)

1. **Tách bạch `SYNTHETIC` và `LIVE_SSI` & quy mô cụm kiểm thử (`n_test = 5` / `4`):** Bộ `SYNTHETIC` mô phỏng cơ chế chuẩn hóa để kiểm tra tính đúng đắn thuật toán; trên `LIVE_SSI` thật có `6` phiên (`4` cụm OOS), phép hoán vị dấu cụm chỉ có $2^4 = 16$ cấu hình nên $p$-value hai phía tối thiểu bằng `0.125` (`0.0625` với `5` cụm `SYNTHETIC`) — lựa chọn khoa học có chủ đích để tránh giả định độc lập ngây thơ giữa các lệnh cùng phiên.
2. **Hành vi sổ lệnh trong TWAP Replay & giả định không có own-impact:** Mặc dù chế độ **TWAP Replay Tuần tự ($t_0 + i\cdot\Delta t$)** đã loại bỏ giả định lạc quan *hồi phục sổ 100%* giữa các đợt và bảo vệ chống đếm trùng cùng snapshot, mô hình vẫn sử dụng sổ lệnh lịch sử bị động — chưa mô phỏng phản ứng rút thanh khoản chủ động từ nhà tạo lập (*own-impact / market reaction*) hay vị trí xếp hàng trong sổ (*queue position*).
3. **Giới hạn của `DERIVED_ROOM = -Δf_remain × Mid` trên các phiên SSI chỉ stream room:** Khi không có bộ đếm lũy kế `buy_value`/`sell_value` (`CONFIRMED` như `2026-11-27_MERGED` hoặc REST summary), `DERIVED_ROOM` phản ánh dòng tiền *ròng* xấp xỉ từ độ hụt room còn lại nhân Mid; nó không bóc tách được doanh số mua và bán gộp đối ứng nhau trong cùng 5 giây hoặc giao dịch thỏa thuận nếu room cập nhật trễ.
4. **Miễn trừ trách nhiệm:** NeoScope là công cụ nghiên cứu học thuật và hỗ trợ phân tích chi phí thực thi, **không** cấu thành khuyến nghị mua/bán chứng khoán hay cam kết khớp lệnh.

---

## 10. Kết luận & hướng phát triển

NeoScope chứng minh rằng việc khai thác dữ liệu vi cấu trúc cấp độ sổ lệnh từ **SSI FastConnect API v3 / VPBankS NEO API** có thể tiến xa hơn hẳn bảng giá truyền thống: từ phát lại luồng RAW trực tiếp qua SSE, chấm điểm sức khỏe thanh khoản tùy biến (LHS), giám sát tốc độ cạn room ngoại theo `MA10`, thiết lập cảnh báo cá nhân hóa, đến đối chiếu chi phí TWAP tuần tự trên sổ lệnh lịch sử với biên tối ưu Almgren-Chriss.

**Hướng phát triển tiếp theo:**
- Thu thập và lưu trữ chuỗi phiên `LIVE` liên tục tối thiểu 20–30 ngày giao dịch HOSE thực để hiệu chỉnh lại bộ tham số $(\kappa, Y)$ ngoài môi trường synthetic.
- Tích hợp mô hình tác động phản hồi (*propagator / transient impact*) và ước lượng vị trí hàng đợi (*queue position*) vào bộ TWAP Replay tuần tự.
- Mở rộng phân tích liên sàn (HOSE + HNX + Phái sinh VN30F1M) để phát hiện sớm hiện tượng lệch basis và dẫn dắt dòng tiền chỉ số.

---

## Phụ lục

### Phụ lục A. Từ điển Dữ liệu Đầy đủ (Canonical & Extended Data Dictionary)

#### A.1. Tầng Curated Parquet & Kết quả kiểm chứng (`data/curated/` & `data/results/`)
| Bảng / Schema | Trường cốt lõi | Đơn vị & Kiểu | Nguồn & Quy tắc chuẩn hóa |
|---|---|---|---|
| `snapshots.parquet` / `snapshots.json.gz` | `ts`, `ts_ms`, `seq`, `symbol`, `session_date`, `session`, `group`, `bucket`, `mid`, `spread_bps`, `depth_bid_vnd`, `depth_ask_vnd`, `obi`, `microprice`, `hhi_bid`, `hhi_ask`, `d_vol`, `d_val`, `d_f_net_val`, `bid1..3`, `ask1..3`, `bidvol1..3`, `askvol1..3`, `last_price`, `cum_vol`, `cum_val`, `f_remain`, `f_room`, `flags`, `n_flags`, `ref`, `ceiling`, `floor` | `mid/bid/ask/ref/ceiling/floor`: VND canonical; `spread`: bps; `depth/d_val/cum_val`: VND; `obi`: `[-1,1]`; `hhi`: `[0,1]`; `f_remain/f_room`: cổ phiếu | Chuẩn hóa từ `stockInfo` (NEO/SSI quote nhân `1,000` khi ở ngưỡng legacy ≥ `10^6`) hoặc `ssi_quote`/`ssi_trade`/`ssi_room`; `ATO/ATC` → `null` + flag; `d_f_net_val` dùng `CONFIRMED` hoặc `DERIVED_ROOM = -Δf_remain × Mid` |
| `bars.parquet` | `symbol`, `bar_ts`, `bar_ts_ms`, `session_date`, `group`, `bucket`, `d_vol`, `ret_bps`, `spread_bps`, `depth_bid_vnd`, `depth_ask_vnd`, `obi_last`, `illiq`, `lhs`, `r_tightness`, `r_depth`, `r_immediacy`, `r_stability`, `r_balance` | `ret/spread`: bps; `depth`: VND; `lhs`: `[0,100]`; `r_*`: `[0,1]` | Resample 60 giây; `lhs` tính trung bình trọng số 5 percentile rank trên cửa sổ 15 phút |
| `indices.parquet` | `ts`, `ts_ms`, `index_code`, `session_date`, `value`, `change`, `change_pct`, `total_vol`, `total_val`, `advances`, `declines`, `unchanged` | `value`: điểm; `change_pct`: `%`; `total_val`: VND | Đồng bộ từ `marketInfo` / `ssi_indexsummary` theo VN30 & VNINDEX |
| `quality.parquet` | `session_date`, `symbol`, `flag`, `count`, `pct_of_records` | `count`: nguyên; `pct`: `%` | Thống kê tỷ trọng 12 cờ chất lượng trên toàn phiên |
| `alerts` | `session_date`, `symbol`, `group`, `ts`, `ts_ms`, `type`, `direction`, `priority`, `scale`, `value`, `signed_value`, `mu`, `sigma`, `z`, `pct`, `bucket`, `n_train` | `priority ∈ {P1,P2,P3}`; `z`: MAD Z-score | Expanding baseline theo `symbol × bucket 15m`; `persistence_n = 3`, `cooldown_s = 60` |
| `predictions` | `order_id`, `fold`, `model`, `regime`, `coverage`, `e_is_bps`, `realized_is_bps`, `lo_bps`, `hi_bps` | `bps`; `coverage ∈ [0,1]` | Out-of-sample walk-forward 5 folds (`SYNTHETIC`) & 4 folds (`LIVE_SSI`) cho `naive_mid`, `ladder_only`, `full` |
| `resilience` | `session_date`, `symbol`, `group`, `ts_ms`, `drop_pct`, `recovery_s`, `recovered` | `recovery_s`: giây; `recovered`: boolean | Thời gian độ sâu 3 mức phục hồi về mức nền sau cú sốc khối lượng |

#### A.2. Schema các mô-đun Nâng cao Web API (TypeScript Contracts)
| Hợp đồng / Endpoint | Trường chính | Đơn vị & Ý nghĩa |
|---|---|---|
| `ForeignMultiSessionResult` (`GET /api/foreign/history`) | `series[].{remainPct, remainValueVnd, dailyRoomDeltaPctPts, roomDeltaMa10PctPts, foreignNetVnd, netFlowMa10Vnd, absNetFlowMa10Vnd}`, `summary.{avgDailyRoomDecayPctPts, estSessionsToCritical5Pct, estSessionsToZero, netFlowMa10Vnd, absNetFlowMa10Vnd, consecutiveBuyStreak, consecutiveSellStreak}`, `contractProbe.flowContractStatus` | `MA10` tính trượt 10 phiên; `roomDeltaMa10PctPts` tính `đpt/phiên`; `flowContractStatus ∈ {CONFIRMED, DERIVED_ROOM, MISSING}` |
| `RoomExhaustionAlert` (`src/lib/foreignFlow.ts`) | `level`, `decaySpeedSharesPerHr`, `decaySpeedPctPtsPerHr`, `recentAccelPctPtsPerHr`, `trendDirection`, `estHoursToLow10Pct`, `estHoursToCritical5Pct`, `estHoursToZero`, `estSessionsToCritical5Pct`, `estSessionsToZero` | `level ∈ {NO_DATA, EXHAUSTED, CRITICAL, WARNING, WATCH, STABLE, REFILLING}`; quy đổi phiên theo `4.5 giờ/phiên` HOSE |
| `TwapReplayComparison` (`POST /api/execution/twap-replay`) | `intervalS`, `midArrival`, `ts0`, `rows[].{slices, idealizedIsBps, sequentialIsBps, replenishmentGapBps, filledFrac, unfilledShares, sliceTrace[]}` | `intervalS ∈ [5, 180]` giây; `replenishmentGapBps = sequentialIsBps - idealizedIsBps`; `sliceTrace[]` lưu từng bước $t_0 + i\cdot\Delta t$ |
| `TwapBatchBenchmark` (`POST /api/execution/twap-batch`) | `sampleCount`, `sessionWindow` (`LO_AM`/`LO_PM`), `groups.{VN30, MIDCAP}.{medianGapBps, p90GapBps, unfilledRatePct}` | Thống kê phân phối `replenishmentGapBps` qua 30–50 điểm thời gian thực tế |
| `CrossSourceReconciliation` (`GET /api/data-quality/reconciliation`) | `rows[].{symbol, wsLastPrice, restClosePrice, deltaPriceBps, wsCumVol, restVolume, volumeCoveragePct}` | Đối chiếu WS curated (`cum_vol` sau dedup & guard `LATE_ARRIVAL`) với SSI REST `DailyOHLCHistory` |
| `NewsStream & Trend7d` (`GET /api/news`, `/api/news/stream`) | `items[].{id, title, category, sentiment, sentimentScore, tickers, publishedAt}`, `trend.days[7]` | Đẩy realtime SSE 30s; `buildDailySentimentTrend7d` tính điểm TB theo ngày `UTC+7` cho Recharts |
| `CustomAlertViolation` (`POST /api/alerts/custom-eval`) | `ruleId`, `ruleName`, `metric`, `operator`, `threshold`, `observedValue`, `deviationText`, `symbol`, `ts`, `ts_ms`, `priority`, `sourceKind` | `metric ∈ {lhs, volatility_bps, spread_bps, depth_vnd, abs_obi, foreign_remain_pct}`; `sourceKind ∈ {BAR_1M, SNAPSHOT_5S}` |
| `EmailAlertCenter` (`/api/alerts/email-config`, `/email-test`, `/email-preview`, `/email-verify`, `/email-logs`) | `config.{enabled, recipientEmails[], watchedSymbols[], minPriority, cooldownMinutes, maxEmailsPerDay, activeWindow}`, `smtp.{configured, host, port, secure, missingVars}`, `stats`, `recentLogs[]` | Gửi qua Nodemailer SMTP (`SMTP_*` server-side `.env`) hoặc ghi nhật ký xem trước cục bộ an toàn khi chưa khai báo SMTP |
| `LiveAutoStatus` (`GET /api/live-sync/auto-status`, `POST /api/live-sync`) | `running`, `lastStatus`, `lastTrigger`, `sessionsIncluded`, `datesIncluded[]`, `nOosOrders`, `maeFullBps` | Tự động tái dựng kết quả `LIVE_SSI` đa phiên bằng TypeScript khi khởi động, mỗi 5 phút hoặc khi đồng bộ thủ công |
| `RawReplayFrame` (`GET /api/stream/replay` SSE) | `frameIndex`, `seq`, `symbol`, `sessionPhase`, `arrivalTsVn`, `droppedDuplicate`, `traps[]`, `rawSnippet`, `normalized`, `dom.{asks, bids}`, `madAlert`, `stats` | Phát trực tiếp từ `stockInfo.jsonl.gz` / kênh tách SSI tại `5× / 20× / 50×`; `traps[]` thuộc tập 12 `RawTrapFlag` |

---

### Phụ lục B. Kết quả Kiểm thử Tự động (Automated Test Evidence)

#### B.1. Kết quả chạy thực tế `npm test` (`neoscope`, Node `tsx --test`)
- **Lệnh thực thi:** `npm test` (chạy `tsx --test server/*.test.ts src/server/*.test.ts src/lib/*.test.ts src/news/*.test.ts`).
- **Kết quả ghi nhận trực tiếp:** **`173/173` test cases PASS (`0` fail)** trên toàn bộ các suite:
  - `server/emailAlerts.test.ts` & `server/liveResultsBuilder.test.ts`: Kiểm tra đa người nhận, khung giờ HOSE, giới hạn ngày, mã hóa HTML chống chèn mã, kiểm tra cấu hình SMTP không lộ mật khẩu, phát hiện phiên `LIVE_SSI` mới và khóa chống chạy trùng walk-forward tự động.
  - `server/reconciliationMath.test.ts`, `server/twapBatchBenchmark.test.ts`, `server/sessionComparisonMath.test.ts`: Kiểm chứng đối chiếu đa nguồn WS vs REST (`Δ Price bps`, `% Volume Coverage`), thống kê phân phối Batch TWAP đa thời điểm (`LO_AM`/`LO_PM`) và so sánh 2 phiên.
  - `server/news.test.ts`, `src/news/newsFilter.test.ts`, `src/news/newsSentiment.test.ts`: Kiểm tra thu thập RSS an toàn SSRF, khử trùng lặp SHA-256, tìm kiếm không dấu/mã CK và tính xu hướng tâm lý 7 ngày (`buildDailySentimentTrend7d`).
  - `src/lib/overviewHeatmap.test.ts`, `src/lib/liquidityHeatmapMath.test.ts`: Kiểm chứng tính toán bậc thanh khoản và ước tính tác động chi phí trên các Heatmap mật độ cao.
  - `server/liveValidationMath.test.ts`: Kiểm tra tái tạo snapshot 5 giây chuẩn VND (từ cả `stockInfo` legacy 1000× và tách kênh `ssi_quote`/`ssi_trade`/`ssi_room`), bảo toàn khối lượng, nội suy `DERIVED_ROOM = -Δf_remain × Mid`, LHS/OBI/Resilience/Expanding Alerts và zero-leakage chronological walk-forward folds.
  - `server/twapReplayMath.test.ts`: So sánh cận dưới lý tưởng vs khớp tuần tự $t_0 + i\cdot\Delta t$, cộng dồn phần dư `carryOutQty`, chống đếm trùng cùng snapshot, tính `replenishmentGapBps` và format múi giờ `Asia/Ho_Chi_Minh`.
  - `src/lib/customAlerts.test.ts`: Kiểm tra đánh giá 6 metric (`lhs`, `volatility_bps`, `spread_bps`, `depth_vnd`, `abs_obi`, `foreign_remain_pct`), lọc theo mã/toàn danh mục, xử lý `null` và sắp xếp mức độ ưu tiên.
  - `server/rawReplay.test.ts`: Giải nén `.jsonl.gz`, phát hiện 12 bẫy dữ liệu (`ATO_ATC`, `DUPLICATE`, `OUT_OF_ORDER`, `STALE_GAP`, `CROSSED_BOOK`), dựng DOM 3 mức và kích hoạt MAD `persistence_n = 3`.
  - `src/lib/foreignFlow.test.ts` & `server/foreignHistoryMath.test.ts`: Tính `MA10` dòng tiền ngoại, vận tốc & gia tốc cạn room (`computeRoomExhaustionAlert`), kiểm tra contract `CONFIRMED` & `DERIVED_ROOM`.
  - Các suite cốt lõi khác: `analytics`, `store`, `liquidityMath`, `orderBookImbalance`, `symbolSignals`, `watchlistHeatmap`, `bivariateHeatmap`, `liquidityBeta`, `intradayUShape`, `portfolioStress`, `calibrationCurve`, `failureCases`, `alertLab`, `alertEventStudyMath`, `almgrenChrissFrontier`, `ssiRest`, `neoProbe`, `chaosDemo`, `systemSelfCheck`, `liveArchive`, `realtimeEngine`.
- **Biên dịch & Lint:** `npm run build` (`vite build`) và `npm run lint` (`tsc --noEmit`) đều đạt **exit code `0`**.

#### B.2. Bộ kiểm thử Python (`pytest` trong `/neoscope/tests/`)
Danh mục 18 tệp `test_*.py` và 2 tệp hỗ trợ nằm trong `/neoscope/tests/` (`test_alerts.py`, `test_calibration.py`, `test_chaos.py`, `test_execution.py`, `test_lhs.py`, `test_liquidity.py`, `test_microstructure.py`, `test_neo_ws.py`, `test_normalize_traps.py`, `test_rate_limiter.py`, `test_replay.py`, `test_safety.py`, `test_simulator.py`, `test_ssi_adapter.py`, `test_ssi_rest.py`, `test_store_and_bars.py`, `test_synth.py`, `test_validation.py`, cùng `chaos_scenarios.py`, `conftest.py`).  
*(Ghi chú minh bạch: Do môi trường runtime container Web hiện tại là môi trường Node.js không cài sẵn `pytest` và `pandas`, sinh viên cần chạy `pytest` trong `.venv` Python cục bộ trước khi chụp bằng chứng đính kèm PDF nộp bài).*

---

### Phụ lục C. Hướng dẫn Khởi chạy, Tái lập & Quy trình Bảo vệ
1. **Chạy giao diện web Full-Stack:**
   ```bash
   npm install
   npm run dev
   ```
   Mở `http://localhost:3000` (tự động nạp 10 phiên Curated + kết quả kiểm chứng ngoài mẫu + tệp RAW cho SSE replay).
2. **Chạy toàn bộ 173 Unit Tests TypeScript & kiểm tra build:**
   ```bash
   npm test
   npm run lint
   npm run build
   ```
3. **Tự động & Thủ công tái lập pipeline từ RAW (`LIVE_SSI` TypeScript + `.venv` Python):**
   - Server Node.js tự động chạy `LiveAutoValidationCoordinator` lúc khởi động, định kỳ mỗi 5 phút và khi bấm đồng bộ trên giao diện (`POST /api/live-sync`) mà không phụ thuộc `.venv`.
   - Khi cần ép chạy lại từ dòng lệnh:
   ```bash
   npm run build:live-results
   # Hoặc với pipeline Python cục bộ:
   neoscope process --force
   neoscope validate
   pytest
   ```
4. **Kiểm tra cấu hình kết nối thực tế (Live Probe & Audit Evidence không làm lộ key):**
   - Khai báo `SSI_API_KEY`, `SSI_API_SECRET` (hoặc `NEO_USERNAME`, `NEO_PASSWORD`) trong `.env` server-side.
   - Mở tab **Dữ liệu & chất lượng** → nhấn **Chạy kiểm tra kết nối (API Probe)** (`SSI`, `NEO`, hoặc `BOTH`), xem **Bảng đối chiếu hợp đồng NEO vs SSI**, và nhấn **Tải Audit Evidence (.json)**.
5. **Xác nhận nguồn dữ liệu thay thế:** Đính kèm ảnh chụp email/tin nhắn của giảng viên cho phép sử dụng **SSI FastConnect API v3** làm nguồn thay thế khi VPBankS NEO API gặp sự cố theo đúng quy định đề bài.

---

### Phụ lục D. Danh mục Ảnh chụp Giao diện Chuẩn `1440×900` & `390×844` (Đã kiểm chứng trình duyệt)
Toàn bộ các màn hình đã được kiểm tra trực quan ở độ phân giải chuẩn `1440×900` (desktop) và `390×844` (mobile) trên cả `SYNTHETIC` và `LIVE_SSI` (0 console errors, 0 failed HTTP requests, 0 horizontal overflow):
1. **Tổng quan (`SYNTHETIC` & `LIVE_SSI`):** Giao diện dark neon-tech 3D chuẩn TradingView/FireAnt, logo nến Bull/Bear cách điệu, **Heatmap Watchlist mật độ cao**, SSE Stream Replay `20×`, và **Foreign Flow & Room Tracker**.
2. **Thanh khoản — LHS, What-If Sandbox, Heatmap Thanh khoản & Foreign Room Radar:** Radar so sánh 2 mã, U-Shape 15', Heatmap thanh khoản đa tầng có tooltip chi tiết, Beta Commonality, Stress Check và Foreign Room multi-session `MA10`.
3. **Mô phỏng chi phí — So sánh 2 phiên, Almgren-Chriss Frontier, Sequential & Batch TWAP Replay (`Δt = 15s`):** So sánh trực quan 2 phiên giao dịch, Batch TWAP Benchmark đa thời điểm (`LO_AM`/`LO_PM` cho VN30 & Midcap), và slice trace theo giờ `UTC+7`.
4. **Cảnh báo — Adaptive MAD, Custom Alerts, Trung tâm Thông báo Email & Post-Alert Event Study:** Thanh dựng quy tắc thủ công, bảng vi phạm tách biệt, **Trung tâm Email cảnh báo** 3 tab (Quy tắc & đa người nhận, Xem trước HTML thực tế, Kiểm tra SMTP & Nhật ký gửi) và đồ thị Event Study `[-5m → +10m]`.
5. **Kiểm chứng ngoài mẫu — Bảng đối chiếu `SYNTHETIC` vs `LIVE_SSI` (`6` phiên), Calibration `50/80/90/95%` & Failure Cases:** Hiển thị đồng thời `MAE full`, `ΔMAE beyond_book`, `PI90 beyond_book`, `LHS IC`, `OBI Q5−Q1` của cả 2 bộ dữ liệu.
6. **Tin tức (`NewsPanel`) — RSS Realtime SSE + Xu hướng tâm lý 7 ngày (Recharts):** Huy hiệu `Trực tiếp · Tự động mỗi 30s`, tóm tắt tâm lý 25 tiêu đề mới nhất, biểu đồ Recharts 7 ngày chuyển sắc `#34d399`/`#f87171` quanh trục 0, bộ lọc đa chuyên mục và tìm kiếm tức thời theo từ khóa/mã CK.
7. **Dữ liệu & Chất lượng — Cross-Source Reconciliation, Dual Probe (SSI + NEO), Chaos Lab, Contract Matrix & Audit Evidence:** Bảng đối chiếu WS Curated vs REST DailyOHLC (`Δ Price bps`, `% Volume Coverage`), kiểm tra chịu lỗi `RATE_LIMIT_429` và SHA-256 manifest.

---

### Phụ lục E. Checklist Đóng gói Nộp bài & Bảo vệ Cuối kỳ
- [x] **Đồng bộ mã nguồn & Tài liệu (`README.md`, `docs/as-built-product-dossier.md`, `docs/architecture.md` & `BaoCao_DoAn_NeoScope.md`):** Cập nhật đầy đủ 10 phần + Phụ lục A–F, khớp 100% số liệu **`173/173`** TypeScript unit tests, kết quả 6 phiên `LIVE_SSI` (tự động đồng bộ), **Trung tâm Thông báo Email**, Cross-Source Reconciliation, Batch TWAP Benchmark, Tin tức Realtime SSE + Recharts 7 ngày và hợp đồng `CONFIRMED` / `DERIVED_ROOM`.
- [ ] **Xuất báo cáo nộp (`MSSV_HoTen_BaoCao.pdf` / cập nhật `.docx`):** *(Lưu ý: tệp `report/BaoCao_DoAn_NeoScope.md` là bản chuẩn đã đồng bộ mới nhất; cần kết xuất sang PDF/DOCX và điền bảng User Testing thực tế ở Mục 8.6, ảnh chụp `pytest` cục bộ + email xác nhận giảng viên trước khi nộp).*
- [ ] **Mã nguồn đóng gói (`MSSV_HoTen_NEOAPI_FinTech.zip`):** Loại bỏ `node_modules`, `.venv`, `.env` (giữ `.env.example`), giữ nguyên `data/raw/`, `data/curated/`, `data/results/`.
- [ ] **Video Demo (`MSSV_HoTen_Demo.mp4`, 3–4 phút):** Quay liên mạch 7 chặng: (1) SSE RAW Replay `20×` & Heatmap Neon + Foreign MA10 (`LIVE_SSI`) → (2) Thanh khoản & Heatmap + Stress Check → (3) So sánh 2 phiên + Batch TWAP Benchmark & Sequential Playbook → (4) Custom Alerts + MAD Event Study → (5) Tin tức Realtime SSE + Tìm kiếm & Biểu đồ tâm lý 7 ngày → (6) Kiểm chứng ngoài mẫu `SYNTHETIC` vs `LIVE_SSI` → (7) Cross-Source Reconciliation + Dual Probe + Chaos Lab + tải `neoscope_audit_evidence.json`.

---

### Phụ lục F. 5 Câu hỏi Phản biện Hội đồng & Trả lời dựa trên Bằng chứng Thực nghiệm

1. **Câu hỏi 1: Tại sao đồ án vừa dùng `SYNTHETIC` vừa dùng `LIVE_SSI`? Kết quả trên 6 phiên `LIVE_SSI` thật có khớp hay khác biệt gì so với `SYNTHETIC`, và giới hạn thống kê hiện tại là gì?**
   - **Trả lời thực nghiệm:** `SYNTHETIC` (10 phiên, 5 folds, `1,200` lệnh) dùng để kiểm chứng cơ chế định lượng trong điều kiện kiểm soát được ground-truth (kể cả Precision/Recall của cảnh báo cài sẵn). Trên **6 phiên `LIVE_SSI` thật** (`2026-11-19` → `2026-11-27`, `327,002` snapshots chuẩn VND, `960` lệnh OOS qua 4 folds), kết quả khẳng định tính nhất quán định hướng: mô hình `full` đạt MAE `1.36 bps` vs `17.97 bps` của `naive_mid` (`ΔMAE = -16.61 bps`), giảm sai số **`-2.19 bps`** trên nhóm `beyond_book` (`8.43` vs `10.67 bps` của `ladder_only`, `CI95 [-2.65, -1.88]`), `PI90 beyond_book = 85.8%`, `LHS Forward IC = -0.636`, và `OBI Q5−Q1 = +5.83 bps`.
   - **Công bố trung thực giới hạn:** Vì chỉ có 4 phiên kiểm thử OOS trên `LIVE_SSI`, phép kiểm định hoán vị dấu theo cụm phiên chỉ có $2^4 = 16$ tổ hợp nên $p$-value hai phía tối thiểu bằng `0.125` dù cả 4/4 phiên đều cho `ΔMAE` âm (`-1.83` đến `-2.86 bps`). Cần thu thập ≥ 20–30 phiên liên tục để nâng lực thống kê.

2. **Câu hỏi 2: Khi chuyển sang SSI thay cho NEO, dữ liệu dòng tiền khối ngoại được xử lý ra sao để không sai lệch so với doanh số gộp?**
   - **Trả lời thực nghiệm:** Theo hợp đồng `README.md`, NeoScope tách rõ 2 trạng thái provenance: **`CONFIRMED`** khi nguồn SSI cung cấp bộ đếm lũy kế `buy_value`/`sell_value` trên kênh `ssi_room` (như phiên `2026-11-27_MERGED`) hoặc REST `DailyStockPrice`, và **`DERIVED_ROOM`** dùng công thức `-Δf_remain × Mid` trên các phiên chỉ phát `foreignRemain` (`2026-11-19` → `2026-11-26`). Dữ liệu giá legacy `×1000` được chuẩn hóa về VND canonical (`FPT` ~44–47k, `DIG` ~9.4–10k) trước khi tính toán.
   - **Công bố trung thực giới hạn:** `DERIVED_ROOM` phản ánh chính xác thay đổi *ròng* quyền sở hữu ngoại theo Mid-price tại mỗi nhịp 5 giây nhưng không thể bóc tách tổng giá trị mua gộp và bán gộp triệt tiêu nhau trong cùng bước thời gian, và phụ thuộc vào độ trễ cập nhật room của sở/SSI.

3. **Câu hỏi 3: Ở trang Mô phỏng chi phí, sự khác biệt giữa "Cận dưới lý tưởng", "TWAP Replay Tuần tự (`t₀ + i·Δt`)" và thực tế đặt lệnh trên HOSE là gì?**
   - **Trả lời thực nghiệm:** Mô hình quét sổ tĩnh (`ladder_only` / `full` 1-shot) và phương án chia lát giả định hồi sổ 100% chỉ cho ra **cận dưới lý tưởng**, vì mặc định sổ lệnh tự nạp lại đầy đủ giữa các đợt. Bộ mô phỏng **`TWAP Replay Tuần tự`** (`server/twapReplayMath.ts`) khớp từng lát vào snapshot thật tại $t_0 + i\cdot\Delta t$, cộng dồn phần dư chưa khớp (`carryOutQty`), áp dụng cơ chế chống đếm trùng cùng snapshot khi thanh khoản cập nhật chậm, và đo trực tiếp `replenishmentGapBps = sequentialIsBps - idealizedIsBps` (ví dụ preset `PDR · 2 tỷ · BÁN · TWAP 15s`).
   - **Công bố trung thực giới hạn:** Replay vẫn chạy trên sổ lệnh lịch sử bị động — không có thông tin vị trí hàng đợi (*queue position*), thanh khoản ẩn (*iceberg/hidden*) hay phản ứng tự rút lệnh của nhà tạo lập (*own-impact feedback*).

4. **Câu hỏi 4: Biên tối ưu Almgren-Chriss (`K*`) chọn số đợt chia lệnh dựa trên cân bằng kinh tế nào? Khi nào không nên chia quá nhiều đợt?**
   - **Trả lời thực nghiệm:** Hàm mục tiêu tối ưu hóa $J(K) = E[\text{IS}(q_K, r_{\text{rep}})] + \text{Fee} + \text{Tax} + \lambda \cdot \sigma_{1\text{m}} \cdot \sqrt{T_K / 3}$ cho thấy sự đánh đổi chữ U rõ rệt: với $K = 1$ (lệnh 1 lần), chi phí quét qua 3 mức sổ lệnh tăng vọt; khi tăng $K$ lên `4–8`, quy mô mỗi lát nhỏ lại giúp giảm chi phí tác động tức thời, nhưng nếu chia quá nhỏ ($K = 12$) trong điều kiện biến động nội ngày $\sigma_{1\text{m}}$ cao, hệ số ngại rủi ro $\lambda$ lớn hoặc tỷ lệ hồi sổ $r_{\text{rep}}$ thấp (<70%), rủi ro trôi giá theo thời gian ($\propto \sqrt{T_K}$) tăng nhanh và vượt lợi ích chia nhỏ. Người dùng có thể kéo 4 thanh trượt để thấy điểm $K^*$ dịch chuyển trực tiếp và xuất thành Execution Playbook `.md`/`.csv`.

5. **Câu hỏi 5: Vì sao hệ thống cảnh báo MAD lại chia bucket 15 phút, dùng chuỗi expanding và yêu cầu `persistence_n = 3` thay vì ngưỡng cố định toàn phiên?**
   - **Trả lời thực nghiệm:** Đường cong chữ U nội ngày trên HOSE cho thấy spread và độ sâu ở khung `09:15–09:30` hay `14:15–14:30` khác biệt hoàn toàn với giữa buổi; dùng ngưỡng tĩnh toàn ngày sẽ gây báo động giả đầu phiên. NeoScope xây baseline **expanding** chỉ từ các phiên *trước ngày kiểm định* theo cặp `(symbol, bucket 15m)` (tuyệt đối chống rò rỉ tương lai), dùng **Robust MAD** kháng ngoại lai thay cho độ lệch chuẩn, kết hợp ngưỡng phân vị `p99`, điều kiện dai dẳng **`persistence_n = 3`** tick và **`cooldown_s = 60s`** (sinh `4,085` cảnh báo trên 6 phiên `LIVE_SSI`), đồng thời đối chiếu hiệu ứng thực tế bằng **Post-Alert Event Study** (`ΔSpread`, `% Depth`, `|Ret|`).
