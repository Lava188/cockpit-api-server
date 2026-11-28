# Task 1.5.5 — Kế hoạch quy thuộc Usage và allowance

## Câu hỏi và đơn vị đo

Xác định provider có ghi Usage tương ứng với request qua Shop TNS trên scope ứng dụng đã được cấp quyền hay không. Đo tách ba lớp gồm Usage trả cùng response/event, Usage được Shop TNS chuẩn hóa theo execution và bằng chứng Usage/quota độc lập do provider công bố. Ghi riêng token input/output/total, request count, rate allowance và chi phí. Local Usage là dữ liệu phi tài chính. Mỗi meter cần tên, đơn vị, phạm vi, interval, chính sách cache/rounding/reset và khả năng liên kết request.

## Quy trình so sánh

| Bước | Direct control | Qua Gateway cô lập |
| --- | --- | --- |
| 1 · Khóa kế hoạch | Provider và API version, scope canonical đã duyệt, vị trí evidence và reader, model snapshot, workload, max count/tokens/time/cost. | Cùng model/config/workload và scope nếu được phép. Ghi thêm Customer/Key/Subscription/Source alias, mapping, assignment và credential revision nếu phù hợp. Xác nhận endpoint và ACL riêng. |
| 2 · Snapshot trước | Ghi giờ UTC, window hiệu lực, giá trị ban đầu, kiểu dữ liệu, timezone/precision, filters và các tác vụ đồng thời. Đọc bucket sạch trước khi gửi. | Đo một window mới với filters tương đương và mốc reset rõ. Nếu provider gom buckets, chọn hai bucket riêng hoặc chứng minh tách bằng request-level evidence. |
| 3 · Gửi | Client độc lập gửi lượt duy nhất, ghi workload ID, request/response alias và provider request ID nếu có. Ghi terminal, thời điểm bắt đầu/kết thúc và Usage từ response. | Gửi lượt duy nhất, ghi run ID, Gateway `X-Request-Id`, execution ID, upstream correlation nếu được duyệt, Source/quyền lịch sử, outcome và normalized token counts hoặc NULL. |
| 4 · Snapshot sau | Đọc cùng scope/filter/meter, đủ thời gian reporting lag theo giới hạn test. Ghi từng lần đọc, window thực tế, initial/final, đơn vị và dấu hiệu ổn định. | Thực hiện tương tự, lưu evidence alias có thể kiểm độc lập. Không đợi vô hạn. Đánh dấu missing hoặc inconclusive sau giới hạn. |
| 5 · Đối chiếu | Kiểm request event với provider meter hoặc kiểm delta bucket dưới điều kiện kiểm soát. Báo counts, model và giới hạn nếu provider chỉ có aggregate. | Nối run → Customer/key/Subscription → Source → Gateway request → execution → provider request → provider scope. So từng execution với evidence tương ứng và so semantics với direct baseline. |

Dùng workload hư cấu giống nhau nhưng không yêu cầu hai lượt sinh cùng số token. Nếu provider tính cache, reasoning hoặc tool khác schema, ghi định nghĩa và tách fields, chỉ so đại lượng cùng đơn vị. Phần trăm quota/rounding không dùng để suy ra số token chính xác. Delta trong cùng bucket chỉ hợp lệ khi điều kiện filter/window có thể kiểm chứng. Request ID dùng đối chiếu có kiểm soát. Hiện transport chỉ giữ content-type và sinh ID cục bộ, nên thu thập association upstream phải có thiết kế riêng được phê duyệt hoặc dùng dữ liệu đối chiếu từ provider theo scope.

## Kiểm soát nhiễu và báo cáo

Development Agent có thể tiêu thụ cùng provider quota pool. Hoạt động đó làm delta bucket lẫn request ngoài test. Ưu tiên project test được cấp quyền riêng và kiểm account/provider policy xác định meter thật. Hai key có thể chia cùng pool. Project đo riêng vẫn có thể thuộc chung tổ chức hoặc quota của model. Khi chỉ được phép dùng window tĩnh, ghi lịch hoạt động ngoài test, truy vấn đúng phạm vi, tránh sát reset, xác minh audit log nếu được phép và ghi rõ sai số. Nếu có reset, activity ngoài test, scope mơ hồ, cache/meter khác hoặc reporting delay chưa ổn định, đánh dấu confidence phù hợp. Không cố tình cạn quota. Không tìm đường vòng provider restriction.

OpenAI mô tả organization Usage theo bucket và filters project/model/key, không dùng bucket như record request-level. Azure Monitor có các dimensions deployment/version/region và metric token, cần xác nhận cả granularity lẫn scope quota thật của deployment. Khi có adapter, lưu association từng hop trong hồ sơ hạn chế. Adapter spend và local counters không thay thế export của provider. [OpenAI Usage](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions) · [Azure Monitor](https://learn.microsoft.com/azure/foundry/openai/monitor-openai-reference)

| Confidence | Ngưỡng phân loại |
| --- | --- |
| `VERIFIED_BY_PROVIDER_EVIDENCE` | Evidence độc lập từ provider xác nhận request/correlation và scope/meter cụ thể, cùng record Usage tương ứng. Nếu chỉ chứng minh Usage, việc allowance độc lập vẫn có kết luận riêng. |
| `SUPPORTED_BY_CORRELATED_OBSERVATION` | Provider bucket/export đã lọc thay đổi tương thích trong window có kiểm soát, nhưng thiếu record/mối nối request-level trực tiếp. Ghi bằng chứng còn thiếu. |
| `INCONCLUSIVE` | Đã thử đo nhưng evidence thiếu, mâu thuẫn, scope hoặc delay/rounding không giải được hay có activity/reset chồng lấn. |
| `NOT_VERIFIED` | Chưa thực hiện phép đo được duyệt hoặc chỉ có local/synthetic evidence. |

## Mẫu báo cáo đã sanitize

| Trường | Giá trị điền |
| --- | --- |
| Run, approval, reviewer, ngày UTC, route Stage 1/2 | `<alias>` |
| Provider, adapter/deployment/version, API realm và scope canonical alias | `<alias + loại scope>` |
| Model public/upstream, workload/version, số lượt duyệt/thực tế, ngân sách | `<model/workload/budget>` |
| Customer, TNS Key, Subscription/allocation, Source, revision | `<alias theo execution, N/A cho direct>` |
| Gateway request ID, execution ID, provider request/response correlation | `<alias, phương thức nối và quyền kiểm>` |
| Start/end UTC, UTC window/reset, meter, unit, filters, granularity | `<timestamp và schema>` |
| TNS outcome/persistence, response Usage, TNS input/output/total | `<status; ba counts hoặc NULL>` |
| Provider record/export alias, snapshot trước/sau và chênh lệch | `<nguồn, thời điểm đọc, đơn vị và counts>` |
| Unrelated activity, reset, delay, rounding, cache, phạm vi không chắc, retention | `<quan sát và giới hạn>` |
| Confidence về request Usage và về allowance, lý do và bước xác nhận | `<hai kết luận riêng>` |

Không ghi raw credential, private prompt, URL có secret/query, org/customer thật hoặc tệp provider gốc trong báo cáo chia sẻ. Cookie, administrative key và credential đọc telemetry ở secret store riêng. Alias phải nhất quán giữa các trang và bảng. Bản đối chiếu ID gốc ở hồ sơ có quyền truy cập và retention đã duyệt.

## Ví dụ minh họa tổng hợp

| Trường | Direct | Gateway |
| --- | --- | --- |
| Run/scope/model | `demo-direct / scope-demo / model-demo` | `demo-gw / scope-demo / model-demo` |
| Alias ứng dụng | N/A | `cust-demo / key-demo / sub-demo / source-demo` |
| Correlation | `provider-demo-a` | `gw-demo-b → exec-demo-b → provider-demo-b` |
| UTC window mô phỏng | 09:00–09:01Z | 09:04–09:05Z |
| Local outcome và số liệu mô phỏng | Completed, response 12/3/15 | Completed, finalized, 12/3/15 |
| Bucket provider minh họa | 0/0 trước, 12/3 sau | 0/0 trước, 12/3 sau |
| Hạn chế minh họa | Kết quả gom bucket, độ trễ một phút | Không có record từng request, quota pool chưa xác minh |
| Kết luận thực tại A | `NOT_VERIFIED` | `NOT_VERIFIED` |

Mọi số, ID và bucket ở đây do ví dụ tự đặt. Trong một phép đo thật, nếu chỉ có export gom bucket và kiểm soát nhiễu, mức tối đa theo tình huống minh họa là `SUPPORTED_BY_CORRELATED_OBSERVATION` cho Usage. Độc lập allowance cần chứng cứ riêng về ownership và quota scope.
