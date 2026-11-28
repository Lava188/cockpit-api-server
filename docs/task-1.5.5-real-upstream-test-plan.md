# Task 1.5.5 — Kế hoạch kiểm thử upstream thực

Task A chuẩn bị test loopback, thiết kế và bằng chứng. Ba stage dưới đây chỉ thực hiện sau Independent Technical Review và phê duyệt rõ ràng của Project Owner. Môi trường ordinary giữ chế độ maintenance. Real payment và phát hành thương mại đi theo quyết định riêng.

## Kiến trúc ba stage

| Stage | Môi trường và đường gọi | Điều kiện đạt và bằng chứng |
| --- | --- | --- |
| 1 · Direct provider control | Client kiểm thử độc lập → API ứng dụng HTTPS được duyệt. Máy và danh tính test riêng. Không dùng TNS. | Chốt model/snapshot, gửi workload nhỏ đã duyệt qua JSON/SSE, đo terminal/delta và Usage envelope, ghi correlation và export độc lập từ provider. Làm mẫu đối chiếu, ghi khác biệt tính năng. |
| 2 · Gateway thử nghiệm cô lập | Client độc lập → private ingress → Nest graph test riêng → admission/dispatch giới hạn → một approved Source → HTTPS provider. PostgreSQL tạm riêng với role test hẹp, lưu metadata và không dùng production data. | Xác nhận auth, mapping, claim một lần, restriction, deadline, cancel, correlation, execution identity và normalized Usage. So semantics và outcome với Stage 1. Ordinary app vẫn kiểm auth và 503. |
| 3 · Native Agent | Client Agent/version được duyệt → Gateway test riêng, workspace trống với tệp hư cấu và tool deterministic. Chỉ quyền và network cho phép trong kịch bản. | Kiểm native config/model discovery, hai lượt input, function call/result, delta, cancel, outcome, client-managed history và state scope đã phê duyệt. Ghi capability thiếu và trường hợp Agent yêu cầu thêm endpoint. |

### Thiết kế Stage 2 để review trước khi triển khai

- Network riêng và ingress private chỉ cho client test, bind/listener riêng, không nối app thường hoặc production DB. Default deny egress, chỉ allowlist chính xác HTTPS provider được duyệt cùng TLS/hostname/DNS pinning và chính sách reject redirect. Cấu hình/ngân sách ngoài source và khác môi trường production.
- Cần phê duyệt graph test riêng và test authorization/dispatch authority riêng trước khi có kết nối thật. Bind principal, test Source, scope, mapping model, thời hạn ngắn, request ID, execution ID và digest. Claim một lần, commit trước credential, monitoring chỉ metadata. Mọi grant mới và schema/metadata mới cần được review riêng.
- Tách test provisioning khỏi checkout/payment/catalog stock thương mại. Dữ liệu test có provenance phê duyệt của Owner đứng riêng, không sửa dấu synthetic sang quyền thương mại. Giữ nguyên fixture loopback, SQL fencing và app thường.
- Correlation capture upstream chỉ qua header allowlist và mã alias/HMAC nhất quán mà reviewer có thể đối chiếu trong hồ sơ hạn chế. Nếu provider không hỗ trợ ID dùng được, đánh dấu confidence theo dữ liệu có. Phần thiết kế telemetry cần approval riêng cùng TTL, reader role và quy trình purge.
- Chỉ dùng bearer API được cấp cho app khi provider hỗ trợ. Scheme khác cần adapter được review. Key gọi API và principal provider đọc Usage tách nhiệm vụ. Cấp qua secret store theo convention môi trường, không truyền trên HTTP công cộng, biến CLI, source, prompt, logs hoặc review ZIP. Credential từng lộ phải được thay trước test.

### Kiểm từng lượt đã duyệt

1. Ghi session approval ID, provider scope alias, model/version, workload ID, budget còn lại và mốc UTC. Tắt retry của client/SDK/adapter, tắt fallback adapter, dừng nếu xác định có hop tự replay.
2. Gửi workload đúng manifest và ghi trạng thái, thứ tự events, kết quả chức năng kỳ vọng, model được trả, normalized Usage cùng correlation. Cặp direct/Gateway dùng cùng input/config/model theo semantics, khác ID mỗi execution, cùng provider scope đã xác minh khi có thể. Ghi rõ khác biệt mode, reasoning, caching, retention và timestamp. So schema/call relationships, không yêu cầu output sinh ngẫu nhiên hay token bằng nhau giữa hai execution.
3. Xác nhận 401/403/429/500, network failure, timeout, SSE interruption, cancellation và metadata failure bằng mock đã chuẩn bị. Với provider thực, ghi các lỗi gặp tự nhiên trong workload duyệt. Khi không chắc POST đã xảy ra, dừng, đối chiếu evidence và không gửi lại. Source Health và replacement thuộc Task 1.5.6.
4. Hoàn tất bằng chứng, khóa listener/egress, revocation credential còn dư và dọn DB/workspace. Xóa state upstream chỉ khi API, credential và phạm vi cleanup đã được phê duyệt, ghi audit hoặc thời hạn retention thay thế.

## Phiếu duyệt trước Task B

Mỗi mục ghi Owner, người review, approval/evidence alias, giới hạn được duyệt, ngày hết hiệu lực và điều kiện dừng. Task A chưa có phê duyệt cho các mục dưới đây.

- [ ] Provider/operator/adapter/version, authorized application API access, integration method và account/project/deployment có quyền.
- [ ] Secure HTTPS endpoint + ingress/egress allowlist + secret provisioning. Xác nhận test Source, ACL, revocation, và ordinary Gateway maintenance.
- [ ] Model/version, mapping và workload cố định. Chọn từng request dự kiến, bao gồm tool follow-up và probes có thể phát sinh từ client.
- [ ] Trần tổng số request, input/output budget theo contract, concurrency, duration, reporting poll limit và chi phí tối đa theo đơn vị tiền đã duyệt. Tính chi phí tool/storage nếu áp dụng. Kiểm trước lượt gửi xem ngân sách đủ, đo thực tế và dừng trước lượt mới nếu sắp vượt. Nếu không thiết lập được trần theo contract, giữ pending.
- [ ] Provider Usage có thể đọc, quyền đọc tối thiểu, correlation, quota dimension/window, độ trễ, TTL, policy dữ liệu và nơi giữ evidence.
- [ ] Cleanup và dừng khi mất auth, phát hiện retry hoặc route sai, gặp bất thường về retention/chi phí, lỗi attribution hoặc chạm bất kỳ trần nào. Chọn người sở hữu kill switch.
- [ ] Ghi chấp thuận riêng của Owner và kết quả review kỹ thuật. Commercial use, resale/allowance, thanh toán và stock giữ gate riêng.

## Roadmap 1.5.5

| Mốc | Phạm vi | Tiền đề và kết quả cần có |
| --- | --- | --- |
| A — Upstream Capability Audit & Test Preparation | Audit, W01–W08, kỹ thuật đo, ZIP độc lập. | Baseline Task G và bằng chứng loopback. |
| B — Authorized Real Responses API Compatibility | Stage 1 và route Stage 2 theo approval. | Chốt provider, quyền test, budget, isolate graph/ACL. Kiểm JSON/SSE, endpoint, model và correlator. |
| C — Transparent Gateway & Native AI Agent Compatibility | Stage 3, tools/continuity/cancel. | Phụ thuộc B và lựa chọn state scope, Agent/version, quyền tool và retention. |
| D — Independent Usage and Quota Attribution | Đối chiếu provider evidence với execution trên các route đã duyệt. | Cần quyền đọc và mô tả canonical scope/window. Không diễn giải phần trăm thành token. |
| E — Compatibility Acceptance & Release Gap Analysis | Đóng ma trận và ghi chênh lệch với release. | Tổng hợp B/C/D, review độc lập, Q01–Q08, vận hành, commercial approval riêng. |

[Kế hoạch attribution](task-1.5.5-quota-attribution-plan.md) · [Ma trận capability](task-1.5.5-agent-compatibility-matrix.md)
