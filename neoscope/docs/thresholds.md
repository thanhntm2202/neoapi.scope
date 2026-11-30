# Các ngưỡng thiết lập và cơ sở thiết kế

Các ngưỡng là lựa chọn vận hành dùng để sàng lọc bất thường. Chúng không phải tiêu chuẩn của sở giao dịch, hằng số phổ quát hay giá trị tối ưu tuyệt đối về mặt thống kê. Toàn bộ ngưỡng được tập trung tại `config/settings.yaml`, phải được báo cáo kèm theo kết quả phân tích và cần hiệu chỉnh lại khi thay đổi nhà cung cấp, rổ mã, tần suất hoặc trạng thái thị trường (regime).

## Các giá trị cấu hình hiện tại

| Tham số | Giá trị mặc định | Vai trò và diễn giải |
|---|---:|---|
| Nhóm baseline | mã × khung 15 phút trong phiên | Kiểm soát tính thời vụ nội ngày (hình chữ U) và sự khác biệt thang đo giữa các mã. |
| Khởi động (Warm-up) | 1 phiên | Phiên đầu tiên chỉ đóng góp dữ liệu lịch sử mà không phát cảnh báo; tránh chấm điểm trên baseline rỗng. |
| Baseline tối thiểu | 30 quan sát mỗi khóa | Dưới ngưỡng này sẽ không phát cảnh báo dựa trên phân phối. Đây là hàng rào tối thiểu, không khẳng định đủ lực thống kê (statistical power). |
| Cổng chuẩn hóa | \|z\| ≥ 3 và phân vị đuôi thực nghiệm ≥ 99% | Kết hợp hai điều kiện đồng thời giúp giảm độ nhạy với một giả định phân phối đơn lẻ. Diễn giải đuôi chuẩn của z chỉ mang tính xấp xỉ khi phân phối có đuôi dày. |
| Độ dai dẳng (Persistence) | 3 quan sát liên tiếp | Lọc nhiễu đơn lẻ cho hầu hết các loại cảnh báo. Tham số phụ thuộc vào nhịp cập nhật luồng dữ liệu, nên không so sánh thô độ dai dẳng giữa các tần suất lấy mẫu khác nhau. |
| Thời gian nghỉ (Cooldown) | 60 giây | Hạn chế cảnh báo lặp lại liên tục trong cùng một đợt bất thường kéo dài; không gộp các sự kiện thành một đợt nhân quả. |
| Biến đổi độ sâu | `log1p(độ sâu không âm)` | Nén giá trị độ sâu dương bị lệch phải; độ sâu âm không có nghĩa nên bị cắt ngưỡng trong phép biến đổi. |
| Cổng OBI | phân vị 99% thực nghiệm của \|OBI\| | OBI bị chặn trong [-1, 1]; ngưỡng z phân phối chuẩn không phù hợp với tỷ lệ bị chặn hai đầu. |
| Cổng dòng tiền ngoại | 2 × phân vị 99% của các giá trị tuyệt đối khác 0 trong lịch sử; 1 quan sát | Tránh ngưỡng bị kéo sát về 0 do dữ liệu có quá nhiều giá trị 0 (zero-inflated). Tính năng này tự tắt thực tế khi nguồn không cung cấp ngữ nghĩa dòng tiền hợp lệ. |
| Mức độ ưu tiên cảnh báo | P3: đuôi thực nghiệm ≥99%; P2: ≥99,5%; P1: ≥99,9% | Xếp hạng các quan sát đã kích hoạt theo độ hiếm so với baseline các phiên trước. Đây là thứ tự ưu tiên sàng lọc, không phải xác suất thua lỗ, tổn thất kỳ vọng hay khuyến nghị đầu tư. |
| Cửa sổ trượt LHS | 15 phút, tối thiểu 5 thanh 1 phút | Làm mượt nhiễu nhất thời của sổ lệnh nhưng vẫn giữ trạng thái nội ngày; đây là thiết lập kỹ thuật, không phải chân trời chuẩn chung. |
| Trọng số LHS | Bằng nhau | Điểm xuất phát trung lập khi chưa có hàm hữu dụng được chứng minh từ bên ngoài; có báo cáo phân tích độ nhạy kèm theo. |
| Chân trời thực thi | 180 giây | Tham số kịch bản cho bộ ước tính mô phỏng, không phải thời gian thực thi kỳ vọng ngoài thực tế. |
| Tỷ lệ tham gia | 15% khối lượng quan sát được | Ràng buộc năng lực khớp lệnh đơn giản hóa; cần thử nghiệm thêm các mức khác vì tỷ lệ tham gia thực tế phụ thuộc chiến lược và sàn. |
| Khoảng dự báo | danh nghĩa 90% (`z = 1.6449`) | Được hiệu chỉnh trên tập huấn luyện; độ phủ thực tế ngoài mẫu được đo đạc trực tiếp thay vì giả định. |

## Cơ chế hoạt động của cảnh báo

Với từng mã và từng khung 15 phút tương ứng, baseline mở rộng chỉ được tính từ các phiên trước đó. Thang đo phân tán hiệu dụng lấy giá trị lớn nhất giữa độ lệch chuẩn mẫu, 5% khoảng cách từ phân vị 95 đến phân vị 5, và một sàn số học nhỏ để tránh chia cho 0. Phân vị là thứ hạng thực nghiệm trên baseline đã lưu. Đối với chỉ số bất thường theo hướng tăng cao, cổng chuẩn hóa yêu cầu `z ≥ ngưỡng cấu hình` và `phân vị ≥ ngưỡng cấu hình`; đối với chỉ số theo hướng giảm thấp, cả hai đuôi đều đảo chiều tương ứng. OBI sử dụng phân vị đuôi của giá trị tuyệt đối thực nghiệm; dòng tiền ngoại sử dụng cổng đuôi khác 0. Độ dai dẳng và thời gian nghỉ được áp dụng theo đúng thứ tự thời gian.

Với một sự kiện được kích hoạt, mức độ ưu tiên sử dụng thứ hạng đuôi thực nghiệm đã hiệu chỉnh theo hướng: `tail_pct = pct` cho sự kiện hướng tăng cao và `tail_pct = 1 − pct` cho sự kiện hướng giảm thấp. Các mức P1/P2/P3 tương ứng với thứ hạng đuôi từ 99,9% / 99,5% / 99% trở lên. Các nhãn này chỉ thể hiện độ hiếm tương đối, không đo lường tác động thị trường, thiệt hại khách hàng hay xác suất thua lỗ — những yếu tố đó đòi hỏi hiệu chỉnh triển vọng riêng và nhãn kết quả thực tế.

Ngưỡng 30 quan sát, bộ lọc 3-sigma, phân vị 99%, độ dai dẳng và cooldown là các mặc định sàng lọc ban đầu. Chúng cần được phân tích độ nhạy và giám sát triển vọng trên luồng dữ liệu thực tế. Việc thay đổi nhịp cập nhật của SDK hay ngữ nghĩa cập nhật quote có thể làm thay đổi độ dai dẳng hiệu dụng, tần suất cảnh báo và tỷ lệ báo động giả.

## Giao thức hiệu chỉnh lại ngưỡng

Trước khi thay đổi bất kỳ ngưỡng nào, cần xác định rõ sự kiện mục tiêu và gánh nặng báo động giả chấp nhận được; sử dụng các phiên huấn luyện để chọn giá trị ứng viên; đóng băng quy tắc; đánh giá duy nhất một lần trên các phiên về sau chưa từng chạm tới; báo cáo số cảnh báo trên mỗi mã-phiên, độ chính xác/độ phủ (precision/recall) chỉ khi có nhãn độc lập, và tính ổn định theo nhà cung cấp, nhóm mã, pha giao dịch và trạng thái chất lượng dữ liệu. Giữ lại phiên bản cũ cùng lý do thay đổi. Tuyệt đối không tinh chỉnh ngưỡng dựa trên chính các phiên kiểm thử dùng để báo cáo hiệu năng.
