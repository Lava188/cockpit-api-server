# Task 1.7 — Operational acceptance

## Owner-observed staging results — December 1, 2026

The core real Native Agent workflow passed. On Windows/PowerShell, the Owner ran PostgreSQL 18.7 in Docker against local shop_tns_staging with migrations 001–027 and restricted DB roles/ACLs. The ordinary NestJS Gateway listened on loopback port 3000. Native Codex CLI 0.169.0 used the Windows MXC sandbox and the isolated workspace D:\Shop_TNS_Agent_Test.

- Admin authentication, Product Catalog and Subscription Plan publication, and Restricted TNS Key issuance succeeded. F02 preserved the existing supplier credential and revision, superseded the unverified canonical identity and cleared the unverified expiry. The Owner confirmed supplier permission for the internal Gateway integration.
- The model catalog exposed gpt-6.2-sol; real JSON and SSE succeeded against https://api.banvekt.com/v1. Native Codex completed two coding prompts in the same session, inspected and edited files and used terminal tools to run tests. It added multiplication and finite-operand validation; the Owner independently verified 10/10 workspace tests.
- All 12 executions were internal real, intent committed, completed, finalized and Usage valid. Protocol errors: 0. Usage is non-financial.

| Workload | Executions | Input | Output | Total tokens |
| --- | ---: | ---: | ---: | ---: |
| JSON probe | 1 | 15 | 9 | 24 |
| SSE probe | 1 | 16 | 10 | 26 |
| Native Codex | 10 | 87,160 | 2,591 | 89,751 |
| Total | 12 | 87,191 | 2,610 | 89,801 |

The two probe records reported SUBSCRIPTION_NOT_APPLICABLE with null reserved, actual charge and charged units. This is not a full live Credit ledger reconciliation.

### Evidence identifiers (not credentials)

| Record | ID |
| --- | --- |
| Customer | 4952b370-ede4-4c34-9fba-d4cfae3c60c6 |
| Source | 3ac738ca-f2e0-4464-8b67-a5579b935cd4 |
| Credential revision | f613f6c0-365f-4aa4-bfaf-73276921e138 |
| Plan version | 596b9966-cc78-4af8-8c99-25aff27b6b16 |
| Order | f4b7305a-71fa-42d4-9cce-448b3f5c834a |
| Allocation | 0d4aed6e-dce9-428d-ad47-9ddee0dc8d89 |
| Entitlement | 35eef694-4d88-42ea-a722-5bcf95896ea2 |
| Restricted TNS Key ID | 9c6cda7f-8641-47de-ac6d-b3fb247c192c |

### Restart, expiry, and revocation

The Subscription ran from 2026-12-01T16:16:37.367440Z through 2026-12-01T16:36:37.367440Z. The Gateway restart preserved all 12 executions, with none missing (PersistencePassed: true). Inference after expiry returned Invalid API key despite the Owner confirming the key and header were present and matched. The DB confirmed the key and Entitlement shared the same expiry.

The Admin API revoked the already-expired key at 2026-12-01T16:43:23.673041Z: active became false, revoked_at was populated, and expires_at was unchanged. The dispatch count stayed at 12. This proves the state mutation, not revocation causing a previously usable key to be denied. **Live inference with a still-valid key after restart and live revocation of an active, unexpired key were not completed.**

## Automated integration evidence

The ordinary Gateway tests use disposable PostgreSQL and controlled loopback HTTP/HTTPS, not the supplier. They exercise restart with an unexpired key, preservation of finalized execution and Usage, and new inference after restart. A usable key with remaining dispatch budget is revoked while unexpired; a subsequent valid request is denied and neither a DB dispatch intent nor an upstream POST is added. The tests also verify expiry denial, Subscription execution with no Credit reservation/debit, and exclusion of internal-only Sources from public inventory. The populated 026→027 test verifies retained revision/credential data and restricted ACLs.

Regression resolution corrected stale commerce, startup and migration-upgrade assertions and repaired privileges only for the disposable Cockpit fixture. No production grants or migrations changed. The nine focused files recorded 168 passes (157 leaves and 11 parents), with no failures or skips, on Ubuntu 24.04 under WSL2; this includes the final rerun of the corrected authorization file.

Historical LOCAL_REAL is separate from ordinary Gateway acceptance. Windows keeps the portable fail-closed checks and explicitly skips the cases that require Linux private-file semantics or `/proc` probes. The complete LOCAL_REAL file passed on Linux (53 results, including five parents), using mocked transport. This does not verify a deployed local model service or add any live supplier acceptance.

The normal Windows active suite built successfully and recorded 380 passes (354 leaves and 26 parents), one failed leaf and 17 explicit skips. None of the original regression assertions failed. The failed `F01: concurrency and release boundary` subprocess reported only an incomplete TAP banner; three isolated Windows reruns passed, as did the Linux focused result. The Windows full-suite gate is not green, and the subprocess failure's trigger is unconfirmed.

## Limits and release status

Successful inference establishes technical compatibility only. The underlying model identity, actual supplier cost and internal retries, canonical allowance independence, and commercial redistribution rights remain unverified. Isolated commercial lifecycle fixtures are not production verification of live payments, fulfillment and customer delivery, commercial rights, or production operation. No additional supplier requests were made during closeout. Gateway mode remains off by default. See the [Windows runbook](task-1.7-operational-gateway-windows-runbook.md) for future authorized staging runs.
