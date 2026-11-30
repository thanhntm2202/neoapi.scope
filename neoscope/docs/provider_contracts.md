# Vai trò nhà cung cấp và cô lập nguồn dữ liệu

## Phân định vai trò

- **SSI FastConnect v3 là nguồn chính** và được chọn mặc định.
- **SSI là nguồn thay thế hoàn chỉnh được phê duyệt cho NEO khi NEO API không khả dụng**, theo xác nhận của giảng viên và quy định của đề bài học phần.
- **NEO vẫn được giữ lại như một nguồn tùy chọn dự phòng.** Chọn nguồn này khi có sẵn kết nối và cần chạy thu thập dưới định danh nguồn riêng biệt.
- Việc chọn nhà cung cấp được thực hiện tường minh qua `NEOSCOPE_PROVIDER=NEO|SSI`. NeoScope không tự động chuyển đổi nguồn trong khi phiên đang chạy.
- Dữ liệu mô phỏng (Synthetic) là một chế độ tách biệt hoàn toàn và không bao giờ được coi là dữ liệu thị trường thật.

## Quy trình khi NEO gián đoạn / chuyển sang SSI thay thế

1. Dừng bộ ghi NEO sau khi xác định luồng dữ liệu không khả dụng; ghi lại thời điểm và lý do gián đoạn vào nhật ký sự cố.
2. Đặt `NEOSCOPE_MODE=LIVE` và `NEOSCOPE_PROVIDER=SSI` trong tệp `.env`.
3. Xác nhận thông tin xác thực và quyền Market Data của SSI, sau đó chạy `neoscope record`.
4. Chạy `neoscope process`, `neoscope analyze` và `neoscope validate` trên namespace nguồn SSI.
5. Trong báo cáo, ghi rõ SSI là nguồn thay thế được phê duyệt cùng phạm vi dữ liệu và các giới hạn đi kèm.

## Quy trình khi SSI gián đoạn / chuyển sang NEO dự phòng

1. Dừng bộ ghi SSI sau khi xác định luồng dữ liệu không khả dụng; ghi lại thời điểm và lý do gián đoạn vào nhật ký sự cố.
2. Đặt `NEOSCOPE_MODE=LIVE` và `NEOSCOPE_PROVIDER=NEO` trong tệp `.env`.
3. Xác nhận thông tin xác thực và quyền truy cập NEO, sau đó chạy `neoscope record`.
4. Chạy `neoscope process`, `neoscope analyze` và `neoscope validate` trên namespace nguồn NEO.
5. Để quay lại SSI, dừng bộ ghi NEO, đổi `NEOSCOPE_PROVIDER=SSI` và khởi động lại bộ ghi. Giữ nguyên dữ liệu cả hai lượt chạy và ghi chú sự cố kèm theo.

Việc buộc khởi động lại một cách tường minh giúp ranh giới nguồn dữ liệu luôn minh bạch và có thể kiểm tra lại. Các nhà cung cấp khác nhau có thể khác biệt về phạm vi mã, đơn vị giá, ngữ nghĩa dấu thời gian, độ sâu sổ lệnh, tần suất cập nhật và quyền dữ liệu. Tự động chuyển mạch ngầm (silent failover) có thể ghép các quan sát không tương thích vào cùng một phiên, làm sai lệch ước tính thanh khoản và kết quả kiểm chứng. Tệp trạng thái của bộ ghi luôn ghi nhận nhà cung cấp đang hoạt động, và mọi tệp manifest RAW đều lưu thông tin này. Việc SSI được duyệt làm nguồn thay thế không biến bản ghi SSI thành bản ghi NEO và không cho phép gộp chung hai luồng vào cùng một phiên.

## Cô lập lưu trữ và phân tích

| Nguồn | Namespace RAW / curated | Namespace kết quả |
|---|---|---|
| Synthetic | `SYNTH_<date>` | `data/results/` (bộ tái lập mẫu có sẵn) |
| SSI | `LIVE_SSI_<date>_<time>_<capture-id>` | `data/results/SSI/` |
| NEO | `LIVE_NEO_<date>_<time>_<capture-id>` | `data/results/NEO/` |

Khi thay đổi nhà cung cấp, tập dữ liệu đang chọn trên hệ thống sẽ chuyển theo tương ứng. Các bản ghi RAW luôn được giữ nguyên vẹn. NeoScope không nối phiên NEO với phiên SSI, cũng không huấn luyện tham số hiệu chỉnh của nhà cung cấp này trên dữ liệu curated của nhà cung cấp kia. Bất kỳ nghiên cứu liên nguồn nào có chủ đích đều phải có một quy trình đối chiếu riêng về mã chứng khoán, đơn vị, dấu thời gian, độ phủ và schema.

## Hợp đồng phân tích dùng chung

Cả hai bộ điều hợp đều xuất ra các bản ghi chuẩn hóa `stockInfo` và `marketInfo` khi các trường dữ liệu từ nguồn hỗ trợ đầy đủ. Các trường bị thiếu hoặc chưa chắc chắn về mặt ngữ nghĩa được giữ nguyên là `null`. Giá sổ lệnh và biên giá của SSI được quy đổi từ thang nghìn đồng (theo ví dụ tài liệu chính thức); giá dạng số của NEO được giữ nguyên theo thang đồng (VND). Payload gốc từ nguồn luôn được giữ trong các tệp RAW theo từng topic phục vụ kiểm toán và tái xử lý. Chi tiết ở cấp độ trường dữ liệu và các lưu ý riêng cho SSI xem tại [ssi_fastconnect.md](ssi_fastconnect.md).
