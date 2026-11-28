# Task 1.5.4F — Usage Persistence & Gateway Integration

## Checkpoint và phạm vi

Task F bắt đầu từ commit `3c06f4bcbb3c1f57f2582d1a2819e4b07ad13f84` (Execution Admission and Dispatch Authority), cha `9078aad49007d9a5ea3c6358b833ee29b4756934`. ZIP Task E đã duyệt có 209 tệp, 208 mục manifest và SHA-256 `201256d0c0e7be7e9af14f2ce669af63a494ba4e846c8cc4c0483d637b2c8e74`. Cả 169 tệp mã nguồn khớp byte với commit. Baseline độc lập trên Node 24.22.0, npm 11.19.1 và PostgreSQL 18.6 cục bộ có 230/230 mục đạt (218 leaf, 12 parent).

Migration 023 bổ sung giám sát cho Subscription tổng hợp dùng mock loopback. R01–R13 và migrations 001–022 giữ nguyên. Các endpoint Gateway thông thường duy trì 503 sau khi xác thực. Task G giữ quyết định phát hành, kiểm thử môi trường phát hành và kế hoạch vận hành Gateway.

## Thành phần và schema

- `FixtureExecution` tiếp tục dùng admission 022 và dispatch một lần. `ProviderService` chỉ nhận envelope sau khi COMMIT dispatch được xác nhận.
- `GatewayTransport` tiếp tục chuẩn hóa JSON/SSE, theo dõi hủy, deadline và backpressure. Transport chuyển kết quả tổng hợp cuối cùng và HTTP status upstream nếu đã quan sát được cho `SubscriptionMonitoring`.
- `SubscriptionMonitoring` ghi bằng chứng, rồi chốt request trong giao dịch riêng. `SubscriptionRecovery` xử lý metadata còn dang dở qua SQL chỉ dành cho fixture.
- NestJS fixture dùng lại ApiKeyGuard, ClientRateGuard, parser có giới hạn và bộ lọc lỗi, ProviderModule, UsageModule và AdminModule. Factory nhận pool có quyền fixture được cấp rõ ràng. GatewayModule thông thường không nạp factory.

```mermaid
erDiagram
    API_REQUESTS ||--o| SUBSCRIPTION_EXECUTIONS : "request_id"
    COMMERCE_FULFILLMENTS ||--o{ SUBSCRIPTION_EXECUTIONS : "allocation_id"
    SUBSCRIPTION_EXECUTIONS ||--o| SUBSCRIPTION_EXECUTION_OUTCOMES : "request_id, execution_id, process_id"
    SUBSCRIPTION_EXECUTIONS ||--o| SUBSCRIPTION_EXECUTION_FINALIZATIONS : "request_id"
    SUBSCRIPTION_EXECUTIONS ||--o| SUBSCRIPTION_EXECUTION_RETRIES : "request_id"
    SUBSCRIPTION_EXECUTION_OUTCOMES o|--o| SUBSCRIPTION_EXECUTION_FINALIZATIONS : "outcome_request_id"
```

Khóa ngoại giữ liên kết với khách hàng, API key, cấp phát riêng, sự kiện fulfillment, quyền model đã mua, Source và Assignment đã chọn. Bằng chứng dùng một bản ghi có phiên bản cho mỗi execution, kèm định danh process và dispatch tương ứng. Trigger giữ bất biến bằng chứng và bản ghi chốt. PostgreSQL ghi thời điểm quan sát được lưu và thời điểm chốt. Bảng retry chỉ giữ số lần lỗi và thời điểm xử lý tiếp theo. Các bảng này không giữ prompt, output, API key thô, credential upstream hoặc nội dung provider.

## Giao dịch và vòng đời

```mermaid
flowchart TD
    A["Admission đã commit: started"] --> D["Dispatch intent đã commit"]
    D --> T["Quan sát tổng hợp sau JSON hoặc SSE"]
    T --> O["Bằng chứng đã commit"]
    A --> P["Hủy trước dispatch hoặc dispatch bị từ chối"]
    P --> O
    O --> F["Chốt từ bằng chứng"]
    A -->|"Hết hạn, chưa có dispatch"| N["timeout: DEADLINE_EXCEEDED_BEFORE_DISPATCH"]
    D -->|"Hết hạn, chưa có bằng chứng"| U["incomplete: EXECUTION_OUTCOME_UNKNOWN"]
    U --> L["Có thể lưu quan sát đến muộn"]
    N --> L
```

Dispatch intent biểu thị quyền gọi đã cấp cho execution. Hoạt động upstream có thể chưa bắt đầu, đang chạy hoặc đã kết thúc. Chỉ quan sát protocol hoàn chỉnh mới cho phép chốt `completed`. Sau vòng lặp SSE và kiểm tra phần cuối, transport xác định trạng thái terminal và tổng hợp Usage. Các terminal tương đương ghi một bộ đếm. Các terminal có trạng thái mâu thuẫn làm stream không đủ bằng chứng hoàn chỉnh.

Admission giữ thứ tự khóa của 022. Dispatch giữ khóa commerce, khóa hàng execution rồi request và các khóa eligibility hiện hữu. Ghi bằng chứng, finalize và recovery phối hợp trên khóa hàng execution. Finalize khóa tiếp request và kiểm tra `started` trước cập nhật. Dispatch kiểm tra request còn `started` và chưa có outcome trước khi cấp envelope. Các giao dịch metadata không lấy khóa commerce.

Ghi bằng chứng và cập nhật request dùng hai giao dịch. Finalize cập nhật status, HTTP status upstream khi có, Usage, thời lượng, timestamp và bản ghi chốt trong một giao dịch. Thời lượng transport được đo từ xử lý live. Hồi phục khi thiếu quan sát giữ thời lượng NULL. Trạng thái hiện tại của Source, key hoặc Subscription không tham gia quyết định chốt một execution đã được cấp quyền hợp lệ.

Khi PostgreSQL phản hồi lỗi hoặc xác nhận COMMIT bị mất, monitoring thử lại mỗi bước một lần với đúng định danh. Replay bằng chứng so sánh các trường đã chuẩn hóa. Replay finalize trả kết quả đã lưu và giữ nguyên timestamp. Một quan sát khác nội dung bị từ chối. Nếu recovery chốt trước khi bằng chứng đến, bản ghi đến muộn được lưu với `late=true` để Admin phân biệt, và request giữ kết quả đã chốt.

HTTP gửi phản hồi provider theo vòng đời JSON/SSE hiện hữu và dùng `X-Request-Id` để đối chiếu. HTTP status phía khách và status upstream lưu trong metadata có thể khác nhau. Sau khi phản hồi được gửi, client có thể dùng Usage API để kiểm tra kết quả chốt. Lỗi lưu metadata được xử lý qua replay hoặc recovery. Mỗi execution được phép thực hiện một POST.

| Trạng thái | Mã | Dữ liệu quan sát |
| --- | --- | --- |
| completed | TERMINAL_COMPLETED | Protocol hoàn chỉnh |
| failed | UPSTREAM_FAILED | Phản hồi thất bại của upstream |
| incomplete | UPSTREAM_INCOMPLETE, STREAM_INCOMPLETE | Terminal incomplete hoặc vòng đời SSE thiếu bằng chứng |
| failed, incomplete | TRANSPORT_FAILED | Lỗi transport, có thể có status upstream |
| cancelled, timeout | CLIENT_CANCELLED, DEADLINE_EXCEEDED | Hủy hoặc hết thời hạn trong transport |
| cancelled, failed | CANCELLED_BEFORE_DISPATCH, DISPATCH_DENIED | PostgreSQL xác nhận execution chưa có intent |
| timeout | DEADLINE_EXCEEDED_BEFORE_DISPATCH | Hết hạn và chưa từng cấp intent |
| incomplete | EXECUTION_OUTCOME_UNKNOWN | Đã cấp intent và hết hạn khi thiếu bằng chứng |

Khi COMMIT dispatch chưa được xác nhận, luồng live không chuyển envelope đến provider. Worker dùng trạng thái PostgreSQL để phân loại sau deadline.

## Usage và API

Usage `valid` lưu các số nguyên chính xác. Mỗi bộ đếm đầu vào/đầu ra trong miền số nguyên an toàn của protocol hiện hành và PostgreSQL kiểm tra tổng bằng phép cộng chính xác. API xuất bộ đếm dưới dạng chuỗi thập phân. Số 0 biểu thị giá trị thực đo. Các chất lượng `missing`, `invalid`, `conflicting`, `incomplete` có bộ đếm NULL.

- `/api/usage` lấy theo Customer từ API key đã xác thực và áp dụng phân trang hiện hữu. Dữ liệu gồm `subscription_id`, `outcome_reason`, `usage_state` và `persistence_state`. Các trạng thái lưu là `awaiting_outcome`, `recorded` và `finalized`. Trong lúc chờ chốt, cột Usage đã chốt còn NULL.
- `/admin/usage`, `/admin/customers/:customerId/usage` và `/admin/executions` cho phép kiểm tra định danh execution, allocation và Plan Version, Source, Assignment, thời điểm và trạng thái retry. Các quyền đọc đi qua view cột an toàn hoặc hàm phân trang có kiểm tra giới hạn.
- Request legacy tiếp tục có các trường Usage và số tiền lịch sử. Các trường của giám sát Subscription trả NULL cho request legacy. Request Subscription có `SUBSCRIPTION_NOT_APPLICABLE`, `charged_units=null` và `billing_pending=false`.

`GET /v1/models` trong fixture lấy cùng chính sách định danh và phạm vi key với admission. SQL lấy shortlist theo snapshot sau khi giữ khóa commerce và khóa danh tính, sau đó dùng evaluator hiện hữu với PostgreSQL clock sau các lần đợi khóa. Kết quả được loại theo hạn sớm nhất của từng giấy phép/cấu hình hợp lệ tại mốc PostgreSQL sau khi quét xong và trả union phân biệt theo model public. Restricted và Universal khóa giữ phạm vi Subscription ưu tiên. Universal auto-switch có thể thấy model từ nhiều gói đang đủ điều kiện. Endpoint chỉ đọc và không gọi upstream.

## Recovery và quyền

Worker chạy khi khởi động NestJS fixture, mỗi 5 giây và tối đa 25 execution theo mặc định. Cấu hình thử nghiệm giới hạn 100–60.000 ms và batch 1–100. Mỗi execution có một giao dịch ngắn. `SKIP LOCKED` tránh chờ hàng đang được xử lý. Các giao dịch dùng trạng thái hiện tại và nhường cho kết quả đã chốt. Một execution lỗi được dời 30, 60, 120, 240 giây và tối đa 300 giây ở lần tiếp theo. Nếu PostgreSQL không ghi được retry, lần quét kế tiếp có thể thử lại. Số mục xử lý phản ánh các lần SQL trả thành công sau COMMIT. Khi shutdown, worker ngừng lịch mới và đợi vòng đang chạy.

Migration 023 áp dụng trên schema 022 với outcome, finalization và retry rỗng. Các request `started` lịch sử vẫn giữ attribution và deadline cũ. Startup kiểm tra checksum migration, quyền bảng và cột, hàm hạn chế trả kết quả, guard và phân quyền. Hai script cấp quyền có thể chạy lại. Vai trò Gateway và Source Admin không có quyền ghi bằng chứng hoặc chạy recovery fixture.

Giới hạn hiện hành gồm khả năng ghi phụ thuộc PostgreSQL và một quan sát đến muộn tối đa mỗi execution. Kết quả còn trong bộ nhớ mất khi tiến trình dừng trước COMMIT. Worker phân loại việc thiếu bằng chứng sau deadline mà không ước lượng Usage hoặc thực hiện lại giao dịch upstream.

## Đối chiếu kịch bản

| Nhóm | Mã kiểm thử và phạm vi |
| --- | --- |
| A, B | `commerce.test.cjs` chạy HTTP JSON/SSE và truy vấn metadata đã commit. Các mẫu gồm valid 1200/350/1550, zero, missing, invalid, conflict, terminal lặp, failed và incomplete. Bộ parser/transport riêng kiểm tra kết thúc stream thiếu, sai envelope, abort và backpressure. |
| C | Trigger PostgreSQL cố ý làm lỗi bước chốt. Kiểm tra bằng chứng còn tồn tại, rollback metadata, chốt lại bằng recovery, replay tương đương, từ chối replay mâu thuẫn và replay xác nhận bị mất. |
| D | Hai worker dùng chung PostgreSQL. Batch một xử lý bốn bản ghi khi bản ghi đầu nằm trong backoff. Thay instance worker vẫn đọc được lịch đã lưu. Giao dịch giữ dispatch lock cạnh tranh với recovery. Bằng chứng đến muộn được ghi riêng. |
| E | HTTP qua app NestJS cô lập, mock loopback, ba Restricted Keys và ba dedicated Sources. Transport tests đo backpressure, hủy và deadline. Commerce tests kiểm chứng claim chỉ một lần và không POST lại khi lỗi giám sát. |
| F | HTTP model discovery cho Restricted, Universal khóa, Universal auto-switch, hai khách hàng với quyền khác nhau và trường hợp Source bị disable. Admission regressions vẫn kiểm tra PostgreSQL clock sau đợi khóa và gói đã hết hạn. |
| G | Customer Usage đọc nhiều key của cùng Customer và cô lập Customer khác. Admin đọc Source, allocation và bộ đếm ở biên số nguyên qua vai trò đọc hạn chế. Maintenance và các upgrade tests giữ dữ liệu Usage/billing cũ. |
| H | Startup thật kiểm tra checksum 023 và ACL; clean migration và lặp grants trong fixture. Upgrade có dữ liệu Source, lịch sử tài chính và reservation từ checkpoint cũ. Upgrade thêm hai execution thực tạo trên 022, gồm một execution đã có dispatch intent. |

## Ma trận nghiệm thu

| Tiêu chí | Bằng chứng |
| --- | --- |
| AC01 | Commit, commit cha, checksum ZIP và manifest Task E được kiểm tra trước khi sửa. |
| AC02 | Baseline độc lập chạy 230 mục. Inventory đối chiếu tên đường dẫn từng test trước và sau. |
| AC03 | Các thao tác thực thi sử dụng nguồn đã cấp theo Subscription và quyền đã mua. So sánh snapshot bảng tiền, tồn kho và fulfillment trong test HTTP. |
| AC04 | Các ca Task B/C/D/E và Final Patch tiếp tục chạy trong suite chính. |
| AC05 | Dùng `api_requests.status` và execution đã tạo ở admission 022. |
| AC06 | Các khóa ngoại và trigger cũ giữ attribution. Test HTTP đối chiếu `allocation_id` và `source_id` với giao dịch mua. |
| AC07 | Chỉ `TERMINAL_COMPLETED` có dispatch và HTTP 2xx từ parser hoàn chỉnh cho phép chốt completed. |
| AC08 | Test HTTP authoritative failed/incomplete và lỗi transport. Test short deadline và hủy xác nhận trạng thái ghi trong PostgreSQL. |
| AC09 | Test hủy trước dispatch có intent=false và không có POST. Dispatch từ chối do eligibility trong các ca Task E tiếp tục chạy. |
| AC10 | Process test dừng sau commit intent và recovery trả `EXECUTION_OUTCOME_UNKNOWN`. |
| AC11 | PostgreSQL và response API kiểm tra tổng 1550 và tổng biên 18014398509481982. |
| AC12 | HTTP mẫu zero ghi ba số 0 và Usage valid. |
| AC13 | HTTP mẫu missing, conflicting, invalid và transport interrupted ghi bộ đếm NULL. |
| AC14 | Bộ `protocol-usage`, `gateway-transport` và `transport-security` giữ các trường hợp terminal F01/F02. |
| AC15 | JSON/SSE tương đương và replay chỉ có một bằng chứng cho mỗi request. |
| AC16 | Replay thay thời lượng phát sinh lỗi và lịch sử giữ nguyên. |
| AC17 | Bằng chứng ràng buộc `request_id,execution_id,process_id` và dispatch theo PostgreSQL FK. |
| AC18 | Trigger thử nghiệm làm lỗi finalize hai lần, để lại bằng chứng đã commit. |
| AC19 | Trigger lỗi giữ request ở started. Recovery chuyển đủ trạng thái, bộ đếm và timestamp. |
| AC20 | Finalize replay cùng định danh trả kết quả đã ghi. |
| AC21 | Adapter test bỏ kết quả SQL đã commit một lần, phép gọi lại đạt và timestamp giữ nguyên. |
| AC22 | Test so sánh view trước và sau replay. |
| AC23 | Mock giữ phản hồi đã gửi tới được provider, Source bị disable giữa chừng, completion vẫn chốt theo attribution cũ. |
| AC24 | Dispatch cùng execution terminal không trả envelope. |
| AC25 | Child process dừng sau admission. Sau deadline, PostgreSQL chốt timeout trước dispatch. |
| AC26 | Child process dừng sau dispatch. Sau deadline, PostgreSQL chốt incomplete với Usage NULL. |
| AC27 | Child process dừng sau ghi outcome và worker chốt từ bằng chứng gốc. |
| AC28 | Test so sánh mock POST trước/sau recovery, kể cả lúc lỗi chốt. |
| AC29 | Hai worker thật cùng xử lý và chỉ có một bản ghi chốt. |
| AC30 | Batch một có năm execution và lỗi riêng từng hàng. Bốn hàng còn lại được chốt. |
| AC31 | Instance worker thay thế thấy lịch retry cũ. |
| AC32 | Hai thứ tự PostgreSQL được kiểm tra trực tiếp. Live finalize giữ khóa thì worker bỏ qua. Recovery giữ khóa thì live finalize đợi transaction rồi replay kết quả. Cả hai giữ một bản chốt, Usage chính xác và timestamp. |
| AC33 | Dispatch giữ khóa qua deadline thì recovery bỏ qua và phân loại theo kết quả đã commit. Nếu recovery chốt trước hoặc đã có bằng chứng pre-dispatch, application boundary từ chối dispatch và không gửi POST. |
| AC34 | Child process dùng IPC báo mốc đã commit và bị SIGKILL, test restart worker xác định ba trạng thái. |
| AC35 | App fixture khởi động và dừng worker, giới hạn batch kiểm tra bằng test lỗi một hàng. |
| AC36 | `createFixtureGateway` chạy trên NestJS và nhận HTTP thật. |
| AC37 | Fixture dùng guard/rate guard/parser chung. HTTP kiểm tra key thiếu và model sai. Suite startup và maintenance kiểm tra giới hạn chung. |
| AC38 | Admission 022 và dispatch SQL đã duyệt vẫn cấp định danh và envelope. |
| AC39 | Ba mua riêng chạy HTTP qua ba Source tương ứng và mapping model upstream. |
| AC40 | HTTP JSON và SSE đều chạy và ghi Usage. |
| AC41 | HTTP đọc frame SSE đầu, lớp transport có test `drain` và disconnect khi backpressure. |
| AC42 | Transport regressions và test PostgreSQL kiểm tra deadline và hủy. |
| AC43 | Hai lượt tranh cùng execution tại PostgreSQL chạy qua GatewayTransport. Test xác nhận một quyền dispatch, một POST loopback, một outcome, một bản chốt và 0 POST từ recovery. |
| AC44 | Trigger lỗi metadata và replay không tăng mock POST. |
| AC45 | Restricted key thấy model của Subscription đã gán. |
| AC46 | Universal khóa thấy model của Subscription ưu tiên. |
| AC47 | Universal auto-switch thấy hai model public khác nhau và loại trùng. |
| AC48 | Test discovery trực tiếp đợi khóa commerce để thấy fulfillment mới, loại interval hết hạn và thấy Source bị disable. Ca đợi khóa hàng Source kiểm tra loại model hết hạn và giữ model dự phòng. |
| AC49 | Test xác nhận discovery không tăng mock POST. SQL chỉ khóa và đọc evaluator. |
| AC50 | Test xác nhận dữ liệu nhiều key trong Customer, chặn Customer khác và dùng giới hạn phân trang hiện hữu. |
| AC51 | Ba API Admin nhận `observed_outcome` từ cùng projection. Test HTTP đối chiếu applied, pending, late, legacy và số token chính xác. Startup từ chối Customer role được cấp cột mới. |
| AC52 | Legacy billing vẫn đọc được qua endpoint cũ. Test HTTP nhận trạng thái Subscription và số tiền NULL. |
| AC53 | Snapshot bảng inventory/fulfillment và stock trước/sau HTTP không đổi. |
| AC54 | Monitoring chỉ cập nhật execution, request và retry. Không thêm bản ghi tài chính hoặc quota. |
| AC55 | Upgrade snapshot kiểm tra lịch sử từ 022, gồm request, dispatch và timestamp giữ nguyên. |
| AC56 | Manifest kiểm tra SHA-256 và byte của 001–022. |
| AC57 | Clean migration, upgrade 022 có dữ liệu rồi migrate lại và cấp grants hai lần. |
| AC58 | Startup thật từ chối checksum sai, fixture mutation bị cấp nhầm và cột execution_id bị lộ cho runtime. |
| AC59 | Regression HTTP của app thường vẫn xác thực và trả 503 cho responses và models. |
| AC60 | Kết quả kiểm thử và số lượng test theo từng lệnh nằm trong IMPLEMENTATION.md và review logs. |
| AC61 | Tài liệu tiếng Việt kèm ZIP kiểm tra manifest, CRC và complete.diff hai chiều. |
| AC62 | Phạm vi phát hành, hỗ trợ phục hồi khi PostgreSQL lỗi và giới hạn quan sát đến muộn được ghi trong tài liệu này. |

## Final Patch F01/F02

Bản gốc Task F khớp 175 tệp nguồn trong ZIP `Shop_TNS_Task_1.5.4F_Usage_Persistence_Gateway_Integration_Review.zip`. Snapshot độc lập đạt 233/233 test. PostgreSQL 023 lưu được outcome hoàn thành đến muộn với Usage 1200/350/1550. Ba API Admin khi đó chỉ cho thấy request đã chốt `incomplete`, lý do `EXECUTION_OUTCOME_UNKNOWN` và cờ `late_evidence=true`.

Migration 024 bổ sung cột `observed_outcome` vào view hiện hữu. Hàm phân trang `GET /admin/executions` dùng view này. Hai endpoint `/admin/usage` và `/admin/customers/:customerId/usage` chọn cùng cột qua truy vấn Admin. Thuộc tính bên trong gồm status, reason, usage_state, bộ đếm, HTTP status, duration_ms, recorded_at, evidence_version, late và applied_to_request. Bộ đếm BIGINT được chuyển thành chuỗi thập phân trong PostgreSQL trước khi tạo JSON. Điều này giữ đúng tổng `18014398509481982` và phân biệt `"0"` với NULL.

| Trạng thái lưu | observed_outcome | applied_to_request |
| --- | --- | --- |
| Chưa có bằng chứng, closure thiếu bằng chứng hoặc request legacy | NULL | Không áp dụng |
| Có bằng chứng, chờ chốt | Có | false |
| Chốt từ bằng chứng | Có | true |
| Bằng chứng đến muộn sau closure | Có | false |

`applied_to_request` kiểm tra khóa ngoại từ bản chốt sang outcome. Outcome đến muộn hiển thị riêng và request giữ nguyên status, Usage và completed_at. Gateway runtime dùng grant theo cột. Customer Usage tiếp tục theo dõi metadata đã chốt. Admin có quyền đọc view an toàn. Bảng outcome gốc vẫn giới hạn quyền.

| Kịch bản | Bằng chứng thực thi |
| --- | --- |
| F01 | Trước patch tái hiện bằng fixture chuyển trạng thái PostgreSQL và HTTP Admin thật. Sau patch kiểm tra cả ba endpoint, số nguyên biên, zero, NULL, replay, legacy, phân trang và ACL. |
| F02-A | Hai invocation trên cùng identity đợi khóa commerce. Hai quyền claim dùng giao dịch PostgreSQL và một lượt gọi GatewayTransport qua ProviderService đến mock loopback. Metadata và timestamp được đọc từ các hàng đã commit. |
| F02-B | Live finalize giữ hàng trong giao dịch, worker SKIP LOCKED. Chiều ngược lại recovery giữ hàng, live đợi transactionid rồi replay. |
| F02-C | Ca gốc kiểm tra dispatch giữ khóa trước. Ca mới gọi application fixture sau deadline closure và khi bằng chứng pre-dispatch đang chờ chốt. Cả hai nhánh từ chối dispatch. |
| F02-D | Protected discovery thật đợi khóa commerce ở các ca activation, expiry, disable và đợi khóa hàng Source ở ca bổ sung. Đồng thời kiểm tra hợp nhất hai public models, dedup, Restricted và Locked Universal. HTTP discovery trong test tích hợp Task F vẫn chạy. |
| Upgrade | Ca 023 có sáu execution bao gồm chưa dispatch, đã phát intent, pending evidence, finalized, unknown và late cùng retry metadata. Fixture lịch sử tài chính riêng kiểm tra 023 → 024. Clean startup và lặp grants giữ ranh giới quyền. |

Các mock và transaction fixture dùng database local. Ca gián đoạn tiến trình, JSON/SSE và ba dedicated Sources tiếp tục chạy trong suite active. Ca discovery đợi hàng Source kiểm tra cutoff sau khi ứng viên đánh giá xong. Test giữ nguyên thứ tự quét tự nhiên của PostgreSQL. Nếu PostgreSQL không ghi được retry, lần quét sau có thể thử lại theo cơ chế hiện hành. Quyết định phát hành và xác nhận review độc lập thuộc bước tiếp theo.
