# Task 3.6 — Controlled Telegram Stars pilot

Work started on clean `main` at `e0ef4738540397bc858aadbfb70344a98daf75f8`, three commits ahead of `origin/main`. Owner live acceptance and persistent staging rollout are pending.

## Commercial behavior

- **F24.** Authenticated ordinary Bot API updates and sufficiently complete Stars history produce `TELEGRAM_STARS` facts. The match checks environment, Bot, Buyer, authorized checkout, exact XTR amount, opaque payload, charge identity and provider time. A Customer is resolved after the evidence commits. Late payments and delayed fulfillment keep the original payment time and obligation.
- The database stores one immutable Owner-authorized Bot, Buyer, published Plan Version, Stars ceiling and customer Gateway URL. A unique index and the Commerce lock limit the pilot to one checkout, including under concurrent confirmation and replay. The slot remains used even if the invoice is rejected or never paid. This caps exposure across restarts, including uncertain dispatch. Ordinary checkout defaults to Off. The isolated test Bot, database, Source stock and verification scheme retain their existing restrictions.
- Checkout quotes and reserves through Commerce. Fulfillment uses the original reservation and rechecks catalog, Source and allowance eligibility. It commits a Subscription, allocation, assignment, Restricted key and delivery obligation together. Validity starts at verified payment and expires after the purchased duration. Expired intervals, disabled Customers and disputed or incompatible Sources surface as support cases.
- **F18.** The delivered URL must match the immutable pilot URL and the current `CUSTOMER_GATEWAY_BASE_URL`. The local Windows pilot uses the exact IPv4 loopback listener and port. A remotely accessible customer Gateway requires Owner-approved HTTPS on the configured ingress authority. The customer origin is separate from every approved upstream origin. Commercial custody of the key and Source assignment remains in the established Gateway path.
- Commercial orders use private self-service, generation-bound key recovery, ownership checks, reminders and durable notifications. Delivery follows commit. Recovery can issue five replacements with the existing one-minute cooldown. The previous key is revoked on replacement. Source status in the package view remains informational.

## Polling, evidence and refunds

- **F02 / F08.** The same offset is retried when payment evidence cannot commit. New approvals in a batch with unsettled financial evidence are declined. Failed writes pause payment initiation and cause a delayed retry. Later batches can remain behind that batch, so Telegram’s 10-second deadline can still expire during a sustained outage. A competing poller, webhook or lost database ownership connection stops polling. Resolve ownership and restart. The Admin Pilot status tab shows polling and evidence health.
- **F11.** The ordinary pilot scans at most three 100-entry pages per run and revisits the head. It persists an overlapping transaction boundary and detects a shifted or repeated page before advancing. When the boundary cannot be found, it starts again at the head. The end of a scan reflects the data Telegram returned at that time. Process downtime can exceed Telegram’s update retention window. History depends on available provider records, and an omitted invoice payload cannot by itself establish the order.
- **F12.** The journal preserves matched, replayed, late, unmatched and conflicting evidence. An otherwise consistent history observation with an omitted payload can be completed by a subsequent trusted event. Conflicts block automatic fulfillment. An Admin can schedule an audited **Recheck Stars history** from the head in **Orders & Payments → Telegram → Pilot status**. Reprocessing cannot assign new payment attributes. An unresolved case retains its evidence and requires support. Ask the Buyer to keep the reference and avoid paying again.
- An authenticated Admin can request a refund against an unconflicted verified payment. Intent commits with Audit and immediately fences fulfillment and permanently revokes purchased access. The worker claims one dispatch and passes the original Buyer ID and charge to Telegram. Both provider rejection and uncertain outcomes leave access revoked. An uncertain or interrupted dispatch is never automatically repeated. A successful provider response or matching authoritative refund evidence can confirm the refund. Existing upstream work that already passed the dispatch fence may finish. Neither fulfillment nor refund returns the allowance to inventory.
- Settlement, recovery, reconciliation, notifications, refunds and support continue when intake is Off. Overview reports verified gross commercial payments per canonical fact. Test facts are excluded. Pilot status reports confirmed refunded XTR separately. Provider fees, net proceeds and chargeback completeness are unavailable from the recorded facts.

On 2026-12-07 the provider references confirmed Stars digital-goods invoices use `XTR`, one price item and an empty external provider token. The Bot API expects a pre-checkout answer within 10 seconds and identifies successful payments by Telegram charge ID. Updates are retained for up to 24 hours. History uses an offset and a limit of 1–100 entries. Refund entries reuse the original charge ID. `refundStarPayment` takes the Buyer ID and charge ID, returning true on success. The official guidance requires `/paysupport`. The installed grammY signatures cover these endpoints. Local amount policy cannot guarantee acceptance by Telegram. [Stars guide](https://core.telegram.org/bots/payments-stars) · [Bot API Payments](https://core.telegram.org/bots/api#payments) · [Update retention](https://core.telegram.org/bots/api#getting-updates) · [Bot Developer Terms](https://telegram.org/tos/bot-developers)

## Pilot incident handling

### F25 — Exceptional Stars charges

1. Stop new intake and keep the original Bot and settlement workers running with intake Off. Open **Orders & Payments → Telegram → Payment evidence** and **Checkouts**. Ask the Buyer for their Telegram receipt through `/paysupport` and tell them to avoid paying again. Keep the receipt and support correspondence in the protected incident record. A screenshot or chat message is supporting information only.
2. In **Pilot status** select **Recheck Stars history**. Watch the scan result and compare observations from the same ordinary Bot. Record the observation ID, environment, Bot, charge ID, Buyer, amount, currency, provider timestamp, disposition, any checkout reference, and conflicting rows. Check for an outgoing refund on the same charge before any refund decision. An interrupted or partial history scan leaves the outcome open. If a case needs underlying provider fields, use the read-only ledger query below.
3. Handle the disposition without editing the evidence:

   | Evidence | Action |
   | --- | --- |
   | `REPLAY` of the same charge | Treat it as the existing transaction. Check its current fulfillment and refund state. |
   | `UNKNOWN_CHECKOUT` or an incomplete observation | Wait for trusted evidence to establish the link through the existing matcher. The association can be recovered from a subsequent sufficiently complete provider event. |
   | `ADDITIONAL_PAYMENT` | Track the extra provider charge separately. The checkout refund action targets the matched charge and would address a different obligation. |
   | `CHARGE_CONFLICT`, `EVENT_CONFLICT`, Buyer or amount mismatch, or payment without valid authorization | Preserve every observation and keep the case on hold. Ask the Owner to resolve the disputed facts with authoritative records or request Telegram support for missing or inconsistent provider evidence. |

4. If evidence resolves to an **unconflicted `MATCHED` payment** and the Owner approves a refund, use **Request Stars refund** on that checkout. Check the selected reference and charge privately before confirmation. An exceptional charge without an unconflicted match requires a separate Owner-authorized provider operation. The operator must derive the payer and charge directly from authoritative records for the original Bot and verify prior settlement before requesting approval. Record the authorization and provider outcome in the incident record. If payer, charge or prior settlement remains uncertain, keep the obligation open and seek provider clarification. Telegram makes dispute resolution the seller's responsibility. [Telegram Stars support](https://core.telegram.org/bots/payments-stars#q-how-are-disputes-handled) · [Developer Terms §6.2.1](https://telegram.org/tos/bot-developers#6-2-1-payment-disputes-for-digital-goods-and-services) · [Refund Bot API](https://core.telegram.org/bots/api#refundstarpayment)
5. Preserve provider confirmation if settlement occurs outside Shop TNS. The Bot can store later refund observations, but the checkout projection can confirm them only against the qualifying matched charge. Keep exceptional confirmation in the protected incident record when the projection remains open. Leave the order, claim and fulfillment authority intact. Case-specific settlement outside the normal workflow requires separate authorization and is an activation gate if the Owner has no approved escalation contact or procedure.

For a protected incident review, run the checked pilot inspection in step 5, then open local `psql` from the repository root. Copy the charge ID shown in Admin and run the read-only query. The query also returns the internal observation UUIDs for the incident record. Keep the output out of shared logs and the review ZIP.

```powershell
docker exec -it cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:?}" -d shop_tns_telegram_pilot'
```

```sql
BEGIN READ ONLY;
\prompt 'Telegram charge ID copied from Admin: ' incident_charge
WITH incident AS (
  SELECT m.bot_id, m.charge_id, m.event_key, m.order_id
  FROM public.telegram_payment_observations m
  JOIN public.telegram_live_pilot p ON p.bot_id=m.bot_id
  WHERE current_database()='shop_tns_telegram_pilot' AND m.environment='prod'
    AND m.charge_id=:'incident_charge' AND m.charge_id<>''
)
SELECT DISTINCT 'payment' AS kind, m.recorded_at, to_jsonb(m) AS observation
FROM public.telegram_payment_observations m JOIN incident i ON i.bot_id=m.bot_id
  AND (i.charge_id=m.charge_id OR i.event_key=m.event_key OR i.order_id=m.order_id)
WHERE m.environment='prod'
UNION ALL
SELECT DISTINCT 'refund', r.recorded_at, to_jsonb(r)
FROM public.telegram_refund_observations r JOIN incident i USING (bot_id,charge_id)
ORDER BY recorded_at;
COMMIT;
```

### F26 — Refund outcome and access

| Outcome | Access and obligation | Operator decision |
| --- | --- | --- |
| Confirmed | The Entitlement and Restricted keys stay revoked. Fulfillment stays fenced, the allowance stays allocated or quarantined as applicable, and the original payment remains recorded. | Review the provider confirmation and separate refunded-XTR figure. Notify the Buyer through the approved support channel. |
| Telegram rejected the dispatch | Access stays revoked. The verified payment and rejected intent remain visible in **Checkouts**. A rejection can also occur if the charge was already refunded elsewhere. | Inspect the refund observations and run an audited history recheck before deciding whether the charge is outstanding. A further attempt, compensation or any separately supported service remedy needs explicit Owner approval. |
| Dispatch uncertain or interrupted | Access stays revoked. The paid obligation and unresolved refund intent remain visible. An interrupted dispatch can initially appear as `DISPATCHING` before becoming `UNCERTAIN`. | Keep the case open and allow reconciliation to inspect authoritative refund evidence. An absent record or client timeout is insufficient to authorize another attempt. Escalate if the outcome cannot be verified. |

The purchased start and expiry stay fixed. Automated access restoration is unavailable. Any proposed restoration requires authoritative settlement evidence, separate Owner approval and a supported operation that preserves the original validity. An elapsed interval remains elapsed. The pilot has no approved compensation policy in the repository.

### F27 — Consumed checkout slot

| Situation | Owner action |
| --- | --- |
| Invoice `REJECTED` | Turn intake Off, record the rejection and inspect the checkout and payment evidence. Let the original checkout expire through normal processing. The slot stays used. |
| `DISPATCH_UNCERTAIN` | Turn intake Off. Check the same private chat and checkout for invoice delivery, approval or a charge. Preserve the reservation while there is possible exposure and monitor or recheck Stars history. Ask the Buyer to avoid paying an outstanding invoice. |
| Invoice sent and still unpaid | Turn intake Off and wait for the deadline. An unexposed checkout can expire and release its stock claim. Possible payment exposure remains quarantined for reconciliation. The pilot slot is separate from the stock claim. |
| Backend stops before payment | Restart the same pilot database and Bot with intake Off and verify polling health. Inspect the existing checkout and resume settlement for payments that were already authorized. Leave the original chat invoice alone. |
| Successful payment arrives late | Check Telegram's payment timestamp against the checkout deadline. A timely payment received late may still fulfill within its original validity if the reserved allowance remains eligible. A payment at or after the deadline is preserved for review and cannot enter automatic fulfillment. Use the normal refund path only if the charge is unconflicted and matched and the Owner approves it. |
| Slot used | End invoice attempts for this pilot and keep the database available for settlement. Any later purchase belongs to a separately authorized pilot decision. The current pilot has no reset operation. |

## Windows Owner acceptance

### 1. Environment preparation

Supply the ordinary Bot identity and token, intended Buyer's numeric ID, Owner Admin login and password, protected pilot application secrets, approved terms and support contact, approved XTR amount and duration, eligible supplier allowance and its evidence, upstream HTTPS endpoint, and the Agent model and workload. Record the terms version and who can authorize exceptional settlement. Use the established Docker PostgreSQL service and its durable volume. If the existing service is stopped, start it with `docker compose start postgres` from the repository root.

Check the Git baseline, local container and database roles.

```powershell
Set-Location D:\cockpit-api-server
git status -sb
git rev-parse HEAD
docker compose ps -a postgres
$sql = "SELECT current_database(), current_user; SELECT datname, pg_get_userbyid(datdba) FROM pg_database WHERE datname IN ('shop_tns_staging','shop_tns_telegram_pilot'); SELECT rolname FROM pg_roles WHERE rolname IN ('shop_tns_owner','source_admin','gateway_runtime');"
$sql | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U ${POSTGRES_USER:?} -d postgres'
if ($LASTEXITCODE -ne 0) { throw 'Pilot environment check failed' }
```

### 2. Durable database provisioning

Run the creation commands once, after confirming the pilot database is absent and all three expected roles exist. Stop after any failed command. Keep any existing pilot database and its evidence.

```powershell
'CREATE DATABASE shop_tns_telegram_pilot OWNER shop_tns_owner;' |
  docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U ${POSTGRES_USER:?} -d postgres'
if ($LASTEXITCODE -ne 0) { throw 'Pilot database creation failed' }
'REVOKE ALL ON DATABASE shop_tns_telegram_pilot FROM PUBLIC; GRANT CONNECT ON DATABASE shop_tns_telegram_pilot TO gateway_runtime,source_admin;' |
  docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U ${POSTGRES_USER:?} -d postgres'
if ($LASTEXITCODE -ne 0) { throw 'Pilot database connection grants failed' }
```

Paste this function in each pilot PowerShell session that needs database connections. It loads and validates only the required role URLs before retargeting them in that session. In the administration terminal, run it with `-Migration`. Stop at the first error.

```powershell
function Set-PilotDatabaseTargets([switch]$Migration) {
  Set-Location D:\cockpit-api-server
  $loader = Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1'
  $roles = @{ DATABASE_URL='gateway_runtime'; ADMIN_DATABASE_URL='source_admin' }
  foreach ($name in 'DATABASE_URL','ADMIN_DATABASE_URL','DATABASE_DIRECT_URL') {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
  if ($Migration) {
    $roles['DATABASE_DIRECT_URL'] = 'shop_tns_owner'
    . $loader -Migration | Out-Null
  } else {
    . $loader | Out-Null
    Remove-Item Env:DATABASE_DIRECT_URL -ErrorAction SilentlyContinue
  }
  foreach ($name in $roles.Keys) {
    $parsed = [Uri][Environment]::GetEnvironmentVariable($name)
    $role = ($parsed.UserInfo -split ':', 2)[0]
    if ($parsed.Scheme -notin @('postgresql','postgres') -or $parsed.Host -ne '127.0.0.1' -or
        $parsed.Port -notin @(-1,5432) -or $parsed.AbsolutePath -ne '/shop_tns_staging' -or
        $role -ne $roles[$name] -or $parsed.Query -or $parsed.Fragment) { throw 'Unexpected local database settings' }
    $pilotTarget = [UriBuilder]::new($parsed)
    $pilotTarget.Path = '/shop_tns_telegram_pilot'
    [Environment]::SetEnvironmentVariable($name, $pilotTarget.Uri.AbsoluteUri, 'Process')
  }
}
Set-PilotDatabaseTargets -Migration
Set-Location backend
npm.cmd ci --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw 'Backend dependency installation failed' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Backend build failed' }
node dist/cli.js inspect-local shop_tns_telegram_pilot
if ($LASTEXITCODE -ne 0) { throw 'Pilot database inspection failed' }
node dist/cli.js migrate-local shop_tns_telegram_pilot
if ($LASTEXITCODE -ne 0) { throw 'Pilot migration failed' }
node dist/cli.js pilot-roles
if ($LASTEXITCODE -ne 0) { throw 'Pilot roles failed' }
node dist/cli.js inspect-local shop_tns_telegram_pilot
if ($LASTEXITCODE -ne 0) { throw 'Pilot checkpoint check failed' }
$OutputEncoding = [Text.UTF8Encoding]::new($false)
(Read-Host 'Pilot Admin password' -AsSecureString | ForEach-Object {
  [System.Net.NetworkCredential]::new('', $_).Password
}) | node dist/cli.js pilot-admin '<PILOT_ADMIN_LOGIN>'
if ($LASTEXITCODE -ne 0) { throw 'Pilot Admin setup failed' }
```

The resulting checkpoint must be `047_telegram_settlement_safety.sql`, or `048_procurement_core.sql` once Task 3.7 procurement is applied ([procurement](task-3.7-procurement.md)). Both are accepted; 048 does not change the pilot rules. Keep migration authority in the administration session. Provision private pilot application secrets separately from staging and retain them across restarts. The runtime roles have no direct pilot ledger writes and Gateway runtime lacks settlement authority.

### 3. Backend and Admin startup with intake Off

In a separate Backend runtime terminal, paste the function definition from step 2 and run `Set-PilotDatabaseTargets` without `-Migration`. Keep the database Owner URL in the administration terminal. After retargeting, load the protected pilot values for `API_KEY_HASH_SECRET`, `SOURCE_ENCRYPTION_KEYS`, `SOURCE_ENCRYPTION_VERSION`, `SOURCE_FINGERPRINT_KEY` and `TELEGRAM_BOT_TOKEN` in the runtime session. Confirm the pilot Bot and intended Buyer IDs from trusted records before startup.

```powershell
foreach ($name in 'DATABASE_DIRECT_URL','SOURCE_ADMIN_DATABASE_URL','UPSTREAM_BASE_URL','UPSTREAM_API_KEY','SOURCE_PUBLIC_ORIGINS') {
  Remove-Item "Env:$name" -ErrorAction SilentlyContinue
}
$env:NODE_ENV = 'development'
$env:HOST = '127.0.0.1'
$env:PORT = '3000'
$env:GATEWAY_EXECUTION_MODE = 'commercial'
$env:CUSTOMER_GATEWAY_BASE_URL = 'http://127.0.0.1:3000/v1'
$env:SOURCE_PUBLIC_BASE_URLS = '["https://<APPROVED_UPSTREAM_HOST>/v1"]'
$env:SOURCE_INTERNAL_ENDPOINTS = '[]'
$env:TELEGRAM_BOT_ENVIRONMENT = 'prod'
$env:TELEGRAM_BOT_ENABLED = 'true'
$env:TELEGRAM_TEST_PAYMENTS_ENABLED = 'false'
$env:TELEGRAM_CONTROLLED_LIVE_ENABLED = 'false'
$env:TELEGRAM_BOT_SUPPORT_CONTACT = '<OWNER_APPROVED_SUPPORT_CONTACT>'
Set-Location D:\cockpit-api-server\backend
npm.cmd start
```

In the frontend terminal, start Admin and sign in at `http://127.0.0.1:5173/`. Verify disabled intake in **Orders & Payments → Telegram → Pilot status**.

```powershell
Set-Location D:\cockpit-api-server\frontend
$env:VITE_ADMIN_API_ORIGIN = 'http://127.0.0.1:3000'
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed' }
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Have the intended Buyer open the ordinary private Bot chat using `/start`, so the later identity check can read the chat. Check the approved payment support response by sending `/paysupport` after the scope restart in step 4.

### 4. Real authorized Source and Plan

Publish one XTR Plan Version with inherited model access and a Responses-compatible tier. Use the approved price and duration. The Source must support the purchased interval plus the hold and safety margins. Provision the approved provider, realm and adapter policies in the verified pilot database as the database Owner. Use supplier-backed scope and evidence values. This changes deployment trust configuration only.

```sql
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'shop_tns_telegram_pilot' THEN
    RAISE EXCEPTION 'Unexpected database';
  END IF;
END $$;
INSERT INTO public.source_provider_policies
  (provider, realm, scope_type, max_evidence_age_seconds, safety_margin_seconds, synthetic, enabled)
  VALUES ('<provider>', '<realm>', '<SCOPE_TYPE>', <EVIDENCE_AGE_SECONDS>, <SAFETY_MARGIN_SECONDS>, false, true);
INSERT INTO public.source_adapter_policies (provider, realm, adapter, adapter_version, base_url, enabled)
  VALUES ('<provider>', '<realm>', '<adapter>', <ADAPTER_VERSION>, 'https://<APPROVED_UPSTREAM_HOST>/v1', true);
COMMIT;
```

Use **Source Inventory → Import Source → Validate & Save**, then **Eligibility & history** to declare canonical identity, attach the inherited profile to the version, record commercial permission and Responses evidence, and approve the profile. Import validation and discovery can consume upstream resources and require prior Owner authorization. Verify one distinct eligible allowance in Plan inventory. Keep any allowance used elsewhere out of the pilot. [Inventory operations](task-2.3-source-inventory-model-discovery.md)

In the administration terminal load the pilot key-hash secret, mirror the Gateway and approved endpoint settings from step 3, and keep the Bot and both kinds of intake disabled in that terminal. Set the approved scope once after verifying the inputs. Use a versioned HTTPS terms URL and retain the approved terms with the pilot evidence.

```powershell
$env:TELEGRAM_PILOT_BOT_ID = '<NUMERICAL_BOT_ID>'
$env:TELEGRAM_PILOT_BUYER_ID = '<NUMERICAL_BUYER_ID>'
$env:TELEGRAM_PILOT_PLAN_VERSION_ID = '<PUBLISHED_VERSION_UUID>'
$env:TELEGRAM_PILOT_MAX_STARS = '<OWNER_APPROVED_MAX_XTR>'
$env:TELEGRAM_PILOT_TERMS_URL = 'https://<OWNER_APPROVED_TERMS_HOST>/<TERMS_PATH>'
node dist/cli.js pilot-scope
if ($LASTEXITCODE -ne 0) { throw 'Pilot scope setup failed' }
```

Restart the Backend in the runtime terminal with intake still Off. In the Buyer's private chat, check that `/paysupport` shows the approved support contact and terms.

### 5. F28 — Read-only preflight

Keep intake Off. Use the final review ZIP and the exact settings for the running pilot. Complete all three parts. A missing, stale or mismatched result blocks activation. The preflight uses file checks, database reads and Telegram identity reads. It performs no reservation, invoice, history recheck, Source discovery or inference.

**Verify the reviewed checkout and database.** In the pilot administration terminal, check the baseline and current files. The reviewed Task 3.6 changes are still in the working tree on top of Task 3.5. If the Owner commits the reviewed files later, verify the separately approved commit and the same manifest hashes.

```powershell
Set-Location D:\cockpit-api-server
git status -sb
if ((git rev-parse HEAD) -ne 'e0ef4738540397bc858aadbfb70344a98daf75f8') { throw 'Verify the approved checkout before continuing' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$review = [IO.Compression.ZipFile]::OpenRead('D:\Shop_TNS_Reviews\Shop_TNS_Task_3.6_Review.zip')
try {
  $reader = [IO.StreamReader]::new($review.GetEntry('REVIEW_MANIFEST.json').Open())
  try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
  foreach ($file in $manifest.files.PSObject.Properties) {
    if ($file.Value.taskChange -or $file.Name -match '^(\.gitattributes$|backend/migrations/)') {
      $path = Join-Path (Get-Location).Path $file.Name
      if ((Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash -ne $file.Value.sha256) {
        throw "Review hash mismatch for $($file.Name)"
      }
    }
  }
} finally { $review.Dispose() }
Set-Location backend
$inspection = node dist/cli.js inspect-local shop_tns_telegram_pilot
if ($LASTEXITCODE -ne 0) { throw 'Pilot database inspection failed' }
$pilot = $inspection | ConvertFrom-Json
if ($pilot.database -ne 'shop_tns_telegram_pilot' -or $pilot.checkpoint -notin @('047_telegram_settlement_safety.sql','048_procurement_core.sql')) {
  throw 'Unexpected pilot checkpoint'
}
$inspection
```

`inspect-local` validates the host, port, database, owner, role login identities and migration checksum prefix. Successful pilot Backend startup validates effective runtime privileges. Confirm the running instance from the Owner Admin session and the live Pilot status checks below.

**Verify the ordinary Bot and immutable scope.** In a separate PowerShell session with the same restricted pilot URLs and protected runtime settings as step 3, set the five non-secret scope inputs from step 4. The intended Buyer must have opened the private Bot chat in step 3. This check prints only a success message or the name of the failed check. [Telegram getMe](https://core.telegram.org/bots/api#getme) · [Telegram getChat](https://core.telegram.org/bots/api#getchat)

```powershell
Set-Location D:\cockpit-api-server\backend
@'
import { Bot } from 'grammy'
import { Pool } from 'pg'
import { validateConfig } from './dist/config.js'
import { localMigrationOptions } from './dist/database/migrate-local.js'
let check = 'pilot runtime configuration'
let pool
try {
  const e = process.env
  const config = validateConfig(e)
  if (e.TELEGRAM_CONTROLLED_LIVE_ENABLED !== 'false' ||
      config.TELEGRAM_TEST_PAYMENTS_ENABLED || !config.TELEGRAM_BOT_ENABLED ||
      config.TELEGRAM_BOT_ENVIRONMENT !== 'prod' || !config.TELEGRAM_BOT_SUPPORT_CONTACT ||
      config.GATEWAY_EXECUTION_MODE !== 'commercial') throw new Error()
  localMigrationOptions(e, 'DATABASE_URL', 'shop_tns_telegram_pilot')
  pool = new Pool(localMigrationOptions(e, 'ADMIN_DATABASE_URL', 'shop_tns_telegram_pilot'))
  check = 'ordinary Telegram Bot identity and webhook'
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN, { client: { environment: 'prod', sensitiveLogs: false } })
  const me = await bot.api.getMe(AbortSignal.timeout(5000))
  if (!me.is_bot || String(me.id) !== e.TELEGRAM_PILOT_BOT_ID ||
      (await bot.api.getWebhookInfo(AbortSignal.timeout(5000))).url) throw new Error()
  check = 'authorized private Buyer chat'
  const chat = await bot.api.getChat(e.TELEGRAM_PILOT_BUYER_ID, AbortSignal.timeout(5000))
  if (chat.type !== 'private' || String(chat.id) !== e.TELEGRAM_PILOT_BUYER_ID) throw new Error()
  check = 'immutable scope and unused checkout'
  const { rows: [{ scope, pilot }] } = await pool.query(
    'SELECT public.telegram_live_scope($1) AS scope, public.telegram_pilot_status() AS pilot', [String(me.id)])
  if (!scope || scope.buyer !== String(chat.id) || scope.version !== e.TELEGRAM_PILOT_PLAN_VERSION_ID.toLowerCase() ||
      scope.maxStars !== e.TELEGRAM_PILOT_MAX_STARS || scope.gateway !== config.CUSTOMER_GATEWAY_BASE_URL ||
      scope.terms !== new URL(e.TELEGRAM_PILOT_TERMS_URL).href || pilot?.reserved !== false ||
      pilot?.purchaseLimit !== 1) throw new Error()
  console.log('PASS: ordinary Bot, private Buyer, approved scope and unused checkout')
} catch {
  console.error('FAIL: ' + check)
  process.exitCode = 1
} finally {
  await pool?.end()
}
'@ | node --input-type=module -
if ($LASTEXITCODE -ne 0) { throw 'Bot or scope preflight failed' }
foreach ($route in 'health','ready') {
  Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:3000/$route" -TimeoutSec 5 | Select-Object StatusCode
}
```

**Confirm the remaining live inputs in Admin and the Owner record.**

| Required proof | Where to check |
| --- | --- |
| Correct Owner Admin, polling and disabled intake | Sign in as the pilot Admin and open **Orders & Payments → Telegram → Pilot status**. Require **Controlled intake disabled**, **Polling Healthy**, **Commercial Gateway configured**, **Purchase scope unused**, and a history check newer than the last Backend start without a provider-unavailable state. Fresh history activity ties the running Bot to the qualified pilot scope. In **Checkouts** and **Payment evidence**, resolve any existing live checkout or unexplained live charge before proceeding. |
| Published version, price and duration | In Catalog open the published Plan Version from step 4. Compare its exact UUID, XTR amount and duration with the Owner record. Require a positive price at or below the approved ceiling. |
| One eligible canonical allowance | Plan Inventory shows exactly one distinct commercially available allowance for that version. In **Source Inventory → Eligibility & history**, verify the same version, current approved profile, canonical ID, independence, commercial permission, Responses support and validity through the hold, safety margin and full purchase. Cross-check the actual supplier permission and prior allocations against the Owner's records. |
| Approved upstream and Gateway URL | Confirm the running Backend uses only the exact Owner-approved public HTTPS upstream for this pilot. Compare it with the Source Base URL and registered adapter policy. Verify the immutable customer URL from the scope check and the reachable loopback Backend from the intended Agent machine. Existing Source evidence supplies protocol confidence. |
| Terms, payment support and exceptional settlement | Review the approved versioned terms and privacy information and the Buyer's step 3 `/paysupport` response after scope restart. Confirm the support contact is reachable, knows the F25–F27 procedures and can escalate a case to the Owner. |
| Separate secrets and protected backup | Confirm the protected Owner record identifies the dedicated pilot secret set, original Bot and retained encryption version and material. Confirm a protected backup of the prepared pilot is readable and restore-verified. Record its SHA-256 and location privately before activation. [Backup verification](#12-restart-durability-and-backup) |

### 6. Owner-controlled activation

Only after Owner approval and a green preflight, stop the pilot Backend with Ctrl+C and run the following in its existing runtime terminal. Keep Gateway and Bot settings from step 3.

```powershell
$env:TELEGRAM_CONTROLLED_LIVE_ENABLED = 'true'
npm.cmd start
```

Wait for **Polling Healthy** and **Controlled intake enabled**. From an unlisted account, confirm the approved offer has no payable confirmation. Abort the pilot if the scope or settings differ from preflight.

### 7. Single Stars purchase

From the approved Buyer's private Bot chat, open the approved version, review the terms and confirm once. Check the one invoice's XTR amount. Pay once. Use the original chat and checkout for all follow-up. Follow F27 if dispatch or payment is uncertain.

### 8. Automatic fulfillment and private delivery

Verify a durable `MATCHED` observation and paid checkout, one fulfillment, the original canonical allowance, the purchased validity starting at Telegram payment time, and a single initial Restricted key delivered privately with the approved Gateway URL. Verify the Buyer can see the order and package. Record only non-secret IDs and timestamps in the acceptance record.

### 9. Disable new intake

As soon as the payment evidence is recorded, restart the same pilot Backend with intake Off. If fulfillment or delivery is still pending, continue verification of step 8 after restart using the same checkout and Bot.

```powershell
$env:TELEGRAM_CONTROLLED_LIVE_ENABLED = 'false'
npm.cmd start
```

Keep commercial Gateway execution available for the approved workload and keep the Bot running for support and settlement. Verify **Controlled intake disabled** and healthy polling.

### 10. Codex CLI workload and Usage

Use the Codex CLI over Responses HTTP/SSE and an independently authorized model. Configure the isolated Windows Codex workspace as in the historical runbook, with writable access to the test workspace and the key excluded from tool-shell inheritance. Point Codex at the Gateway URL received in private chat. For the same-PC pilot the configuration is:

```toml
model = "<AUTHORIZED_MODEL_ID>"
model_provider = "shop-tns"

[model_providers.shop-tns]
name = "Shop TNS"
base_url = "http://127.0.0.1:3000/v1"
env_key = "SHOP_TNS_API_KEY"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = false
```

Record `codex.exe --version`. In the isolated Agent terminal, use a masked prompt and run the approved workload. Check the streamed response and continuing conversation, then inspect Usage for the exact Customer, Subscription, Source and allocation. This procedure tests the chosen Agent and Source. [Windows Codex isolation and key handoff](task-1.7-operational-gateway-windows-runbook.md#native-codex-trên-windows) · [Historical internal Agent evidence](task-1.7-operational-acceptance.md) · [Codex provider configuration](https://learn.chatgpt.com/docs/config-file/config-reference)

```powershell
codex.exe --version
$env:SHOP_TNS_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Restricted TNS API Key' -AsSecureString)).Password
codex.exe --cd '<ISOLATED_WORKSPACE>'
```

Ask Codex to read one test file, make a small change, run a harmless local test and continue the conversation. Keep the key in the isolated terminal until step 11.

### 11. Expiry verification

After the recorded expiry, use the same key for a minimal Gateway authentication check. Expect HTTP 401 and no new upstream execution. Remove the key from the Agent environment when finished.

```powershell
try {
  $response = Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:3000/v1/models' -TimeoutSec 5 `
    -Headers @{ Authorization = 'Bearer ' + $env:SHOP_TNS_API_KEY }
  throw "Expected expired-key denial, got HTTP $($response.StatusCode)"
} catch {
  if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) {
    'PASS: expired key denied'
  } else {
    throw 'Expiry check failed or returned an unexpected status'
  }
} finally {
  Remove-Item Env:SHOP_TNS_API_KEY -ErrorAction SilentlyContinue
}
```

### 12. Restart durability and backup

After the workload and expiry check, restart with Off as in step 9. Confirm the same payment observation, paid order, Subscription, fulfillment and Usage records survived. Check that the Bot and support remain available. Use the backup commands below with `shop_tns_telegram_pilot` and restore-verify the protected archive. Retain the original Bot credentials and encryption material together with the Owner's approved incident procedure.

The live private invoice, Stars debit, payment evidence and association, one fulfillment and original allocation, validity, Restricted key and Gateway delivery, self-service, actual forwarding and response, Usage, expiry, public-checkout exclusion and restart durability remain pending Owner verification.

## Backups and separate staging rollout

Persistent staging was last documented at migration 041. With the root private loader in migration mode, build from `backend` and run `node dist/cli.js inspect-local shop_tns_staging`. This reads the actual role, database, loopback port and complete applied checksum prefix. Stop on a mismatch. Keep the existing container and volume. Stop the Backend and workers, create a custom-format dump, record its SHA-256 outside the repository, inspect the restore list and validate a restore into a separate disposable database. Only after Owner approval, run `npm.cmd run migrate:staging`. From 041 it applies 042–047 in order. Re-run the read-only checkpoint, verify restricted startup with Gateway Off and resume monitored operation. On migration error keep the database and backup, inspect the transaction error and checksums, then retry the checked migration after resolving the issue. Use a separate restored copy to assess recovery and retain evidence received after the backup. [Backup procedure](task-2.3-source-inventory-model-discovery.md#owner-acceptance)

Apply the same backup verification to the pilot before and after the purchase, using `shop_tns_telegram_pilot` as the database. Preserve the pilot database, post-payment backup, original Bot credentials and encryption material after expiry or shutdown. Treat payment, fulfillment, refund and support references as private evidence. Keep the Bot available while there are outstanding obligations.

From the repository root, substitute `shop_tns_staging` only for the separately authorized staging backup. Use a protected backup directory outside the repository and a fresh archive name.

```powershell
$database = 'shop_tns_telegram_pilot'
$backupName = "${database}-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
$backupPath = Join-Path '<PROTECTED_BACKUP_DIRECTORY>' $backupName
docker exec cockpit-api-server-postgres-1 sh -c 'set -eu; umask 077; pg_dump -U "${POSTGRES_USER:?}" -d "$1" -Fc -f "/tmp/$2"; pg_restore --list "/tmp/$2" >/dev/null' -- $database $backupName
if ($LASTEXITCODE -ne 0) { throw 'Backup or archive inspection failed' }
docker cp "cockpit-api-server-postgres-1:/tmp/$backupName" $backupPath
if ($LASTEXITCODE -ne 0) { throw 'Backup copy failed' }
Get-FileHash -Algorithm SHA256 -LiteralPath $backupPath
```

Verify a restore with `pg_restore --exit-on-error --no-owner --no-privileges` into a fresh local verification database, with the Bot and Gateway disconnected from it. Compare the migration checkpoint, and for a post-purchase backup compare the payment, fulfillment and refund counts with the backup-time record. Keep the verified archive protected. Remove only the temporary container archive copy after verification.

## Automated verification

The implementation review recorded 17 passed focused Telegram checks, 29 passed focused frontend tests and passing builds. Disposable PostgreSQL, mocked Telegram and a loopback Responses service exercised payment association, fulfillment, delivery, commercial Gateway forwarding, Usage, reconciliation and refunds. The broader Commerce, Subscription, privilege and Gateway startup run returned 91 passes and the same five documented legacy failures. The F25–F28 follow-up changed the runbook only. It checked the PowerShell and Node snippets, exercised the preflight decision logic in six offline mock scenarios, and ran the secret and whitespace checks. The integration suites were carried over from the implementation review. Real Stars, Telegram delivery and actual upstream and Agent behavior require the Owner run.
