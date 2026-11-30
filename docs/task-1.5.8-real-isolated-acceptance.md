# Task 1.5.8 · Nghiệm thu Gateway cô lập với supplier thật

**TASK 1.5.8 REAL ISOLATED GATEWAY ACCEPTANCE COMPLETE — READY TO COMMIT**

Owner thực thi Black-box Isolated Execution với API base `https://api.banvekt.com/v1`. Owner báo supplier dùng Cockpit Tools v1.5.5. Phiên bản chạy thực tế chưa được xác minh qua API.

## VERIFIED

- **Discovery thật**. Run `01549fc2-a33c-4af4-bc61-87b0584d3b2d` gửi một GET, nhận HTTP 200 và `COMPLETED`. Bộ đọc nhận 899.219 byte, ghi nhận 14 model ID hợp lệ và 0 ID ngoài tập hỗ trợ. Receipt có chữ ký hợp lệ và được liên kết với plan inference. Danh sách có `gpt-6.2-sol`.
- **Direct Responses JSON/SSE và Shop TNS Gateway Responses JSON/SSE thật**. Run `890383ff-a519-4a98-b080-823b92d63b91` đạt `PASS`, runner exit 0 theo terminal của Owner. Cả bốn lượt hoàn tất HTTP 200, khớp đầu ra kiểm thử `SHOP_TNS_TEST_OK` và model upstream yêu cầu/báo về `gpt-6.2-sol`. Mỗi lượt có Usage hợp lệ với 15 input, 9 output và 24 total token.
- **Technical allocation và Restricted TNS Key**. Hai lượt Gateway dùng model công khai trong môi trường cô lập `black_box-model`, ánh xạ sang `gpt-6.2-sol`. Hai execution cùng quy về một Source, credential revision và technical allocation. Runner ghi 2 POST direct và 2 POST Gateway đã flush, 0 Gateway chưa xác nhận, 0 GET supplier trong pha inference. Số lần xử lý nội bộ của supplier là `UNKNOWN`.
- **Durable Usage**. Sau khi thu hồi quyền thực thi của lượt test, runner khởi động lại Gateway và PostgreSQL. `GET /api/usage` với Restricted TNS Key trả về đúng hai bản ghi Usage đã đối chiếu trước restart, với model, token và attribution tương ứng. Snapshot vận hành cũng ghi hai execution. `readbackAfterRestart: true`.

## Sự cố kích thước discovery

Lượt discovery ban đầu nhận HTTP 200 nhưng bộ đọc dừng với `RESPONSE_SIZE_LIMIT` tại ngưỡng 256 KiB. Kích thước toàn bộ phản hồi của lượt đầu không có trong receipt. Bản sửa đã duyệt nâng riêng giới hạn body của black-box discovery lên 4 MiB trong plan, ghi số byte quan sát được và giữ receipt compact có chữ ký để inference kiểm tra liên kết. Lượt GET thành công dùng phạm vi duyệt mới. Cap phản hồi inference là 2 MiB mỗi request. [Runbook Windows](task-1.5.8-cockpit-windows-runbook.md) · [Chính sách black-box](task-1.5.8-black-box-policy.md)

## NOT YET VERIFIED

- Native Agent tool calling và quy trình coding.
- Hành vi context của Agent qua đầy đủ nhiều lượt.
- Điều kiện thương mại của Source.
- Billing nội bộ và tính độc lập của allowance phía supplier.
- Kích hoạt Gateway production. Ordinary Gateway ở chế độ maintenance và trả HTTP 503 sau xác thực đối với discovery và inference.
- Tích hợp thương mại Telegram.
- Admin Dashboard.
- Triển khai production.
