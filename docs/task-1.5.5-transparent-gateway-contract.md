# Task 1.5.5A — Hợp đồng Gateway trong suốt

> Task 2.2R adds native upstream model identifiers for Source-driven entitlements. Existing explicit entitlements continue to use their Source-specific model mappings. The one-dispatch and sanitization rules apply to both. [Task 2.2R](task-2.2r-source-driven-model-access.md)

## Bằng chứng TG01–TG12

| ID | Bằng chứng hiện tại | Điều kiện kiểm chứng tiếp theo |
| --- | --- | --- |
| TG01 | `GatewayTransport.forward` claim, POST, chuyển đổi protocol và ghi metadata. W01 so output với fixture đã gửi từ mock. | B kiểm execution thực đi đến endpoint đã duyệt và đối chiếu response/correlation từ provider. |
| TG02 | W01/W02 xác nhận nội dung nhận ở phía client khớp output/delta mock gửi. | B cần nguồn gốc từ provider đã chọn và evidence phía provider, đặc biệt nếu qua adapter. |
| TG03 | W01/W05 so deep equality của JSON body ở mock, gồm instructions và structured history ngoài model đã map. | B đối chiếu schema, semantics, giới hạn và hành vi riêng của provider qua direct/Gateway. |
| TG04 | W03/W04 giữ tool schema, arguments, item ID, call ID và function result qua hai lượt. W07 giữ reasoning items. | C kiểm native Agent đọc JSON/SSE và tự dùng kết quả tool đúng call ID. |
| TG05 | W02 đọc delta trước khi nhả gate cho event tiếp theo và EOF, kiểm thứ tự và terminal. W08/G12 bao phủ stream dở dang, cancel và conflict. | B/C đo first delta, EOF/terminal, ordering, function-call events và các giới hạn client/proxy. |
| TG06 | W08 và kiểm snapshot cuối test không đổi tài chính, payment, fulfillment, allocation và stock. Task G bảo vệ R10. | D so riêng provider Usage và chi phí nhà cung cấp. |
| TG07 | W01/W07 kiểm model mapping và giữ nguyên reasoning, include, schema, output cap của client. Model ngoài quyền bị từ chối trước POST. | B/C xác nhận model/version thực và khả năng account theo mode đã duyệt. |
| TG08 | W08 đếm đúng một POST kể cả khi HTTP lỗi, socket ngắt hay timeout. G13/G14 và gateway-transport kiểm no replay, no switch và lỗi ghi metadata. | B kiểm SDK/adapter cùng chính sách no retry, kể cả COMMIT không rõ và mất kết nối. |
| TG09 | W06/W08 kiểm attribution theo execution và Usage chính xác/NULL. G14/G15 kiểm durable outcomes, metadata recovery và visibility. | D đối chiếu provider request ID, scope, window và Usage độc lập. |
| TG10 | W06 mock giữ reference theo Source, thành công ở cùng Source, trả 404 sau đổi preference và giữ lịch sử cũ. | C cần state policy đã duyệt. Xác minh cùng scope, expiry/rotation, và semantics provider; hiện Gateway chưa áp dụng affinity. |
| TG11 | R09/R11, G09/G11/G13, W01/W08 kiểm quyền model, lỗi upstream đã sanitize, 429 giữ nguyên và không có replacement. | B/D xác nhận access/capabilities/quota scope thực, quan sát hạn chế trong workload duyệt. |
| TG12 | Ma trận capability và hồ sơ ứng viên ghi phạm vi evidence cục bộ, công khai và cần xác minh. | E chỉ công bố capabilities đã có evidence đúng provider/model/scope. |

## Biên chuẩn hóa và lỗi

Request JSON được snapshot tại admission. Transport dùng model từ explicit purchased mapping và giữ các field JSON khác của client. JSON response và SSE event được parse, làm sạch credential trong key/value và đưa model public vào metadata thích hợp. Lỗi upstream được trả qua thông báo đã chuẩn hóa. SSE strict mode làm sạch metadata, tái serialize frame, chặn frame lỗi và thu gọn terminal failed/incomplete. Terminal từ stream cần event có thẩm quyền và tail hợp lệ. Hai terminal cùng status với Usage mâu thuẫn có thể giữ status completed nhưng Usage là NULL. HTTP 401/403 upstream đã normalize thành 502, 429 giữ nguyên, timeout trước gửi headers thành 504. Client cancel ngắt HTTP upstream cục bộ, mức xử lý hoặc token phía provider còn phải đo. [Audit giới hạn](task-1.5.5a-upstream-capability-audit.md)

Transport gọi POST một lần. Claim đã tiêu thụ hoặc commit mơ hồ bị chặn trước handoff. Khôi phục chỉ finalize hoặc ghi lại metadata với identity gốc. G14 và nhóm commerce F kiểm tra process interruption, outcome/finalization failure, late evidence và no replay. [Task F](task-1.5.4f-usage-persistence-gateway-integration.md)

## Continuity và ownership

| Loại state | Hành vi hiện tại | Hệ quả |
| --- | --- | --- |
| Stateless | Admission chọn dedicated allocation theo scope key và model. | Request mới có thể dùng gói đủ điều kiện theo Universal. |
| Client-managed history | Structured input gửi đầy đủ ở mỗi lượt (W05). | Client chịu ownership và retention của transcript. Đổi Source chỉ tiếp tục được nếu semantics, model và scope xử lý dữ liệu đã được duyệt. |
| Function-call continuation | Client có thể gửi call items và output gắn theo `call_id` (W03/W04). | Khi client chỉ gửi result kèm provider reference, áp dụng giới hạn provider-managed state. Encrypted reasoning có thể vẫn gắn provider/model/scope, cần kiểm riêng. |
| Provider response reference | `previous_response_id` được forward. Gateway chọn Source theo admission, chưa tra owner. W06 minh họa failure khi Source đổi. | Cần bảo đảm quyền xử lý reference trước khi đưa provider-managed state vào contract công khai. |
| Provider conversation/file/hosted state | Body field có thể đi qua POST nhưng không có route quản lý file/conversation hoặc ownership gate. | Hoãn stateful gateway access tới khi có ACL theo scope, lifecycle, retention và cleanup được duyệt. |

Restricted chỉ dùng gói đã mua. Locked Universal chỉ dùng gói preferred thuộc Customer. Đổi preferred có thể đổi Source ở lượt mới. Universal auto-switch xếp preferred trước rồi expiry, thời điểm tạo, ID trong các candidate đủ điều kiện. Khi Subscription hết hạn, Source unavailable hoặc credential revision/profile bị đổi và evidence không còn hiện hành, admission có thể từ chối hoặc chọn gói đủ điều kiện khác với Universal auto-switch. Dispatch chỉ kiểm lại allocation đã chốt. Không có chuyển state tự động. Cùng Source ID sau rotation cũng cần kiểm tra principal và scope thực còn truy cập state cũ. Lỗi 429 trong execution giữ Source lịch sử, không retry hoặc tự thay. [Task E](task-1.5.4e-execution-admission-dispatch.md)

| Phương án cần Owner chọn trước phần stateful của C | Hệ quả nghiệp vụ |
| --- | --- |
| Chỉ gửi client-managed history trong thử nghiệm đầu | Có thể giữ auto-switch giữa các scope được phép xử lý cùng dữ liệu. Context dài làm tăng input và có tính năng đòi state sẽ chưa dùng được. |
| Dùng Restricted hoặc Locked Universal với một scope được kiểm chứng | Giảm đổi tuyến trong thử nghiệm. Khi gói hết hạn, Source mất quyền hoặc preferred đổi, dừng continuation. Cần kiểm ownership và hạ tầng trước khi cung cấp tính năng. |
| Affinity có ownership lookup | Có thể bind opaque reference với Customer, allocation, canonical provider scope, model/revision và TTL. Kiểm quyền ở từng lượt, dừng khi mất quyền và không kéo dài validity đã mua. Cần review schema, ACL, rotation, retention và cách báo lỗi trước implementation. |
| Cho client chủ động bắt đầu phiên mới với history hợp lệ | Yêu cầu thao tác tường minh, sự cho phép dữ liệu và hỗ trợ model. Một execution mới có ID/attribution mới. Client quyết định phần state được phép gửi lại. |

W06 chỉ chạy trên mock với cùng Customer và hai Source tổng hợp. Rủi ro cross-Customer phải xử lý bằng ownership policy ở C và xác nhận scope provider. Không thử chuyển state của Customer khác.
