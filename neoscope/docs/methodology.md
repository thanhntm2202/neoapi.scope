# Phương pháp luận và hợp đồng phân tích

## Mục tiêu và phạm vi

NeoScope là nguyên mẫu nghiên cứu vi cấu trúc thị trường có khả năng tái lập và hỗ trợ ra quyết định cho cổ phiếu niêm yết tại Việt Nam. Hệ thống đo lường thanh khoản hiển thị, xây dựng điểm số thanh khoản tương đối, gắn cờ các quan sát bất thường và ước tính chi phí thiếu hụt thực thi (implementation shortfall) giả định. Hệ thống không dự báo lợi suất dài hạn, không khuyến nghị mua/bán, không định tuyến lệnh và không đại diện cho cam kết khớp lệnh.

Mọi phép đo trên dữ liệu thật đều kế thừa độ phủ và ngữ nghĩa của nhà cung cấp được chọn. SSI là nguồn live mặc định; NEO là nguồn dự phòng được chọn thủ công. Các namespace dữ liệu RAW và kết quả theo từng nhà cung cấp luôn được tách riêng. Các phiên mô phỏng (synthetic) hữu ích cho việc trình diễn pipeline có kiểm soát và kiểm thử kịch bản phần mềm, nhưng tuyệt đối không phải là bằng chứng thị trường.

## Quy ước đơn vị và thời gian sự kiện

- Giá ở tầng chuẩn hóa (canonical) có đơn vị là đồng Việt Nam (VND) trên một cổ phiếu. Giá sổ lệnh và biên giá của SSI được quy đổi từ thang nghìn đồng (theo ví dụ tài liệu chính thức của SSI); giá khớp lệnh của SSI được giữ nguyên ở đơn vị đồng (VND). Thông điệp gốc trong RAW vẫn được giữ nguyên.
- Khối lượng tính bằng cổ phiếu; giá trị giao dịch tính bằng VND; lợi suất và implementation shortfall tính bằng điểm cơ bản (`1 bp = 0.0001`).
- Ưu tiên dùng dấu thời gian của sở/sự kiện khi nguồn cung cấp chuỗi thời gian hợp lệ; dấu thời gian nhận tại máy cục bộ được lưu độc lập. Không được âm thầm lấy thời gian nhận tại máy để thay thế cho thời gian sự kiện bị thiếu khi đưa ra kết luận nghiên cứu.
- Múi giờ phiên giao dịch và hiển thị là `Asia/Ho_Chi_Minh`. Pipeline giữ lại số thứ tự (`seq`) và metadata thời gian đến để chẩn đoán bản ghi trùng lặp, đến muộn và sai thứ tự.
- Các trường nguồn bị thiếu hoặc chưa chắc chắn về ngữ nghĩa được giữ nguyên là `null`. Giá trị `null` không đồng nghĩa với `0` và không được diễn giải là thị trường đứng yên không giao dịch.

## Các thước đo vi cấu trúc chuẩn hóa

Với giá mua tốt nhất ($b_t$), giá bán tốt nhất ($a_t$) và giá trung bình ($m_t = (a_t + b_t)/2$):

- Chênh lệch giá chào mua – chào bán (Quoted spread, đơn vị bps): $10^4 (a_t - b_t) / m_t$.
- Độ sâu hiển thị (Visible depth): tổng giá trị ($\sum p_i q_i$) trên các mức giá mua và bán sẵn có; mỗi phía mua/bán cũng được báo cáo riêng biệt.
- Mất cân bằng sổ lệnh (Order-book imbalance – OBI): $(Q^b_t - Q^a_t) / (Q^b_t + Q^a_t)$ khi nguồn hỗ trợ tổng khối lượng hai phía. Nếu không có sẵn, OBI được để trống (`null`); tuyệt đối không tự ý gán nhãn khối lượng hiển thị 3 mức là tổng khối lượng toàn sổ.
- Thanh nến 1 phút (1-minute bars) tổng hợp các quan sát sự kiện. Lợi suất được tính theo biến động giá mid; khối lượng/giá trị sử dụng phần tăng ròng đã làm sạch từ bộ đếm lũy kế của nguồn khi khả dụng. Hiện tượng reset bộ đếm, snapshot đến muộn và khoảng trống dữ liệu đều được gắn cờ chất lượng tường minh.
- Thước đo kém thanh khoản theo Amihud (Amihud-style illiquidity proxy): tổng giá trị tuyệt đối của lợi suất 1 phút chia cho giá trị giao dịch (quy đổi theo quy ước tỷ VND của hệ thống) trên cửa sổ trượt. Đây là đại lượng ước lượng thô độ nhạy giá theo dòng tiền, không phải ước lượng tác động nhân quả.

Lớp chuẩn hóa canonical đóng vai trò hợp đồng tương thích, không khẳng định các nhà cung cấp phát hành dữ liệu giống hệt nhau. Xem [hợp đồng nguồn dữ liệu](provider_contracts.md) và [ánh xạ SSI](ssi_fastconnect.md) để biết khác biệt ở cấp độ trường dữ liệu.

## Điểm sức khỏe thanh khoản (Liquidity Health Score – LHS)

Tại mỗi mốc thời gian 1 phút, năm cấu phần trên cửa sổ trượt 15 phút (với tối thiểu 5 quan sát) được tính toán:

1. **Độ chặt (Tightness):** giá trị âm của quoted spread trung bình.
2. **Độ sâu (Depth):** $\log(1 + \text{độ sâu tiền hiển thị hai phía trung bình})$.
3. **Tính tức thời (Immediacy):** giá trị âm của chỉ số kém thanh khoản kiểu Amihud.
4. **Độ ổn định (Stability):** giá trị âm của độ lệch chuẩn spread.
5. **Độ cân bằng (Balance):** giá trị âm của $|OBI|$ trung bình.

Mỗi cấu phần được xếp hạng chéo (cross-sectional percentile rank) giữa các mã có đủ cả 5 cấu phần tại thời điểm đó. Điểm mặc định là trung bình có trọng số của các thứ hạng phân vị này nhân với 100; trọng số mặc định bằng nhau. LHS cao hơn nghĩa là thanh khoản quan sát được tương đối khỏe hơn trong danh sách theo dõi đủ điều kiện tại thời điểm đó. Đây không phải đơn vị thanh khoản tuyệt đối hay chuẩn so sánh xuyên nhà cung cấp. Phân tích độ nhạy thực hiện nhân đôi lần lượt trọng số từng cấu phần và báo cáo hệ số tương quan hạng Spearman so với điểm mặc định.

Thiết kế xếp hạng chéo giúp giảm độ nhạy theo thang đo và hỗ trợ so sánh nội bộ trong rổ mã. Điều này cũng có nghĩa điểm số phụ thuộc vào thành phần danh sách theo dõi, độ phủ dữ liệu và nhà cung cấp được chọn; chỉ nên so sánh điểm số khi các điều kiện này đủ ổn định.

## Hệ thống cảnh báo

Cảnh báo là cờ đánh dấu bất thường phục vụ điều tra nguyên nhân, không phải tín hiệu giao dịch. Hệ thống xây dựng baseline mở rộng theo lịch sử (expanding historical baseline) cho từng mã và từng khung giờ 15 phút trong phiên, chỉ đánh giá mỗi phiên dựa trên các phiên trước đó rồi mới bổ sung phiên vừa đánh giá vào baseline. Kích thước baseline tối thiểu, phép biến đổi, cổng lọc, độ dai dẳng (persistence) và thời gian nghỉ (cooldown) được kiểm soát qua cấu hình và trình bày chi tiết tại [cơ sở thiết kế ngưỡng](thresholds.md).

Mỗi cảnh báo lưu lại giá trị quan sát được, trung bình và độ phân tán hiệu dụng của baseline, z-score (khi áp dụng), phân vị thực nghiệm, số quan sát trong baseline, hướng biến động, khung giờ 15 phút và thang biến đổi. Các đầu vào không khả dụng theo đặc thù nhà cung cấp (ví dụ bộ đếm dòng tiền khối ngoại của SSI nếu thiếu) sẽ không tự nội suy dữ liệu để phát sinh cảnh báo.

## Mô hình chi phí thực thi giả định (Hypothetical execution-cost model)

Bộ ước tính chi phí đã hiệu chỉnh phân tách Implementation Shortfall kỳ vọng thành: (a) quét trực tiếp sổ lệnh hiển thị tối đa 3 mức, (b) phần khối lượng dư tham gia khớp trong chân trời hữu hạn, (c) xu hướng dịch chuyển bất lợi kỳ vọng liên quan đến OBI, và (d) khoảng bất định dựa trên biến động giá. Hồ sơ khối lượng (volume profile), hệ số trôi OBI và thang đo rủi ro chỉ được ước lượng trên các phiên huấn luyện trong từng fold walk-forward. Các trường hợp thiếu hồ sơ khối lượng hoặc ước tính biến động đều được gắn cờ và hiển thị rõ.

Bộ mô phỏng khớp lệnh giấy độc lập (paper simulator) cung cấp kết quả đối chiếu minh bạch: giả định lệnh có thể tiếp cận toàn bộ khối lượng hiển thị ở 3 mức giá tại thời điểm phát lệnh; phần khối lượng còn dư tham gia khớp theo tỷ lệ cấu hình trên khối lượng thị trường quan sát được kế tiếp ở mức giá tốt nhất tại thời điểm đó; phần chưa khớp hết cuối chân trời được định giá theo giá mid hợp lệ cuối cùng. Phí môi giới và thuế bán là tham số cấu hình. Đây là mô hình phản thực tế (counterfactual) được đơn giản hóa có chủ đích: bỏ qua thứ tự ưu tiên hàng đợi, thanh khoản ẩn, tác động giá phản hồi của chính lệnh (own-market impact), độ trễ sàn/mạng, lệnh bị từ chối, việc chỉ nhìn thấy một phần sổ lệnh và các quy tắc khớp lệnh chi tiết của sở. Do đó, kết quả với các lệnh quy mô lớn có thể thấp hơn đáng kể so với chi phí thực tế.

Việc so sánh mô hình đối chiếu giữa ước tính ngây thơ bằng 0 (`naive_mid`), chỉ quét thang sổ hiển thị (`ladder_only`) và mô hình đầy đủ đặc trưng (`full`). Các chỉ số được đánh giá ngoài mẫu theo từng phiên, bao gồm MAE, RMSE, bias, độ phủ khoảng dự báo và khoảng bất định bootstrap. Cần diễn giải riêng nhóm lệnh vượt quá độ sâu sổ hiển thị (beyond-visible-book): kết quả mô phỏng cho các lệnh khớp gọn trong sổ phụ thuộc trực tiếp vào giả định quét sổ của chính bộ mô phỏng, nên không phải phép thử độc lập về năng lực dự báo.

Để kiểm chứng các nhận định về chia nhỏ lệnh (order-slicing) trên toàn phiên thay vì tại một mốc đơn lẻ, engine tái lập TWAP tuần tự (`runTwapSequentialReplay`) và bộ benchmark đa thời điểm (`POST /api/execution/twap-batch`) lấy mẫu đều 30–50 thời điểm trong `LO_AM` và `LO_PM` cho cả nhóm VN30 vốn hóa lớn lẫn nhóm midcap thanh khoản mỏng. Mỗi điểm so sánh giữa phương án chia đợt lý tưởng hồi sổ 100% và phương án khớp tuần tự trên snapshot lịch sử thực tế $t_0 + i \cdot \Delta t$ (có dồn phần chưa khớp và bảo vệ chống rút cạn cùng snapshot), qua đó báo cáo phân phối median, p90 và tỷ lệ chưa khớp của $\text{replenishmentGapBps} = \text{sequentialIsBps} - \text{idealizedIsBps}$.

## Đối chiếu đa nguồn (WS curated vs. REST DailyOHLC)

Trong màn hình Chất lượng dữ liệu (`GET /api/data-quality/reconciliation`), dữ liệu luồng intraday đã chuẩn hóa (giá `last_price` / midpoint cuối phiên và `cum_vol` đã khử trùng lặp, bảo vệ `LATE_ARRIVAL`) được tự động đối chiếu với giá đóng cửa và tổng khối lượng ngày chính thức từ `DailyOHLCHistory` của SSI REST khi dữ liệu REST khả dụng và trùng ngày phiên. Bảng đối chiếu báo cáo độ lệch giá theo bps ($\Delta\text{ Price bps}$) và tỷ lệ bao phủ khối lượng (`% Volume Coverage`) theo từng mã để các khoảng thời gian bị thiếu khi thu thập trong phiên được phơi bày minh bạch thay vì âm thầm vá dữ liệu.

## Tổng hợp tin tức thị trường và xu hướng tâm lý 7 ngày

Tab Tin tức RSS tùy chọn (`server/news/`, `src/news/`) tổng hợp tiêu đề tài chính Việt Nam từ các nguồn RSS đã cấu hình (`VnExpress`, `CafeF`, `Tuổi Trẻ`, `VietnamNet`) qua luồng SSE tự động cập nhật (`GET /api/news/stream`). Một bộ chấm điểm heuristic tất định theo cường độ từ khóa (`computeHeadlineIntensity`, `summarizeHeadlineSentiment`, `buildDailySentimentTrend7d`) chấm điểm tiêu đề/tóm tắt dựa trên trọng số từ khóa tích cực và tiêu cực, tạo huy hiệu tóm tắt 25 tin mới nhất và tổng hợp dữ liệu 7 ngày liên tiếp theo lịch `Asia/Ho_Chi_Minh` thành biểu đồ xu hướng Recharts. Heuristic này chỉ cung cấp ngữ cảnh thông tin thời sự, không phải tín hiệu nhân quả NLP hay khuyến nghị đầu tư.

## Thứ tự diễn giải kết quả

1. Kiểm tra nguồn dữ liệu, độ phủ phiên, thời gian sự kiện/thời gian đến và các cờ chất lượng.
2. Xác nhận ngữ nghĩa trường dữ liệu và phép quy đổi đơn vị của nguồn.
3. Đọc các ước tính kèm độ phủ sổ, khoảng tin cậy và các mô hình đối chứng (benchmark).
4. Xem kết quả như bằng chứng mô tả hoặc dự báo chỉ có giá trị trong phạm vi mẫu và giao thức đã kiểm thử.
5. Cần dữ liệu độc lập, nhiều trạng thái thị trường hơn và các kiểm soát cấp production trước khi sử dụng vận hành hoặc đầu tư thật.

## Khả năng tái lập (Reproducibility)

Thư mục RAW lưu giữ payload gốc từ nguồn song song với các bản ghi chuẩn hóa dẫn xuất. Tệp manifest ghi nhận nhà cung cấp, mã băm cấu hình, phiên, số lượng thông điệp và mã băm tệp. Có thể tạo lại toàn bộ dữ liệu curated bằng `neoscope process --force`, và tái lập phân tích khi dùng cùng namespace nguồn và cấu hình. Mọi báo cáo gửi ra ngoài cần ghi rõ mã phiên bản mã nguồn, phiên bản môi trường/thư viện phụ thuộc và mã băm của các manifest đầu vào. Repository hiện chưa cung cấp chữ ký số xác thực bản dựng (signed build attestation) hay lockfile đóng băng toàn bộ thư viện bắc cầu.
