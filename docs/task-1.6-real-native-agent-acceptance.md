# Task 1.6 · Nghiệm thu Native Codex với supplier thật

**TASK 1.6 REAL NATIVE AGENT ACCEPTANCE COMPLETE — READY TO COMMIT**

Ngày 1/12/2026, Owner hoàn tất quy trình coding và follow-up có ngữ cảnh với Codex CLI 0.169.0 sau bản sửa F01. Run `da3523bd-043e-473c-8aa2-3b13fccf4886` dùng phạm vi `native-agent-owner-002`, endpoint `https://api.banvekt.com/v1` và model `gpt-6.2-sol`. Closeout dùng bằng chứng hiện có và phát sinh 0 request supplier. [Runbook Windows](task-1.6-native-agent-windows-runbook.md)

## Kết quả coding và Usage

- Workspace `D:\Shop_TNS_Agent_Test` có đúng ba tệp dự kiến. `calculator.js` export `add` và `divide`. Phép chia trả kết quả nguyên hoặc phân số, ném `TypeError` khi toán hạng không hữu hạn trước khi kiểm tra chia cho 0, và ném `RangeError` nếu mẫu số hữu hạn bằng 0. README mô tả hành vi. Owner báo 6/6 test đạt và closeout chạy lại được 6/6.
- Summary riêng ghi 12/16 POST đã admit, 12 đã flush, 0 chưa xác nhận và 12 Usage hợp lệ. Cả 12 lượt SSE có HTTP 200, `TERMINAL_COMPLETED` và không có lỗi giao thức được ghi. Model public, requested và reported đều là `gpt-6.2-sol`. Sáu trường Customer, Restricted Key, Entitlement, Source, technical allocation và credential revision nhất quán. Có 12 request ID và 12 execution ID riêng biệt.
- Gateway ghi 105.829 input, 3.024 output và 108.853 token tổng. Số Owner đọc từ Codex khớp khi cộng 23.141 input với 82.688 cached input, rồi cộng 3.024 output. Tổng hiển thị của Codex 26.165 tương ứng với input chưa cache cộng output. 169 reasoning token nằm trong output theo báo cáo CLI. Tổng thời gian thực thi 89.002 ms, trung bình 7.416,83 ms, nhỏ nhất 2.731 ms và lớn nhất 15.208 ms.
- Summary Gateway và mã lưu Usage hiện chỉ xác nhận input, output và total. Cached input và reasoning lấy từ số CLI do Owner cung cấp. Một cải tiến Operational Gateway sau này là lưu và đối soát riêng hai trường chi tiết khi supplier trả chúng. Billing thực tế vẫn `UNKNOWN`.
- Owner xác nhận hoàn thành follow-up có ngữ cảnh. Summary lưu kết quả HTTP, SSE, trạng thái và Usage. Bằng chứng đã lọc cho từng tool call, tool result, lệnh terminal của Agent và nội dung follow-up của phiên thật không có trong hồ sơ closeout. F01 đã kiểm thử độc lập các bước đó trên loopback.

## Đóng phiên và phạm vi xác minh

- Summary được ghi sau khi launcher gọi thu hồi authority, cập nhật Restricted TNS Key thành inactive/revoked và đóng Gateway. Truy vấn snapshot chỉ trả các bản ghi từ run đã revoke. Đây là bằng chứng từ thứ tự thực thi của launcher và snapshot. Closeout không có phép thử lại key của phiên sau revoke hoặc biên nhận shutdown độc lập.
- Kiểm tra sau phiên không thấy Codex home hoặc tiến trình launcher của phiên, tiến trình PostgreSQL của repo hoặc thư mục PostgreSQL có thời điểm tạo/cập nhật gần phiên. Sáu thư mục test PostgreSQL cũ đều có trước phiên. Quan sát hậu kiểm phù hợp với cleanup, chưa có biên nhận cleanup hoặc exit code riêng cho run.
- Cấu hình launcher cấp TNS key cho Codex và giữ supplier credential ở phía Gateway. MXC preflight và kiểm thử F01 đã xác minh giới hạn workspace và loại TNS key khỏi tiến trình tool. Môi trường của các tiến trình con trong phiên thật chưa có xác nhận độc lập.
- Workspace hiện chỉ có ba tệp calculator với nội dung trong phạm vi nghiệm thu. Lịch sử ghi ngoài workspace của phiên thật chưa có bằng chứng độc lập.
- Snapshot ghi 12 POST đã flush trong giới hạn 16, với một Source/revision được cấp. Không thấy dispatch ngoài phạm vi trong bằng chứng này. Lưu lượng ngoài Gateway hoặc số lần supplier xử lý nội bộ chưa được xác minh. Marker đã dùng `001` và `002` đều còn nguyên.

## Giới hạn và trạng thái repository

Workflow được nghiệm thu dùng Responses qua HTTP SSE và context do client quản lý, với `store=false`. Kết quả tạo tiêu đề phụ bằng `text.format=json_schema` trong phiên thật chưa được xác minh. Profile cô lập của F01 từ chối định dạng này trước admission. Provider-managed response state, context compaction, WebSocket và hosted/custom tools nằm ngoài phạm vi hỗ trợ đã nghiệm thu.

Điều kiện thương mại đầy đủ của Source, xác minh allowance độc lập, billing supplier và kích hoạt production còn mở. Ordinary Gateway vẫn ở maintenance và trả HTTP 503 sau xác thực theo kiểm thử F01. Task 1.5.8, 54 tệp Archify và 24 migration được giữ nguyên. Closeout chỉ thêm tài liệu này vào phạm vi commit dự kiến.
