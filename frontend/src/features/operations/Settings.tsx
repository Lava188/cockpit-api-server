import { PageTitle } from "../../components/shared";
import { operatorTimeZone } from "../../time";
import { type Runtime, useOperationsRead } from "./data";
import { DataPanel, DetailSection, formatNumber, RuntimeSummary } from "./shared";
import { ConnectionSettings } from "../../platform/ConnectionSettings";
import { desktop } from "../../platform/desktop";

interface SettingsData extends Runtime {
  environment: string | null;
  version: string | null;
  requestBytes: number;
  responseBytes: number;
  concurrentExecutions: number;
  connectTimeoutMs: number;
  requestTimeoutMs: number;
  sseIdleTimeoutMs: number;
  customerRequestsPerMinute: number;
  adminLoginLimit: number;
  adminIpLoginLimit: number;
  modelDiscoveryFreshnessHours: number;
  httpLimits?: { adminBodyBytes: number; requestMs: number; headersMs: number; keepAliveMs: number };
  httpGatewayLimits?: { pendingResponses: number; connections: number };
  discoveryLimits?: { maxBytes: number; maxModels: number; timeoutMs: number };
  validationProbeLimits?: { maxBytes: number; maxOutputTokens: number; timeoutMs: number };
}
const item = (label: string, children: string | null) => ({ key: label, label, children: children ?? "Không khả dụng" });
const quantity = (value: number | null | undefined, unit: string) => value == null ? null : `${formatNumber(value)} ${unit}`;

export function OperationalSettings() {
  const query = useOperationsRead<SettingsData>("/admin/operations/settings");
  return <>
    <PageTitle title="Cài đặt" description="Xem cấu hình hiện tại từ máy chủ đang chạy." />
    {desktop && <DetailSection title="Ứng dụng quản trị Shop TNS" items={[
      { key: "connection", label: "Kết nối máy chủ", children: <ConnectionSettings /> },
    ]} />}
    <DataPanel title="Trạng thái vận hành" query={query}>{runtime => <>
      <RuntimeSummary runtime={runtime} />
      <div className="operations-columns settings-details">
        <DetailSection title="Ứng dụng" items={[
          item("Môi trường", runtime.environment), item("Phiên bản ứng dụng", runtime.version),
          item("Múi giờ quản trị", operatorTimeZone),
          item("Giới hạn tần suất của khách hàng", quantity(runtime.customerRequestsPerMinute, "yêu cầu/phút cho mỗi tiến trình, tính chung các khóa và điểm cuối Gateway của khách hàng")),
          item("Giới hạn đăng nhập quản trị theo tên đăng nhập", quantity(runtime.adminLoginLimit, "lần thử mỗi 15 phút")),
          item("Giới hạn đăng nhập quản trị theo IP", quantity(runtime.adminIpLoginLimit, "lần thử mỗi 15 phút")),
        ]} />
        <DetailSection title="Giới hạn Gateway" items={[
          item("JSON yêu cầu", quantity(runtime.requestBytes, "byte mỗi yêu cầu")),
          item("Phản hồi JSON hoặc SSE từ nhà cung cấp", quantity(runtime.responseBytes, "byte mỗi lượt thực thi")),
          item("Lượt thực thi đồng thời", quantity(runtime.concurrentExecutions, "yêu cầu đang chạy mỗi tiến trình")),
          item("Hạn kết nối và gửi yêu cầu", quantity(runtime.connectTimeoutMs, "ms")),
          item("Hạn thực thi toàn trình", quantity(runtime.requestTimeoutMs, "ms từ khi tiếp nhận")),
          item("Thời gian chờ SSE khi rảnh", quantity(runtime.sseIdleTimeoutMs, "ms không nhận dữ liệu từ nhà cung cấp")),
        ]} />
        <DetailSection title="Bảo vệ HTTP" items={[
          item("Nội dung JSON quản trị", quantity(runtime.httpLimits?.adminBodyBytes, "byte mỗi yêu cầu")),
          item("Thời gian chờ nhận yêu cầu", quantity(runtime.httpLimits?.requestMs, "ms")),
          item("Thời gian chờ nhận header", quantity(runtime.httpLimits?.headersMs, "ms")),
          item("Thời gian chờ giữ kết nối khi rảnh", quantity(runtime.httpLimits?.keepAliveMs, "ms")),
          item("Yêu cầu HTTP Responses đã tiếp nhận và đang chờ", quantity(runtime.httpGatewayLimits?.pendingResponses, "mỗi tiến trình ở chế độ thực thi")),
          item("Kết nối HTTP đang mở", quantity(runtime.httpGatewayLimits?.connections, "mỗi tiến trình ở chế độ thực thi")),
        ]} />
        <DetailSection title="Dò mô hình và kiểm tra nguồn" items={[
          item("Thời gian làm mới danh sách mô hình của khách", quantity(runtime.modelDiscoveryFreshnessHours, "giờ cho danh sách mô hình kế thừa")),
          item("Dung lượng dò mô hình của nguồn", quantity(runtime.discoveryLimits?.maxBytes, "byte sau giải mã")),
          item("Số mục khi dò mô hình của nguồn", quantity(runtime.discoveryLimits?.maxModels, "mục từ nhà cung cấp")),
          item("Hạn dò mô hình của nguồn", quantity(runtime.discoveryLimits?.timeoutMs, "ms")),
          item("Dung lượng kiểm thử Responses", quantity(runtime.validationProbeLimits?.maxBytes, "byte phản hồi")),
          item("Đầu ra yêu cầu khi kiểm thử Responses", quantity(runtime.validationProbeLimits?.maxOutputTokens, "tokens")),
          item("Hạn kiểm thử Responses", quantity(runtime.validationProbeLimits?.timeoutMs, "ms")),
        ]} />
      </div>
    </>}</DataPanel>
  </>;
}
