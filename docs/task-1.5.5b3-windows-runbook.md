# Task 1.5.5B.3 — Runbook Windows

B.3 dùng NestJS, Embedded PostgreSQL 18.6 và upstream mock qua HTTP trên `127.0.0.1`. Cần Node 24, npm và dependencies từ lockfile. Khi cần cài dependencies, chạy `npm.cmd ci` trước phép thử. Trên Windows, danh tính chạy cần có quyền khởi động `pg_ctl.exe` và bind port loopback. Mỗi run dùng cluster tạm, port do OS cấp và khóa ngẫu nhiên. Launcher dùng cấu hình riêng, bỏ qua `.env` và `.env.admin`.

```powershell
npm.cmd run build
node --test --test-concurrency=1 test/upstream-gateway.test.cjs
node test/upstream-gateway/runner.cjs mock
```

Lệnh `mock` in report JSON và tạo một tệp dưới `.test-data/upstream-gateway/reports` khi PASS. Kiểm `observedPosts=2`, `readbackAfterRestart=true`, `providerUsage=NOT_VERIFIED`, và hai attempt JSON/SSE có `usage_state=valid`. SSE chỉ nhận terminal khi client đã đọc delta. Token mock được ghi dưới dạng chuỗi thập phân. Nếu thiếu xác nhận Usage, launcher thoát mã khác 0 và không ghi report PASS. Giữ log lỗi đã lọc khi điều tra.

```powershell
$SmokeRun = '<UUID từ report>'
node test/upstream-gateway/runner.cjs evidence $SmokeRun
node test/upstream-gateway/runner.cjs cleanup $SmokeRun
```

Launcher đóng listener, pools, mock và cluster tạm trong cleanup. Trong ca lỗi COMMIT được kiểm thử, operator đóng quyền gửi và chốt hàng quá deadline bằng SQL metadata-only. `cleanup` xóa đúng report được chỉ định. Nếu tiến trình bị kill trước cleanup, chỉ dọn thư mục cluster local của đúng lượt sau khi xác minh đường dẫn và quá trình PostgreSQL tương ứng đã dừng. [Thiết kế và role matrix](task-1.5.5b3-gateway-smoke-test-design.md)

Chạy hai suite tuần tự trong bản sao có source và dependencies, bỏ qua tệp cấu hình credential local.

```powershell
npm.cmd test
npm.cmd run test:integration
npm.cmd run check:secrets
git diff --check
```

External B.3 vẫn bị khóa. B.2 do Owner chuẩn bị riêng. Mock PASS xác nhận đường đi Gateway localhost và Usage trong PostgreSQL.
