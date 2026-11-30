# Kiến trúc hệ thống

## Thành phần và luồng dữ liệu

```text
SSI FastConnect v3 (mặc định) ─┐
NEO API (dự phòng chủ động) ───┼─> bộ ghi nguồn (recorder) -> RAW ghi nối tiếp + manifest hoàn tất
Dữ liệu mô phỏng xác định ─────┘                              -> chuẩn hóa / gắn cờ chất lượng
                                                              -> Parquet đã xử lý (curated) + đối chiếu WS-vs-REST
                                                              -> LHS / cảnh báo / chi phí giấy & batch TWAP
                                                              -> kiểm chứng walk-forward
                                                              -> Express API (:3000) + luồng SSE + UI 8 tab React/Recharts/Plotly
                                                                 (kèm giao diện Streamlit tùy chọn + bộ thu tin RSS phía server)
```

### Bộ điều hợp nguồn dữ liệu (Provider adapters)

- `src/neoscope/ssi_api/` sử dụng SSI Python SDK chính thức và chỉ đăng ký các luồng dữ liệu thị trường (market-data). Callback đưa các thông điệp đã giải mã vào một hàng đợi giới hạn với một luồng ghi duy nhất (bounded single-writer queue) để việc nén ghi đĩa không làm nghẽn luồng đọc của SDK; nếu hàng đợi bị bão hòa, phiên ghi sẽ đánh dấu thất bại thay vì âm thầm bỏ sót dữ liệu. Các bản ghi theo topic của SSI được lưu giữ nguyên vẹn và bộ điều hợp chỉ phát sinh bản ghi chuẩn hóa (canonical) khi trường dữ liệu và đơn vị đã được xác minh rõ ràng. Module này không khởi tạo bất kỳ client giao dịch đặt lệnh nào.
- `src/neoscope/neo_api/` giữ lại tích hợp REST/WebSocket của VPBankS NEO API như một nguồn dự phòng có lựa chọn chủ động.
- `src/neoscope/synth/` sinh các phiên dữ liệu xác định theo seed, được gắn nhãn rõ ràng là mô phỏng cùng các sự kiện cấy sẵn phục vụ nghiên cứu pipeline và cơ chế cảnh báo.
- `server/news/` cung cấp bộ thu thập tin tức RSS chỉ đọc phía máy chủ có bảo vệ chống SSRF (`VnExpress`, `CafeF`, `Tuổi Trẻ`, `VietnamNet` + cấu hình mở rộng `NEWS_EXTRA_FEEDS`), hỗ trợ cache HTTP có điều kiện `ETag`/`Last-Modified`, quét nền mỗi 30 giây (`NEWS_POLL_MS`), khử trùng lặp và đẩy cập nhật thời gian thực qua Server-Sent Events (`GET /api/news/stream`).

Nguồn dữ liệu được chọn tường minh qua `NEOSCOPE_PROVIDER` (`SSI` mặc định; `NEO` dự phòng) và `NEOSCOPE_MODE=LIVE`. Bộ ghi không tự động chuyển đổi nguồn. Các thư mục theo nhà cung cấp, dữ liệu hiển thị trên dashboard, bộ nhớ đệm và kết quả phân tích đều được cô lập riêng. Khi chuyển nguồn, cần dừng và khởi động lại bộ ghi. Quy tắc vận hành này giúp tránh trộn lẫn dấu thời gian, nhịp cập nhật, độ phủ trường dữ liệu và đơn vị không tương thích trong cùng một phiên.

### Lưu trữ và chuyển đổi dữ liệu

`data/raw/<provider_session>/` lưu các tệp JSON Lines nén theo từng kênh, giữ nguyên các trường đã giải mã theo định dạng nhà cung cấp, dấu thời gian nhận tại máy cục bộ, số thứ tự (`seq`), metadata nhà cung cấp, mã băm cấu hình (`config_hash`), số lượng bản ghi và mã băm SHA-256 của từng tệp trong `manifest.json` khi kết thúc phiên. Các bản ghi SSI đi qua SDK là đối tượng đã giải mã, không phải bản sao từng byte gói tin mạng thô. Mỗi lần khởi động bộ ghi live đều tạo hậu tố phiên thu thập riêng biệt, do đó việc khởi động lại sẽ không bao giờ ghi nối vào phiên cũ có bộ đếm sequence bị reset. Bộ ghi dừng khi qua ngày mới theo lịch Việt Nam; cần khởi tạo lượt thu mới cho ngày giao dịch tiếp theo. Các bản ghi canonical là lớp kênh dẫn xuất bổ sung, không thay thế dữ liệu nguồn đã giải mã. Lệnh `neoscope process` thực hiện phân tích cú pháp, chuẩn hóa, khử trùng lặp, tính delta từ bộ đếm, gắn cờ chất lượng dữ liệu và ghi tệp Parquet vào thư mục curated tương ứng. Kết quả phân tích được lưu tại `data/results/<provider>/` cho phiên live và `data/results/` cho bộ dữ liệu mẫu mô phỏng có sẵn. Ảnh chụp tin tức RSS được cache riêng tại `data/news/cache.json`.

### Phân tích và trình diễn

Tầng phân tích chỉ làm việc trên namespace dữ liệu đang được chọn. Hệ thống tính toán các đặc trưng vi cấu trúc, chỉ số LHS tương đối, cảnh báo dựa trên lịch sử mở rộng (expanding-history), các kịch bản lệnh giả định, benchmark TWAP tuần tự và đa thời điểm (batch TWAP), so sánh liên phiên, đối chiếu chéo đa nguồn WS-vs-REST, các fold hiệu chỉnh, so sánh bootstrap và các chẩn đoán kiểm chứng. Bộ mô phỏng khớp lệnh hoàn toàn tách biệt khỏi client của nhà cung cấp và không thể gửi lệnh thật. Giao diện nghiên cứu web chính (`server.ts` + `src/`) cung cấp các endpoint REST/SSE chỉ đọc cùng giao diện 8 tab React + Recharts + Plotly (song song với dashboard Streamlit gốc `src/neoscope/app/`), hoàn toàn không có biểu mẫu đặt lệnh hay client giao dịch.

### Vận hành và ranh giới tin cậy

- Thông tin xác thực (`SSI_*`, `NEO_*`, `SMTP_*`) được đọc từ biến môi trường trên server; tệp `.env` được loại trừ khỏi hệ thống quản lý phiên bản. Tuyệt đối không đặt khóa API hoặc mật khẩu SMTP trong tệp YAML, manifest, log, giao diện trình duyệt hoặc ảnh chụp màn hình.
- Quyền truy cập dữ liệu thị trường (entitlement) và phạm vi sử dụng hợp pháp chịu sự điều chỉnh của hợp đồng với nhà cung cấp dữ liệu, không do phần mềm quyết định.
- Dữ liệu RAW được ghi theo hướng nối thêm (append-only) trong suốt phiên; mọi bước xử lý sau thu thập đều có thể tái lập lại từ RAW. `LiveAutoValidationCoordinator` tự động tái dựng kết quả walk-forward OOS đa phiên cho `LIVE_SSI` bằng TypeScript mà không phụ thuộc `.venv` Python.
- Bộ quét RSS phía máy chủ áp dụng danh sách cho phép URL HTTPS/HTTP (`isAllowedFeedUrl`), chặn IP nội bộ/SSRF, làm sạch XML/HTML và kiểm tra liên kết ngoài an toàn (`http://` / `https://`) trên giao diện. Dịch vụ gửi cảnh báo email (`EmailAlertService`) kiểm tra hợp lệ từng email, mã hóa HTML nội dung thư và giới hạn lưu trữ an toàn trong thư mục `data/`.
- CLI mặc định gắn dashboard vào địa chỉ loopback cục bộ và giữ nguyên cấu hình CSRF/CORS mặc định. Khi triển khai lên môi trường production, cần có reverse proxy có xác thực, TLS, kiểm soát mạng, header bảo mật, quản lý bí mật, chính sách lưu trữ/kiểm toán, giám sát và đánh giá mô hình đe dọa (threat model).
- Nguyên mẫu này không đưa ra bất kỳ tuyên bố nào về chứng nhận ISO 27001, SOC 2, chứng nhận từ sở giao dịch hay khả năng chịu tải vận hành production.

## Các module chính

| Nhóm chức năng | Triển khai trong mã nguồn |
|---|---|
| Cấu hình và ranh giới bí mật | `src/neoscope/config.py`, `config/settings.yaml`, `.env.example` |
| Luồng SSI & REST chỉ đọc | `src/neoscope/ssi_api/`, `server/reconciliationMath.ts` |
| Nguồn dự phòng NEO | `src/neoscope/neo_api/` |
| Manifest RAW và namespace | `src/neoscope/data/store.py`, `server/rawReplay.ts`, `server/liveArchive.ts` |
| Chuẩn hóa và tạo curated | `src/neoscope/data/normalize.py`, `src/neoscope/data/pipeline.py` |
| Đo lường, batch TWAP & kiểm chứng | `src/neoscope/finance/`, `src/neoscope/analytics/`, `server/*Math.ts`, `server/twapBatchBenchmark.ts`, `src/lib/validationReadiness.ts` |
| Mô phỏng khớp lệnh giấy | `src/neoscope/simulator/matching.py`, `server/executionMath.ts`, `server/twapReplayMath.ts` |
| Tin tức RSS & SSE phía máy chủ | `server/news/*`, `src/news/*` |
| Tự động đồng bộ Walk-Forward `LIVE_SSI` | `server/liveResultsBuilder.ts`, `server/liveValidationMath.ts` |
| Trung tâm Thông báo Cảnh báo qua Email | `server/emailAlerts.ts`, `src/components/EmailAlertModal.tsx` |
| Dashboard nghiên cứu chỉ đọc | `server.ts` (44 REST/SSE endpoints), `src/App.tsx`, `src/components/*`, `src/neoscope/app/` |
