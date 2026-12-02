> Checkout path update: this directory is now `backend/deploy/`. Run local npm/node preparation from `backend/`; root private environment files and existing Compose/database identity are unchanged. Extracted runtime-kit paths below remain application-local. No staging operation was executed for the move.

# Task 0.2.6.4 — Oracle ARM64 private staging

> Hồ sơ staging lịch sử. Checkpoint cục bộ hiện hành dùng migration 024 và hai grants script đồng phiên bản. Việc triển khai staging cần phê duyệt riêng. Gateway giữ 503 sau xác thực. Quyền ghi outcome và chạy recovery dành cho test harness cục bộ. Chỉ Admin đọc được projection outcome quan sát. [Hợp đồng Task 1.5.4F](../../docs/task-1.5.4f-usage-persistence-gateway-integration.md)


> Historical runbook. Live AI execution and financial recovery are unavailable in Task 1.5.3. The old live smoke commands and remote test aliases below apply to their original checkpoint. See the [current isolated local setup](../../README.md#current-application-layout-and-windows-startup).

This kit is prepared locally. No agent command in this checkpoint installs software,
transfers files, starts services, changes policies, or changes infrastructure remotely.
Every mutating command below is for a later, explicitly operator-approved installation.
Keep Serve off until the network-policy gate passes. Never enable Funnel.

## Checkpoint A: operator-reported inspection

VPS `api-gateway-staging`, SSH user `ubuntu`, Tailscale `100.83.31.109`;
Windows `lava`, `100.111.123.83`. Ubuntu 24.04.5, aarch64, glibc 2.39,
5.8 GiB RAM, Tailscale 1.104.7. Node/npm and UFW are absent. Serve/Funnel are
unconfigured, both application users are absent, `/opt/cockpit-api-server` is unused,
and 3000/62510 have no listeners. These are supplied observations, not remote tests
performed by this kit. SSH and rpcbind have wildcard IPv4/IPv6 listeners.
Oracle rules, effective tailnet policy and kernel firewall rules still require review.

Expected DNS names (retrieve again before deployment):
`api-gateway-staging.tail35086c.ts.net` and `lava.tail35086c.ts.net`.
Use IPs for SSH; trusted HTTPS must use the DNS name, without insecure TLS flags.

## Security gate: read-only inspection

Windows PowerShell; the identity file is used by SSH only. Never print, inspect,
copy, upload or commit it. Verify the host fingerprint through the existing trusted
connection/provider console; never use `StrictHostKeyChecking=no`.

```powershell
ssh -i "$env:USERPROFILE\.ssh\oci-gateway.key" ubuntu@100.83.31.109
```

On Ubuntu, run available commands individually. A missing tool does not prove that
its firewall backend is unused. Do not install or enable UFW automatically.

```bash
sudo ss -lntup
systemctl is-active nftables firewalld netfilter-persistent ufw || true
if command -v nft >/dev/null; then sudo nft list ruleset; fi
if command -v iptables-save >/dev/null; then sudo iptables-save; fi
if command -v ip6tables-save >/dev/null; then sudo ip6tables-save; fi
if command -v iptables >/dev/null; then sudo iptables -S; sudo iptables -t nat -S; fi
if command -v ip6tables >/dev/null; then sudo ip6tables -S; fi
if command -v firewall-cmd >/dev/null; then sudo firewall-cmd --list-all-zones; fi
if command -v ufw >/dev/null; then sudo ufw status verbose; fi
if command -v update-alternatives >/dev/null; then update-alternatives --display iptables; fi
tailscale serve status
tailscale funnel status
tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'
```

Also review provider agents/custom firewall services and IPv6. Do not flush rules,
change Tailscale netfilter mode, disable SSH, or treat `systemctl is-active nftables`
as proof no nftables rules exist. Tailscale installs its own netfilter rules; a UFW
rule alone does not establish effective overlay denial ([Tailscale netfilter](https://tailscale.com/docs/reference/netfilter-modes)).

### rpcbind / port 111

rpcbind maps ONC RPC program numbers to listening addresses, often for NFS/RPC
services; NestJS, pg and Tailscale do not need it. A wildcard listener is potential
exposure, not proof of public reachability. Socket activation can reopen port 111
after stopping only the service ([Ubuntu rpcbind manual](https://manpages.ubuntu.com/manpages/noble/man8/rpcbind.8.html)).

Inspect dependencies before considering removal:

```bash
systemctl status rpcbind.service rpcbind.socket --no-pager
systemctl cat rpcbind.service rpcbind.socket
systemctl list-dependencies --reverse --all rpcbind.service
systemctl list-dependencies --reverse --all rpcbind.socket
systemctl list-units --type=service --all 'nfs*' 'rpc*'
if command -v rpcinfo >/dev/null; then rpcinfo -p 127.0.0.1; fi
findmnt -t nfs,nfs4
findmnt --fstab -t nfs,nfs4
apt-cache rdepends --installed rpcbind
```

RPC inventory and reverse systemd dependencies are useful but not exhaustive. Confirm
with the operator that no mounts, exports, automation, backup agents or RPC applications
depend on it. Review configuration locally; do not share files containing mount secrets.
Do not purge packages or edit vendor unit files. Only after an independent operator
approval that it is unnecessary, the proposed change is:

```bash
# NOT part of installation; separate approved hardening action only.
sudo systemctl disable --now rpcbind.socket rpcbind.service
sudo systemctl mask rpcbind.socket rpcbind.service
sudo ss -lntup
# Recovery, only if needed and approved:
# sudo systemctl unmask rpcbind.socket rpcbind.service
# sudo systemctl start rpcbind.socket rpcbind.service
```

### Oracle Security Lists / NSGs

Inspect the instance VNIC's attached NSGs AND every subnet security list, IPv4 and
IPv6, plus load balancers, forwarding and ZPR policies if present. Allow rules in
applicable NSGs/security lists combine; a restrictive NSG does not cancel a broad
security-list allow ([Oracle security rules](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securityrules.htm)).

Required private-staging ingress posture, to be reviewed manually, not applied by this kit:

| Traffic on public VNIC | Required posture |
| --- | --- |
| TCP 80/443/3000/62509/62510/5432 | No public allow, including broad all-TCP/all-protocol rules |
| TCP/UDP 111 | No public allow; investigate rpcbind dependencies |
| TCP 22 | Preserve current recovery until console and a second Tailscale SSH session work; any approved public recovery rule must use a trusted operator public CIDR, never 100.x as an Internet source |
| UDP 41641 | Optional reviewed Tailscale direct-transport allowance; not an application/API port. Tailscale can use relay transport; test SSH before any transport change |
| ICMP/ICMPv6 | Preserve reviewed path-MTU/IPv6 essentials; do not blindly block all ICMP |

Retain necessary egress: DNS, HTTPS for Tailscale/Node/npm, Tailscale transport,
and outbound Neon PostgreSQL TLS (5432). Outbound DB access is not an inbound DB
listener. Confirm all Gateways/mock services have no public-IP listener.
Do not modify OCI rules until separately approved. Probe the public IPv4 AND IPv6
from an authorized off-tailnet machine later; tailnet-IP tests do not prove this gate.

### Effective Tailscale policy

Before Serve, review the complete policy in the admin console, including legacy ACLs,
grants, groups, tags, posture rules, IPv6 selectors and overlapping allow-all rules.
Merge a reviewed rule for Windows `100.111.123.83` -> VPS `100.83.31.109` TCP 22/443.
Do not replace unrelated policy. A proposed grants fragment:

```json
{"src":["100.111.123.83"],"dst":["100.83.31.109"],"ip":["tcp:22","tcp:443"]}
```

Adding it does not revoke existing broad permissions. Use policy tests to assert
this source can reach 22/443, cannot reach 3000/62510/62509/5432, and a real
unauthorized device cannot reach 443. Preserve a second working SSH connection
and console recovery. Verify no Funnel configuration or node-specific public Funnel
authorization applies. No policy changes are automated here.

## Local build, tests and immutable release

Node engine is `>=24 <25`. Production dependencies install natively on Linux;
Windows node_modules and embedded-PostgreSQL development binaries must not transfer.
The Node installer pins official Linux ARM64 Node 24.22.3 and checks its archive
against official SHASUMS256.txt downloaded over HTTPS. This is SHA-256/TLS verification,
not an independently verified release signature. Official sources:
[Node releases](https://nodejs.org/download/release/v24.22.3/),
[platform support](https://github.com/nodejs/node/blob/v24.22.3/BUILDING.md).
Ubuntu glibc 2.39 meets Node's Linux ARM64 requirement. Actual ARM64 execution remains
a remote verification gate. The local Node version is recorded in each manifest.

```powershell
Set-Location D:\cockpit-api-server\backend
npm run build
npm test
# Explicit cloud test: reviewed additive migrations and only newly created fixture cleanup.
# Requires local restricted .env + privileged .env.admin for the same existing Neon DB.
npm run test:neon
node scripts/check-runtime.cjs
npm run check:secrets
npm audit --omit=dev
npm run release:pack
```

Packaging performs the secret scan again, creates a content-addressed archive and
SHA-256 sidecar with exclusive creation, and refuses to overwrite either. Keep old
archives/checksums unchanged. The allowlist includes deployment mock/tools and
placeholder templates, not filled env files, node_modules, logs, backups or evidence.
Review/commit intended source separately before installation; no auto-commit occurs.
Preserve historical migration bytes and do not run an unreviewed working tree.

## Approved operator installation: transfer only the reviewed artifact

All following mutation commands are PREPARED ONLY. Do not execute until installation
is explicitly approved and security gates have been reviewed. Keep the original
private key on Windows. In PowerShell, enter the filename and digest from the release
review (not just the adjacent sidecar):

```powershell
Set-Location D:\cockpit-api-server\backend
$ReleaseName = Read-Host 'Reviewed gateway-ID.tar.gz filename'
$Expected = Read-Host 'Reviewed SHA256 from release report'
if ($ReleaseName -notmatch '^gateway-[a-f0-9]{16}\.tar\.gz$' -or $Expected -notmatch '^[a-fA-F0-9]{64}$') { throw 'Invalid release identity' }
$Artifact = Join-Path 'release' $ReleaseName
if ((Get-FileHash $Artifact -Algorithm SHA256).Hash -ne $Expected) { throw 'Checksum mismatch' }
ssh -i "$env:USERPROFILE\.ssh\oci-gateway.key" ubuntu@100.83.31.109 'umask 077; mkdir -p ~/gateway-incoming'
if ($LASTEXITCODE -ne 0) { throw 'SSH failed' }
scp -i "$env:USERPROFILE\.ssh\oci-gateway.key" $Artifact "${Artifact}.sha256" ubuntu@100.83.31.109:gateway-incoming/
if ($LASTEXITCODE -ne 0) { throw 'Transfer failed' }
ssh -i "$env:USERPROFILE\.ssh\oci-gateway.key" ubuntu@100.83.31.109
```

No environment, owner credential or node_modules is transferred. On Ubuntu, run
blocks in the same shell, stopping on any failure. Enter the SAME reviewed identity:

```bash
set -euo pipefail
read -r -p 'Reviewed archive filename: ' RELEASE_NAME
read -r -p 'Reviewed SHA256: ' EXPECTED
[[ $RELEASE_NAME =~ ^gateway-[a-f0-9]{16}\.tar\.gz$ && $EXPECTED =~ ^[a-fA-F0-9]{64}$ ]]
cd ~/gateway-incoming
printf '%s  %s\n' "$EXPECTED" "$RELEASE_NAME" | sha256sum --check -
sha256sum --check "$RELEASE_NAME.sha256"
tar -tzf "$RELEASE_NAME" | awk '/(^\/|(^|\/)\.\.($|\/))/ {bad=1} END {exit bad}'
KIT="$HOME/gateway-incoming/${RELEASE_NAME%.tar.gz}-kit"
mkdir -m 700 "$KIT"
tar -xzf "$RELEASE_NAME" -C "$KIT" --no-same-owner --no-same-permissions
```

Install only reviewed prerequisites, with approval; this does not install UFW:

```bash
test "$(uname -m)" = aarch64
sudo apt-get update
sudo apt-get install -y ca-certificates curl xz-utils
sudo bash "$KIT/deploy/install-node-arm64.sh"
/opt/cockpit-api-server-node/bin/node --version
/opt/cockpit-api-server-node/bin/npm --version
/opt/cockpit-api-server-node/bin/node "$KIT/scripts/verify-release.cjs" "$KIT"
```

Node installs under /opt with a dedicated application symlink; existing global Node
is not replaced. The installer refuses an existing destination. Inspect before retrying.

```bash
sudo useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin gateway
sudo useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin gateway-mock
sudo install -d -m 700 /etc/cockpit-api-server
sudo install -m 600 "$KIT/deploy/mock-runtime.env.example" /etc/cockpit-api-server/runtime.env
sudoedit /etc/cockpit-api-server/runtime.env
```

Privately enter the existing RESTRICTED pooled Neon URL and preserve the existing
API_KEY_HASH_SECRET. Keep HOST=127.0.0.1, PORT=3000, UPSTREAM_BASE_URL=http://127.0.0.1:62510/v1,
ALLOWED_MODELS=staging-mock and the synthetic UPSTREAM_API_KEY placeholder. No real
provider key is required. Never copy the development .env wholesale. No DATABASE_DIRECT_URL,
.env.admin or admin.env belongs on this VPS. Do not print runtime.env, dump process
environments, or put passwords in shell arguments. Its root-only parent directory and
mode-600 file prevent either service account from reading it directly; systemd injects
it only into Gateway/preflight processes. The mock service has no EnvironmentFile.

```bash
sudo install -d -m 700 /var/lib/cockpit-api-server/inbox
sudo install -m 444 "$HOME/gateway-incoming/$RELEASE_NAME" /var/lib/cockpit-api-server/inbox/
sudo install -m 444 "$HOME/gateway-incoming/$RELEASE_NAME.sha256" /var/lib/cockpit-api-server/inbox/
sudo CONFIRM_RUNTIME_ONLY_RELEASE=yes bash "$KIT/deploy/release.sh" \
  "/var/lib/cockpit-api-server/inbox/$RELEASE_NAME"
```

The installer verifies SHA/content, installs prod dependencies with lifecycle scripts
disabled using an explicit npm cache, restores root ownership even on npm failure,
checks loopback/runtime-only settings and live Neon grants/TLS, installs the units,
switches current, starts the mock first and checks health. It NEVER runs migrations,
bootstrap/revoke, networking or Serve. Migrations/provisioning stay on trusted Windows
using .env.admin; future migrations require reviewed SQL/backup/backward compatibility.
No DDL is necessary for this release on the already-migrated database.

```bash
sudo systemctl is-active cockpit-api-mock cockpit-api-gateway
curl -fsS http://127.0.0.1:62510/health
curl -fsS http://127.0.0.1:3000/health
sudo ss -lntp
# Only after initial authenticated smoke passes:
sudo systemctl enable cockpit-api-mock cockpit-api-gateway
```

Required application listeners are 127.0.0.1:3000 and 127.0.0.1:62510 only. No
runtime user owns release files. Mock is an independent gateway-mock service with
loopback-only systemd IP restrictions, bounded input/connections, fixed synthetic
usage 2/3/5, JSON and spaced SSE events. It does not reflect requests or log credentials.
It is a smoke provider, not a load/failure-test harness or a real provider.

## First smoke: SSH tunnel, before enabling Serve

In a SECOND Windows terminal, keep this foreground tunnel running; Ctrl+C closes it:

```powershell
ssh -i "$env:USERPROFILE\.ssh\oci-gateway.key" -N -L 127.0.0.1:33000:127.0.0.1:3000 ubuntu@100.83.31.109
```

In the main Windows PowerShell, provision only a fresh expiring fixture key using the
existing CLI. This is an explicit administrative write on trusted Windows; no owner
credential goes to the VPS. Do not display the captured object or use Tee-Object:

```powershell
Set-Location D:\cockpit-api-server\backend
$PrivateDir = Join-Path $PWD '.test-data\staging-operator'
New-Item -ItemType Directory -Force $PrivateDir | Out-Null
$ClientEnv = Join-Path $PrivateDir 'client.env'
if ((Test-Path $ClientEnv) -or (Test-Path (Join-Path $PrivateDir 'key-id.txt'))) { throw 'Previous operator key files exist; inspect/revoke that fixture before creating another' }
$Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls $PrivateDir /inheritance:r /grant:r "*${Sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Private directory ACL failed' }
$Expires = [DateTime]::UtcNow.AddHours(4).ToString('o')
$Captured = & node --env-file=.env.admin dist/cli.js bootstrap 'Task 0.2.6.4 mock staging' $Expires
if ($LASTEXITCODE -ne 0) { throw 'Bootstrap failed' }
$Issued = $Captured | ConvertFrom-Json
$Captured = $null
[IO.File]::WriteAllText($ClientEnv, "GATEWAY_CLIENT_KEY=$($Issued.apiKey)`n", [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText((Join-Path $PrivateDir 'key-id.txt'), $Issued.apiKeyId, [Text.UTF8Encoding]::new($false))
$State = Join-Path $PrivateDir ('tunnel-' + [guid]::NewGuid().ToString() + '.json')
node "--env-file=$ClientEnv" scripts/staging-smoke.cjs http://127.0.0.1:33000 before $State
if ($LASTEXITCODE -ne 0) { throw 'Initial smoke failed' }
ssh -i "$env:USERPROFILE\.ssh\oci-gateway.key" ubuntu@100.83.31.109 'sudo systemctl restart cockpit-api-gateway'
if ($LASTEXITCODE -ne 0) { throw 'Restart failed' }
Start-Sleep -Seconds 3
node "--env-file=$ClientEnv" scripts/staging-smoke.cjs http://127.0.0.1:33000 after $State
if ($LASTEXITCODE -ne 0) { throw 'Restart persistence failed' }
```

Smoke checks health, missing/invalid keys, JSON, incremental SSE and exact 2/3/5
usage via the authenticated database-backed usage endpoint, then validates the same
IDs after an OPERATOR restart. It never migrates, deletes records or uses an admin
URL. State files contain only origin/request IDs. A pre-existing state file is refused.
Raw keys remain only in the ignored protected client env and process memory.

## Private HTTPS gate: Tailscale Serve

Only AFTER policy/Oracle/kernel-firewall review and initial smoke, recheck hostname,
existing Serve/Funnel state, and then enable private Serve explicitly:

```bash
tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'
tailscale serve status
tailscale funnel status
# Stop if hostname is unexpected or configuration already exists.
sudo tailscale serve --bg --https=443 http://127.0.0.1:3000
tailscale serve status
tailscale funnel status
```

HTTPS enablement may need tailnet-admin approval. Tailscale manages HTTPS
certificates; certificate transparency discloses the device DNS name, not public
reachability. Do not use Funnel, `https+insecure`, or bypass certificate verification
([Serve reference](https://tailscale.com/docs/reference/tailscale-cli/serve)).

In the same Windows shell with ClientEnv still set:

```powershell
$Gateway = 'https://api-gateway-staging.tail35086c.ts.net'
Invoke-RestMethod "$Gateway/health"
$HttpsState = Join-Path $PrivateDir ('https-' + [guid]::NewGuid().ToString() + '.json')
node "--env-file=$ClientEnv" scripts/staging-smoke.cjs $Gateway before $HttpsState
if ($LASTEXITCODE -ne 0) { throw 'Private HTTPS smoke failed' }
foreach ($Port in 3000,62510,62509,5432) {
    if (Test-NetConnection 100.83.31.109 -Port $Port -InformationLevel Quiet) { throw "Unexpected raw port access: $Port" }
}
```

From a separate unauthorized tailnet identity, HTTPS must fail at the network policy,
including /health; HTTP 401 proves it reached Gateway and is NOT an ACL-denial PASS.
From an authorized off-tailnet test host probe the VPS public IPv4/IPv6 for
80/443/3000/62510/62509/5432 and TCP/UDP 111. TCP failures alone do not prove UDP
denial; review OCI/kernel rules and authorized UDP scanning. Keep all results
unverified until observed. Never test public exposure by enabling an API listener.

Revoke only the fixture key after all smoke tests (or promptly on failure):

```powershell
$KeyId = [IO.File]::ReadAllText((Join-Path $PrivateDir 'key-id.txt')).Trim()
node --env-file=.env.admin dist/cli.js revoke $KeyId
if ($LASTEXITCODE -ne 0) { throw 'Fixture key revocation failed' }
$Issued = $null
```

Leave usage evidence in Neon; never delete unrelated records. The key also expires
after four hours. Remove only this expired/revoked protected client file when no
longer needed; never commit it or send it to the VPS.

## Operations, rollback and recovery

```bash
sudo systemctl start cockpit-api-mock cockpit-api-gateway
sudo systemctl restart cockpit-api-gateway
sudo systemctl stop cockpit-api-gateway cockpit-api-mock
sudo systemctl is-active cockpit-api-gateway cockpit-api-mock
sudo systemctl reset-failed cockpit-api-gateway cockpit-api-mock
sudo journalctl -u cockpit-api-gateway --since '10 minutes ago' --no-pager
sudo journalctl -u cockpit-api-mock --since '10 minutes ago' --no-pager
```

Inspect logs locally; do not share raw unreviewed output, environments, request
bodies, Authorization headers or runtime.env. Health is liveness, not the release gate.
Database preflight/grants and authenticated persistence are separate checks.
The first artifact has no previous VPS version. On failure, keep Serve off and stop
both services; retain the failed release for diagnosis without deleting the database.
If this installation enabled its dedicated Serve mapping, remove only that mapping:

```bash
sudo tailscale serve --https=443 off
sudo systemctl stop cockpit-api-gateway cockpit-api-mock
```

For subsequent releases, rollback only to an existing REVIEWED runtime-kit release
with compatible schema, units, Node version and runtime.env. No schema or secret
rollback is automatic. The installer attempts prior-code/unit recovery on startup
failure, but does not undo unit-install, npm, schema or infrastructure changes.
Manual rollback after approval:

```bash
read -r -p 'Reviewed previous gateway-ID: ' PREVIOUS_ID
[[ $PREVIOUS_ID =~ ^gateway-[a-f0-9]{16}$ ]]
PREVIOUS="/opt/cockpit-api-server/releases/$PREVIOUS_ID"
test -d "$PREVIOUS"
test -f "$PREVIOUS/deploy/mock.service.example"
test ! -e /opt/cockpit-api-server/current.rollback
test ! -L /opt/cockpit-api-server/current.rollback
sudo systemctl stop cockpit-api-gateway cockpit-api-mock
sudo ln -s "$PREVIOUS" /opt/cockpit-api-server/current.rollback
sudo mv -Tf /opt/cockpit-api-server/current.rollback /opt/cockpit-api-server/current
sudo install -m 644 "$PREVIOUS/deploy/gateway.service.example" /etc/systemd/system/cockpit-api-gateway.service
sudo install -m 644 "$PREVIOUS/deploy/mock.service.example" /etc/systemd/system/cockpit-api-mock.service
sudo systemctl daemon-reload
sudo systemctl start cockpit-api-mock cockpit-api-gateway
curl -fsS http://127.0.0.1:3000/health
```

Repeat authenticated usage/SSE and persistence checks after rollback. Do not blindly
reuse historical pre-runtime-only artifacts or mutate/delete release directories.

## Backup and restoration: trusted administrative machine only

No privileged backup URL or pg_service file belongs in either VPS service. Existing
backup.sh/restore-check.sh are separate administrative tools, NOT installation steps.
Before migration/real-data changes, use a trusted admin workstation/isolated admin
host: pg_dump client major >= Neon server, protected direct endpoint, encrypted
backup (age public recipient), and off-host artifact plus checksum. Preserve the
hash secret separately in an approved secret store. Never put passwords in arguments.

Verify backup restoration into a separate EMPTY disposable Neon branch/database.
The supplied restore-check.sh refuses a populated target, uses no --clean/drop,
and restores transactionally without owners/ACLs. Reapply restricted role grants
there; compare row counts/migration checksums and test auth/usage/restart. Record
RPO/RTO. Never restore over the existing populated database. Backup creation and
restoration have NOT been performed in this checkpoint; production readiness is blocked.

## Real Windows upstream: separate later authorization

Keep mock settings for the first release. Later review VPS -> lava TCP 443 access;
keep Cockpit bound to 127.0.0.1:62509, never raw 62509 on the LAN/public interface.
Review Windows Serve configuration before enabling a dedicated mapping:

```powershell
$Tailscale = 'C:\Program Files\Tailscale\tailscale.exe'
Get-NetTCPConnection -LocalPort 62509 -State Listen
& $Tailscale serve status
# Only after separate policy review/approval:
& $Tailscale serve --bg --https=443 http://127.0.0.1:62509
```

Change the protected VPS runtime env through sudoedit to
UPSTREAM_BASE_URL=https://lava.tail35086c.ts.net/v1, the real provider credential,
and approved models. Preserve TLS and loopback Gateway binding. Restart, then do
limited authorized real JSON/SSE calls and exact Neon persistence/restart checks.
Never stress the real Cockpit provider. Stop/disable mock only after switching away.

## Readiness evidence

Local build/tests/Neon mock smoke, secret scan, production audit and release validation
are reported separately in the checkpoint report. They cannot certify ARM64 service
execution or remote policy behavior. All remote HTTPS, systemd/reboot, unauthorized
access, firewall, backup restoration and real-private-upstream gates remain unverified.
Rate/size limits, disconnect, deadlines, failures and log redaction must be exercised
through Serve with a bounded mock failure/load harness before security sign-off.
The simple synthetic provider is not such a harness. Shared rate limits, concurrency
and spend budgets still require review before public/multi-instance deployment.
Public deployment is neither performed nor approved.
