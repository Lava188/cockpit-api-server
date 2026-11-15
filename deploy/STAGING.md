# Task 0.2.6 private staging operator runbook

Files only: no VPS or tailnet access was supplied. No remote deployment, certificate issuance, firewall change or backup restoration has been performed. Keep all Gateway traffic private until every verification gate below passes. Do not use these instructions on production without separate approval.

## Database access already implemented in development

`gateway_runtime` is a SQL-created LOGIN with NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS. It has no role memberships, including `neon_superuser`, and owns no objects. Create restricted roles with SQL, not the Neon Console's default administrative role workflow ([Neon roles](https://neon.com/docs/manage/roles)).

| Operation | Required privileges |
| --- | --- |
| Authenticate | SELECT clients(id,active); api_keys(id,client_id,key_hash,active,expires_at,revoked_at) |
| Startup | SELECT schema_migrations(version), sufficient for SELECT 1 FROM schema_migrations |
| Usage | SELECT api_requests; INSERT(id,client_id,api_key_id,endpoint,requested_model,status); UPDATE(status,http_status,duration_ms,input_tokens,output_tokens,total_tokens,completed_at) |
| Sequences | None; application UUIDs are used |
| Migrations | Owner of gateway schema/tables, schema CREATE, advisory lock access; privileged direct URL |
| Bootstrap | INSERT clients(id,name), api_keys(id,client_id,key_hash,expires_at); privileged direct URL |
| Revoke | UPDATE api_keys(active,revoked_at); privileged direct URL |

The existing owner remains the migration/provisioning administrator. Runtime has no DELETE, TRUNCATE, REFERENCES, TRIGGER, schema CREATE, database CREATE/TEMP, role administration or ownership. `least-privilege.sql` removes database-wide PUBLIC TEMP because PostgreSQL has no per-role deny. It preserves TEMP explicitly for pre-existing login roles; future roles must request it explicitly. Existing schema objects and data are retained. No blanket default grants are installed; review required grants after future migrations.

Locally, `.env` now contains only the restricted pooled URL, and `.env.admin` holds the privileged direct URL. Both are ignored and have restricted Windows ACLs. `npm run migrate`, `bootstrap` and `revoke` load `.env.admin` only in their CLI process. `npm start` never loads it. Local PostgreSQL still supports its development direct-URL fallback. `npm run configure:runtime` is a one-time development setup and refuses to overwrite an unrelated existing runtime role. If interrupted after role creation, recover/rotate its password through the trusted administrator; never print it while diagnosing.

```powershell
cd D:\cockpit-api-server
npm run verify:privileges
node scripts/check-runtime.cjs
npm test
npm run test:neon
# Two small real calls; captures bootstrap output in memory and revokes its key.
npm run test:e2e:real
npm run check:secrets
```

Only fixture objects created by privilege verification are dropped afterward; no existing tables or rows are deleted. The service preflight is read-only and needs no administrator credential.

## Version control and reproducible release

Local Git has been initialized with no commit or remote. `.env`, `.env.admin`, filled `*.env` files, credentials, private keys, logs, backups, release archives, node_modules, dist and `.test-data` are ignored. Only placeholder examples are candidates. Applied `migrations/*.sql` files have `-text` attributes: do not normalize line endings or change historical checksums.

```powershell
git check-ignore .env .env.admin .test-data/real-e2e-latest.json dist/main.js
git ls-files -- .env .env.admin
npm run check:secrets
git status --short
# After manual review, stage only the intended source/configuration files.
git add .gitignore .gitattributes .dockerignore .env.example .env.admin.example package.json package-lock.json tsconfig.json Dockerfile docker-compose.yml README.md IMPLEMENTATION.md src migrations test scripts deploy
npm run check:secrets
git diff --cached --stat
# Review the staged diff locally; then make the initial commit using your identity.
git commit -m "Prepare private AI gateway staging and restricted Neon runtime"
npm ci
npm test
npm run release:pack
```

The secret check compares against known local credentials and checks private-key, raw gateway-key, age-identity and JWT patterns. Short legacy credentials are checked as assignments to avoid confusing common database identifiers with secrets. It is a review aid, not proof that every possible secret is absent. The old supporting Docker PostgreSQL password is short; it is not the Neon password, remains ignored and was not changed on that unrelated database. Rotate it before reusing that service for anything beyond local development.

`release/gateway-ID.tar.gz` and its SHA-256 file contain allowlisted compiled code, original migrations, deployment templates, the runtime preflight, one reviewed real-smoke operator script, package/lock files and a release manifest. They exclude environment files, node_modules, logs, snapshots and raw payloads. The manifest hashes source inputs and shipped content, records Node's version, and specifies `npm ci --omit=dev --ignore-scripts`. Container tar metadata can vary across platforms; content hashes and the dependency lock establish repeatable contents. Use the same tested Node version, record the reviewed Git commit and artifact digest, and never deploy an unreviewed working tree. Preserve migration bytes. Verify checksums from a separate trusted channel.

## Windows: private development upstream

Install Tailscale from its official distribution and join the intended tailnet interactively. Do not put enrollment tokens or OAuth credentials in commands, files in this repository, or reports. Give this machine the reviewed `tag:cockpit-dev` tag. Keep Cockpit bound to `127.0.0.1:62509`; do not alter the PoC project.

```powershell
Get-NetTCPConnection -LocalPort 62509 -State Listen
tailscale status
tailscale serve status
# Review existing Serve configuration first; use a dedicated staging device.
tailscale serve --bg --https=443 http://127.0.0.1:62509
tailscale serve status
```

Serve exposes HTTPS inside the tailnet, subject to access controls; it is different from public Funnel ([Serve reference](https://tailscale.com/docs/reference/tailscale-cli/serve)). Do not enable Funnel. Remove any pre-existing Funnel configuration for this staging service. HTTPS issuance may require tailnet administrator approval and publishes the device DNS name in certificate transparency, without making the service public. Do not use an insecure TLS target override.

Review and merge `tailnet-policy.hujson.example` with the tailnet administrator. Replace the operator identity and verify its policy tests before applying it. Remove default/overlapping allow-all rules for these devices: grants are additive. Allow operators to staging TCP 443/22 and the staging VPS to Cockpit TCP 443 only. No grant should permit raw ports 3000 or 62509. Check the effective policy, not just this snippet ([Tailscale grants](https://tailscale.com/docs/features/access-control/grants)).

## Linux VPS: first installation, private only

Target a dedicated Ubuntu/Debian staging host, with provider console recovery. Node 24, npm, Nginx, Tailscale, UFW, age, tar and a compatible PostgreSQL client must be installed from reviewed distributions. Use a pg_dump major version at least as new as the Neon server. Do not install into or modify an existing production service.

```bash
node --version
npm --version
sudo tailscale up --hostname=gateway-staging --advertise-tags=tag:ai-gateway-staging
tailscale status
tailscale ip -4
# From an authorized operator device, verify ordinary key-based SSH over Tailscale.
ssh staging-admin@GATEWAY_TAILSCALE_IP
```

Join interactively; do not pass an auth key in shell history. Enable MagicDNS and HTTPS for this tailnet with its administrator. Record the assigned VPS Tailscale IP and full `gateway-staging.TAILNET.ts.net` name. Replace all uppercase placeholders in **copies** of templates outside the source tree. Do not enable Funnel or public port forwarding. Ensure the provider firewall has no public Gateway ingress rules; keep a trusted SSH recovery path until tailnet SSH is verified.

```bash
sudo useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin gateway
sudo install -d -m 755 /opt/cockpit-api-server/releases
sudo install -d -m 700 /etc/cockpit-api-server /etc/cockpit-api-server/tls
sudo install -m 600 deploy/runtime.env.example /etc/cockpit-api-server/runtime.env
sudo install -m 600 deploy/admin.env.example /etc/cockpit-api-server/admin.env
sudoedit /etc/cockpit-api-server/runtime.env /etc/cockpit-api-server/admin.env
```

Enter credentials only through the protected editor. Runtime uses `gateway_runtime` on the pooled endpoint and `UPSTREAM_BASE_URL=https://cockpit-dev.TAILNET.ts.net/v1`. Preserve the hash secret. Admin uses the owner role on the direct endpoint. On another Neon staging branch, migrate as owner, create a fresh restricted SQL login, apply `least-privilege.sql`, and verify it before starting the service. Do not create a console-admin role for runtime. Never load admin.env into systemd's application service.

For a new empty Neon branch, use a separate reviewed source checkout for provisioning: populate its ignored `.env` temporarily with the branch owner's pooled URL and other required settings, put the owner's direct URL in `.env.admin`, then run `npm ci`, `npm run migrate`, `npm run configure:runtime` and `npm run verify:privileges`. The setup rewrites that checkout's runtime URL to the restricted login and preserves owner access only in `.env.admin`. Transfer the resulting credentials through the protected editor/secret manager, not console output. Never start the application with the temporary owner runtime URL. If the branch already contains a `gateway_runtime` login, inspect its attributes/grants and supply its existing password securely; do not blindly recreate or rotate it. SQL grant updates can be applied atomically using `psql --dbname=service=gateway_admin -X -v ON_ERROR_STOP=1 --single-transaction --file=deploy/least-privilege.sql` with the protected service file.

Make an encrypted backup and verify a restore before the first release. Deliver the reviewed tarball and checksum through an authenticated channel, compare the digest independently, and place them in a root-controlled release inbox. The following installer changes only the selected application layout and service; it never opens the firewall or starts Nginx:

```bash
sudo install -m 644 deploy/gateway.service.example /etc/systemd/system/cockpit-api-gateway.service
# Verify /usr/bin/node is the tested Node 24 executable.
sudo systemd-analyze verify /etc/systemd/system/cockpit-api-gateway.service
sudo systemctl daemon-reload
sudo systemctl enable cockpit-api-gateway
# Run from the reviewed source's deploy/ directory; substitute the artifact ID.
sudo bash deploy/release.sh /secure/release-inbox/gateway-ID.tar.gz
sudo systemctl is-active cockpit-api-gateway
curl -fsS http://127.0.0.1:3000/health
```

The service runs as `gateway`, reads the root-protected runtime environment, checks the live database policy before startup, uses a read-only application filesystem and restarts on failure. Releases are root-owned; dependency installation runs unprivileged with lifecycle scripts disabled. `release.sh` rejects a pre-existing release target, verifies content hashes, performs owner migrations separately, switches a managed `current` symlink and reverts the application artifact if startup/liveness fails. It does not undo schema changes. Review backward compatibility and backup state before executing it. Liveness alone is not the full release gate.

## Private HTTPS and firewall

```bash
sudo tailscale cert --cert-file=/etc/cockpit-api-server/tls/fullchain.pem --key-file=/etc/cockpit-api-server/tls/privkey.pem gateway-staging.TAILNET.ts.net
sudo install -m 644 deploy/nginx.conf.example /etc/nginx/sites-available/cockpit-api-gateway
sudoedit /etc/nginx/sites-available/cockpit-api-gateway
# Replace TAILSCALE_VPS_IP and TAILNET. Listen only on the assigned tailnet IP.
sudo ln -s /etc/nginx/sites-available/cockpit-api-gateway /etc/nginx/sites-enabled/cockpit-api-gateway
sudo nginx -t
sudo systemctl reload nginx
ss -ltnp
```

Remove the distribution's default site and any public 80/443 listeners **on this dedicated staging host** before reload. Do not touch unrelated sites on a shared server. Nginx proxies to loopback Node, limits edge requests and simultaneous connections, disables access logs/body/auth logging, buffers/cache/retries, and keeps proxy idle timeouts above the 120-second application deadline. Its allowlist admits tailnet IPs; the tailnet policy further limits identities. Never substitute a wildcard/public listener. Confirm Nginx recovery after reboot once Tailscale has its address; if it cannot bind yet, bring up Tailscale and restart Nginx. No automatic fallback to a public address is allowed.

Edit/install the certificate renewal service and timer, replace its hostname, verify with `systemd-analyze verify`, then `systemctl daemon-reload` and `systemctl enable --now gateway-cert-renew.timer`. Check `systemctl list-timers gateway-cert-renew.timer` and perform a manual service run. Renewal checks daily and reloads Nginx only after a valid config check. Tailscale-issued files require renewal by the operator's automation ([CLI certificate reference](https://tailscale.com/docs/reference/tailscale-cli)).

```bash
sudo ufw status numbered
# Review/remove existing public Gateway allow rules; retain SSH/console recovery.
sudo CONFIRM_PRIVATE_STAGING=yes bash deploy/firewall-staging.sh
sudo ufw status verbose
```

Tailscale manages netfilter and may bypass ordinary UFW paths. UFW is not an alternative to tested tailnet policy and loopback/Tailscale-only listeners. Verify the provider firewall too. From a machine outside the tailnet, connection attempts to the VPS public ports 443, 3000, 62509 and 5432 must fail. From an unauthorized tailnet identity, Gateway HTTPS and Cockpit HTTPS must be denied. No public Gateway endpoint is authorized.

## Migration, provisioning and recovery commands

Execute owner operations in a trusted root shell without tracing/transcripts. No passwords appear in arguments:

```bash
cd /opt/cockpit-api-server/current
sudo node --env-file=/etc/cockpit-api-server/runtime.env --env-file=/etc/cockpit-api-server/admin.env dist/cli.js migrate
# Bootstrap intentionally returns the new key ONCE: capture in trusted tooling,
# deliver securely, and never pipe its raw output into logs or a report.
# Administrative bootstrap/revoke use the same two protected env files.
sudo systemctl restart cockpit-api-gateway
sudo systemctl status cockpit-api-gateway --no-pager
sudo journalctl -u cockpit-api-gateway --since '10 minutes ago' --no-pager
sudo journalctl -u nginx --since '10 minutes ago' --no-pager
sudo systemctl reset-failed cockpit-api-gateway
```

Do not dump service environments, enable debug logs, log Authorization/body content, or share unreviewed logs. On upstream failure, first check Tailscale reachability, Windows sleep/service state and certificate expiry; do not bypass TLS verification or move Cockpit to a public port. On database failure, check restricted grants/TLS and database availability; do not replace runtime with the owner credential.

For application rollback, first confirm the prior artifact is compatible with the current schema, then replace `current` with a symlink to a reviewed prior directory under `/opt/cockpit-api-server/releases`, restart the service, and rerun health/authenticated usage. Use a temporary symlink plus `mv -Tf` as in `release.sh`; never recursively move/delete a calculated release target. No automatic down migration or table reset is provided. For incompatible schema changes, keep traffic disabled and use a reviewed forward fix or restore to a separate Neon branch, then explicitly switch endpoints after validation. Never restore over a populated live database.

## Encrypted backup and disposable restore

Install `pg_service.conf.example` outside the repository as `/etc/cockpit-api-server/pg_service.conf`, mode 600, and fill direct endpoints locally. `gateway_restore` must point at a separate empty disposable branch/database. Keep the age private identity offline or root-readable separately from backups. Use a public recipient in the command, not an encryption password:

```bash
sudo install -m 600 deploy/pg_service.conf.example /etc/cockpit-api-server/pg_service.conf
sudoedit /etc/cockpit-api-server/pg_service.conf
sudo AGE_RECIPIENT=age1_REPLACE_WITH_PUBLIC_RECIPIENT bash deploy/backup.sh
# Copy encrypted artifact AND checksum off-host. Then, on the restore operator host:
sudo CONFIRM_DISPOSABLE_RESTORE=yes AGE_IDENTITY=/secure/offline-age-identity.txt bash deploy/restore-check.sh /var/backups/cockpit-api-server/gateway-TIMESTAMP.dump.age
```

The backup stream is encrypted without a plaintext dump on disk. Restore refuses a nonempty target and uses `--exit-on-error --single-transaction --no-owner --no-acl`, with no `--clean` or database drop ([pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html)). Compare restored row counts and migration checksums with the source, reapply restricted role grants on the disposable target, validate hashes/authentication with the preserved hash secret, then test usage/restart against that target. Record RPO/RTO and only then sign off restoration. Backup existence alone is not a restore test.

## Staging verification gates (all remote gates currently unverified)

Run limited real calls only over the private tailnet. The packaged real-smoke operator script supports private HTTPS DNS names resolving exclusively to Tailscale addresses. It rejects public addresses and requires explicit service-restart authorization. It captures bootstrap credentials in memory, makes two small real requests, checks exact Neon usage, restarts systemd and checks usage again, then revokes only its new key. Run from the VPS with root-protected environments:

```bash
cd /opt/cockpit-api-server/current
sudo env STAGING_GATEWAY_URL=https://gateway-staging.TAILNET.ts.net ALLOW_STAGING_RESTART=yes /usr/bin/node --env-file=/etc/cockpit-api-server/runtime.env --env-file=/etc/cockpit-api-server/admin.env test/neon-real-e2e.cjs
```

| Gate | Required evidence |
| --- | --- |
| HTTPS | Trusted hostname/certificate, tailnet-only DNS route and listener; no insecure client flags |
| Health | Private HTTPS health 200; database preflight PASS separately |
| API keys | Valid key succeeds; missing, invalid, expired and revoked keys rejected |
| JSON / SSE | Real completed JSON and multiple SSE chunks/events through private Nginx |
| Persistence | Exact request IDs/token counts match Neon; unrelated records unchanged |
| Rate / size | 429 and 413; rejected requests never reach mock upstream |
| Disconnect / deadline | Mock upstream aborted; persisted cancelled/timeout states |
| Restart | systemd restart/reboot, authenticated usage retained, Nginx waits for tailnet address |
| Firewall / DB | External and unauthorized-tailnet probes denied; runtime DDL/role escalation denied |
| Restore | Disposable restored branch matches source and supports restricted authenticated usage |
| Secrets | Known credentials absent from logs, headers and error responses; no owner URL in runtime service |

Use isolated disposable PostgreSQL and a mock upstream for failure/load tests (`npm test` from a reviewed source checkout as a non-root user). Do not stress the real Cockpit endpoint. Repeat edge-limit, disconnect and deadline tests through private Nginx on a separate staging mock instance before sign-off; local automated tests do not prove proxy/firewall behavior. The real smoke covers JSON/SSE/persistence/restart, not every gate in the table.

Local verification on 2026-11-16 (Asia/Saigon): restricted Neon login/denials, real JSON/SSE/persistence/restart, Neon mock smoke and 29 automated tests passed. Bash syntax and rendered private Nginx syntax were checked in disposable local containers without host ports or network. VPS systemd, tailnet policy, HTTPS issuance, firewall behavior and backup restore remain unverified. Public deployment is not approved; request/token/concurrency budgets and shared rate limits still need review before broad or multi-instance use.

The older Windows port-3000 development process predates the credential split. Automatic execution review blocked the attempted restart with `blocked by policy`; no process was stopped. The operator must use Ctrl+C in its terminal and run `npm start` from this project before treating that existing instance as restricted. Newly launched verification processes already passed with the restricted login.
