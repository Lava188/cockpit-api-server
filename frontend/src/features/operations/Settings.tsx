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
const item = (label: string, children: string | null) => ({ key: label, label, children: children ?? "Unavailable" });
const quantity = (value: number | null | undefined, unit: string) => value == null ? null : `${formatNumber(value)} ${unit}`;

export function OperationalSettings() {
  const query = useOperationsRead<SettingsData>("/admin/operations/settings");
  return <>
    <PageTitle title="Settings" description="Read-only configuration from the running backend." />
    {desktop && <DetailSection title="Shop TNS Admin Desktop" items={[
      { key: "connection", label: "Server connection", children: <ConnectionSettings /> },
    ]} />}
    <DataPanel title="Runtime status" query={query}>{runtime => <>
      <RuntimeSummary runtime={runtime} />
      <div className="operations-columns settings-details">
        <DetailSection title="Application" items={[
          item("Environment", runtime.environment), item("Application version", runtime.version),
          item("Administrative timezone", operatorTimeZone),
          item("Customer rate protection", quantity(runtime.customerRequestsPerMinute, "requests per minute, per process across the customer’s keys and Gateway endpoints")),
          item("Admin sign-in limit per login", quantity(runtime.adminLoginLimit, "attempts per 15 minutes")),
          item("Admin sign-in limit per IP", quantity(runtime.adminIpLoginLimit, "attempts per 15 minutes")),
        ]} />
        <DetailSection title="Gateway limits" items={[
          item("Request JSON", quantity(runtime.requestBytes, "bytes per request")),
          item("Upstream JSON or SSE response", quantity(runtime.responseBytes, "bytes per execution")),
          item("Concurrent executions", quantity(runtime.concurrentExecutions, "active requests per process")),
          item("Connect and send deadline", quantity(runtime.connectTimeoutMs, "ms")),
          item("End-to-end execution deadline", quantity(runtime.requestTimeoutMs, "ms from admission")),
          item("SSE idle timeout", quantity(runtime.sseIdleTimeoutMs, "ms without upstream bytes")),
        ]} />
        <DetailSection title="HTTP protection" items={[
          item("Admin JSON body", quantity(runtime.httpLimits?.adminBodyBytes, "bytes per request")),
          item("Receive request timeout", quantity(runtime.httpLimits?.requestMs, "ms")),
          item("Receive headers timeout", quantity(runtime.httpLimits?.headersMs, "ms")),
          item("Idle keep-alive timeout", quantity(runtime.httpLimits?.keepAliveMs, "ms")),
          item("Admitted and pending Responses HTTP requests", quantity(runtime.httpGatewayLimits?.pendingResponses, "per process in an execution mode")),
          item("Open HTTP connections", quantity(runtime.httpGatewayLimits?.connections, "per process in an execution mode")),
        ]} />
        <DetailSection title="Discovery and Source validation" items={[
          item("Customer model listing freshness", quantity(runtime.modelDiscoveryFreshnessHours, "hours for an inherited model list")),
          item("Source model discovery payload", quantity(runtime.discoveryLimits?.maxBytes, "decoded bytes")),
          item("Source model discovery entries", quantity(runtime.discoveryLimits?.maxModels, "upstream entries")),
          item("Source model discovery deadline", quantity(runtime.discoveryLimits?.timeoutMs, "ms")),
          item("Responses test payload", quantity(runtime.validationProbeLimits?.maxBytes, "response bytes")),
          item("Responses test output request", quantity(runtime.validationProbeLimits?.maxOutputTokens, "tokens")),
          item("Responses test deadline", quantity(runtime.validationProbeLimits?.timeoutMs, "ms")),
        ]} />
      </div>
    </>}</DataPanel>
  </>;
}
