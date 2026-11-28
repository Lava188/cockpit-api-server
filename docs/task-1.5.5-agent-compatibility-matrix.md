# Task 1.5.5 — Ma trận tương thích Agent và protocol

`VERIFIED_LOCAL` chỉ áp dụng cho behavior cục bộ. `DOCUMENTED_ONLY` biểu thị năng lực có trong tài liệu công khai ở một hoặc nhiều provider. `REQUIRES_REAL_VERIFICATION` đánh dấu năng lực cần bằng chứng trực tiếp ở ứng viên cụ thể. `UNSUPPORTED` chỉ phạm vi route hiện có. `UNKNOWN` dùng khi thiếu evidence hoặc chưa chọn scope/phiên bản. `DEFERRED` chỉ mốc còn chờ.

| Năng lực | Trạng thái tại Task A | Bằng chứng cục bộ và phép thử sau phê duyệt |
| --- | --- | --- |
| Model discovery | VERIFIED_LOCAL ở fixture · REQUIRES_REAL_VERIFICATION upstream | G09/G11, commerce F02 kiểm purchased models và scope. B đối chiếu catalog tài khoản và public→upstream mapping. |
| Responses JSON | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W01/W07, gateway-transport. B so schema, model và Usage của response thực. |
| Responses SSE | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W02/W08 và gateway-transport. B đo Content-Type, terminal, bounded parsing. |
| Incremental streaming | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W02 giữ upstream gate đến khi đọc delta. B/C đo thứ tự, first delta, EOF và buffering. |
| Function calling | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W03 giữ tool schema, arguments/item/call IDs. C kiểm model thực gọi tool định nghĩa. |
| Function-call output | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W03/W04 truyền output đúng call ID. C kiểm client native nối đúng lượt và SSE tool arguments. |
| Nhiều tool calls | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W04 hai operations, gửi outputs khác thứ tự, liên kết bằng ID. C kiểm parallel support và ordering. |
| Reasoning items | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W07 giữ effort, summary, opaque content. B/C kiểm model hỗ trợ cùng config và tính di động scope. |
| Client-managed multi-turn | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W05 structured history. C chạy fictional context đầy đủ nhiều lượt. |
| Provider-managed continuation | VERIFIED_LOCAL tại mock · REQUIRES_REAL_VERIFICATION | W06 cùng Source được mock chấp nhận, chuyển Source bị từ chối. C kiểm state lookup/scope, rotation, TTL, preferred change. |
| Structured output | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W07 truyền schema và giữ JSON text. B kiểm provider thực tuân schema và báo lỗi/capability. |
| Context limits | UNKNOWN | Body/frame/time bounds kiểm cục bộ, chưa có context/token limit của deployment. B dùng model docs và input nhỏ đã duyệt. |
| Image input | DOCUMENTED_ONLY · REQUIRES_REAL_VERIFICATION | Hồ sơ public nêu cho một số model, chưa có fixture ảnh. C thử ảnh nhỏ hư cấu nếu được duyệt. |
| File input | DOCUMENTED_ONLY · DEFERRED | POST body có thể chuyển field. File routes/ownership hiện UNSUPPORTED. C kiểm flow với tệp nhỏ và cleanup nếu được duyệt. |
| Hosted tools | DOCUMENTED_ONLY · DEFERRED | W03/W04 dùng tool client tự thực hiện. C chỉ thử hosted tool sau approval về quyền, hoạt động, retention và cost. |
| Responses WebSocket | UNSUPPORTED · DEFERRED | Fixture chỉ POST JSON/SSE. Chọn mode HTTP cho B/C nếu client hỗ trợ, E ghi gap WebSocket. |
| Cancellation | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W08 client disconnect, gateway-transport backpressure. C/D đo upstream observable outcome/Usage sau hủy. Provider-specific cancel endpoints chưa có route. |
| Usage reporting | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W08, G12–G15 kiểm số exact/NULL và attributed execution. D cần báo cáo scope độc lập. |
| Provider error semantics | VERIFIED_LOCAL · REQUIRES_REAL_VERIFICATION | W08 HTTP auth/permission/quota/5xx, network/timeout/SSE. B ghi lỗi tự nhiên và header được phép, giữ sanitize/no retry. |
| Native Agent compatibility | DEFERRED | W01–W08 mô hình contract qua client test HTTP. C chọn Agent/version và workspace, kiểm tools, state, incremental và cancel. |

Các tài liệu provider mô tả request schema, streaming, function calling và conversation state. Chọn version, model, scope rồi đối chiếu từng tính năng trước khi quảng bá. [OpenAI Responses](https://developers.openai.com/api/reference/responses/overview) · [OpenAI Conversation state](https://developers.openai.com/api/docs/guides/conversation-state) · [Azure Responses](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses)

## Workload tái lập

Dữ liệu request/response hư cấu trong `test/fixtures/agent-workloads/workloads.json`. Test `test/agent-contract.test.cjs` chạy HTTP thật trên graph cô lập, PostgreSQL tạm và mock loopback, chọn các ca trong bảng. Model public được harness cấp từ gói synthetic. Mọi POST được so deep equality sau explicit mapping.

| ID | Hợp đồng và assertions | Giới hạn và phép thử thực tế |
| --- | --- | --- |
| W01 | Văn bản Heliotrope, instructions, message, complete, Usage 12/3/15 và model public. Ordinary 503, auth 401, unowned model 403, stream sai kiểu 400, body quá lớn 413, zero POST cho các từ chối. | Model behavior thật cần direct control B, không pin câu chữ của response sinh ngẫu nhiên. |
| W02 | Delta Étoile/Gate và terminal theo sequence, Usage 9/2/11. Nhả gate sau khi client nhận frame đầu để chứng minh incremental. | Mock định trước nhịp stream. B/C đo buffering qua client/proxy và tool events thực. |
| W03 | Function add với schema strict, giữ arguments/call ID, client cộng 17+25 rồi gửi output 42. | Kết quả mock cố định. C kiểm model/tool workflow hai lượt. |
| W04 | Add/double, hai call IDs, output gửi ngược thứ tự và gắn đúng ID. | C xác nhận model deployment hỗ trợ parallel tool calls và client dùng kết quả đúng. |
| W05 | Lịch sử fictional Juniper Bay với user/assistant items và tùy chọn store:false. | C xác nhận client thật tạo history và provider hiểu context. |
| W06 | Mock bind response reference vào Source ban đầu. Restricted/locked cùng Source tiếp nối, preferred Universal khác Source nhận HTTP 404, execution cũ vẫn gắn Source gốc. | Mock ownership là mô hình test. C cần policy và evidence ownership/scope thực. |
| W07 | Reasoning effort, summary/opaque content, output schema và output cap được truyền. JSON text đúng cấu trúc hư cấu. | B/C chỉ xác nhận sau khi kiểm model/version và quyền features. |
| W08 | Valid/zero/missing/invalid/conflicting, incomplete, stream interrupted, cancel, timeout, 401/403/429/500 và socket ngắt. Đếm một POST, kiểm persisted outcome và nullable Usage. | G14/commerce F bổ sung lỗi ghi outcome và metadata recovery. D cần provider evidence và C đo server cancellation riêng. |

[Hợp đồng Gateway và continuity](task-1.5.5-transparent-gateway-contract.md) · [Kế hoạch ba stage](task-1.5.5-real-upstream-test-plan.md)
