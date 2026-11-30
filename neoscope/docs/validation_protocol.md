# Giao thức kiểm chứng (Validation protocol)

## Mục tiêu

Ước lượng mức độ tổng quát hóa của các mô hình chi phí thực thi sang các phiên sau, đo lường độ chuẩn xác của khoảng dự báo (interval calibration), và kiểm tra tính nhất quán của điểm thanh khoản LHS cùng cơ chế cảnh báo trên một nguồn dữ liệu và tập mẫu xác định. Giao thức này không nhằm chứng minh khả năng sinh lời hay chất lượng khớp lệnh thực tế.

## Điều kiện dữ liệu và tính toàn vẹn

1. Chọn duy nhất một namespace nhà cung cấp (`SYNTHETIC`, `LIVE_SSI`, hoặc `LIVE_NEO`) trước khi phân tích. Tuyệt đối không nối ghép các phiên từ nhiều nhà cung cấp khác nhau nếu chưa có giao thức đối chiếu được lập tài liệu độc lập.
2. Tạo lại bảng curated từ RAW và rà soát manifest, độ phủ phiên, khoảng trống dữ liệu (stale gap), bản ghi trùng lặp, bản ghi sai thứ tự/đến muộn, mức sổ thiếu, sổ bắt chéo, reset bộ đếm và trường hợp dự phòng dấu thời gian.
3. Giữ nguyên các giá trị thiếu đặc thù theo nguồn. Loại bỏ hoặc báo cáo tách biệt các quan sát thiếu trường bắt buộc hoặc chất lượng thời gian sự kiện không đủ chuẩn cho thước đo mục tiêu.
4. Gắn nhãn mọi kết quả synthetic là dữ liệu mô phỏng; nhãn sự kiện cấy sẵn (ground truth) trong synthetic chỉ dùng để kiểm chứng đường ống cài đặt kỹ thuật.

## Thiết kế Walk-forward

Sắp xếp các phiên theo thứ tự thời gian. Với mỗi phiên kiểm thử $t$, chỉ huấn luyện trên các phiên đứng trước $t$, với số phiên huấn luyện tối thiểu cấu hình là 5 phiên. Hệ thống tạo một fold cửa sổ mở rộng (expanding-window) cho mỗi phiên đủ điều kiện phía sau; tuyệt đối không xáo trộn dòng hay chia ngẫu nhiên theo quan sát. Việc hiệu chỉnh tham số đặc trưng (hồ sơ khối lượng, hệ số trôi OBI, thang đo rủi ro) chỉ được fit trên dữ liệu huấn luyện. Phiên kiểm thử không bao giờ được dùng để fit tham số cho chính fold của nó.

Tập lệnh kiểm thử (order cohort) được sinh tất định từ seed cấu hình, mã cổ phiếu, khung thời gian, chiều mua/bán và dải giá trị lệnh phân bố log-đều (log-uniform). Chân trời mô phỏng phải nằm trọn trong cùng một phân đoạn khớp lệnh liên tục; các mẫu sát giờ mở/đóng cửa và giờ nghỉ trưa bị loại bỏ theo quy tắc của bộ sinh lệnh. Cần ghi lại seed, `config_hash`, mã phiên bản mã nguồn, ngày các phiên đầu vào và tham số sinh lệnh.

## Các mô hình đối chứng và đại lượng ước lượng

So sánh `full` với `ladder_only` và `naive_mid` trên cùng tập lệnh ngoài mẫu (out-of-sample). Báo cáo MAE, RMSE, độ chệch có dấu (signed bias), độ phủ khoảng dự báo danh nghĩa và hiệu năng phân theo nhóm mã cũng như mức độ bao phủ của sổ hiển thị. Do kết quả khớp trong sổ (in-book) của bộ mô phỏng được dựng từ chính thang sổ hiển thị, hãy coi kết quả đó là bước kiểm tra cơ chế hoạt động chứ không phải bằng chứng độc lập về năng lực dự báo. Phân tích giá trị gia tăng trọng tâm là nhóm lệnh vượt quá sổ hiển thị (beyond-book cohort) được báo cáo tách biệt (nếu có).

Để đánh giá chênh lệch giữa các mô hình, thực hiện lấy mẫu lại theo từng phiên kiểm thử trọn vẹn (cluster bootstrap) thay vì theo từng lệnh đơn lẻ, vì các lệnh trong cùng một phiên chia sẻ chung điều kiện thị trường. Báo cáo số cụm phiên kiểm thử, giá trị $p$ hai phía chính xác của kiểm định dấu (exact sign-test) trên cặp sai khác cấp phiên, và khoảng tin cậy 95% phân vị cluster-bootstrap cho sai khác trung bình. Đây là hai đại lượng khác nhau: phân phối bootstrap ước lượng độ bất định của hiệu ứng và không được tái sử dụng làm phân phối giả thuyết không (null distribution) để tính $p$-value. Khi số phiên ít, kiểm định dấu có tính rời rạc và cả hai thước đo suy luận đều có lực kiểm định thấp; cần nêu rõ giới hạn này. Độ phủ khoảng dự báo đi kèm khoảng tin cậy nhị thức Wilson, lưu ý rằng tính phụ thuộc nội phiên có thể khiến ước lượng bất định nhị thức danh nghĩa trở nên lạc quan hơn thực tế. Khi phân loại mức độ đạt chuẩn PI 90% vượt sổ (`assessPiCoverage` trong `src/lib/validationReadiness.ts`), hệ thống tách bạch rõ: `undercovered` khi cả ước lượng điểm lẫn cận trên Wilson 95% đều dưới mục tiêu 90%; `below-target-inconclusive` khi ước lượng điểm dưới 90% nhưng khoảng Wilson vẫn bao chứa 90%; và `at-or-above-target` khi độ phủ thực nghiệm đạt ít nhất 90%.

Đối với giá trị xây dựng (construct validity) của LHS, báo cáo hệ số tương quan hạng Spearman cấp phiên với độ kém thanh khoản kỳ tiếp theo trên các ngày kiểm thử. Đối với OBI, báo cáo mối liên hệ với lợi suất kỳ tiếp theo theo từng ngũ phân vị (quintile) OBI trên các ngày kiểm thử. Coi đây là mối liên hệ dự báo (predictive association), không phải quan hệ nhân quả. Precision/recall của cảnh báo chỉ được báo cáo cho các sự kiện mô phỏng cấy sẵn trong synthetic; không có bộ nhãn cảnh báo chuẩn thị trường thật đi kèm.

## Yêu cầu báo cáo bắt buộc

- Nhà cung cấp, phiên bản API/SDK, môi trường quyền truy cập, danh sách mã, các ngày giao dịch, múi giờ và manifest nguồn.
- Các quan sát bị loại vì chất lượng dữ liệu và độ phủ theo mã/phiên; khoảng trống luồng dữ liệu và tính sẵn có của thời gian sự kiện.
- Cấu hình chính xác, mã phiên bản mã nguồn, phiên bản thư viện phụ thuộc, seed, ranh giới train/test và tham số đã fit theo từng fold.
- Cỡ mẫu theo phiên, nhóm mã và mức độ bao phủ sổ; đầy đủ kết quả đối chứng kèm khoảng bất định.
- Phân tích độ nhạy theo ngưỡng cảnh báo, trọng số LHS, tỷ lệ tham gia, giả định phí/thuế, chân trời thực thi và nguồn/nhà cung cấp.
- Toàn bộ các fold thất bại hoặc đầu ra không ước lượng được. Tuyệt đối không lược bỏ các nhóm có kết quả yếu hoặc các trạng thái thị trường bất lợi.

## Diễn giải quyết định dừng / tiếp tục (Stop/go)

Chuỗi dữ liệu synthetic ngắn và lịch sử live hạn chế trong repository này chưa đủ để đưa ra tuyên bố sẵn sàng vận hành thực tế (production-readiness). Trước khi sử dụng bên ngoài hoặc vận hành thật, cần mở rộng mẫu qua nhiều trạng thái thị trường hơn, thu thập bộ nhãn kiểm chứng từ nguồn độc lập, thực hiện đánh giá song song tiền định (pre-registered prospective shadow evaluation), xác thực lại đơn vị và ngữ nghĩa dấu thời gian của nhà cung cấp với tài liệu chính thức, đồng thời có đánh giá rủi ro mô hình, tuân thủ, an toàn thông tin và chủ sở hữu nghiệp vụ. Chỉ riêng một kết quả backtest có ý nghĩa thống kê là chưa đủ.
