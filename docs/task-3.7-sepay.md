# Shop TNS · QR SePay cho web và Telegram

Shop TNS mở đơn bằng VND trên web hoặc trong chat riêng. Backend giữ nguồn trước khi hiện QR, xác minh tiền SePay, cấp đúng một lần rồi giao TNS Key và Gateway URL tại kênh mua. Hai kênh dùng chung kho. Luồng Stars của pilot cũ vẫn có hồ sơ riêng.

## Cấu hình

| Biến | Giá trị |
| --- | --- |
| `SEPAY_ENABLED` | Bật xử lý webhook, đối soát và giao đơn đã tồn tại. Mặc định tắt. |
| `SEPAY_WEB_CHECKOUT_ENABLED`, `SEPAY_TELEGRAM_CHECKOUT_ENABLED` | Bật tạo đơn mới theo từng kênh. Mặc định tắt. Yêu cầu Gateway thương mại. Bot SePay không mở cùng cấu hình Stars. |
| `SEPAY_PLAN_VERSION_ID`, `SEPAY_PRICE_VND` | Phiên bản gói subscription đã xuất bản và giá nguyên VND. Đơn giữ giá đã xác nhận. |
| `SEPAY_BANK_CODE`, `SEPAY_BANK_NAME` | Mã ngân hàng dùng để sinh VietQR và tên hiển thị. |
| `SEPAY_WEBHOOK_GATEWAY` | Tên trường `gateway` của tiền vào do SePay cung cấp, thí dụ `Vietcombank`. |
| `SEPAY_BANK_ACCOUNT`, `SEPAY_ACCOUNT_NAME` | Số tài khoản tiền vào được webhook báo và tên chủ tài khoản hiển thị. Đối chiếu thông tin nhận tiền trong mã QR với chính kết nối đã chọn. |
| `SEPAY_SUB_ACCOUNT` | Giá trị `subAccount` nếu giới hạn nhận theo VA đã được kiểm tra. |
| `SEPAY_WEBHOOK_SECRET` | Khóa HMAC-SHA256 trong SePay, chỉ lưu phía máy chủ. |
| `SEPAY_CHECKOUT_SECRET` | Khóa độc lập 32 byte mã hóa hex. Sao lưu riêng cùng bí mật vận hành để khôi phục quyền xem đơn và giao key sau khi restart. |
| `ADMIN_DATABASE_URL`, `CUSTOMER_GATEWAY_BASE_URL` | Pool quản trị hạn chế và Gateway của khách. |
| `SEPAY_ALERT_CHAT_ID` | Chat riêng hoặc nhóm vận hành để nhận cảnh báo qua bot đã cấu hình. Khi bỏ trống, theo dõi ngoại lệ ở thẻ SePay trong trang Đơn hàng & thanh toán. |
| `SEPAY_WEB_SUPPORT_CONTACT` | Thông tin hỗ trợ hiện trên đơn web, ví dụ địa chỉ email của cửa hàng. |

SePay gửi JSON qua HTTPS tới `POST /payments/sepay/webhook`. Cấu hình HMAC-SHA256, bật gửi lại khi lỗi, cấu hình nhận diện tiền tố `SE` theo sau bởi 20 ký tự của nội dung thanh toán. Với ngân hàng đã chọn, xác minh webhook thực sự trả `accountNumber`, `gateway` và nếu có `subAccount` tương ứng với tiền vào. Mở `/shop` trên hostname cửa hàng. Ở tầng proxy công khai chỉ định tuyến tài nguyên `/shop`, API cửa hàng và đường webhook cụ thể. Admin tiếp tục dùng ingress đã cấu hình. Cùng một bot cấu hình `TELEGRAM_BOT_ENABLED` nhận lệnh và giao gói qua polling. [Webhook SePay](https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook) · [Xác thực webhook](https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc) · [Cấu hình mã thanh toán](https://developer.sepay.vn/vi/sepay-webhooks/cau-hinh-ma-thanh-toan)

## Vận hành

- Bộ kiểm thử cách ly chạy từ `backend/` bằng `npm run test:sepay`. Trước khi cấu hình môi trường, áp migration `049_sepay_checkout.sql` và chạy bộ cấp quyền runtime hiện có theo quy trình của dự án.
- Kiểm tra một đơn web và một đơn Telegram với SePay Test Mode, database cách ly, thông tin nhận tiền test và bot Telegram riêng để thử nghiệm. Bot này kết nối Telegram Bot API ở môi trường thông thường. Realm Telegram `test` của pilot Stars yêu cầu Gateway Off và dành cho luồng cũ. Mua lô từ nhà cung cấp, nạp ví admin và tự mua nguồn cho đơn web hoặc Telegram bằng connector thật là các đợt tiếp theo.
- Khách web nhận gói trên trang đơn và có thể lưu mã khôi phục riêng để tra cứu sau khi đóng tab. Khách Telegram tra cứu trong chat riêng qua nút kiểm tra hoặc `/order MÃ_ĐƠN`.
- QR có hạn 15 phút. Kiểm tra đúng tổng, mã đơn và thời gian giao dịch. Khi thông báo đến chậm hoặc giao dịch không khớp, tra cứu giao dịch trên SePay và phát lại webhook nếu phù hợp. Đơn khách chưa trả tiền không có quyền truy cập Gateway. [Đối soát SePay](https://developer.sepay.vn/vi/sepay-webhooks/doi-soat-giao-dich)
- Chuyển thiếu hoặc thừa tiền thì đơn bị hủy và trả nguồn về kho. Không nhận chuyển bù cho cùng đơn. Web và bot báo khách rằng khoản tiền sẽ được hoàn, ẩn QR và đề nghị tạo đơn mới. Bot nhắn chủ động một lần. Khoản chuyển thêm vào đơn đã hủy cũng vào diện hoàn. Đơn chuyển sang chờ hoàn khi admin khóa luồng hoàn, và sang đã hoàn khi mọi khoản của đơn đã được xác nhận hoàn.
- Chuyển sau hạn thanh toán (đúng hay sai số tiền) đi theo luồng thanh toán trễ: đơn giữ trạng thái hết hạn, khoản tiền vào diện đối soát và hoàn. Khoản chuyển vào sai tài khoản nhận không được gắn vào đơn của khách; admin vẫn thấy mã đơn trong nội dung chuyển khoản.
- Trạng thái hoàn của đơn tính từ mọi khoản đã gắn với đơn. Nếu đơn đã hoàn mà khách chuyển thêm, đơn mở lại thành "đang hoàn" và khách được báo lại khi hoàn xong.
- Mỗi khoản hoàn chỉ do một admin xử lý: người bấm "Bắt đầu hoàn tiền" là người duy nhất được chuyển trả và xác nhận. Admin khác phải bấm "Nhận bàn giao" (được ghi lại) sau khi chắc chắn chưa có khoản hoàn nào được chuyển; yêu cầu bàn giao gắn với đúng lượt nhận hiện tại, nên hai người cùng bàn giao từ một màn hình cũ thì chỉ người đầu thành công. Mỗi lần chuyển hoàn được ghi riêng với số tiền và mã tham chiếu của lần đó (chỉ nhận số nguyên VND); giao dịch được tính là đã hoàn khi tổng các lần chuyển đủ số tiền đã nhận, không cho vượt quá. Ô số tiền chỉ nhận chữ số (không dấu chấm, dấu phẩy) và hiện lại số đã nhập để đối chiếu. Nếu ghi nhầm số tiền của một lần hoàn, người đang xử lý bấm "Sửa lần hoàn" để ghi bản đính chính (nhập 0 nếu mã đó không phải lần hoàn hoặc bị ghi nhầm sang giao dịch khác, sau đó ghi mã đó cho đúng giao dịch); bản ghi cũ vẫn được giữ. Bản đính chính phải dựa trên đúng lần ghi mới nhất, nên hai màn hình cũ không ghi đè nhau. Sửa được cả khi khoản đã báo "đã hoàn": nếu số đúng chưa đủ, khoản mở lại thành "đang hoàn" và khách được báo lại khi hoàn đủ. Trong lúc đang hoàn, khách thấy số tiền đã hoàn một phần và mã giao dịch của từng lần. Thẻ "Đang hoàn tiền" hiển thị số tiền còn phải chuyển (đã trừ các lần đã hoàn).
- Bot gửi thông báo hủy đơn trước, thông báo hoàn tiền sau. Mỗi thông báo có khóa gửi 2 phút để hai tiến trình không gửi trùng; nếu Telegram đã nhận tin nhưng hệ thống chưa kịp ghi nhận, tin có thể được gửi lại một lần sau khi khóa hết hạn (ưu tiên không bỏ sót thông báo). Mỗi lần hoàn xong có số thứ tự riêng, nên xác nhận đã gửi của lần hoàn trước không thể đánh dấu nhầm lần hoàn sau.
- Danh sách đối soát của admin chia trang theo từng nhóm (cần xử lý, đang hoàn, đã hoàn) và tìm khoản đã hoàn trên máy chủ. Cảnh báo trùng mã giao dịch khác nội dung có nút "Đã kiểm tra" (được ghi lại kèm đúng nội dung đã xem); nếu ngân hàng gửi thêm một nội dung khác, cảnh báo hiện lại. Tìm kiếm khoản đã hoàn không phân biệt hoa thường và khớp một phần.
- Admin xem đơn và giao dịch tại **Đơn hàng & thanh toán → SePay**. Rà soát ngay khi biết lỗi, hoặc sau 10 phút nếu đã thu tiền mà chưa cấp. Sau 30 phút, đơn đã thu tiền nhưng vẫn chưa cấp vào diện xử lý hoàn. Admin có thể xử lý nguồn hợp lệ hoặc khóa luồng hoàn trước khi chuyển tiền. Ghi mã đối soát khi ngân hàng xác nhận đã chuyển.
- Nếu cần tạm dừng, tắt hai cờ checkout và giữ `SEPAY_ENABLED` để tiếp tục ghi nhận, giao đơn cũ và đối soát. Thao tác trên tài khoản ngân hàng thật, cập nhật production và mở bán mỗi kênh cần bằng chứng kiểm thử và xác nhận của Owner.
