import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { identifierField } from "../../components/IdentifierValue";
import type { Page } from "../../api/contracts";
import { Pager } from "../../components/shared";
import { QueryContent } from "../catalog/shared";
import { keyLink, subscriptionLink, useCommerceRead } from "../commerce/data";
import { CustomerLink, EffectiveAccess, lifecycleLabel, RecordDetails, State, when } from "../commerce/shared";
import { PAGE_SIZE } from "../../providers/data";
import { label, type SourceRow } from "./data";

type AccessBlocker = "SUBSCRIPTION_INACTIVE" | "SUBSCRIPTION_NOT_STARTED" | "CUSTOMER_DISABLED"
  | "ASSIGNMENT_ENDED" | "SOURCE_INACTIVE" | "PACKAGE_KEY_INACTIVE";

interface SourceAllocation {
  allocationId: string;
  allocationState: "FULFILLED";
  assignmentEndedAt: string | null;
  fulfilledAt: string;
  internalGrant: boolean;
  grantOrigin?: "COMPLIMENTARY";
  syntheticOnly: boolean;
  customerId: string;
  customerName: string;
  subscriptionId: string;
  subscriptionLifecycle: string;
  startsAt: string | null;
  expiresAt: string | null;
  orderId: string;
  productId: string;
  productName: string;
  serviceTierName: string | null;
  planId: string;
  planName: string;
  planVersionId: string;
  version: number;
  keyId: string | null;
  keyLifecycle: string | null;
  accessBlocker: AccessBlocker | null;
}

const accessReasons: Record<AccessBlocker, string> = {
  SUBSCRIPTION_INACTIVE: "Blocked · Subscription inactive",
  SUBSCRIPTION_NOT_STARTED: "Blocked · Subscription has not started",
  CUSTOMER_DISABLED: "Blocked · Customer disabled",
  ASSIGNMENT_ENDED: "Blocked · Assignment ended",
  SOURCE_INACTIVE: "Blocked \u00b7 Source inactive",
  PACKAGE_KEY_INACTIVE: "Blocked for this API key",
};

export function Allocations({ source, active }: { source: SourceRow; active: boolean }) {
  const [page, setPage] = useState(1);
  const path = `/admin/sources/${source.id}/allocations?limit=${PAGE_SIZE}&offset=${(page - 1) * PAGE_SIZE}`;
  const query = useCommerceRead<Page<SourceAllocation> & { gatewayExecutionOff: boolean }>(path, active);
  const { allowanceId, claim } = source.inventory;
  const sharedClaim = claim && claim.sourceId !== source.id ? claim : null;
  const sharedClaimFields: [string, ReactNode][] = sharedClaim ? [
    ["Claimed Source", <Link to={`/sources/${sharedClaim.sourceId}?tab=allocation`}>View Source sharing this allowance</Link>],
    identifierField("Claim Subscription ID", sharedClaim.entitlementId),
    ["Claim subscription expiry", when(sharedClaim.expiresAt)],
    ["Claim subscription revoked", when(sharedClaim.revokedAt)],
  ] : [];
  return <>
    <section className="surface source-panel commerce-section">
      <h2>Source assignment</h2>
      <RecordDetails fields={[
        ["Assignment state", <State value={label(source.allocation_state)} />],
        ["Assigned customer", source.customer_id
          ? <CustomerLink id={source.customer_id} name={source.customer_name ?? undefined} /> : source.customer_name ?? "None"],
      ]} />
    </section>
    <section className="surface source-panel commerce-section">
      <h2>Dedicated allocations</h2>
      <QueryContent query={query}>{result => <>
        {result.total === 0 && <p>No dedicated allocation has been recorded for this Source.</p>}
        {result.total !== 0 && result.data.length === 0 && <p>No allocations on this page.</p>}
        {result.data.map(row => <AllocationRecord key={row.allocationId} row={row} gatewayExecutionOff={result.gatewayExecutionOff} />)}
        {(page > 1 || (result.total ?? result.data.length) > result.data.length) &&
          <Pager page={page} count={result.data.length} total={result.total} loading={query.isFetching}
            previous={() => setPage(page - 1)} next={() => setPage(page + 1)} />}
      </>}</QueryContent>
    </section>
    <section className="surface source-panel commerce-section">
      <h2>Canonical allowance</h2>
      <RecordDetails fields={[
        identifierField("Canonical Allowance ID", allowanceId, "Identity unresolved"),
        ["Allowance claim", claim ? label(claim.state) : "No commercial allowance claim recorded"],
        ...sharedClaimFields,
      ]} />
    </section>
  </>;
}

function AllocationRecord({ row, gatewayExecutionOff }: { row: SourceAllocation; gatewayExecutionOff: boolean }) {
  const access = row.accessBlocker ? accessReasons[row.accessBlocker]
    : gatewayExecutionOff ? "Blocked · Gateway execution off"
    : undefined;
  return <RecordDetails fields={[
    identifierField("Allocation ID", row.allocationId),
    ["Allocation origin", row.internalGrant ? "Internal Grant" : row.grantOrigin === "COMPLIMENTARY" ? "Complimentary grant" : row.syntheticOnly ? "Synthetic purchase" : "Purchase"],
    ["Allocation state", <State value={label(row.allocationState)} />],
    ["Fulfilled at", when(row.fulfilledAt)],
    ["Allocation assignment", row.assignmentEndedAt ? `Ended ${when(row.assignmentEndedAt)}` : "Current assignment"],
    ["Customer", <CustomerLink id={row.customerId} name={row.customerName} />],
    ["Subscription", <Link to={subscriptionLink(row.customerId, row.subscriptionId)}>View subscription</Link>],
    identifierField("Subscription ID", row.subscriptionId),
    ["Subscription status", <State value={lifecycleLabel(row.subscriptionLifecycle)} />],
    ["Starts at", row.startsAt ? when(row.startsAt) : "Not recorded"],
    ["Expires at", row.expiresAt ? when(row.expiresAt) : "Not recorded"],
    ["Product", <Link to={`/catalog/products/${row.productId}`}>{row.productName}</Link>],
    ["Service Tier", row.serviceTierName ?? "Not recorded"],
    ["Plan Version", <Link to={`/catalog/plans/${row.planId}?versionId=${row.planVersionId}`}>{row.planName} · v{row.version}</Link>],
    identifierField("Plan Version ID", row.planVersionId),
    ["Order", <Link to={`/orders/${row.orderId}`}>View order</Link>],
    identifierField("Order ID", row.orderId),
    ["Package API key", row.keyId ? <Link to={keyLink(row.customerId, row.keyId)}>View package key</Link> : "Not recorded"],
    identifierField("API Key ID", row.keyId),
    ["API key status", row.keyLifecycle ? <State value={lifecycleLabel(row.keyLifecycle)} /> : "Unavailable"],
    ["Effective access", <EffectiveAccess customerId={row.customerId} subscriptionId={row.subscriptionId} fallback={access} />],
  ]} />;
}
