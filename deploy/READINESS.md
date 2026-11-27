# Task 0.2.6.4 local preparation evidence

> Historical deployment evidence. Current local checkpoint is Task 1.5.4A.1, migration 014 and both matching grants scripts. Legacy grant/import/assignment/mapping writes are disabled. Before any separately authorized deployment, stop/drain older instances, review and back up data, apply additive migrations as trusted owner, apply both grants scripts, verify effective privileges, then restart only the matching application version. See [current cutover contract](../docs/task-1.5.4a1-transition.md). No remote deployment or provider calls are authorized by this checkpoint.


Date: 2026-11-16, Asia/Saigon. No remote commands, transfer, installation,
firewall/OCI/policy change, Serve/Funnel activation or remote migration was performed.
Gateway proxy/provider/SSE implementation and historical migrations were not changed.

## Local results

| Command / check | Observed result |
| --- | --- |
| npm run build | PASS |
| npm test, final full run | PASS: 38 tests, 0 failures |
| New mock/operator smoke tests | JSON, incremental ordered SSE, bounded/invalid input, cancellation recovery, client-only Gateway smoke and usage after NestJS restart PASS |
| New release/preflight tests | Tampering, unexpected/missing files, traversal/credential paths, public binding/admin env/insecure TLS rejection PASS |
| npm run test:neon | PASS: repeat migrations, verified pooled TLS, auth/key rejection, exact persistence/restart, only this run's fixture cleanup |
| node scripts/check-runtime.cjs | PASS: live restricted Neon role/TLS/grants |
| npm run check:secrets | PASS; repeated during packaging |
| npm audit --omit=dev --json | PASS: 0 reported production vulnerabilities (116 prod dependencies) |
| bash -n, all deploy/*.sh in local WSL Ubuntu | PASS |
| systemd-analyze verify, local WSL systemd 255 | PASS for rendered units; Exec paths replaced by /usr/bin/true and WorkingDirectory by /tmp for syntax/directive validation only |
| Native npm ci --omit=dev --ignore-scripts on local Linux x64 / Node 24.22.3 | PASS, 116 packages; official Node archive SHA-256 checked |
| Local Linux x64 production dependency loading and incremental standalone mock SSE | PASS; no service installed |

The first full test run had an intermittent failure in the EXISTING client-disconnect
integration test: a request finalized as timeout instead of cancelled with a 300 ms
deadline. Its parent test also failed, giving 35/37 passing tests in that earlier run.
The unchanged integration test passed independently (17/17), and the final expanded
full suite passed 38/38. This does not establish the cause or erase the intermittent
result. Revalidate cancellation/deadline behavior under bounded mock load through
private Serve before security sign-off. No proxy change was justified by this evidence.

Docker Desktop's Linux engine was unavailable. Validation used local WSL instead;
no Docker build or ARM64 execution is claimed. A first local WSL check had a shell
stdin/heredoc harness error after dependency installation; the corrected LF script
completed successfully. This was not a Gateway failure.

## Security findings and fixes

- Removed automatic owner migrations and admin.env dependence from runtime installer.
- Dedicated Node path matches systemd; pinned official Linux ARM64 Node 24.22.3
  archive SHA checked via official HTTPS metadata. No independent signature verified.
- Added explicit npm cache for non-login account and root sealing even on npm failure.
- First release must use loopback mock. Gateway startup enforces loopback:3000,
  rejects admin direct URL/TLS bypass, then checks live database privileges.
- Mock has a separate OS user, no credentials/env file/outbound requests, loopback
  binding and systemd IP restrictions. It is not a failure/load-test harness.
- Packager uses explicit deployment allowlist, includes client-only smoke and strict
  content verification, and refuses replacement of an issued archive/checksum.
- Runbook replaces stale Nginx/UFW assumptions with read-only netfilter/OCI/tailnet
  review, rpcbind dependency checks, SSH recovery and private Serve gates.

## Remaining blockers / explicit limits

| Gate | Status |
| --- | --- |
| Local runtime deployment kit implementation | PASS |
| Actual Ubuntu ARM64 Node/systemd installation/reboot | UNVERIFIED; operator approval required |
| rpcbind needed/unneeded and its public reachability | UNVERIFIED; inspect RPC/NFS dependencies before separate hardening approval |
| Effective kernel firewall, OCI IPv4/IPv6 rules | UNVERIFIED |
| Full tailnet ACL/grants/overlaps, unauthorized identity denial | UNVERIFIED |
| Private HTTPS certificate/DNS, SSE and exact Neon usage through Serve | UNVERIFIED |
| Remote cancellation/deadline/rate/size/failure/redaction tests | UNVERIFIED |
| Encrypted backup restoration into separate disposable DB | UNVERIFIED |
| Real Cockpit over private Windows Serve | UNVERIFIED; separate later step |
| Public deployment | NOT APPROVED / NOT READY |

Use STAGING.md for exact identity-explicit PowerShell, Ubuntu, mock smoke,
shutdown/recovery and rollback commands. The release report and sidecar carry the
artifact filename/digest; a content-addressed artifact cannot embed its own final
container digest in these packaged source inputs. Review and commit local changes
before an operator-approved release installation. No auto-commit/push is performed.
