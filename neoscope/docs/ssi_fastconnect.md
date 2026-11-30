# Tích hợp SSI FastConnect API v3

SSI FastConnect v3 là nhà cung cấp dữ liệu thị trường trực tiếp (live) mặc định và chính thức trong NeoScope; VPBankS NEO là nguồn dự phòng có lựa chọn chủ động. Tích hợp sử dụng Python SDK chính thức (`ssi-sdk==3.3.2`, phiên bản được tài liệu hóa trên cổng developer tại thời điểm rà soát) với luồng đẩy dữ liệu thị trường (push-based stream). Quyền truy cập được cấu hình chỉ dành cho dữ liệu thị trường (market-data only). Mã nguồn không khởi tạo client giao dịch SSI Trading và không có bất kỳ luồng đặt lệnh thật nào.

## Các topic và bảng ánh xạ

| Topic SSI | Kênh RAW | Đầu ra chuẩn hóa | Ghi chú |
|---|---|---|---|
| `quote` | `ssi_quote` | `stockInfo` | Giữ tối đa 5 mức giá mua/bán trong trạng thái bộ điều hợp; ánh xạ 3 mức đầu vào schema nghiên cứu hiện có. Giá sổ lệnh và giá biên thị trường được quy đổi từ nghìn đồng sang đồng (VND). |
| `trade` | `ssi_trade` | `stockInfo` | Giá khớp `p`, `o`, `h`, `l`, `a` và khối lượng tích lũy `v`; giá và giá bình quân được phát hành theo đơn vị VND. Giá trị tích lũy tính bằng `a × v` khi cả hai đều có mặt. |
| `room` | `ssi_room` | `stockInfo` | Ánh xạ `current_room/total_room` và các bộ đếm lũy kế theo phiên `buy_value/sell_value` (`buy_quantity/sell_quantity`) để tính đơn điệu `d_f_net_val = Δbuy_value − Δsell_value` (tự động dự phòng bằng `−Δf_remain × Mid` gắn nhãn `DERIVED_ROOM` khi thiếu bộ đếm). |
| `market` | `ssi_market` | `stockInfo` | Giá tham chiếu, giá sàn và giá trần; quy đổi sang đơn vị VND. |
| `indexsummary` | `ssi_indexsummary` | `marketInfo` | Giá trị chỉ số, độ rộng thị trường, trạng thái phiên, tổng KL/GTGD khớp lệnh và thỏa thuận lũy kế. |
| `market.flag` | `ssi_marketflag` | `marketSession` | Lưu giữ sàn, cờ trạng thái phiên và thời gian sự kiện của nhà cung cấp; trạng thái đăng ký được kiểm tra đối chiếu với phản hồi `LIST_SUBSCRIPTION` từ máy chủ. |
| Khác | `ssi_unknown` | — | Không tự bịa đặt hoặc suy diễn trường cổ phiếu. |

Bản ghi RAW lưu giữ thông điệp theo cấu trúc SSI đã được SDK giải mã, phân loại topic, số thứ tự (`seq`) và dấu thời gian nhận tại máy cục bộ; đây không phải bản sao từng byte trên đường truyền mạng. Bản ghi canonical là lớp tương thích dẫn xuất, không thay thế cho các trường gốc đã giải mã. SSI không công bố trường tổng khối lượng đặt mua/bán gộp (`totalBidQTTY`/`totalAskQTTY`) như bộ điều hợp nguồn trước đây; các trường này được giữ là `null`.

Bộ ghi lưu danh sách topic kỳ vọng và các topic đang hoạt động do máy chủ phản hồi vào `data/live_status_ssi.json` dưới trường `subscription_audit`, kèm số lượng thông điệp theo từng topic trong `topic_messages`. Topic bị thiếu được báo cáo tách biệt với topic đang hoạt động nhưng chưa phát sinh sự kiện: trường hợp sau có thể do thị trường yên ắng hoặc không thuộc phạm vi quyền gói cước tài khoản, cần kiểm tra lại với SSI. Chỉ riêng việc kết nối socket thành công không bảo đảm mọi topic yêu cầu đều đang hoạt động.

## Thông tin xác thực và biến môi trường

Thiết lập `SSI_API_KEY` và `SSI_API_SECRET` trong tệp `.env`. Yêu cầu cấp token v3 sử dụng hai trường này (và chỉ dùng thêm OTP nếu quyền tài khoản yêu cầu). Thông tin xác thực không được phép khai báo trong YAML và tuyệt đối không được ghi vào RAW, manifest, tệp trạng thái hay log. Chỉ đặt `NEOSCOPE_MODE=LIVE` sau khi SSI đã kích hoạt API key và cấp các quyền Market Data cần thiết. Kiểm tra kỹ môi trường cổng API và loại key trước khi chạy; thông tin xác thực UAT và Production là tách biệt. SSI được chọn mặc định; đặt `NEOSCOPE_PROVIDER=NEO` để chuyển sang nguồn dự phòng.

Hàm callback của SDK đưa các thông điệp đã giải mã vào hàng đợi cho một luồng ghi RAW chuyên trách để việc nén và chuẩn hóa không làm nghẽn luồng đọc WebSocket. Hàng đợi bị giới hạn bởi `ssi_api.ingest_queue_size` (mặc định 10.000); nếu đầy, phiên ghi sẽ dừng với trạng thái thất bại để một bản thu thiếu hụt không bị hiểu nhầm là hoàn chỉnh. Hãy kiểm tra lại manifest cuối cùng và tệp trạng thái sau mỗi phiên thu.

REST Market Data có thể xác thực không cần OTP. Hướng dẫn Stream hiện hành của SSI có thể chặt chẽ hơn ở một số luồng hoặc quyền tài khoản, vì vậy bộ ghi hỗ trợ biến môi trường tùy chọn `SSI_OTP` (chỉ đọc từ tiến trình môi trường) để truyền vào `Auth.authenticate(otp=...)` khi có mặt. Nếu quyền market-data được cấp cho phép kết nối không cần OTP, hãy để trống biến này. NeoScope không bao giờ hỏi nhập, lưu trữ, in ra màn hình hay ghi log mã OTP, và cũng không tạo bất kỳ client SSI Trading hay Trading WebSocket nào.

Việc chuyển đổi nhà cung cấp đòi hỏi sửa `.env` tường minh và khởi động lại bộ ghi. Không luồng nào được tự động thay thế ngầm vào phiên của nhà cung cấp kia. Mỗi lượt thu có định danh riêng dạng `LIVE_SSI_<date>_<time>_<capture-id>`; nguồn NEO dùng tiền tố `LIVE_NEO_...` tương ứng. Các đầu ra kiểm chứng cũng có namespace tách biệt theo nhà cung cấp.

## REST (nhóm API thứ hai, chỉ Market Data)

Bên cạnh luồng WebSocket, NeoScope tích hợp REST client riêng (`src/neoscope/ssi_api/rest.py`) — **không dùng SDK cho REST** để parser phòng thủ được kiểm thử độc lập. Đường dẫn endpoint nằm trong `settings.yaml → ssi_api.rest` vì SSI có thể đổi phiên bản đường dẫn; parser chấp nhận nhiều dạng tên trường đã công bố (camelCase/snake_case, lồng trong `data` hoặc phẳng).

| Endpoint (`settings.yaml` / Market alias) | Mục đích trong bài toán | Chuẩn hóa đầu ra |
|---|---|---|
| `api/v3/auth/token` (alias `api/v3/Market/AccessToken`) | OAuth2 token (`apiKey`/`apiSecret`, OTP nếu entitlement yêu cầu); cache theo TTL, làm mới trước khi hết hạn và khi gặp 401 | không lưu token ra đĩa/log |
| `api/v3/data/ohlc` (alias `api/v3/Market/DailyOHLCHistory`) | Bối cảnh giá dài hạn & đối chiếu WS Curated vs REST DailyOHLC (`Δ Price bps`, `% Volume Coverage`): kiểm tra lệch đơn vị nghìn đồng/VND và độ phủ phiên | `ohlc_frame()`: một cột một đại lượng, khử lặp theo ngày, loại `close ≤ 0` |
| `api/v3/data/securitiesByBoard` (alias `api/v3/Market/Securities`), `securitiesSummary`, `masterdata`, `indexSummary` | Hợp lệ hóa watchlist, giá trần/sàn/tham chiếu, room ngoại & chỉ số trước/trong khi đăng ký stream | `securities_frame()` / `validate_watchlist()` |

Kỹ thuật dùng chung với client NEO: bộ giới hạn tần suất token-bucket (mặc định 5 RPS), cơ chế lùi thời gian (backoff) cho mã lỗi 429/5xx, báo cáo tuân thủ `compliance_report()`. Cả hai module REST đều **không có** hàm đặt/sửa/hủy lệnh — được kiểm chứng tĩnh trong `tests/test_ssi_rest.py::test_module_has_no_trading_endpoints` và `tests/test_safety.py`.

## Lưu ý thận trọng khi sử dụng dữ liệu

- Báo giá (quote) là ảnh chụp phần sổ lệnh hiển thị, không phải dữ liệu chi tiết từng lệnh đơn lẻ (order-level). Nó không thể xác định vị trí hàng đợi hay thanh khoản ẩn.
- Hợp đồng dữ liệu quote hiện tại của SSI mô tả danh sách đầy đủ các mức hiển thị và lưu ý rằng các bản nâng cấp tương lai có thể chỉ gửi phần giá trị thay đổi. Bộ điều hợp hiện thay thế toàn bộ sổ hiện tại từ thông điệp đầy đủ mới nhận. Cần rà soát và thiết kế lại cơ chế gộp cập nhật nếu SSI thay đổi hợp đồng này; không xử lý thông điệp thưa như một sổ lệnh đầy đủ.
- Giá sổ lệnh/quote và giá biên thị trường tuân theo thang nghìn đồng trong các ví dụ công bố, trong khi giá khớp lệnh dùng đơn vị đồng (VND). Hãy đối chiếu một mã quen thuộc với bảng giá hiển thị của SSI trước khi diễn giải kết quả live.
- Giá bình quân ngày nhân với khối lượng ngày chỉ cho giá trị giao dịch tích lũy xấp xỉ từ trường giá bình quân công bố, không phải phép dựng lại từ từng lệnh khớp. Cần dùng dữ liệu khớp lệnh cấp tick gốc cho các nghiên cứu chi tiết từng giao dịch.
- Thông điệp `ssi_room` của SSI phát ra các bộ đếm đơn điệu lũy kế theo phiên `buy_value`/`sell_value` và `buy_quantity`/`sell_quantity`. NeoScope tính phần tăng ròng `d_f_net_val = Δbuy_value − Δsell_value` (có bảo vệ khi reset/đến muộn) với nhãn nguồn gốc `CONFIRMED`, hoặc tự dự phòng bằng `−Δf_remain × Mid` (`DERIVED_ROOM`) khi thiếu bộ đếm mua/bán.
- Độ phủ luồng dữ liệu, quyền tài khoản, giờ giao dịch và gián đoạn mạng đều ảnh hưởng đến những gì bộ ghi thu thập được. Cần kiểm tra manifest và bảng chất lượng dữ liệu trước khi diễn giải bất kỳ kết quả nào.

## Tài liệu tham khảo chính thức

- [Tổng quan hệ thống SSI FastConnect](https://developers.ssi.com.vn/en/docs/getting-started)
- [Cài đặt và phiên bản SSI Python SDK](https://developers.ssi.com.vn/en/docs/sdk/python/installation-requirements)
- [Các phương thức streaming của SSI Python SDK](https://developers.ssi.com.vn/en/docs/sdk/python/service-classes)
- [Tham chiếu trường dữ liệu thị trường SSI WebSocket](https://developers.ssi.com.vn/en/docs/api-reference/subscribeUnsubscribeMarketData)
