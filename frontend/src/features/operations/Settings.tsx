import { PageTitle } from "../../components/shared";
import { type Runtime, useOperationsRead } from "./data";
import { DataPanel, DetailSection, formatNumber, RuntimeSummary } from "./shared";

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
}
const item = (label: string, children: string | null) => ({ key: label, label, children: children ?? "Unavailable" });
const quantity = (value: number | null | undefined, unit: string) => value == null ? null : `${formatNumber(value)} ${unit}`;

export function OperationalSettings() {
  const query = useOperationsRead<SettingsData>("/admin/operations/settings");
  return <>
    <PageTitle title="Settings" description="Read-only configuration from the running backend." />
    <DataPanel title="Runtime status" query={query}>{runtime => <>
      <RuntimeSummary runtime={runtime} />
      <div className="operations-columns">
        <DetailSection title="Application" items={[
          item("Environment", runtime.environment), item("Application version", runtime.version),
          item("Customer rate limit", quantity(runtime.customerRequestsPerMinute, "requests per minute")),
          item("Admin sign-in limit per login", quantity(runtime.adminLoginLimit, "attempts per 15 minutes")),
          item("Admin sign-in limit per IP", quantity(runtime.adminIpLoginLimit, "attempts per 15 minutes")),
          item("Model discovery freshness", quantity(runtime.modelDiscoveryFreshnessHours, "hours")),
        ]} />
        <DetailSection title="Gateway limits" items={[
          item("Request body", quantity(runtime.requestBytes, "bytes")),
          item("Response body", quantity(runtime.responseBytes, "bytes")),
          item("Concurrent executions", quantity(runtime.concurrentExecutions, "executions")),
          item("Connection timeout", quantity(runtime.connectTimeoutMs, "ms")),
          item("Request timeout", quantity(runtime.requestTimeoutMs, "ms")),
          item("SSE idle timeout", quantity(runtime.sseIdleTimeoutMs, "ms")),
        ]} />
      </div>
    </>}</DataPanel>
  </>;
}
