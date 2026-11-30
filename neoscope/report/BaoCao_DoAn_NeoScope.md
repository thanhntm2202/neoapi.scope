# BÁO CÁO ĐỒ ÁN CÁ NHÂN CUỐI KỲ
## THỬ THÁCH ĐỔI MỚI CÔNG NGHỆ TÀI CHÍNH VỚI NEO API (CHUYỂN ĐỔI SANG SSI FASTCONNECT DỰ PHÒNG THEO QUY ĐỊNH ĐỀ BÀI)

**Tên sản phẩm:** NeoScope — Bàn làm việc phân tích vi cấu trúc thị trường & mô phỏng chi phí thực thi chứng khoán Việt Nam (HOSE)  
**Chế độ mặc định hiện tại:** `SYNTHETIC` (tích hợp sẵn lớp kết nối `LIVE` cho SSI FastConnect API v3 REST + WebSocket và adapter dự phòng VPBankS NEO API)  
**Ngày chốt dữ liệu kiểm chứng:** `2026-11-30` · Snapshot LIVE_SSI: `2026-11-30T11:24:41.866Z`  
**`config_hash`:** `SYNTHETIC: 04c3812c60446fad` (`seed = 20261117`) · `LIVE_SSI: fe65029641a10ab1` · Múi giờ chuẩn: `Asia/Ho_Chi_Minh` (`UTC+7`)

---

## 1. Tóm tắt điều hành (Executive Summary)

Trên thị trường chứng khoán Việt Nam — đặc biệt tại Sở Giao dịch Chứng khoán TP.HCM (HOSE) với quy mô lô giao dịch tối thiểu 100 cổ phiếu, bước giá chia 3 bậc theo thị giá (`< 10.000`, `10.000–49.950`, `≥ 50.000 VND`) và giới hạn sổ lệnh công khai tối đa **3 bước giá tốt nhất** — nhà đầu tư cá nhân nâng cao, chuyên viên môi giới tư vấn (broker) và chuyên viên phân tích thường đối mặt với ba khoảng trống thông tin mang tính hệ thống:

1. **Ảo giác thanh khoản từ giá khớp gần nhất & giả định hồi sổ lý tưởng:** Với các lệnh có quy mô vừa đến lớn (`500 triệu – 5 tỷ VND`), chi phí thực thi thực sự không nằm ở giá khớp gần nhất (*last price*) hay trung bình giá chào (*mid-price*), mà nằm ở (i) việc *quét xuyên qua 3 mức giá hiển thị trên sổ lệnh (Order Book)* và (ii) chi phí trôi giá cùng phần dư chưa khớp khi phần lệnh vượt sổ chờ thanh khoản bổ sung qua thời gian. Hơn nữa, nếu mô phỏng chia nhỏ lệnh (TWAP) mà giả định sổ lệnh tự nạp lại **100%** sau mỗi đợt, mô hình chỉ cho ra **cận dưới lý tưởng**, che khuất hoàn toàn rủi ro thanh khoản không hồi kịp và chi phí trượt giá cộng dồn trong phiên thật.
2. **Nhiễu cảnh báo thanh khoản nội ngày & thiếu ngưỡng giám sát cá nhân hóa:** Chênh lệch giá mua/bán (*quoted spread*) và độ sâu sổ lệnh trên HOSE biến thiên mạnh theo đường cong chữ U giữa phiên sáng (`LO_AM`) và phiên chiều (`LO_PM`), đồng thời phân hóa sâu sắc giữa nhóm VN30 thanh khoản cao (`HPG`, `VCB`, `FPT`, `SSI`) và nhóm Midcap mỏng (`PDR`, `DIG`, `NLG`, `HCM`). Ngưỡng tĩnh toàn cục gây báo động giả hàng loạt, trong khi nhà quản trị rủi ro vẫn cần tự đặt thêm các *luật cảnh báo cá nhân hóa* theo khẩu vị danh mục (ví dụ `LHS < 10`, `σ > 50 bps`, `Room < 10%`).
3. **Điểm mù tốc độ cạn Room ngoại, sai lệch dữ liệu nguồn & nhu cầu tái hiện kiểm toán:** Chỉ quan sát `% room còn lại` tại một thời điểm tĩnh không cho biết khối ngoại đang rút room nhanh hay chậm so với nền trung bình trượt 10 phiên (`MA10`), cũng như không dự phóng được số giờ/phiên còn lại trước khi chạm ngưỡng giới hạn sở hữu (`10%`, `5%`, `0%`). Đồng thời, luồng WebSocket thời gian thực ngoài thực tế luôn tồn tại bản ghi trùng lặp, đến muộn, sai thứ tự, thiếu trường và khác biệt đơn vị giá (`nghìn VND` trên quote SSI so với `VND` trên trade) — đòi hỏi cơ chế cô lập nguồn, đối chiếu đa nguồn với SSI REST và khả năng phát lại nguyên bản từng gói RAW qua Server-Sent Events (SSE) để phục vụ kiểm toán ngay cả khi ngoài giờ giao dịch.

**NeoScope** giải quyết trực diện các bài toán trên bằng một bàn làm việc phân tích **chỉ đọc (read-only)** theo kiến trúc Full-Stack 7 tầng (Express `:3000` với 44 endpoint REST/SSE + React/TypeScript/Recharts/Plotly trên Vite, song hành cùng CLI/Pipeline Python `src/neoscope/`), tích hợp 5 cụm năng lực định lượng cốt lõi:
- **Chỉ số sức khỏe thanh khoản tổng hợp LHS (0–100):** Tổng hợp 5 cấu phần vi cấu trúc (`tightness`, `depth`, `immediacy`, `stability`, `balance`) theo xếp hạng phân vị chéo trên cửa sổ trượt 15 phút, đi kèm **What-If Sandbox** đo độ bền thứ hạng qua Spearman $\rho$, **Liquidity Beta Commonality**, **Portfolio Stress Check** và **Heatmap Thanh khoản mật độ cao**.
- **Mô hình Implementation Shortfall (`full` vs `ladder_only` vs `naive_mid`), Biên Almgren-Chriss & Bộ mô phỏng TWAP Replay Tuần tự + Batch Benchmark (`runTwapSequentialReplay`, `POST /api/execution/twap-batch`):** Tách bạch rạch ròi giữa **Trong sổ (`in_book`)** và **Vượt sổ (`beyond_book`)** để loại bỏ ảo giác chính xác giả tạo; đặt **Cận dưới lý tưởng (hồi sổ 100%)** cạnh **Khớp tuần tự qua các snapshot lịch sử $t_0 + i\cdot\Delta t$** (có `carryOutQty` và *same-snapshot depletion guard*); thực thi **Batch Benchmark 288 điểm mẫu đều trong `LO_AM`/`LO_PM`** trên dữ liệu thật `LIVE_SSI` để định lượng phân phối `replenishmentGapBps` và xác định chính xác khi nào chia nhỏ lệnh bị phản tác dụng.
- **Hệ thống cảnh báo hai tầng & Trung tâm Email SMTP:** Tầng 1 tách riêng **Streaming rolling MAD** ($z_{\text{MAD}}$ với `persistence_n = 3`) và **Baseline lịch sử expanding** theo `symbol × bucket 15 phút` dùng chuẩn hóa $(x-\mu)/\sigma_{\text{eff}}$ kết hợp cổng percentile/đuôi khác 0, kèm **Post-Alert Event Study (`[-5m, +10m]`)**; Tầng 2 cung cấp **Cảnh báo tùy chỉnh** (`src/lib/customAlerts.ts`) lưu bền vững trên `localStorage`, quét cả `bars` (1 phút) lẫn `snapshots` (5 giây), nối mạch `Mô phỏng →` sang Buồng thực thi và gửi cảnh báo qua Nodemailer SMTP.
- **Theo dõi Dòng tiền ngoại & Tốc độ cạn Room (`Foreign Flow & Room Tracker` + `Room Exhaustion Alert`):** Kết hợp chuỗi nội ngày và 10 phiên gần nhất đối chiếu **`MA10` (`netFlowMa10Vnd`, `absNetFlowMa10Vnd`)**, tính vận tốc rút room (`đpt/giờ`, `cp/giờ`), gia tốc và dự phóng thời gian chạm mốc `10% / 5% / 0%`; tách minh bạch trạng thái provenance **`CONFIRMED`** (counter lũy kế `buy_value`/`sell_value` như phiên `2026-11-27_MERGED`) và **`DERIVED_ROOM = -Δf_remain × Mid`** trên các phiên chỉ stream room (`2026-11-19` → `2026-11-26`).
- **Đối chiếu đa nguồn (`WS Curated vs REST DailyOHLCHistory`), Phát lại RAW SSE & Tin tức RSS SSE:** Tự động kiểm toán độ lệch giá (`Δ Price bps`) và độ phủ khối lượng (`% Volume Coverage`) trước dữ liệu REST chính thức của SSI; phát lại RAW `JSONL.gz` ở `5× / 20× / 50×` qua 4 trạm xử lý; thu thập tin tức tài chính Việt Nam qua SSE 30 giây cùng xu hướng tâm lý 7 ngày (Recharts) để bổ sung ngữ cảnh thị trường.

**Tóm tắt bằng chứng thực nghiệm đến ngày chốt `2026-11-30`:**
- Trên **`SYNTHETIC`** (`10` phiên, `217,049` RAW → `216,165` curated, `1,200` dự báo OOS/mô hình trong `5` phiên test), mô hình `full` đạt **MAE `1.92 bps`** (so với `2.16` của `ladder_only` và `17.20` của `naive_mid`). Riêng nhóm **vượt sổ (`beyond_book`, `n = 167`)**, `full` giảm MAE xuống **`13.78 bps`** so với `15.54 bps` của `ladder_only` ($\Delta\text{MAE} = -1.73\text{ bps}$, CI95 `[-2.26, -1.27]`, $p = 0.0625$ trên 5 cụm phiên), PI90 đạt **`89.2%`** (`149/167`, Wilson `[83.6%, 93.1%]`), LHS Forward IC đạt **`-0.789`**, OBI Q5−Q1 đạt **`+4.99 bps`**.
- Trên **`LIVE_SSI`** (`7` phiên `11-19` → `11-30`, `1,134,780` RAW → `1,032,322` curated với `102,458` bản ghi trùng bị loại, `462,259` snapshot trong tổng hợp kiểm chứng, `5` ngày OOS `11-23` → `11-30`, `1,200` dự báo OOS/mô hình), `full` đạt **MAE `1.35 bps`** (RMSE `5.22`, Bias `+0.16`) so với `1.68 bps` của `ladder_only` và `18.01 bps` của `naive_mid`. Ở nhóm **vượt sổ thật (`beyond_book`, `n = 191`)**, `full` đạt MAE **`8.49 bps`** so với `10.57 bps` của `ladder_only` ($\Delta\text{MAE} = -2.04\text{ bps}$, CI95 `[-2.49, -1.67]`, $p = 0.0625$ với dấu cải thiện âm nhất quán cả 5/5 phiên test). LHS Forward IC cải thiện dần theo độ dày baseline từ `-0.490` lên `-0.716` (trung bình **`-0.652`**); OBI Q5−Q1 đạt **`+5.66 bps`**.
- **Phát hiện thực nghiệm trung thực quan trọng nhất về rủi ro đuôi:** Đường cong hiệu chỉnh đa mức trên `LIVE_SSI beyond_book` (`n = 191`) cho thấy độ phủ PI lần lượt là **`57.1%` (ở 50%) → `78.5%` (ở 80%) → `85.9%` (ở 90%, `164/191`, Wilson `[80.2%, 90.1%]`) → `89.5%` (ở 95%)**. Theo hàm phân loại `assessPiCoverage` mới tích hợp (`src/lib/validationReadiness.ts`), PI90 vượt sổ đạt trạng thái **`below-target-inconclusive`** (thấp hơn mục tiêu `90%` nhưng cận trên Wilson `90.1%` vừa chạm ngưỡng) và tụt rõ rệt ở đuôi `95%` — chứng minh thực nghiệm rằng biến động chi phí khớp vượt sổ trên HOSE thật có **đuôi dày (leptokurtic fat-tail)** vượt quá giả định phân phối chuẩn $\pm z\sigma_{\text{exec}}$, đồng thời phơi bày vì sao con số PI90 toàn mẫu `97.75%` bị thổi phồng bởi `1,009` lệnh trong sổ có khoảng dự báo bề rộng `0`. Với chỉ **5 cụm phiên OOS**, kết quả chưa đủ lực thống kê để khẳng định tính tổng quát hay sẵn sàng vận hành production.

---

## 2. Bối cảnh thị trường HOSE và phát biểu bài toán

### 2.1. Đặc thù vi cấu trúc HOSE và những "điểm mù" của bảng giá truyền thống
Cấu trúc giao dịch khớp lệnh liên tục (`LO_AM`: 09:15–11:30, `LO_PM`: 13:00–14:30) xen kẽ phiên định kỳ (`ATO`: 09:00–09:15, `ATC`: 14:30–14:45) trên HOSE tạo ra bốn cơ chế chi phí mà nhà đầu tư khó quan sát trực tiếp trên bảng giá thông thường:

1. **Giới hạn 3 bước giá hiển thị (Visible DOM Truncation):** Dữ liệu công khai từ sàn/CTCK chỉ trả tối đa 3 mức giá mua tốt nhất (`bid1..3`) và 3 mức giá bán tốt nhất (`ask1..3`). Một lệnh mua/bán cỡ `2–5 tỷ VND` trên cổ phiếu VN30 (`HPG`, `VCB`, `FPT`, `SSI`) thường khớp gọn trong 3 mức (`in_book`), nhưng trên nhóm Midcap (`PDR`, `DIG`, `NLG`, `HCM`), quy mô lệnh này dễ dàng xuyên thủng toàn bộ 3 mức hiển thị (`beyond_book`), buộc phần dư còn lại phải chờ thanh khoản tái tạo ở vùng giá bất lợi ngoài vùng quan sát.
2. **Bất đối xứng thanh khoản giữa hai nhóm cổ phiếu và giữa hai buổi giao dịch:** Trong 7 phiên `LIVE_SSI`, thời gian trung vị để độ sâu 3 mức phục hồi sau cú sốc khối lượng ở nhóm Midcap (`thin`) là `0.729 giây` — chậm gấp **6 lần** so với VN30 (`0.123 giây`), trong khi phân vị `p90` lên tới **`15.0 giây`** (gấp 3 lần `5.0 giây` của VN30) và tỷ lệ đợt không phục hồi trong cửa sổ quan sát đạt **`4.08%`** (so với `2.54%` ở VN30). Trên Benchmark TWAP ngày `2026-11-25` (lệnh bán 2 tỷ VND), buổi chiều `LO_PM` trên nhóm mỏng có đuôi bất lợi `p90Gap` lên tới `+24.24 bps` (ở 8 đợt) và `+39.78 bps` (ở 12 đợt), cao hơn hẳn buổi sáng `LO_AM` (`+17.71 bps` và `+24.25 bps`).
3. **Động lực mất cân bằng sổ lệnh (OBI) và bước giá 3 tầng:** Khi giá cổ phiếu nằm gần ranh giới bước giá HOSE (`10,000` và `50,000 VND`), một thay đổi nhỏ ở độ rộng tick (ví dụ từ `10 VND` lên `50 VND` hoặc từ `50 VND` lên `100 VND`) làm `quoted spread` tối thiểu tính theo `bps` nhảy vọt tức thời. Nếu không chuẩn hóa theo phân vị chéo và khung giờ 15 phút, các chỉ báo cảnh báo sẽ nhiễu loạn khi cổ phiếu đi ngang quanh ngưỡng chuyển bậc giá.
4. **Rủi ro dữ liệu thực tế từ luồng streaming:** Dữ liệu thực `LIVE_SSI` ghi nhận `102,458` gói tin trùng lặp trên tổng `1,134,780` gói RAW (`9.03%`), `184,568` bản ghi đến sai thứ tự (`OUT_OF_ORDER`), `6,400` bản ghi đến muộn (`LATE_ARRIVAL`), `433` khoảng trống mất dữ liệu (`STALE_GAP > 30s`) và `100%` bản ghi (`1,032,322`) có `NULL_FIELD` ở trường tổng khối lượng đặt mua/bán do SSI không phát trường này. Bất kỳ hệ thống định lượng nào âm thầm nội suy hoặc bỏ qua các lỗi này đều sẽ tạo ra chỉ báo ảo.

### 2.2. Đối tượng người dùng mục tiêu & quyết định cần hỗ trợ
- **Chuyên viên môi giới / Tư vấn giao dịch tổ chức nhỏ:** Cần lượng hóa trước phiên/trong phiên mức chênh lệch giữa *ước tính lý tưởng* và *TWAP tuần tự trên sổ thật* ($\Delta t \in \{15\text{s}, 30\text{s}, 60\text{s}\}$), xác định số đợt chia tối ưu $K^*$ có tính đủ phí CTCK (`0.15%`) và thuế bán (`0.10%`), đồng thời xuất **Execution Playbook (.md/.csv)** làm căn cứ tư vấn minh bạch cho khách hàng.
- **Nhà đầu tư chủ động / Chuyên viên phân tích rủi ro thanh khoản:** Cần theo dõi sức khỏe thanh khoản danh mục (LHS) không bị bóp méo bởi quy mô vốn hóa, phát hiện sớm tốc độ rút cạn room ngoại so với nền `MA10`, thiết lập luật cảnh báo tùy chỉnh gắn đúng khẩu vị (`LHS < 10`, `σ > 50 bps`, `Room < 10%`), kiểm chứng hiệu ứng sau cảnh báo qua Event Study, và truy nguyên toàn bộ chuỗi dữ liệu từ RAW JSONL.gz đến kết quả OOS.

---

## 3. Thiết kế giải pháp & Ma trận 6 bậc Bloom

### 3.1. Bốn nguyên tắc thiết kế cốt lõi
1. **Cô lập nguồn dữ liệu & bảo vệ hợp đồng (Data Provenance Gate):** Tách biệt hoàn toàn namespace dữ liệu RAW, Curated và Results giữa `SYNTHETIC`, `LIVE_SSI` (`data/results/SSI/`) và `LIVE_NEO` (`data/results/NEO/`). Không bao giờ tự động gộp chéo phiên giữa hai nhà cung cấp hay ngầm nội suy trường bị thiếu (`NULL` luôn giữ là `null`, gắn cờ `NULL_FIELD`). Dòng vốn ngoại SSI tách tường minh **`CONFIRMED`** (counter `buy_value`/`sell_value` lũy kế) và **`DERIVED_ROOM = -Δf_remain × Mid`**.
2. **Tách chế độ `in_book` / `beyond_book` & Không dùng khớp trong sổ để tự khen mô hình:** Mọi lệnh khớp gọn trong 3 mức giá hiển thị (`in_book`) đều có sai số `0.00 bps` một cách tất định bởi giả định quét sổ của bộ mô phỏng. Do đó, NeoScope bắt buộc tách riêng phân khúc `beyond_book` khi tính $\Delta\text{MAE}$, đường cong calibration `50–95%`, khoảng tin cậy Wilson và phân loại sẵn sàng `assessPiCoverage`.
3. **Không rò rỉ tương lai (Strict Zero-Leakage Chronological Validation):** Mọi tham số thực thi ($\kappa_{\text{fold}}, Y_{\text{fold}}$, phân phối khối lượng theo bucket 15 phút, fallback $\sigma_{1\text{m}}$) và mọi baseline cảnh báo lịch sử đều được ước lượng *chỉ trên các phiên quá khứ* trước ngày test $t_k$. Mọi kiểm định suy luận phải nhóm theo **cụm phiên (session-cluster bootstrap)** để loại bỏ ngụy độc lập (*pseudoreplication*) giữa các lệnh trong cùng ngày.
4. **Liên thông quyết định đầu-cuối (End-to-End Decision Loop):** Từ *Live RAW SSE Replay* / *Heatmap Watchlist* → *Foreign Flow MA10 & Room Exhaustion Alert* → *Custom Alerts & MAD Event Study* → nút `Mô phỏng →` truyền thẳng `(symbol, ts_ms)` sang *TWAP Replay & Almgren-Chriss Execution* → đối chiếu độ trung thực tại *Cross-Source Reconciliation* & xuất *Audit Evidence JSON*.

### 3.2. Ma trận đáp ứng đầy đủ 6 bậc thang đo tư duy Bloom
| Bậc Bloom | Năng lực mục tiêu trong tài chính định lượng | Hiện thực hóa cụ thể trong NeoScope |
|---|---|---|
| **1. Nhớ (Remember)** | Ghi nhớ cấu trúc dữ liệu vi cấu trúc HOSE, hợp đồng API và quy tắc chuẩn hóa đơn vị | Lưu RAW bất biến `JSONL.gz` + SHA-256 `manifest.json`; bảo mật khóa qua `process.env`; tích hợp Từ điển Dữ liệu Đầy đủ (Phụ lục A) và Bảng chú giải thuật ngữ `?` ngay trên giao diện. |
| **2. Hiểu (Understand)** | Diễn giải động lực spread chữ U, OBI, 12 bẫy dữ liệu và khác biệt thanh khoản VN30 vs Midcap | Tự động sinh nhận định trạng thái phiên theo dữ liệu thật; trực quan hóa đường cong chữ U `Effective vs Quoted Spread` theo bucket 15 phút; phân tích tương quan 12 cờ chất lượng trên bảng/heatmap. |
| **3. Áp dụng (Apply)** | Kết nối & khai thác API thị trường song song, xử lý luồng đẩy và dựng chỉ báo chuẩn | Tích hợp `SSI FastConnect v3` + `VPBankS NEO` (`GET /stock/stockDetail`), quy đổi đơn vị `×1000`, tính 5 cấu phần LHS, $\sigma_{1\text{m}}$, **phát lại luồng RAW SSE (`5× / 20× / 50×`)** qua 4 trạm, **Tin tức RSS SSE 30s**, và đối chiếu **WS Curated vs REST DailyOHLC**. |
| **4. Phân tích (Analyze)** | Phân tách nguyên nhân trượt giá, cộng hưởng thanh khoản và bất thường vi cấu trúc | Tách `in_book`/`beyond_book`, chạy **Streaming MAD** & **Expanding Historical Alerts**, **Custom Alerts** 6 chỉ số, **Liquidity Beta Commonality**, **Portfolio Stress Check**, **So sánh 2 phiên**, phân tích dòng tiền ngoại **`MA10`** và **Xu hướng tâm lý tin tức 7 ngày**. |
| **5. Đánh giá (Evaluate)** | Thẩm định độ tin cậy mô hình bằng kiểm chứng ngoài mẫu, khoảng tin cậy và độ lệch đa nguồn | Thẩm định bằng **Walk-Forward Expanding OOS**, **Session-Cluster Bootstrap (2,000 reps)**, **Calibration Curve `50–95%`** + **`assessPiCoverage`** (`Wilson CI`), **Batch TWAP Benchmark 288 mẫu (`LO_AM`/`LO_PM`)**, **Room Exhaustion Alert**, **Post-Alert Event Study** và **Chaos Fault Injection Lab**. |
| **6. Sáng tạo (Create)** | Thiết kế chiến lược thực thi, luật giám sát và kịch bản kiểm tra độ nhạy tùy biến | Tự dựng **What-If Sandbox** trọng số LHS (Spearman $\rho$), tìm **Biên tối ưu Almgren-Chriss $K^*$** (`1/2/4/8/12` đợt) + xuất **Execution Playbook (.md/.csv)**, thiết kế quy tắc trong **Alert Rule & Threshold Lab** (`neoscope.alert_protocol.v1`) và **Custom Alert Builder** (`localStorage`). |

---

## 4. Khai thác NEO API, SSI FastConnect & Phát lại luồng Streaming (SSE)

### 4.1. Kiến trúc Dual-Provider Adapter & Quy chế nguồn thay thế
Tuân thủ quy định học phần cho phép chuyển sang **SSI FastConnect API** làm nguồn thay thế hoàn chỉnh khi VPBankS NEO API gián đoạn, NeoScope triển khai hai bộ điều hợp độc lập dưới `src/neoscope/ssi_api/` và `src/neoscope/neo_api/`, điều phối qua biến môi trường `NEOSCOPE_PROVIDER=SSI|NEO` và cấu hình tập trung tại `config/settings.yaml`:

- **Nguồn chính (`LIVE_SSI`, thay thế được phê duyệt):** `SSI FastConnect API v3` (`https://api.ssi.com.vn`, WebSocket `wss://stream.ssi.com.vn/ws/v3` qua `ssi-sdk==3.3.2` cho streaming và custom `httpx` client cho REST), gồm xác thực OAuth2 (`api/v3/auth/token`, alias `api/v3/Market/AccessToken`), danh mục chứng khoán (`api/v3/data/securitiesByBoard`, alias `Securities`), lịch sử OHLC ngày (`api/v3/data/ohlc`, alias `DailyOHLCHistory`), tổng hợp chứng khoán/room (`securitiesSummary`), giá biên (`masterdata`), chỉ số (`indexSummary`) và 5 topic WebSocket (`ssi_quote`, `ssi_trade`, `ssi_room`, `ssi_market`, `ssi_indexsummary`) cùng kênh trạng thái `ssi_marketflag`.
- **Nguồn dự phòng / đối ứng theo đề bài (`LIVE_NEO`):** `VPBankS NEO API` (`https://external.vpbanks.com.vn/auth/token`, REST `https://neoapi.vpbanks.com.vn/neo-api/` với endpoint `GET /stock/stockDetail`, WebSocket `wss://neoapi.vpbanks.com.vn/stock-stream/broker`) xử lý các kênh `stockInfo`, `marketInfo`, `marketVolume`, `marketSession`.
- **Thăm dò kết nối thực tế (`POST /api/provider/probe`):** Cho phép người chấm chọn kiểm tra trực tiếp `SSI`, `NEO`, hoặc `BOTH` ngay trên tab *Dữ liệu & chất lượng* để xác nhận tình trạng xác thực/REST/Socket theo thời gian thực (trả về HTTP status, độ trễ `ms`, thông báo chẩn đoán an toàn, tuyệt đối không trả về token hay key).

| Hạng mục hợp đồng | VPBankS NEO API (Thiết kế gốc) | SSI FastConnect v3 (Nguồn chính thay thế) | Chuẩn hóa Canonical trong NeoScope |
|---|---|---|---|
| **Xác thực & Probe** | Bearer Token + REST `GET /stock/stockDetail` | OAuth2 AccessToken (`apiKey`/`apiSecret`, tùy chọn `SSI_OTP` env) + REST `Securities`/`DailyOHLC` | Giữ 100% trong `process.env` server-side; không lưu đĩa/log |
| **Streaming Real-time** | `stockInfo`, `marketInfo`, `marketVolume`, `marketSession` | `ssi_quote`, `ssi_trade`, `ssi_room`, `ssi_market`, `ssi_indexsummary`, `ssi_marketflag` | Lưu RAW `JSONL.gz` + SHA-256 `manifest.json` + phát lại SSE |
| **Đơn vị giá & Bảng giá** | Giá số theo VND (có chuỗi `ATO`/`ATC` đầu/cuối phiên) | `quote` & `masterdata` theo **nghìn VND** (`scaleUnit`); `trade` theo **VND** | Chuẩn hóa về **VND canonical** (nhân `1,000` ở mức legacy/quote SSI); `ATO/ATC` → `null` + cờ `ATO_ATC` |
| **Tổng KL đặt sổ lệnh** | Có trường `totalBidQTTY` / `totalAskQTTY` (đôi khi `null`) | **Không công bố** trường tổng khối lượng đặt toàn sổ | Giữ `null` + gắn cờ `NULL_FIELD` (không lấy tổng 3 mức giả làm toàn sổ) |
| **Room & Dòng vốn ngoại** | `currentRoom` / `totalRoom` | `currentRoom`/`totalRoom` + bộ đếm lũy kế `buy_value`/`sell_value` (`ssi_room`) | **`CONFIRMED`** khi có counter lũy kế (`2026-11-27_MERGED`); **`DERIVED_ROOM = -Δf_remain × Mid`** khi chỉ có `f_remain` |
| **Rate Limit & An toàn** | TokenBucket `5 req/s`, timeout `15s` | TokenBucket `5 req/s`, timeout `20s`, max `3` retry, queue hữu hạn `10,000` | Dừng capture khi tràn queue (không âm thầm drop tick); **0 endpoint đặt lệnh thật** |

### 4.2. Cơ chế bẫy 12 lỗi dữ liệu thực & Trình phát lại luồng RAW SSE (`5× / 20× / 50×`)
Một thách thức kinh điển khi trình diễn hệ thống dữ liệu thị trường trực tiếp là **ngoài giờ giao dịch HOSE (sau 15:00 hoặc cuối tuần), WebSocket sàn không phát sinh tick mới**. Để bảo đảm khả năng trình diễn và kiểm toán xuyên suốt, NeoScope xây dựng endpoint **`GET /api/stream/replay`** (`server/rawReplay.ts`) giải nén trực tiếp tệp gốc `data/raw/<session>/stockInfo.jsonl.gz` (hoặc dòng kênh SSI) và phát tuần tự qua **Server-Sent Events (SSE)** với các tốc độ `5×`, `20×`, `50×`, chạy qua **4 trạm trực quan** trên tab *Tổng quan*:
1. **Trạm 1 — Gói tin RAW gốc (`rawSnippet`):** Hiển thị nguyên trạng `seq`, `arrival_ts` (`UTC+7`), giá/khối lượng thô chưa quy đổi.
2. **Trạm 2 — Chuẩn hóa & Bộ lọc 12 Bẫy dữ liệu (`RawTrapFlag`):** Nhận diện tức thời `ATO_ATC`, `NULL_FIELD`, `PARSE_FAIL`, `DUPLICATE` (khử trùng lặp cửa sổ trượt `dedup_window = 5` theo MD5 payload), `OUT_OF_ORDER` (giảm `seq` hoặc lùi timestamp sự kiện), `LATE_ARRIVAL` (trễ đến mạng vượt ngưỡng), `COUNTER_RESET` (tụt bộ đếm lũy kế `cum_vol` / `buy_value`), `STALE_GAP` (`> 30s` trong phiên `LO`), `CROSSED_BOOK` (`bid1 >= ask1`), `BEYOND_BAND` (vượt biên trần/sàn), `MISSING_LEVEL` (hổng cấp giá 1–3) và `NO_BOOK` (mất hoàn toàn hai phía sổ lệnh).
3. **Trạm 3 — Dựng lại Sổ lệnh DOM 3 mức (`bids` / `asks`):** Hiển thị động 3 mức giá chào mua/bán chuẩn VND, độ sâu tương đối, `mid`, `spread_bps` và `obi`.
4. **Trạm 4 — Kích hoạt Cảnh báo MAD Streaming (`persistence_n = 3`):** Phát toast & nhật ký cảnh báo thời gian thực khi bất thường duy trì liên tiếp đủ 3 tick hợp lệ trên luồng đang phát.

---

## 5. Logic tài chính & mô hình định lượng chuyên sâu

### 5.1. Chỉ số sức khỏe thanh khoản tổng hợp LHS (0–100) & Độ nhạy thứ hạng
Trên cửa sổ trượt `trailing_min = 15` phút sử dụng `bars` tần suất 60 giây (yêu cầu tối thiểu 5 quan sát hợp lệ), mỗi cổ phiếu $i$ tại thời điểm $t$ được đánh giá trên 5 chiều độc lập của thanh khoản (theo khung lý thuyết Kyle 1985 & Hasbrouck 2007):

1. **Độ chặt (*Tightness*, $C_1$):** $-\,\overline{\text{spread\_bps}}_{i,t}$, với $\text{spread\_bps} = \frac{\text{ask}_1 - \text{bid}_1}{\text{mid}} \times 10^4$. Đo chi phí vòng khứ hồi tức thời cho lệnh nhỏ.
2. **Độ sâu (*Depth*, $C_2$):** $\log\!\left(1 + \overline{\text{depth\_bid\_vnd} + \text{depth\_ask\_vnd}}\right)$. Nén phân phối lệch phải mạnh của giá trị tiền niêm yết 3 mức tốt nhất để VN30 không triệt tiêu hoàn toàn độ phân giải của nhóm Midcap.
3. **Tính tức thời (*Immediacy*, $C_3$):** $-\,\overline{\text{ILLIQ}}_{i,t}$, kế thừa thước đo Amihud (2002) $\text{ILLIQ} = \frac{|r_{1\text{m}}|}{\text{Volume\_VND}}$ (quy đổi theo tỷ VND). Phản ánh mức độ nhạy giá trên mỗi đồng dòng tiền giao dịch.
4. **Độ ổn định (*Stability*, $C_4$):** $-\,\text{std}(\text{spread\_bps})_{i,t}$. Phạt các cổ phiếu có spread phập phù hoặc thường xuyên bốc hơi độ sâu đột ngột.
5. **Độ cân bằng (*Balance*, $C_5$):** $-\,\overline{|\text{OBI}|}_{i,t}$, với mất cân bằng sổ lệnh:
   $$\text{OBI}_t = \frac{\sum_{k=1}^{3} V^{\text{bid}}_{k,t} - \sum_{k=1}^{3} V^{\text{ask}}_{k,t}}{\sum_{k=1}^{3} V^{\text{bid}}_{k,t} + \sum_{k=1}^{3} V^{\text{ask}}_{k,t}} \in [-1, 1]$$
   Khi $|\text{OBI}| \to 1$, một phía sổ lệnh bị áp đảo nặng, làm tăng xác suất dịch giá bất lợi cho phía cùng chiều.

Tại mỗi phút $t$, từng cấu phần $C_m$ được quy đổi thành **hạng phân vị chéo (*cross-sectional percentile rank*)** $r_{i,m,t} \in [0, 1]$ trong rổ các mã đủ điều kiện, và tổng hợp theo trọng số người dùng:
$$\text{LHS}_{i,t}(w) = 100 \times \frac{\sum_{m=1}^{5} w_m \, r_{i,m,t}}{\sum_{m=1}^{5} w_m}, \qquad w_{\text{mặc định}} = (1, 1, 1, 1, 1)$$
**Tại sao dùng xếp hạng chéo thay vì Z-score tuyến tính?** Bởi thước đo thô như `depth_vnd` (hàng chục tỷ ở HPG vs vài trăm triệu ở NLG) hay `ILLIQ` có ngoại lai cực trị dễ làm sụp đổ thang điểm tuyến tính; percentile rank giữ LHS ổn định trong `[0, 100]` và giúp **What-If Sandbox** (preset *Lướt sóng nhanh*, *Đi lệnh lớn Block*, *Phòng thủ ổn định*) đánh giá trực tiếp độ bền thứ hạng thông qua hệ số tương quan hạng **Spearman $\rho$** (kiểm chứng cho thấy $\rho \in [0.930, 0.974]$ khi nhân đôi lần lượt từng trọng số).

### 5.2. Implementation Shortfall, Biên Almgren-Chriss & Bộ mô phỏng TWAP Replay Tuần tự
#### A. Mô hình ước tính Implementation Shortfall (`full` vs `ladder_only` vs `naive_mid`)
Kế thừa Perold (1988) và Almgren et al. (2005), với lệnh quy mô $Q$ (cổ phiếu), hướng giao dịch $\text{side} \in \{+1\text{ Mua}, -1\text{ Bán}\}$ khởi tạo tại thời điểm $t_0$ có giá chuẩn tham chiếu $P_{\text{mid},0}$:
- **Ước lượng ngây thơ (`naive_mid`):** Giả định toàn bộ lệnh khớp ngay tại $P_{\text{mid},0}$ với chi phí $0\text{ bps}$ — đại diện cho sai lầm phổ biến khi chỉ nhìn giá tham chiếu/mid mà bỏ qua cấu trúc sổ.
- **Quét sổ tất định (`ladder_only`):** Khớp tuần tự vào 3 mức hiển thị ở phía đối ứng (`ask1..3` nếu Mua, `bid1..3` nếu Bán), thu được tỷ lệ phủ trong sổ $\text{coverage} = \min\!\left(1, \frac{V_{\text{vis}}}{Q}\right)$ và chi phí trượt giá tất định trên phần khớp ngay $\text{IS}_{\text{vis}}$. Phần dư $u = 1 - \text{coverage}$ bị mô hình `ladder_only` giả định khớp ngang tại mức biên ngoài cùng (hoặc bỏ qua trôi giá động), dẫn tới **thiên lệch dương có hệ thống** hoặc sai số lớn khi $u > 0$.
- **Mô hình đầy đủ (`full`):** Với phần dư vượt sổ $u > 0$, thời gian khớp dự kiến $\tau_s$ (tính từ hồ sơ khối lượng theo bucket 15 phút trên tập *train* và tỷ lệ tham gia $\rho_{\text{part}} = 15\%$, bị chặn bởi chân trời $H = 180\text{s}$), mô hình ước lượng thêm:
  1. **Trôi giá có hướng từ mất cân bằng sổ lệnh:** $E_{\text{drift}} = \text{side} \cdot \kappa_{\text{fold}} \cdot \text{OBI}_0 \cdot \tau_s$, với hệ số $\kappa_{\text{fold}}$ (`bps/s`) ước lượng bằng hồi quy trên các phiên *quá khứ* thuộc nhóm cổ phiếu tương ứng (`large` vs `thin`).
  2. **Khoảng bất định thực thi (Prediction Interval):**
     $$\sigma_{\text{exec}} = Y_{\text{fold}} \cdot \sigma_{1\text{m}} \cdot \sqrt{\frac{\tau_s}{60}} \cdot u, \qquad \text{PI}_{1-\alpha} = \left[ E[\text{IS}] - z_{1-\alpha/2}\,\sigma_{\text{exec}}, \; E[\text{IS}] + z_{1-\alpha/2}\,\sigma_{\text{exec}} \right]$$
     trong đó hệ số hiệu chỉnh độ phân tán $Y_{\text{fold}}$ được cân chỉnh trên dư số thực tế của tập huấn luyện theo từng fold walk-forward. Lưu ý rằng khi $u = 0$ (lệnh nằm gọn trong 3 mức sổ), $\sigma_{\text{exec}} = 0$ và cả `full` lẫn `ladder_only` đều cho sai số `0.00 bps`.

#### B. Biên tối ưu Almgren-Chriss (`1 / 2 / 4 / 8 / 12` đợt)
Để tìm số đợt chia lệnh tối ưu $K^* \in \{1, 2, 4, 8, 12\}$ cân bằng giữa **chi phí tác động thị trường** (giảm khi chia nhỏ quy mô từng đợt $q_K = Q/K$ với hệ số hồi sổ $r_{\text{rep}} \in [0.40, 1.00]$) và **rủi ro biến động giá theo thời gian** (tăng theo căn bậc hai của tổng thời gian thực thi $T_K$), NeoScope tối thiểu hóa hàm mục tiêu All-in Risk-Adjusted Cost:
$$\min_{K \in \{1,2,4,8,12\}} \; J(K) = \underbrace{E[\text{IS}(q_K, r_{\text{rep}})] + \text{Fee}(\text{CTCK}) + \text{Tax}_{\text{bán}}}_{\text{Chi phí kỳ vọng All-in (bps)}} + \underbrace{\lambda \cdot \sigma_{1\text{m}} \cdot \sqrt{\frac{T_K}{3}}}_{\text{Phạt rủi ro thời gian (bps)}}$$
Giao diện cho phép kéo trực tiếp 4 tham số: Phí CTCK (`0.10%–0.35%`, mặc định `0.15%`), Tỷ lệ tham gia $\rho$ (`5%–30%`), Hệ số hồi sổ giả định $r_{\text{rep}}$ (`40%–100%`) và Hệ số ngại rủi ro $\lambda$ (`0.00–2.00`), cùng **So sánh 2 phiên giao dịch** song song.

#### C. TWAP Replay Tuần tự trên Sổ lệnh Lịch sử & Batch Benchmark Đa thời điểm
Khắc phục điểm yếu cố hữu của giả định hồi sổ tham số $r_{\text{rep}}$, module **`server/twapReplayMath.ts`** (`POST /api/execution/twap-replay`) mô phỏng trực tiếp lệnh chia $K$ đợt qua chuỗi snapshot thật tại $t_i = t_0 + i \cdot \Delta t$ ($\Delta t \in \{15\text{s}, 30\text{s}, 60\text{s}\}$):
- **Khớp tuần tự & dồn phần dư (`carryOutQty`):** Tại đợt $i$, lệnh cần khớp $q_i = Q/K + \text{carryOutQty}_{i-1}$ quét qua sổ lệnh thực tế tại $t_i$; phần không khớp hết tự động chuyển tiếp sang đợt $i+1$.
- **Cơ chế chống đếm trùng cùng snapshot (*Same-Snapshot Depletion Guard*):** Khi dữ liệu thực tế thưa hoặc khoảng chia $\Delta t$ ngắn hơn nhịp cập nhật quote mới, hai đợt liên tiếp có thể ánh xạ vào cùng một bản ghi snapshot; bộ mô phỏng lưu lại lượng thanh khoản đã tiêu hao ở mỗi mức giá của snapshot đó để không bao giờ "ăn trùng" cùng một khối lượng chào hai lần.
- **Khoảng cách hồi sổ (*Replenishment Gap*):** Tính trực tiếp $\text{replenishmentGapBps} = \text{sequentialIsBps} - \text{idealizedIsBps}$. Tiếp đó, **`POST /api/execution/twap-batch`** (`server/twapBatchBenchmark.ts`) chạy quét có hệ thống trên **30–50 điểm thời gian phân bố đều trong `LO_AM` và `LO_PM`** cho toàn bộ 8 mã, báo cáo trung vị, `p10`, `p90`, tỷ lệ không khớp hết (`unfilledRatePct`) và tỷ lệ chia nhỏ bị *phản tác dụng* (`backfireRatePct` — tức chia $K$ đợt lại đắt hơn đi 1 lệnh gộp).

### 5.3. Hệ thống cảnh báo hai tầng, Event Study & Trung tâm Email
NeoScope phân tách nghiêm ngặt hai bộ phát hiện thống kê và một tầng quy tắc người dùng để tránh nhầm lẫn phương pháp:

1. **Bộ phát hiện Streaming (`server/rawReplay.ts`):** Áp dụng **Rolling MAD** (Median Absolute Deviation) với chuẩn hóa bền ngoại lai:
   $$z_{\text{MAD}} = \frac{x_t - \text{median}(x_{t-W:t-1})}{1.4826 \cdot \text{MAD}(x_{t-W:t-1})}$$
   yêu cầu tối thiểu 10 quan sát hợp lệ trước đó; tự động chuyển về độ lệch chuẩn mẫu nếu $\text{MAD} = 0$ (sổ lệnh phẳng liên tiếp), và không phát cảnh báo nếu cả hai độ phân tán đều suy biến, kết hợp `persistence_n = 3` và `cooldown_s = 60`.
2. **Pipeline Cảnh báo Lịch sử (`src/neoscope/analytics/alerts.py` & `server/liveValidationMath.ts`):** Xây dựng **expanding baseline** chỉ từ các phiên *trước đó* theo khóa `symbol × bucket 15 phút` (riêng dòng tiền ngoại gộp theo `symbol` để đủ mẫu). Thước đo chuẩn hóa là:
   $$z = \frac{x - \mu}{\sigma_{\text{eff}}}, \qquad \sigma_{\text{eff}} = \max\!\big(s, \; 0.05\,(P_{95} - P_5), \; 10^{-9}\big)$$
   Phần lớn chỉ báo (`SPREAD_WIDEN`, `DEPTH_EVAPORATION` dùng biến đổi $\log(1+\text{depth})$, `TRADE_BURST`) phải vượt **đồng thời** ngưỡng $|z| \ge 3.0$ và phân vị thực nghiệm $\ge 99\%$ (giảm bẫy phân phối lệch); riêng `OBI_EXTREME` dùng cổng phân vị của $|\text{OBI}|$ do bị chặn trong $[-1, 1]$, còn `FOREIGN_BURST` dùng cổng đuôi khác 0 (`|net| ≥ 2 × p99` của các quan sát ngoại khác 0) để tránh tình trạng *zero-inflated* kéo ngưỡng về 0. Mức ưu tiên `P3` ($\ge 99\%$), `P2` ($\ge 99.5\%$), `P1` ($\ge 99.9\%$) biểu thị **độ hiếm tương đối**, không phải xác suất thua lỗ.
3. **Post-Alert Event Study (`[-5m → +10m]`):** Theo dõi diễn biến spread và depth trước/sau thời điểm kích hoạt cảnh báo để đánh giá hậu nghiệm (mang tính mô tả liên hệ thời gian, không khẳng định nhân quả).
4. **Cảnh báo tùy chỉnh (`src/lib/customAlerts.ts` + `POST /api/alerts/custom-eval`) & Email Center (`server/emailAlerts.ts`):** Cho phép tạo/bật/tắt quy tắc cá nhân trên 6 chỉ số (`lhs`, `volatility_bps`, `spread_bps`, `depth_vnd`, `abs_obi`, `foreign_remain_pct`) cho từng mã hoặc toàn bộ (`ALL`), lưu bền vững qua `localStorage`, quét cả hai tầng `BAR_1M` và `SNAPSHOT_5S`, và hỗ trợ gửi email HTML đã thoát mã chống XSS qua Nodemailer SMTP (hoặc chế độ Preview/Log cục bộ khi chưa cấu hình `SMTP_*`).

### 5.4. Theo dõi Dòng tiền ngoại `MA10` & Cảnh báo Cạn Room (`Room Exhaustion Alert`)
- **Chuỗi đa phiên & `MA10` (`server/foreignHistoryMath.ts`):** Tổng hợp tối đa 10 phiên gần nhất cho từng mã (`remainShares`, `remainPct`, `remainValueVnd`, `dailyRoomDeltaPctPts`, `foreignNetVnd`, `foreignSharePct`) và tính đường trung bình trượt 10 phiên **`netFlowMa10Vnd`**, **`absNetFlowMa10Vnd`**, **`roomDeltaMa10PctPts`** cùng chuỗi phiên mua/bán ròng liên tiếp.
- **Định lượng vận tốc & gia tốc cạn room (`computeRoomExhaustionAlert`, `src/lib/foreignFlow.ts`):** Đo tốc độ tiêu thụ room nội ngày theo **`đpt/giờ`** (`decaySpeedPctPtsPerHr`) và **`cổ phiếu/giờ`** (`decaySpeedSharesPerHr`), tính gia tốc gần nhất (`recentAccelPctPtsPerHr` → `ACCELERATING / STEADY / DECELERATING / REFILLING`), phân loại 7 cấp (`EXHAUSTED / CRITICAL / WARNING / WATCH / STABLE / REFILLING / NO_DATA`) và ước tính thời gian/số phiên HOSE (`4.5 giờ/phiên`) chạm các ngưỡng **`10%`**, **`5%`**, và **`0%`**.
- **Chuẩn provenance SSI:** Dùng **`CONFIRMED`** (`d_f_net_val = Δbuy_value − Δsell_value` với bảo vệ reset/đến muộn) khi nguồn trả counter lũy kế hợp lệ (ví dụ `2026-11-27_MERGED`), và tự động suy diễn **`DERIVED_ROOM = -Δf_remain × Mid`** trên các phiên chỉ phát `foreignRemain` (`2026-11-19` → `2026-11-26`), công bố rõ trạng thái `contractProbe.flowContractStatus` ngay trên giao diện.

---

## 6. Kiến trúc hệ thống & Quy trình vận hành 8 màn hình

NeoScope được thiết kế theo mô hình **Full-Stack 7 tầng**, đóng gói workspace Node.js (`npm` workspace tại gốc điều phối `neoscope/`) phục vụ cả chạy cục bộ lẫn triển khai container, kết hợp với pipeline Python nghiên cứu ngoại tuyến (`src/neoscope/`):

```text
[1] Thu thập (Ingestion): SSI FastConnect v3 (Primary) / VPBankS NEO (Backup) / Synthetic / RSS News
       │  TokenBucket 5 req/s · OAuth2 server-side · SSRF guard · Zero order-entry
       ▼
[2] Kho RAW bất biến (`data/raw/<NAMESPACE>/*.jsonl.gz` + SHA-256 `manifest.json`)
       │  └─▶ Live SSE Replay (`GET /api/stream/replay` @ 5×/20×/50×) + News SSE (`/api/news/stream`)
       ▼
[3] Chuẩn hóa & Kiểm soát chất lượng (`scaleUnit ×1000`, `ATO/ATC→null`, 12 cờ bẫy dữ liệu)
       │
       ▼
[4] Hồ Curated (Parquet / JSON.gz) & Đối chiếu đa nguồn (`WS Curated` vs `SSI REST DailyOHLC`)
       │
       ▼
[5] Động cơ Định lượng: `LHS`, `MAD & Custom Alerts`, `IS + Sequential/Batch TWAP`, `Foreign MA10`, `Walk-Forward`
       │
       ▼
[6] Máy chủ Express API Proxy (`:3000` — 44 endpoint REST & SSE + `LiveAutoValidationCoordinator`)
       │
       ▼
[7] Giao diện React 19 + Recharts + Plotly (8 Tabs · Heatmap Neon 3D · News Trend 7D · Audit Export)
```

### 6.1. Bản đồ 44 endpoint API chính của Express Server (`server.ts`)
- **Tổng quan, Phiên & Streaming (SSE):** `/api/health`, `/api/bootstrap`, `/api/trends`, `/api/session/:date`, `/api/tape/:date/:symbol`, `/api/stream/replay` (SSE), `/api/realtime/stream` (SSE), `/api/realtime/control`.
- **Thanh khoản, Stress & Dòng tiền ngoại:** `/api/liquidity/profile`, `/api/liquidity/price-tiers`, `/api/liquidity/lhs-history`, `/api/foreign/history`, `/api/portfolio/stress`.
- **Thực thi, So sánh phiên & TWAP Benchmark:** `/api/execution/timestamps`, `/api/execution/estimate`, `/api/execution/estimate-live`, `/api/execution/compare-sessions`, `/api/execution/simulate`, `/api/execution/twap-replay`, `/api/execution/twap-batch`.
- **Cảnh báo, Event Study & Trung tâm Email:** `/api/alerts/custom-eval`, `/api/alerts/lab`, `/api/alerts/context`, `/api/alerts/spread-2sigma`, `/api/alerts/event-study`, `/api/alerts/email-config`, `/api/alerts/email-verify`, `/api/alerts/email-preview`, `/api/alerts/email-test`, `/api/alerts/email-logs`.
- **Tin tức Thị trường Realtime & Tâm lý:** `/api/news`, `/api/news/refresh`, `/api/news/health`, `/api/news/sources`, `/api/news/stream` (SSE).
- **Kiểm chứng, Đối chiếu đa nguồn, Đồng bộ & Kiểm toán:** `/api/validation/extra`, `/api/data-quality/reconciliation`, `/api/live-status`, `/api/live-sync`, `/api/live-sync/auto-status`, `/api/provider/status`, `/api/provider/probe`, `/api/provider/rest-context`, `/api/system/chaos-demo`, `/api/system/self-check`, `/api/system/audit-evidence`.

*(Xem **Phụ lục A** cho Từ điển Dữ liệu Đầy đủ các bảng Parquet, Results và TypeScript Web Contracts).*

### 6.2. Quy trình trình diễn 8 màn hình liền mạch
1. **Tổng quan:** Bật **Live RAW Stream Replay (SSE)** tốc độ `20×` để quan sát 4 trạm xử lý theo thời gian thực; xem **Heatmap Watchlist mật độ cao** và thẻ **Foreign Flow MA10 & Room Exhaustion Alert**.
2. **Thanh khoản:** Chỉnh trọng số **What-If Sandbox** (Spearman $\rho$), xem **U-Shape 15'**, **Heatmap thanh khoản đa tầng**, **Liquidity Beta Commonality**, **Portfolio Stress Check** và **Foreign Room Radar** 10 phiên.
3. **Mô phỏng chi phí:** Dùng **So sánh 2 phiên**, đối chiếu **Biên tối ưu Almgren-Chriss $K^*$** với **TWAP Replay Tuần tự ($t_0 + i\cdot\Delta t$)**, chạy **Batch TWAP Benchmark (`LO_AM`/`LO_PM`)** và tải **Execution Playbook (.md/.csv)**.
4. **Cảnh báo:** Tạo nhanh luật **Cảnh báo tùy chỉnh** (`+ LHS < 10`, `+ σ > 50 bps`), lọc vi phạm trong bảng riêng, kiểm tra **Event Study `[-5m → +10m]`**, **Email Center**, và bấm `Mô phỏng →` sang Buồng thực thi.
5. **Tin tức (`NewsPanel`):** Quan sát huy hiệu SSE `Trực tiếp · Tự động mỗi 30s`, tóm tắt tâm lý 25 tiêu đề mới nhất, biểu đồ Recharts **Xu hướng tâm lý 7 ngày**, lọc chuyên mục (`Vĩ mô`/`Doanh nghiệp`/`Thị trường`) và tìm kiếm không dấu theo mã CK.
6. **Kiểm chứng ngoài mẫu:** Kiểm tra bảng đối chiếu **`SYNTHETIC` vs `LIVE_SSI`**, trạng thái sẵn sàng từ **`assessPiCoverage`** (`undercovered` / `below-target-inconclusive` / `at-or-above-target`), **Calibration Curve `50–95%`**, **Cluster Bootstrap** và **Failure Cases**.
7. **Dữ liệu & Chất lượng:** Kiểm tra phân bố **12 cờ bẫy dữ liệu**, bảng **Cross-Source Reconciliation (WS Curated vs REST DailyOHLC)**, chạy **Dual API Probe (SSI + NEO)**, thử nghiệm **Chaos Fault Injection Lab** (`RATE_LIMIT_429`, `WS_SILENCE`), và tải **`neoscope_audit_evidence.json`**.
8. **Bảng thuật ngữ (`?`):** Tra cứu tức thời mọi khái niệm vi cấu trúc, công thức và giới hạn diễn giải.

---

## 7. Bảo mật, quản lý khóa & tuân thủ API có trách nhiệm

1. **Cô lập khóa hoàn toàn qua biến môi trường (`process.env`):** `SSI_API_KEY`, `SSI_API_SECRET`, `SSI_OTP` (tùy chọn), `NEO_USERNAME`, `NEO_PASSWORD`, và `SMTP_*` chỉ được nạp phía máy chủ qua `dotenv`; không bao giờ lưu vào YAML, Git, RAW archive, `manifest.json` hay mã nguồn client. Tệp `.env.example` chỉ chứa danh sách tên biến mẫu.
2. **Giao diện không nhập và không rò rỉ thông tin nhạy cảm:** `GET /api/provider/status` chỉ trả về cờ boolean (`hasSsiApiKey`, `hasSsiSecret`, `neoBackupReady`) và URL/hạn mức công khai. `POST /api/provider/probe` và `/api/alerts/email-verify` chỉ trả về mã HTTP, độ trễ (ms) và thông báo chẩn đoán an toàn.
3. **Phòng vệ mạng & tuân thủ tần suất:** Bộ thu RSS tin tức (`server/news/`) áp dụng bộ lọc chống **SSRF** (chỉ cho phép HTTPS tới danh sách domain/feed công khai đã kiểm soát và chặn dải IP nội bộ); REST client dùng `TokenBucketLimiter` giới hạn **`5 req/s`**, timeout `20s`, backoff lũy tiến (`1.0s`, tối đa `3` lần retry) và hàng đợi hữu hạn `10,000` bản ghi.
4. **Cam kết chỉ đọc (Read-only Verification):** Không tồn tại bất kỳ hàm hay endpoint đặt/sửa/hủy lệnh giao dịch thật nào trong cả tầng TypeScript lẫn Python — được bảo chứng bằng unit test tĩnh (`tests/test_ssi_rest.py`, `tests/test_safety.py` và `server/systemSelfCheck.test.ts`).

---

## 8. Kết quả thực nghiệm & kiểm chứng

Mọi số liệu định lượng dưới đây được trích xuất trực tiếp và kiểm chứng khớp 100% với tệp tổng hợp chuẩn `data/results/summary.json` (`SYNTHETIC`, `config_hash = 04c3812c60446fad`) và `data/results/SSI/summary.json` (`LIVE_SSI`, `updated_at = 2026-11-30T11:24:41.866Z`, `config_hash = fe65029641a10ab1`), cùng kiểm tra trực tiếp trên `predictions.json.gz`, `alerts.json.gz`, `quality.parquet` và API `POST /api/execution/twap-batch`.

### 8.1. Quy mô dữ liệu & Giải phẫu 12 Bẫy chất lượng (`SYNTHETIC` vs `LIVE_SSI`)
- **`SYNTHETIC`:** `10` phiên (`2026-11-03` → `2026-11-16`: `5` phiên train + `5` phiên test OOS `11-10..11-16`), `8` mã HOSE (`large`: `HPG, VCB, FPT, SSI`; `thin`: `PDR, DIG, NLG, HCM`). Tổng **`217,049`** bản ghi RAW → **`216,165`** bản ghi Curated sạch (loại **`884`** bản ghi trùng).
- **`LIVE_SSI` (đến `2026-11-30`):** `7` phiên curated (`2026-11-19`, `11-20`, `11-23`, `11-25`, `11-26`, `11-27_MERGED`, `11-30`), `5` ngày kiểm thử OOS (`11-23`, `11-25`, `11-26`, `11-27`, `11-30`), `8` mã HOSE. Tổng **`1,134,780`** bản ghi RAW → **`1,032,322`** bản ghi Curated (khử chính xác **`102,458`** bản ghi trùng lặp; `462,259` snapshot trong tổng hợp kiểm chứng).

| Cờ chất lượng / Loại bỏ | `SYNTHETIC` (10 phiên) | `LIVE_SSI` (7 phiên) | Ý nghĩa kiểm toán vi cấu trúc |
|---|---:|---:|---|
| `DUPLICATE` (bị loại trước Curated) | `884` (`0.41%` RAW) | **`102,458`** (`9.03%` RAW) | Nếu không khử trùng lặp qua MD5 cửa sổ trượt, khối lượng & số tick bị thổi phồng ~9% trên luồng SSI. |
| `NULL_FIELD` | `32,920` (`15.2%`) | **`1,032,322`** (**`100.0%`**) | Bằng chứng định lượng về nguyên tắc **không ngụy tạo dữ liệu**: SSI không phát `totalBidQTTY`/`totalAskQTTY`, nên mọi bản ghi đều giữ `null` và gắn cờ thay vì gán tổng 3 mức. |
| `OUT_OF_ORDER` | `474` | **`184,568`** (`17.9%`) | Phản ánh độ trễ phân mảnh giữa các topic `ssi_quote`, `ssi_trade`, `ssi_room` trên mạng thực — chứng minh sự cần thiết của sắp xếp lại theo event/arrival sequence. |
| `LATE_ARRIVAL` | `473` | **`6,400`** | Gói tin trễ mạng được tách riêng, bảo vệ `cum_vol` không bị tụt ngược khi đối chiếu với `DailyOHLC`. |
| `BEYOND_BAND` | `0` | **`715`** | Phát hiện các quote vượt biên trần/sàn trước khi tính midpoint. |
| `STALE_GAP` (`> 30s` trong LO) | `17` | **`433`** | Đánh dấu khoảng đứt gãy luồng dữ liệu thật, không đánh đồng với thị trường đứng yên. |
| `MISSING_LEVEL` / `NO_BOOK` / `ATO_ATC` | `871` / `320` / `320` | `62` / `62` / `0` (trên LO) | Loại bỏ chính xác các khung sổ khuyết mức hoặc phiên khớp lệnh định kỳ khỏi bài toán đo spread liên tục. |

### 8.2. Hiệu năng dự báo Implementation Shortfall ngoài mẫu (`SYNTHETIC` vs `LIVE_SSI`)

#### A. Bảng chi tiết trên `SYNTHETIC` (`5` folds OOS · `n = 1,200` lệnh test/mô hình · quy mô TB `1,065.6 triệu VND`)
| Mô hình | Phân nhóm đánh giá | Số lệnh (`n`) | MAE (bps) | RMSE (bps) | Bias (bps) |
|---|---|---:|---:|---:|---:|
| **Mô hình đầy đủ (`full`)** | Toàn bộ (`ALL`) | 1,200 | **1.92** | **7.33** | **+0.03** |
| Quét sổ tất định (`ladder_only`) | Toàn bộ (`ALL`) | 1,200 | 2.16 | 8.23 | +1.17 |
| Giá giữa ngây thơ (`naive_mid`) | Toàn bộ (`ALL`) | 1,200 | 17.20 | 21.03 | -16.64 |
| **Mô hình đầy đủ (`full`)** | **Vượt sổ (`beyond_book`)** | 167 | **13.78** | **19.66** | **+0.25** |
| Quét sổ tất định (`ladder_only`) | Vượt sổ (`beyond_book`) | 167 | 15.54 | 22.05 | +8.42 |
| Giá giữa ngây thơ (`naive_mid`) | Vượt sổ (`beyond_book`) | 167 | 27.22 | 31.51 | -23.19 |
| `full` / `ladder_only` | Trong sổ (`in_book`) | 1,033 | 0.00 | 0.00 | 0.00 |
| `full` theo nhóm vốn hóa | VN30 (`large`) / Midcap (`thin`) | 600 / 600 | **0.05 / 3.79** | **1.07 / 10.31** | **+0.05 / +0.02** |

#### B. Bảng chi tiết trên `LIVE_SSI` (`7` phiên · `5` ngày OOS `11-23 → 11-30` · `n = 1,200` dự báo/mô hình · quy mô TB `1,067.9 triệu VND`)
| Mô hình | Phân nhóm đánh giá | Số lệnh (`n`) | MAE (bps) | RMSE (bps) | Bias (bps) |
|---|---|---:|---:|---:|---:|
| **Mô hình đầy đủ (`full`)** | Toàn bộ (`ALL`) | 1,200 | **1.35** | **5.22** | **+0.16** |
| Quét sổ tất định (`ladder_only`) | Toàn bộ (`ALL`) | 1,200 | 1.68 | 6.11 | +0.88 |
| Giá giữa ngây thơ (`naive_mid`) | Toàn bộ (`ALL`) | 1,200 | 18.01 | 22.99 | -17.46 |
| **Mô hình đầy đủ (`full`)** | **Vượt sổ (`beyond_book`)** | 191 | **8.49** | **13.09** | **+1.03** |
| Quét sổ tất định (`ladder_only`) | Vượt sổ (`beyond_book`) | 191 | 10.57 | 15.32 | +5.51 |
| Giá giữa ngây thơ (`naive_mid`) | Vượt sổ (`beyond_book`) | 191 | 20.62 | 26.92 | -17.15 |
| `full` / `ladder_only` | Trong sổ (`in_book`) | 1,009 | 0.00 | 0.00 | 0.00 |
| `naive_mid` | Trong sổ (`in_book`) | 1,009 | 17.52 | 22.16 | -17.52 |
| `full` theo nhóm vốn hóa | VN30 (`large`) / Midcap (`thin`) | 600 / 600 | **0.07 / 2.64** | **0.45 / 7.37** | **+0.03 / +0.30** |

#### C. Đối chiếu suy luận cụm phiên (`Session-Cluster Bootstrap`, 2,000 lần lặp)
- **Trên `SYNTHETIC` (`beyond_book`, `n_sessions = 5`):** $\Delta\text{MAE}(\text{full} - \text{ladder\_only}) = \mathbf{-1.73\text{ bps}}$, CI95 **`[-2.26, -1.27]`**, giá trị theo từng ngày đều âm (`11-10: -0.91`, `11-11: -1.53`, `11-12: -1.51`, `11-13: -2.54`, `11-16: -2.19` bps), kiểm định dấu hai phía $p = 0.0625$. So với `naive_mid` trên `ALL`: $\Delta\text{MAE} = \mathbf{-15.28\text{ bps}}$ (`CI95 [-15.52, -15.04]`).
- **Trên `LIVE_SSI` (`beyond_book`, `n_sessions = 5`):** $\Delta\text{MAE}(\text{full} - \text{ladder\_only}) = \mathbf{-2.04\text{ bps}}$, CI95 **`[-2.49, -1.67]`**; điểm đáng chú ý là **cả 5/5 phiên giao dịch thật đều có mức giảm sai số âm rõ rệt** (`11-23: -2.03`, `11-25: -2.05`, `11-26: -1.83`, `11-27: -2.86`, `11-30: -1.42` bps). Trên toàn mẫu `ALL`, `full` cải thiện **`-0.33 bps`** (`CI95 [-0.45, -0.25]`) so với `ladder_only` và giảm **`-16.66 bps`** (`CI95 [-16.99, -16.22]`) so với `naive_mid`.
- **Giải thích bản chất:** `naive_mid` mang thiên lệch âm rất nặng (`-17.46 bps` trên `LIVE_SSI`, `-16.64 bps` trên `SYNTHETIC`) vì dự báo 0 bps cho mọi lệnh, trong khi `ladder_only` mang thiên lệch dương ở `beyond_book` (`+5.51 bps` trên `LIVE_SSI`, `+8.42 bps` trên `SYNTHETIC`) vì giả định sai phần dư vượt sổ. Mô hình `full` đưa bias về gần 0 (`+0.25 bps` synthetic; `+1.03 bps` live) nhờ tích hợp hồ sơ khối lượng theo khung 15 phút và drift $\kappa_{\text{fold}}\cdot\text{OBI}_0\cdot\tau_s$. Tuy nhiên, do mới có **5 cụm phiên OOS**, kiểm định dấu hai phía có ngưỡng p-value rời rạc tối thiểu $2\times(0.5)^5 = 0.0625$, nên kết quả chỉ mang ý nghĩa **bằng chứng hướng tích cực bước đầu**, chưa phải bằng chứng xác nhận tính tổng quát.

### 8.3. Đường cong hiệu chỉnh đa mức (`50–95%`) & Đánh giá sẵn sàng `assessPiCoverage` — Phát hiện về Đuôi dày (Fat-Tail)

Một đóng góp phân tích trung thực nổi bật của NeoScope là **không dừng lại ở PI90 toàn mẫu** (vốn đạt `98.5%` ở `SYNTHETIC` và `97.75%` ở `LIVE_SSI` nhưng bị thổi phồng nhân tạo bởi `1,033` và `1,009` lệnh `in_book` có bề rộng PI bằng `0`), mà kiểm tra toàn bộ **đường cong hiệu chỉnh 4 mức (`50% / 80% / 90% / 95%`)** chỉ trên tập **`beyond_book`** kết hợp logic phân loại sẵn sàng **`assessPiCoverage`** (`src/lib/validationReadiness.ts`):

| Mức danh nghĩa ($z$) | `SYNTHETIC beyond_book` (`n = 167`) Empirical [Wilson CI95] · Width | `LIVE_SSI beyond_book` (`n = 191`) Empirical [Wilson CI95] · Width | Chênh lệch (Live − Danh nghĩa) & Ý nghĩa |
|---:|---|---|---|
| **50%** (`z = 0.6745`) | **50.9%** (`85/167`, `[43.4%, 58.4%]`) · `27.0 bps` | **57.1%** (`109/191`, `[50.0%, 63.9%]`) · `19.9 bps` | **`+7.1 đpt`** — Phần thân trung tâm của phân phối trên `LIVE_SSI` được bao phủ bảo thủ (rộng hơn chuẩn). |
| **80%** (`z = 1.2816`) | **79.0%** (`132/167`, `[72.3%, 84.5%]`) · `51.3 bps` | **78.5%** (`150/191`, `[72.2%, 83.8%]`) · `37.8 bps` | **`-1.5 đpt`** — Khớp sát ngưỡng 80%, sai lệch trong biên dao động mẫu. |
| **90%** (`z = 1.6449`) | **89.2%** (`149/167`, `[83.6%, 93.1%]`) · `65.8 bps` | **85.9%** (`164/191`, **`[80.2%, 90.1%]`**) · `48.5 bps` | **`-4.1 đpt`** — `assessPiCoverage` phân loại **`below-target-inconclusive`** (`0.859 < 0.90 ≤ 0.901`): thấp hơn mục tiêu nhưng CI95 vẫn chạm 90%. |
| **95%** (`z = 1.9600`) | **94.6%** (`158/167`, `[90.1%, 97.1%]`) · `78.4 bps` | **89.5%** (`171/191`, `[84.4%, 93.1%]`) · `57.8 bps` | **`-5.5 đpt`** — Cận trên Wilson `93.1% < 95%`: **thiếu phủ rõ rệt ở cực đuôi** do cú sốc nhảy giá/hụt sổ thực tế trên HOSE mang phân phối đuôi dày (leptokurtic), không tuân theo chuẩn Gaussian $\pm 1.96\sigma_{\text{exec}}$. |

*Kết luận định lượng:* Khoảng tin cậy `±z·σ_exec` hiệu chỉnh bằng hệ số nhân vô hướng $Y_{\text{fold}}$ hoạt động gần như hoàn hảo trên môi trường giả lập Gaussian (`SYNTHETIC`: `50.9% / 79.0% / 89.2% / 94.6%`), nhưng khi đối mặt dữ liệu thật `LIVE_SSI`, hiện tượng **phồng ở trung tâm (`57.1%` vs `50%`) nhưng thiếu hụt ở hai đuôi (`89.5%` vs `95%`)** là chữ ký kinh điển của **phân phối lợi suất vi cấu trúc đuôi dày (kurtosis cao)** — chỉ ra chính xác hướng nâng cấp cần dùng *quantile regression* hoặc *Conformalized Quantile Prediction* ở giai đoạn tiếp theo.

### 8.4. Thực nghiệm Chia nhỏ lệnh: Batch TWAP Benchmark trên Dữ liệu thật `LIVE_SSI` (`2026-11-25`)
Để kiểm chứng không phụ thuộc vào một thời điểm đơn lẻ, động cơ `runTwapBatchBenchmark` được thực thi trên phiên thật `LIVE_SSI 2026-11-25` với kịch bản **BÁN 2 tỷ VND**, bước chia $\Delta t = 30\text{s}$, phí `15 bps`, thuế `10 bps`, $\rho = 15\%$, đánh giá trên **288 điểm thời gian** phân bố đều trong `LO_AM` (`n=69` VN30, `n=63` Midcap) và `LO_PM` (`n=75` VN30, `n=81` Midcap):

| Nhóm cổ phiếu | Số đợt ($K$) | Idealized Median (bps) | Sequential Median (bps) | Median Gap (bps) | P90 Gap (bps) | Chưa khớp hết (`unfilled %`) | Phản tác dụng (`backfire %` vs $K=1$) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **VN30 lớn** (`n=144`) | `1 lệnh gộp` | `12.71` | `12.67` | `0.00` | `0.00` | `1.4%` | `—` |
| **VN30 lớn** (`n=144`) | `2 đợt` | `12.36` | `12.38` | `0.00` | **`+3.99`** | `0.0%` | `9.0%` |
| **VN30 lớn** (`n=144`) | `4 đợt` | `12.24` | `12.30` | `0.00` | **`+10.17`** | `0.0%` | `17.4%` |
| **VN30 lớn** (`n=144`) | `8 đợt` | `12.24` | `12.24` | `0.00` | **`+16.98`** | `0.0%` | `20.8%` |
| **VN30 lớn** (`n=144`) | `12 đợt` | `12.24` | `12.29` | `0.00` | **`+20.37`** | `0.0%` | **`30.6%`** |
| **Midcap mỏng** (`n=144`) | `1 lệnh gộp` | `37.91` | `23.09` | `-0.81` | `0.00` | **`52.1%`** *(TB dư 28.5%)* | `—` |
| **Midcap mỏng** (`n=144`) | `2 đợt` | `29.02` | `22.57` | `-0.05` | `+6.17` | `33.3%` | `47.2%` |
| **Midcap mỏng** (`n=144`) | `4 đợt` | `22.57` | `22.36` | `0.00` | **`+12.21`** | `20.8%` | `48.6%` |
| **Midcap mỏng** (`n=144`) | `8 đợt` | `22.32` | `21.08` | `0.00` | **`+20.88`** | `5.6%` | `49.3%` |
| **Midcap mỏng** (`n=144`) | `12 đợt` | `19.98` | `19.98` | **`+1.91`** | **`+29.91`** | `0.7%` | **`51.4%`** |

**Ba hàm ý giao dịch thực tế rút ra trực tiếp từ Batch Benchmark:**
1. **Trên VN30**, lệnh 2 tỷ VND vốn đã gần như khớp trọn trong 3 mức sổ (`unfilled = 1.4%` tại $K=1$, `0%` từ $K \ge 2$). Việc chia nhỏ thành `8–12` đợt hầu như không tiết kiệm thêm trượt giá trung vị (`12.67` → `12.24–12.29 bps`) nhưng lại đẩy tỷ lệ bị *đắt hơn đi 1 lệnh* lên tới **`20.8%–30.6%`** và phơi nhiễm đuôi trôi giá **`p90 = +16.98 đến +20.37 bps`**.
2. **Trên Midcap mỏng**, nếu đi `1 lệnh gộp`, tới **`52.1%`** số lượt không thể khớp hết trong chân trời (trung bình còn dư `28.5%` khối lượng) và median chi phí lý tưởng lên tới `37.91 bps`. Chia thành **`4–8 đợt`** giảm mạnh tỷ lệ không khớp xuống `20.8% → 5.6%` và hạ median xuống `21.08–22.36 bps`; nhưng khi chia quá dày lên **`12 đợt`**, ngay cả trung vị khoảng cách hồi sổ cũng chuyển dương (`+1.91 bps`), `p90` vọt lên **`+29.91 bps`** và **`51.4%`** số lượt trở nên đắt hơn 1 lệnh gộp!
3. **Khác biệt phiên sáng/chiều:** Ở Midcap với $K=12$, pha `LO_PM` chịu **`p90Gap = +39.78 bps`** (`medianGap = +3.62 bps`), nặng hơn đáng kể so với `LO_AM` (`p90Gap = +24.25 bps`, `medianGap = +0.34 bps`) do sổ lệnh chiều mỏng hơn và nhạy hơn trước áp lực bán nối tiếp.

### 8.5. Tính hợp lệ cấu trúc của LHS, OBI, Cảnh báo & Phục hồi thanh khoản

- **LHS Forward IC (tương quan Spearman với 15 phút Forward ILLIQ):**
  - `SYNTHETIC`: trung bình **`-0.789`** (dao động `-0.758` đến `-0.815`). Độ nhạy trọng số Spearman giữ **`0.956 – 0.974`**.
  - `LIVE_SSI`: trung bình **`-0.652`**, thể hiện đường cong học tập ổn định rõ rệt qua từng ngày khi lịch sử tích lũy dày hơn: `2026-11-23: -0.490` → `11-25: -0.635` → `11-26: -0.706` → `11-27: -0.714` → `11-30: -0.716`. Độ nhạy xáo trộn trọng số giữ **`0.930 – 0.967`** (thấp nhất khi nhân đôi `tightness`: `0.930`, cao nhất khi nhân đôi `immediacy`: `0.967`).
- **Sức dự báo hướng giá 1 phút của OBI (đơn điệu tuyệt đối Q1 → Q5):**
  - `SYNTHETIC` (`n = 1,784`/nhóm): `Q1 -2.35 bps` ($P(\text{tăng}) = 35.5\%$) → `Q5 +2.64 bps` ($P(\text{tăng}) = 44.6\%$), chênh lệch **`Q5 − Q1 = +4.99 bps`**.
  - `LIVE_SSI` (`n = 1,768–1,769`/nhóm): `Q1` ($\overline{\text{OBI}} = -0.421$, **`-3.10 bps`**, $P(\text{tăng}) = 12.4\%$) → `Q2` (`-1.60 bps`) → `Q3` (`-0.08 bps`) → `Q4` (`+0.88 bps`) → `Q5` ($\overline{\text{OBI}} = +0.665$, **`+2.56 bps`**, $P(\text{tăng}) = 21.8\%$), đạt **`Q5 − Q1 = +5.66 bps`**. Đây là liên hệ dự báo trong 5 phiên, không phải quan hệ nhân quả.
- **Hiệu năng Cảnh báo bất thường & Phát hiện về tần suất luồng (`SYNTHETIC` vs `LIVE_SSI`):**
  - Trên `SYNTHETIC` (có nhãn ground-truth, tổng **`292`** cảnh báo): `DEPTH_EVAPORATION` (`90` cảnh báo, `P = 97.8%`, `R = 80.0%`), `SPREAD_WIDEN` (`87`, `P = 95.4%`, `R = 53.3%`), `TRADE_BURST` (`44`, `P = 100.0%`, `R = 60.0%`), `FOREIGN_BURST` (`36`, `P = 50.0%`, `R = 90.0%`), `OBI_EXTREME` (`35`, `P = 57.1%`, `R = 70.0%`).
  - Trên `LIVE_SSI` (không có nhãn ground-truth, tổng **`5,145`** cảnh báo qua các phiên test): `DEPTH_EVAPORATION: 1,499`, `OBI_EXTREME: 1,498`, `SPREAD_WIDEN: 1,409`, `FOREIGN_BURST: 705`, `TRADE_BURST: 34`. Sự chênh lệch số lượng lớn (`5,145` vs `292`) minh họa trực tiếp cảnh báo tại `docs/thresholds.md`: tham số `persistence_n = 3` tính theo *số quan sát liên tiếp* rất nhạy với nhịp phát tick dày hơn trên luồng live thực tế và phản ánh thực tế rằng biến động nội ngày thật không phân bố đều như bộ sinh synthetic.
- **Phục hồi độ sâu sau cú sốc khối lượng (`Resilience`):**
  - `SYNTHETIC`: `large` (`4,540` đợt: median `5.0s`, p90 `10.0s`, chưa phục hồi `0.44%`); `thin` (`4,283` đợt: median `5.0s`, p90 `10.0s`, chưa phục hồi `0.51%`).
  - `LIVE_SSI`: `large` (`15,881` đợt: median **`0.123s`**, p90 **`5.0s`**, chưa phục hồi **`2.54%`**) so với `thin` (`4,411` đợt: median **`0.729s`**, p90 **`15.0s`**, chưa phục hồi **`4.08%`**) — cho thấy cấu trúc hồi thanh khoản trên thị trường thật phân hóa mạnh gấp 3–6 lần giữa trụ VN30 và Midcap.

### 8.6. Kiểm thử phần mềm tự động, Biên dịch & Kiểm toán
- **Kiểm thử tự động TypeScript (`npm test` via `tsx --test`):** Ghi nhận trực tiếp ngày `2026-11-30` sau khi hoàn thiện module `src/lib/validationReadiness.ts` và tích hợp `assessPiCoverage`: **`187/187 PASS` (`0` fail)** trên toàn bộ các suite thuộc `server/*.test.ts`, `src/server/*.test.ts`, `src/lib/*.test.ts`, `src/news/*.test.ts`.
- **Kiểm tra kiểu tĩnh & Đóng gói sản phẩm:** `npm run lint` (`tsc --noEmit`) đạt **exit code `0`**; `npm run build` (`vite build`) đạt **exit code `0`** (tạo bundle JS ~`5.7 MB` do tích hợp `plotly.js-dist-min` và `recharts`; có cảnh báo chunk > 500 kB của Vite, cần tách dynamic chunk khi tối ưu production).
- **Máy chủ API & Runtime AI Studio (`:3000`):** Đã kiểm tra thực tế trên `http://127.0.0.1:3000` các endpoint `/api/health`, `/api/validation/extra` (xác nhận trả về `pi90BeyondBookWilsonHiPct`), và `POST /api/execution/twap-batch` trên `LIVE_SSI 2026-11-25`.
- **Bộ kiểm thử Python (`pytest` trong `/neoscope/tests/` — 18 tệp `test_*.py`):** Mã nguồn chứa đầy đủ 18 suite kiểm thử cho pipeline Python (`test_alerts.py`, `test_calibration.py`, `test_execution.py`, `test_ssi_adapter.py`, `test_ssi_rest.py`, `test_safety.py`, v.v.) dành cho môi trường `.venv` Python 3.11+. *(Lưu ý môi trường container AI Studio chỉ cài đặt runtime Node.js nên không có sẵn `pytest` để chạy trực tiếp trong container này; trước khi đóng gói hồ sơ nộp cuối kỳ, chạy lại `python -m pytest -q` trong `.venv` cục bộ và lưu log kèm commit cuối).*
- **Gói Bằng chứng Kiểm toán (`neoscope_audit_evidence.json`):** Xuất trực tiếp qua `GET /api/system/audit-evidence`, tổng hợp `config_hash`, trạng thái test, manifest RAW SHA-256 và chỉ số OOS.

### 8.7. Giao thức Kiểm thử Người dùng (User Testing Protocol & Observation Template)
> **Trạng thái trung thực:** Đây là kế hoạch và biểu mẫu chuẩn bị cho phiên đánh giá thực tế với người dùng, **không** phải kết quả nghiên cứu đã thu thập. Tuyệt đối không tự điền số liệu hoặc giả lập người tham gia khi chưa thực nghiệm trực tiếp.

- **Đối tượng dự kiến:** 3–5 người dùng thuộc nhóm chuyên viên phân tích / môi giới thực tập / sinh viên Tài chính–Ngân hàng năm cuối.
- **Bộ 5 kịch bản nhiệm vụ chuẩn:**
  1. *Task 1 (RAW SSE & Room ngoại):* Bật **Live RAW Stream Replay SSE** ở tốc độ `20×` trên tab Tổng quan; xác định mã có **Room Exhaustion Alert** đáng chú ý nhất và đọc giá trị `MA10` ngoại.
  2. *Task 2 (Thanh khoản & Stress):* Dùng **What-If Sandbox** quan sát biến động Spearman $\rho$ và chạy **Portfolio Stress Check**.
  3. *Task 3 (Custom Alerts & Event Study):* Tạo luật `LHS < 10` và `σ > 50 bps` trong **Cảnh báo tùy chỉnh**, kiểm tra bảng vi phạm riêng và bấm `Mô phỏng →` tới đúng thời điểm vi phạm.
  4. *Task 4 (TWAP Replay & Batch Benchmark):* Mô phỏng lệnh bán 2 tỷ VND tại thời điểm vi phạm với **TWAP Replay Tuần tự ($\Delta t = 30\text{s}$)**, chạy **Batch TWAP Benchmark**, đối chiếu VN30 vs Midcap và xuất Playbook `.md`.
  5. *Task 5 (Đối chiếu đa nguồn & Kiểm toán):* Kiểm tra **Cross-Source Reconciliation**, chạy **Dual Probe**, thử **Chaos Lab** (`RATE_LIMIT_429`) và tải `neoscope_audit_evidence.json`.

| Người thử | Vai trò | Task hoàn thành (1–5) | Thời gian TB/Task | Nhận xét khó hiểu / Điểm cần cải thiện | Điểm hài lòng (1–5) |
|---|---|---:|---:|---|---:|
| U01 (`[Điền khi thực nghiệm]`) | `[ ]` | `[ ] / 5` | `[ ] giây` | `[Ghi chép quan sát thực tế]` | `[ ] / 5` |
| U02 (`[Điền khi thực nghiệm]`) | `[ ]` | `[ ] / 5` | `[ ] giây` | `[Ghi chép quan sát thực tế]` | `[ ] / 5` |
| U03 (`[Điền khi thực nghiệm]`) | `[ ]` | `[ ] / 5` | `[ ] giây` | `[Ghi chép quan sát thực tế]` | `[ ] / 5` |

---

## 9. Hạn chế và rủi ro (Công bố trung thực)

1. **Giới hạn cỡ mẫu cụm phiên (`5` ngày OOS) & Thiếu phủ đuôi trên `LIVE_SSI`:** Bộ `SYNTHETIC` chỉ phục vụ kiểm chứng cơ chế pipeline; bộ `LIVE_SSI` hiện có 7 phiên và 5 ngày test OOS. Với $N_{\text{cluster}} = 5$, p-value rời rạc tối thiểu của kiểm định dấu hai phía là `0.0625`, do đó mọi cải thiện $\Delta\text{MAE} = -2.04\text{ bps}$ mới là bằng chứng hướng định lượng sơ khởi. Trên `beyond_book` (`n = 191`), PI90 đạt **`85.9%`** (Wilson `[80.2%, 90.1%]` → `below-target-inconclusive`) và PI95 chỉ đạt **`89.5%`**, cho thấy phương pháp nhân sai số Gaussian $\pm z\sigma_{\text{exec}}$ đánh giá thấp rủi ro đuôi dày trên sổ lệnh HOSE thật.
2. **Sổ lệnh lịch sử bị động trong TWAP Replay & vắng bóng vị trí hàng đợi:** Dù `runTwapSequentialReplay` đã loại bỏ giả định hồi sổ 100% và chặn đếm trùng cùng snapshot, mô phỏng vẫn chạy trên sổ lệnh lịch sử bị động — chưa mô hình hóa *queue position* (vị trí xếp hàng lệnh giới hạn), thanh khoản ẩn (*iceberg*), độ trễ định tuyến mạng/sàn hay phản ứng tự rút/đè lệnh từ nhà tạo lập đối ứng với chính lệnh đang thực thi (*own-impact market feedback*).
3. **Biên diễn giải của `DERIVED_ROOM` & Heuristic Tâm lý Tin tức:** Trên các phiên `SSI` thiếu bộ đếm lũy kế `buy_value`/`sell_value` (`11-19` → `11-26`), công thức `DERIVED_ROOM = -Δf_remain × Mid` chỉ ước lượng được biến động *ròng*, không bóc tách được doanh số mua/bán gộp triệt tiêu nhau trong cùng khung 5 giây. Tương tự, bộ chấm điểm tâm lý tin tức RSS (`src/news/newsSentiment.ts`) dùng heuristic từ khóa tài chính tiếng Việt nhằm cung cấp ngữ cảnh tham khảo, không phải mô hình ngôn ngữ sâu hiểu ngữ nghĩa mỉa mai hay tín hiệu giao dịch.
4. **Miễn trừ trách nhiệm học thuật:** NeoScope là nguyên mẫu nghiên cứu vi cấu trúc và hỗ trợ phân tích chi phí thực thi, **không** cấu thành tư vấn đầu tư, đánh giá phù hợp hay cam kết giá khớp ngoài thị trường.

---

## 10. Kết luận & hướng phát triển

NeoScope đã chứng minh một cách có hệ thống rằng việc khai thác dữ liệu vi cấu trúc cấp độ sổ lệnh từ **SSI FastConnect API v3 / VPBankS NEO API** mang lại chiều sâu phân tích vượt trội so với bảng giá truyền thống: từ bẫy 12 lỗi dữ liệu và phát lại luồng RAW qua SSE, chuẩn hóa chỉ số thanh khoản LHS 5 cấu phần, giám sát tốc độ cạn room ngoại theo nền `MA10`, cảnh báo đa tầng tích hợp Event Study và Email SMTP, đến kiểm chứng ngoại mẫu Implementation Shortfall và mô phỏng **TWAP Replay Tuần tự + Batch Benchmark 288 mẫu**. Quan trọng hơn cả, hệ thống giữ vững kỷ luật khoa học khi tách bạch rạch ròi `SYNTHETIC` và `LIVE_SSI`, cô lập nhóm `beyond_book`, sử dụng **Session-Cluster Bootstrap** và công bố thẳng thắn hiện tượng thiếu phủ ở cực đuôi `95%` (`89.5%`) qua **`assessPiCoverage`**.

**Hướng phát triển tiếp theo:**
- Tiếp tục ghi nhận liên tục tối thiểu **20–30 phiên giao dịch HOSE thực (`LIVE_SSI`)** qua mọi pha biến động (tăng, điều chỉnh, đáo hạn phái sinh, cơ cấu ETF) để nâng lực kiểm định cụm và hiệu chỉnh lại tham số $(\kappa, Y)$ trên tập *train* mở rộng.
- Nâng cấp khoảng dự báo vượt sổ từ đối xứng Gaussian $\pm z\sigma_{\text{exec}}$ sang **Conformalized Quantile Regression (CQR)** hoặc hồi quy phân vị bất đối xứng để xử lý triệt để hiện tượng đuôi dày (`85.9%` ở PI90 và `89.5%` ở PI95).
- Bổ sung mô hình tác động nhất thời suy giảm theo thời gian (*transient impact propagator*) và mô phỏng xác suất khớp theo hàng đợi cho bộ TWAP Replay tuần tự, đồng thời mở rộng liên thông dữ liệu HNX và hợp đồng tương lai chỉ số `VN30F1M`.

---

## Phụ lục

### Phụ lục A. Từ điển Dữ liệu Đầy đủ (Canonical & Extended Data Dictionary)

#### A.1. Tầng Curated Parquet & Kết quả kiểm chứng (`data/curated/` & `data/results/`)
| Bảng / Schema | Trường cốt lõi | Đơn vị & Kiểu | Nguồn & Quy tắc chuẩn hóa |
|---|---|---|---|
| `snapshots.parquet` / `snapshots.json.gz` | `ts`, `ts_ms`, `seq`, `symbol`, `session_date`, `session`, `group`, `bucket`, `mid`, `spread_bps`, `depth_bid_vnd`, `depth_ask_vnd`, `obi`, `microprice`, `hhi_bid`, `hhi_ask`, `d_vol`, `d_val`, `d_f_net_val`, `bid1..3`, `ask1..3`, `bidvol1..3`, `askvol1..3`, `last_price`, `cum_vol`, `cum_val`, `f_remain`, `f_room`, `flags`, `n_flags`, `ref`, `ceiling`, `floor` | `mid/bid/ask/ref/ceiling/floor`: VND canonical; `spread`: bps; `depth/d_val/cum_val`: VND; `obi`: `[-1,1]`; `hhi`: `[0,1]`; `f_remain/f_room`: cổ phiếu | Chuẩn hóa từ `stockInfo` (nhân `1,000` cho thang legacy/quote SSI) hoặc tách kênh `ssi_quote`/`ssi_trade`/`ssi_room`; `ATO/ATC` → `null` + cờ; `d_f_net_val` gắn nhãn `CONFIRMED` hoặc `DERIVED_ROOM = -Δf_remain × Mid` |
| `bars.parquet` / `bars_lhs.json.gz` | `symbol`, `bar_ts`, `bar_ts_ms`, `session_date`, `group`, `bucket`, `d_vol`, `ret_bps`, `spread_bps`, `depth_bid_vnd`, `depth_ask_vnd`, `obi_last`, `illiq`, `lhs`, `r_tightness`, `r_depth`, `r_immediacy`, `r_stability`, `r_balance` | `ret/spread`: bps; `depth`: VND; `lhs`: `[0,100]`; `r_*`: `[0,1]` | Resample 60 giây; `lhs` tính trung bình trọng số 5 percentile rank trên cửa sổ trượt 15 phút (tối thiểu 5 quan sát) |
| `indices.parquet` | `ts`, `ts_ms`, `index_code`, `session_date`, `value`, `change`, `change_pct`, `total_vol`, `total_val`, `advances`, `declines`, `unchanged` | `value`: điểm; `change_pct`: `%`; `total_val`: VND | Đồng bộ từ `marketInfo` / `ssi_indexsummary` theo `VN30` & `VNINDEX` |
| `quality.parquet` | `session_date`, `symbol`, `flags`, `n` | `n`: số nguyên không âm | Tổng hợp phân bố 12 cờ chất lượng trên toàn bộ bản ghi curated |
| `alerts.parquet` / `alerts.json.gz` | `session_date`, `symbol`, `group`, `ts`, `ts_ms`, `type`, `direction`, `priority`, `scale`, `value`, `signed_value`, `mu`, `sigma`, `z`, `pct`, `bucket`, `n_train` | `priority ∈ {P1,P2,P3}`; `z`: điểm chuẩn hóa baseline lịch sử | Expanding baseline chỉ dùng phiên quá khứ theo `symbol × bucket 15m`; cổng theo loại, persistence/cooldown |
| `predictions.parquet` / `predictions.json.gz` | `order_id`, `fold`, `model`, `regime`, `coverage`, `e_is_bps`, `realized_is_bps`, `lo_bps`, `hi_bps` | `bps`; `coverage ∈ [0,1]` | Walk-forward OOS 5 ngày test cho `naive_mid`, `ladder_only`, `full` trên cả `SYNTHETIC` và `LIVE_SSI` |
| `resilience.parquet` / `resilience.json.gz` | `session_date`, `symbol`, `group`, `ts_ms`, `drop_pct`, `recovery_s`, `recovered` | `recovery_s`: giây; `recovered`: boolean | Thời gian độ sâu 3 mức phục hồi về mức nền sau cú sốc khối lượng |

#### A.2. Schema các mô-đun Web API Nâng cao (TypeScript Contracts)
| Hợp đồng / Endpoint | Trường chính | Đơn vị & Ý nghĩa |
|---|---|---|
| `PiCoverageReadiness` (`src/lib/validationReadiness.ts`) | `assessPiCoverage(coverage, wilsonUpper, target = 0.9)` → `'unavailable' \| 'below-target-inconclusive' \| 'undercovered' \| 'at-or-above-target'` | Chuẩn hóa quyết định sẵn sàng trên UI tab Kiểm chứng: chỉ kết luận `undercovered` khi cả điểm ước lượng lẫn cận trên Wilson đều `< target`. |
| `ValidationExtra.liveBenchmark` (`GET /api/validation/extra`) | `maeFullBps`, `maeLadderBps`, `maeNaiveBps`, `deltaMaeBeyondBookBps`, `pi90BeyondBookCovPct`, `pi90BeyondBookWilsonHiPct`, `obiQ5MinusQ1Bps`, `lhsIcOverall`, `calibrationCurve[]` | Cung cấp số liệu đối chiếu trực tiếp `SYNTHETIC` vs `LIVE_SSI` vs `LIVE_NEO` và đường cong calibration `50/80/90/95%`. |
| `ForeignMultiSessionResult` (`GET /api/foreign/history`) | `series[].{remainPct, remainValueVnd, dailyRoomDeltaPctPts, roomDeltaMa10PctPts, foreignNetVnd, netFlowMa10Vnd, absNetFlowMa10Vnd}`, `summary.{estSessionsToCritical5Pct, estSessionsToZero, consecutiveBuyStreak}`, `contractProbe.flowContractStatus` | `MA10` tính trượt 10 phiên; `roomDeltaMa10PctPts` tính `đpt/phiên`; `flowContractStatus ∈ {CONFIRMED, DERIVED_ROOM, MISSING}`. |
| `RoomExhaustionAlert` (`src/lib/foreignFlow.ts`) | `level`, `decaySpeedSharesPerHr`, `decaySpeedPctPtsPerHr`, `recentAccelPctPtsPerHr`, `trendDirection`, `estHoursToLow10Pct`, `estHoursToCritical5Pct`, `estHoursToZero` | `level ∈ {NO_DATA, EXHAUSTED, CRITICAL, WARNING, WATCH, STABLE, REFILLING}`; quy đổi phiên theo `4.5 giờ/phiên` HOSE. |
| `TwapReplayComparison` (`POST /api/execution/twap-replay`) | `intervalS`, `midArrival`, `ts0`, `rows[].{slices, idealizedIsBps, sequentialIsBps, replenishmentGapBps, filledFrac, unfilledShares, sliceTrace[]}` | `intervalS ∈ [5, 180]` giây; `replenishmentGapBps = sequentialIsBps - idealizedIsBps`; áp dụng same-snapshot depletion guard. |
| `TwapBatchBenchmarkResult` (`POST /api/execution/twap-batch`) | `totalSamplePointsEvaluated`, `overallRows[]`, `largeRows[]`, `thinRows[]`, `phaseComparison[]`, `bySymbol[]`, `conclusion` | Thống kê phân phối (`median`, `p10`, `p90`, `unfilledRatePct`, `backfireRatePct`) qua `30–50` mẫu trong `LO_AM`/`LO_PM`. |
| `CrossSourceReconciliation` (`GET /api/data-quality/reconciliation`) | `rows[].{symbol, wsLastPrice, restClosePrice, deltaPriceBps, wsCumVol, restVolume, volumeCoveragePct}` | Đối chiếu WS curated (`cum_vol` sau dedup & guard `LATE_ARRIVAL`) với SSI REST `DailyOHLCHistory`. |
| `NewsStream & Trend7d` (`GET /api/news`, `/api/news/stream`) | `items[].{id, title, category, sentiment, sentimentScore, tickers, publishedAt}`, `trend.days[7]` | Đẩy realtime SSE 30s; `buildDailySentimentTrend7d` tính điểm TB theo ngày `UTC+7` cho Recharts. |
| `CustomAlertViolation` (`POST /api/alerts/custom-eval`) | `ruleId`, `ruleName`, `metric`, `operator`, `threshold`, `observedValue`, `deviationText`, `symbol`, `ts`, `ts_ms`, `priority`, `sourceKind` | `metric ∈ {lhs, volatility_bps, spread_bps, depth_vnd, abs_obi, foreign_remain_pct}`; `sourceKind ∈ {BAR_1M, SNAPSHOT_5S}`. |
| `EmailAlertCenter` (`/api/alerts/email-*`) | `config.{enabled, recipientEmails[], watchedSymbols[], minPriority, cooldownMinutes, maxEmailsPerDay, activeWindow}`, `smtp`, `stats`, `recentLogs[]` | Gửi qua Nodemailer SMTP (`SMTP_*` server-side `.env`) hoặc ghi nhật ký xem trước cục bộ an toàn. |
| `LiveAutoStatus` (`GET /api/live-sync/auto-status`, `POST /api/live-sync`) | `running`, `lastStatus`, `lastTrigger`, `sessionsIncluded`, `datesIncluded[]`, `nOosOrders`, `maeFullBps` | Tự động tái dựng kết quả `LIVE_SSI` đa phiên khi khởi động, mỗi 5 phút hoặc khi đồng bộ thủ công. |
| `RawReplayFrame` (`GET /api/stream/replay` SSE) | `frameIndex`, `seq`, `symbol`, `sessionPhase`, `arrivalTsVn`, `droppedDuplicate`, `traps[]`, `rawSnippet`, `normalized`, `dom.{asks, bids}`, `madAlert`, `stats` | Phát trực tiếp từ RAW `JSONL.gz` tại `5× / 20× / 50×`; `traps[]` thuộc tập 12 `RawTrapFlag`. |

---

### Phụ lục B. Kết quả Kiểm thử Tự động (Automated Test Evidence)

#### B.1. Kết quả chạy thực tế `npm test` (`neoscope`, Node `tsx --test` ngày `2026-11-30`)
- **Lệnh thực thi:** `npm test` (chạy `tsx --test server/*.test.ts src/server/*.test.ts src/lib/*.test.ts src/news/*.test.ts`).
- **Kết quả xác nhận trực tiếp:** **`187/187` test cases PASS (`0` fail)** trên toàn bộ các suite:
  - `src/lib/validationReadiness.test.ts`: Kiểm tra đầy đủ 4 nhánh phân loại độ phủ PI90 (`undercovered`, `below-target-inconclusive`, `at-or-above-target`, `unavailable` khi thiếu số liệu hoặc target không hợp lệ).
  - `server/emailAlerts.test.ts` & `server/liveResultsBuilder.test.ts`: Đa người nhận, khung giờ HOSE, giới hạn email/ngày, mã hóa HTML chống XSS, kiểm tra SMTP không lộ mật khẩu, phát hiện phiên `LIVE_SSI` mới và khóa chống chạy trùng.
  - `server/reconciliationMath.test.ts`, `server/twapBatchBenchmark.test.ts`, `server/sessionComparisonMath.test.ts`: Đối chiếu WS vs REST (`Δ Price bps`, `% Volume Coverage`), thống kê Batch TWAP đa thời điểm (`LO_AM`/`LO_PM`) và so sánh 2 phiên.
  - `server/news.test.ts`, `src/news/newsFilter.test.ts`, `src/news/newsSentiment.test.ts`: Thu thập RSS an toàn SSRF, khử trùng lặp SHA-256, tìm kiếm không dấu/mã CK và `buildDailySentimentTrend7d`.
  - `src/lib/overviewHeatmap.test.ts`, `src/lib/liquidityHeatmapMath.test.ts`, `server/priceTierHeatmapMath.test.ts`: Tính toán bậc thanh khoản, biến đổi theo bậc giá HOSE và tác động chi phí trên Heatmap.
  - `server/liveValidationMath.test.ts`: Tái tạo snapshot 5 giây chuẩn VND (từ cả `stockInfo` legacy `1000×` và tách kênh `ssi_quote`/`ssi_trade`/`ssi_room`), bảo toàn khối lượng, nội suy `DERIVED_ROOM = -Δf_remain × Mid`, LHS/OBI/Resilience/Expanding Alerts và zero-leakage chronological walk-forward folds.
  - `server/twapReplayMath.test.ts`: So sánh cận dưới lý tưởng vs khớp tuần tự $t_0 + i\cdot\Delta t$, cộng dồn `carryOutQty`, chống đếm trùng cùng snapshot, tính `replenishmentGapBps`.
  - `src/lib/customAlerts.test.ts` & `server/rawReplay.test.ts`: Đánh giá 6 chỉ số tùy chỉnh, giải nén `.jsonl.gz`, phát hiện 12 bẫy dữ liệu, dựng DOM 3 mức và kích hoạt rolling MAD `persistence_n = 3`.
  - `src/lib/foreignFlow.test.ts` & `server/foreignHistoryMath.test.ts`: Tính `MA10` dòng tiền ngoại, vận tốc & gia tốc cạn room (`computeRoomExhaustionAlert`), kiểm tra contract `CONFIRMED` & `DERIVED_ROOM`.
  - Các suite nền tảng khác: `analytics`, `store`, `executionMath`, `liquidityMath`, `orderBookImbalance`, `lhsHistory`, `lhsRanking`, `intradayTape`, `effectiveSession`, `effectStateGuards`, `liveReconnect`, `plotlySchedule`, `qualityHeatmapMath`, `rawFrameDisplay`, `spreadLevels`, `symbolFilter`, `tradingview`, `alertCards`, `format`, `portfolioAndProfileMath`, `alertEventStudyMath`, `spreadAlertMath`, `ssiFastConnect`, `providerExtras`, `liveArchive`, `realtimeEngine`.
- **Biên dịch & Lint:** `npm run lint` (`tsc --noEmit`) và `npm run build` (`vite build`) đều đạt **exit code `0`** (`dist/assets/index-*.js` ~`5.7 MB`, vượt ngưỡng cảnh báo 500 kB mặc định của Vite do tích hợp thư viện biểu đồ tài chính; nên cấu hình `manualChunks` khi phát hành production).

#### B.2. Bộ kiểm thử Python (`pytest` trong `/neoscope/tests/`)
Danh mục **18 tệp `test_*.py`** và 2 tệp hỗ trợ nằm trong `/neoscope/tests/` (`test_alerts.py`, `test_calibration.py`, `test_chaos.py`, `test_execution.py`, `test_lhs.py`, `test_liquidity.py`, `test_microstructure.py`, `test_neo_ws.py`, `test_normalize_traps.py`, `test_rate_limiter.py`, `test_replay.py`, `test_safety.py`, `test_simulator.py`, `test_ssi_adapter.py`, `test_ssi_rest.py`, `test_store_and_bars.py`, `test_synth.py`, `test_validation.py`, cùng `chaos_scenarios.py`, `conftest.py`).  
Lưu ý trạng thái môi trường: Các test Python phục vụ pipeline dữ liệu ngoại tuyến trong `.venv` Python 3.11+ (`python -m pytest -q`); môi trường container runtime Node.js hiện tại không cài sẵn `pytest`. Khi kiểm chứng trên máy phát triển có `.venv`, cần chạy lại và đính kèm log chạy gắn đúng commit nộp bài (lưu ý `DeprecationWarning` NumPy về `timedelta` nếu dùng NumPy đời mới).

---

### Phụ lục C. Hướng dẫn Khởi chạy, Tái lập & Quy trình Bảo vệ

1. **Chạy giao diện web Full-Stack (tại thư mục gốc workspace hoặc `/neoscope`):**
   ```bash
   npm install
   npm run dev
   ```
   Truy cập `http://localhost:3000` (tự động nạp 10 phiên `SYNTHETIC` + 7 phiên `LIVE_SSI` + kết quả kiểm chứng ngoài mẫu + tệp RAW phục vụ SSE replay).
2. **Chạy toàn bộ 187 Unit Tests TypeScript & kiểm tra build:**
   ```bash
   npm test
   npm run lint
   npm run build
   ```
3. **Tự động & Thủ công tái lập pipeline từ RAW (`LIVE_SSI` TypeScript + `.venv` Python):**
   - Server Node.js tự động kích hoạt `LiveAutoValidationCoordinator` lúc khởi động, định kỳ mỗi 5 phút và khi bấm đồng bộ trên giao diện (`POST /api/live-sync`) mà không cần Python.
   - Hoặc chạy trực tiếp từ dòng lệnh:
   ```bash
   npm run build:live-results
   # Trên môi trường Python 3.11+ (.venv):
   neoscope process --force
   neoscope validate
   python -m pytest -q
   ```
4. **Kiểm tra cấu hình kết nối thực tế (Live Probe & Audit Evidence an toàn):**
   - Khai báo `SSI_API_KEY`, `SSI_API_SECRET` (hoặc `NEO_USERNAME`, `NEO_PASSWORD`) trong `.env` phía server.
   - Mở tab **Dữ liệu & chất lượng** → nhấn **Chạy kiểm tra kết nối (API Probe)** (`SSI`, `NEO`, hoặc `BOTH`), kiểm tra **Cross-Source Reconciliation** và tải **`neoscope_audit_evidence.json`**.
5. **Chứng từ nguồn thay thế:** Đính kèm ảnh chụp email/xác nhận của giảng viên cho phép dùng **SSI FastConnect API v3** làm nguồn thay thế khi VPBankS NEO API gián đoạn theo quy định đề bài.

---

### Phụ lục D. Danh mục Màn hình Giao diện Chuẩn cho Kiểm chứng Trực quan (`1440×900` & `390×844`)
> *(Ghi chú hồ sơ nộp: Khi đóng gói bản nộp PDF/ZIP cuối cùng, chụp mới và đính kèm ảnh màn hình ở độ phân giải `1440×900` và `390×844` kèm kiểm tra 0 lỗi console trên commit chốt cuối).*
1. **Tổng quan (`SYNTHETIC` & `LIVE_SSI`):** Giao diện dark neon-tech 3D chuẩn TradingView/FireAnt, **Heatmap Watchlist mật độ cao**, SSE Stream Replay `20×` 4 trạm, và **Foreign Flow MA10 & Room Exhaustion Alert**.
2. **Thanh khoản:** Radar so sánh 2 mã, What-If Sandbox (Spearman $\rho$), U-Shape 15', Heatmap thanh khoản đa tầng, Beta Commonality, Stress Check và Foreign Room Radar 10 phiên.
3. **Mô phỏng chi phí:** So sánh 2 phiên, Biên tối ưu Almgren-Chriss ($K^*$), **TWAP Replay Tuần tự ($\Delta t = 15/30/60\text{s}$)**, **Batch TWAP Benchmark (`LO_AM`/`LO_PM`)** và xuất Playbook `.md/.csv`.
4. **Cảnh báo:** Thanh dựng **Cảnh báo tùy chỉnh**, bảng vi phạm tách biệt, **Trung tâm Email cảnh báo** 3 tab (Quy tắc, Xem trước HTML, Kiểm tra SMTP/Logs) và **Event Study `[-5m → +10m]`**.
5. **Kiểm chứng ngoài mẫu:** Bảng đối chiếu `SYNTHETIC` vs `LIVE_SSI`, thẻ trạng thái từ **`assessPiCoverage`** (`below-target-inconclusive`), **Calibration Curve `50/80/90/95%`**, Cluster Bootstrap và Failure Cases.
6. **Tin tức (`NewsPanel`):** Huy hiệu SSE `Trực tiếp · Tự động mỗi 30s`, tóm tắt tâm lý 25 tiêu đề mới nhất, biểu đồ Recharts **Xu hướng tâm lý 7 ngày**, bộ lọc chuyên mục và tìm kiếm theo từ khóa/mã CK.
7. **Dữ liệu & Chất lượng:** Bản đồ 12 bẫy chất lượng, **Cross-Source Reconciliation (WS Curated vs REST DailyOHLC)**, **Dual Probe (SSI + NEO)**, **Chaos Lab**, và SHA-256 manifest.

---

### Phụ lục E. Checklist Đóng gói Nộp bài & Bảo vệ Cuối kỳ
- [x] **Đồng bộ mã nguồn & tài liệu ngày `2026-11-30`:** Đã đồng bộ chính xác `187/187 PASS`, snapshot `LIVE_SSI` `2026-11-30T11:24:41.866Z`, bảng Calibration `50–95%`, `assessPiCoverage`, Batch TWAP Benchmark 288 mẫu và giải phẫu 12 cờ chất lượng trên `README.md`, `docs/*.md` và báo cáo này.
- [ ] **Xuất báo cáo nộp (`MSSV_HoTen_BaoCao.pdf` / `.docx`):** Kết xuất từ `report/BaoCao_DoAn_NeoScope.md`, bổ sung kết quả thực nghiệm User Testing ở Mục 8.7 (sau khi thử nghiệm thật), log `pytest` từ `.venv` cục bộ, ảnh chụp giao diện `1440×900` / `390×844` và email xác nhận nguồn SSI của giảng viên.
- [ ] **Mã nguồn đóng gói (`MSSV_HoTen_NEOAPI_FinTech.zip`):** Loại bỏ `node_modules`, `.venv`, `.env` (giữ `.env.example`), giữ nguyên `data/raw/`, `data/curated/`, `data/results/`.
- [ ] **Video Demo (`MSSV_HoTen_Demo.mp4`, 3–4 phút):** Quay liên mạch 7 chặng: (1) SSE RAW Replay `20×` & Heatmap Neon + Foreign MA10 (`LIVE_SSI`) → (2) Thanh khoản & Stress Check → (3) So sánh 2 phiên + Batch TWAP Benchmark & Playbook → (4) Custom Alerts + Event Study → (5) Tin tức SSE + Biểu đồ tâm lý 7 ngày → (6) Kiểm chứng ngoài mẫu `SYNTHETIC` vs `LIVE_SSI` + Calibration `50–95%` → (7) Cross-Source Reconciliation + Dual Probe + Chaos Lab + tải `neoscope_audit_evidence.json`.

---

### Phụ lục F. 5 Câu hỏi Phản biện Hội đồng & Trả lời dựa trên Bằng chứng Thực nghiệm

1. **Câu hỏi 1: Tại sao đồ án vừa dùng `SYNTHETIC` vừa dùng `LIVE_SSI`, và đâu là giới hạn kiểm chứng nghiêm trọng nhất cần thẳng thắn thừa nhận?**
   - **Trả lời thực nghiệm:** `SYNTHETIC` (10 phiên, 5 ngày test, 1,200 dự báo OOS/mô hình) đóng vai trò phòng thí nghiệm có kiểm soát (có nhãn ground-truth sự kiện để chấm Precision/Recall). Snapshot `LIVE_SSI` chốt `2026-11-30` gồm 7 phiên (`1,032,322` curated records, `462,259` snapshot trong tổng hợp, 5 ngày test OOS, 1,200 dự báo/mô hình): `full` đạt MAE **`1.35 bps`** so với `18.01 bps` của `naive_mid`; ở nhóm `beyond_book` (`n = 191`), `full` đạt MAE **`8.49 bps`** so với `10.57 bps` của `ladder_only` ($\Delta\text{MAE} = -2.04\text{ bps}$, CI95 `[-2.49, -1.67]`). LHS Forward IC trung bình `-0.652` (tăng tiến từ `-0.490` lên `-0.716`); OBI Q5−Q1 đạt `+5.66 bps`.
   - **Công bố trung thực giới hạn:** Năm cụm phiên OOS chỉ cho phép p-value rời rạc tối thiểu $p = 0.0625$ với kiểm định dấu hai phía — lực thống kê chưa đủ để khẳng định tính tổng quát. Quan trọng hơn, đường cong hiệu chỉnh `beyond_book` trên `LIVE_SSI` đạt `57.1% / 78.5% / 85.9% / 89.5%` ứng với mức danh nghĩa `50% / 80% / 90% / 95%` (`assessPiCoverage` xếp PI90 ở trạng thái `below-target-inconclusive` với Wilson `[80.2%, 90.1%]`), chứng minh hiện tượng **đuôi dày (leptokurtic)** khiến khoảng tin cậy Gaussian bị thiếu phủ ở cực đuôi 95%.

2. **Câu hỏi 2: Khi chuyển sang SSI thay cho NEO, dữ liệu dòng tiền khối ngoại được xử lý ra sao để không sai lệch so với doanh số gộp?**
   - **Trả lời thực nghiệm:** NeoScope tách rõ hai trạng thái nguồn gốc dữ liệu trên giao diện và API: **`CONFIRMED`** khi SSI phát bộ đếm lũy kế đơn điệu `buy_value`/`sell_value` trên kênh `ssi_room` (như phiên `2026-11-27_MERGED`) hoặc REST summary, và **`DERIVED_ROOM`** áp dụng công thức `-Δf_remain × Mid` trên các phiên chỉ phát `foreignRemain` (`2026-11-19` → `2026-11-26`). Dữ liệu giá legacy `1000×` được chuẩn hóa về VND canonical trước khi nhân `Mid`.
   - **Công bố trung thực giới hạn:** `DERIVED_ROOM` đo lường trung thực biến động *ròng* sở hữu ngoại theo Mid-price tại từng nhịp 5 giây, nhưng không bóc tách được doanh số mua gộp và bán gộp đối ứng triệt tiêu nhau trong cùng khoảng thời gian, và phụ thuộc độ trễ cập nhật room của sở/SSI.

3. **Câu hỏi 3: Ở trang Mô phỏng chi phí, sự khác biệt giữa "Cận dưới lý tưởng", "TWAP Replay Tuần tự (`t₀ + i·Δt`)" và thực tế đặt lệnh trên HOSE là gì?**
   - **Trả lời thực nghiệm:** Phương án chia lát giả định hồi sổ 100% chỉ tạo ra **cận dưới lý tưởng**. Bộ mô phỏng **`TWAP Replay Tuần tự`** (`server/twapReplayMath.ts`) khớp từng đợt $i$ vào snapshot lịch sử thật tại $t_0 + i\cdot\Delta t$, cộng dồn phần chưa khớp (`carryOutQty`), áp dụng cơ chế chống đếm trùng cùng snapshot (*same-snapshot depletion guard*) và lượng hóa qua **`Batch TWAP Benchmark`** (288 mẫu trên `LIVE_SSI 2026-11-25`, bán 2 tỷ VND, $\Delta t = 30\text{s}$): trên Midcap mỏng, đi `1 lệnh gộp` làm `52.1%` lượt không khớp hết, chia `4–8 đợt` giảm tỷ lệ chưa khớp xuống `20.8% → 5.6%`, nhưng chia lên `12 đợt` đẩy `p90Gap` lên `+29.91 bps` (`LO_PM: +39.78 bps`) với `51.4%` lượt bị đắt hơn 1 lệnh gộp.
   - **Công bố trung thực giới hạn:** Replay vẫn sử dụng sổ lệnh lịch sử bị động — chưa mô hình hóa vị trí hàng đợi (*queue position*), thanh khoản ẩn (*iceberg*) hay phản ứng tự rút thanh khoản từ nhà tạo lập (*own-impact feedback*).

4. **Câu hỏi 4: Biên tối ưu Almgren-Chriss (`K*`) cân bằng yếu tố kinh tế nào, và làm sao người dùng kiểm soát phí/thuế thực tế của HOSE?**
   - **Trả lời thực nghiệm:** Hàm mục tiêu $J(K) = E[\text{IS}(q_K, r_{\text{rep}})] + \text{Fee}(\text{CTCK}) + \text{Tax}_{\text{bán}} + \lambda \cdot \sigma_{1\text{m}} \cdot \sqrt{T_K / 3}$ phản ánh trực tiếp sự đánh đổi chữ U: giảm $K$ (gom lệnh lớn) làm chi phí quét sổ 3 mức và phần dư vượt sổ tăng vọt, trong khi tăng $K$ quá dày (như `K = 12`) làm rủi ro trôi giá theo thời gian ($\propto \sqrt{T_K}$) tăng nhanh và vượt lợi ích chia nhỏ khi biến động $\sigma_{1\text{m}}$ hoặc ngại rủi ro $\lambda$ lớn. Toàn bộ phí CTCK (`0.10%–0.35%`) và thuế bán HOSE (`0.10%`) được cộng thẳng vào chi phí All-in bps trước khi chọn $K^*$ và xuất Playbook `.md/.csv`.

5. **Câu hỏi 5: Vì sao pipeline cảnh báo lịch sử vừa chia bucket 15 phút vừa phân biệt với Streaming MAD, và tại sao số cảnh báo `LIVE_SSI` (`5,145`) cao hơn nhiều so với `SYNTHETIC` (`292`)?**
   - **Trả lời thực nghiệm:** Độ rộng spread và độ sâu sổ HOSE có tính mùa vụ chữ U rõ rệt trong ngày (`LO_AM` vs `LO_PM`), nên baseline lịch sử nhóm theo `symbol × bucket 15m` để không so sánh giờ mở/đóng cửa với giữa phiên; ngoài ra, pipeline lịch sử dùng expanding mean/scale hiệu dụng $\sigma_{\text{eff}} = \max(s, 0.05(P_{95}-P_5), 10^{-9})$ và cổng percentile/đuôi khác 0, tách biệt hoàn toàn với bộ phát hiện **Rolling MAD** trên luồng SSE. Trên `LIVE_SSI`, `5,145` cảnh báo lịch sử phản ánh hai thực tế: (i) tần suất cập nhật tick dày và cụm biến động thật trên HOSE khốc liệt hơn bộ sinh tham số chuẩn, và (ii) tham số `persistence_n = 3` tính theo *số quan sát liên tiếp* đòi hỏi hiệu chỉnh lại theo nhịp tick thực tế như đã cảnh báo trong `docs/thresholds.md`.
