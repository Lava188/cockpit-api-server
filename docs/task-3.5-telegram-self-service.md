# Task 3.5 — Customer Self-service and Notifications

The ordinary pilot now shares these self-service and notification paths. See [Task 3.6](task-3.6-commercial-telegram-pilot.md) for the commercial scope and pending live verification.

Started on clean `main` at the Task 3.4 technical closeout `61e956d5e8f7ea7274f21f6f1899421d60ab8ce8`. The source baseline was migration 043. Persistent staging was last documented at 041. Its current checkpoint was outside the scope of verification.

**Technically accepted — Live Telegram payment, credential delivery and real AI Agent verification deferred**. Commercial payments remain disabled.

## Telegram self-service

The Vietnamese private-chat menu offers **Mua gói AI Agent**, **Gói của tôi**, **Đơn hàng của tôi**, **Hướng dẫn sử dụng** and **Hỗ trợ khách hàng**. Existing commands remain available. Package and order screens use deterministic pagination by creation time and ID. Package filters reflect the Subscription lifecycle. Package detail shows validity, remaining time, Source and key condition, Gateway mode and the existing read-only effective access assessment. Source and key metadata are redacted for the Buyer. Time displays use Vietnam time.

The adapter checks trusted Telegram sender and private chat identity. Database projections independently join the Telegram Customer mapping and active Customer and scope Telegram purchases to the original Buyer, Bot and test environment. An unlinked Buyer can browse their own checkout before payment without creating a Customer or invoice. That checkout and its resulting Commerce Order occupy one history entry. Unrelated Admin orders and synthetic fixture purchases stay outside the Telegram order list. Historical and complimentary packages use the Catalog records and validity already stored for those entitlements. Order links come from existing authorized Telegram purchases only.

Orders retain exact amount and currency, purchased duration and Tier snapshot. Migration 044 snapshots product and plan names at new checkout creation. Records created earlier display the available Catalog names with a fallback note. Payment, fulfillment and credential delivery appear separately. A paid exception instructs the Buyer to avoid paying again and provides support using the customer-facing reference. Support uses the configured contact and `/paysupport`. The Codex CLI guide follows the verified internal HTTP/SSE Responses configuration and model selection constraints. Test packages cannot run inference and require Gateway Off. The configured URL is identified as a configuration value. Owner control of the commercial Gateway URL remains F18. [Internal Codex evidence](task-1.6-real-native-agent-acceptance.md)

The reissue button is available for eligible fulfilled purchases. A five-minute signed confirmation binds the specific order reference, Buyer, Bot, environment and expected key generation. Under the Commerce lock, the database checks ownership and the current generation before invoking Task 3.4 recovery. The existing one-minute cooldown, five replacement generations, and attempt fencing still apply. The inline action and `/recover <reference>` open the same owned-order warning and confirmation. The command without a reference lists recent paid references and links to order history. Paginated orders and packages cover earlier purchases beyond its five suggestions. Plaintext remains confined to the protected credential delivery flow.

## Notifications and reminders

PostgreSQL records notices in the transaction that records payment evidence, a terminal fulfillment outcome or the credential delivery result. Repeat updates deduplicate on Order, notice kind and event discriminator. Checkout identity fixes the intended private recipient and Bot. The new worker replaces inline payment notices. Old payment evidence is excluded from backfill because the earlier handler may already have sent it. Uncertain or failed credential events are generation-specific. New fulfillment and credential results continue using the established Task 3.4 worker and protected message path.

Every five seconds the test poller can send up to five notices. Each claim locks a bounded set of due rows with `SKIP LOCKED`, revalidates usefulness and records a fenced send attempt before the Bot API call. Telegram acceptance records a message ID. A known rejection ends the notice except for explicit rate limits, which may retry up to three attempts with bounded backoff. Timeouts, unknown outcomes and abandoned in-flight attempts terminate as uncertain. This avoids automatic duplicates after an ambiguous external send. Acceptance indicates Bot API receipt. The ledger contains event references and outcome metadata only.

The Owner-adjustable `telegram_reminder_policy` table uses minimum purchased duration in seconds. Policy changes affect new schedules. Defaults apply at one day (6h and 1h), three and seven days (24h and 1h), and 30 days (3d and 24h). Durations below one day receive only the expiry event by default. The disposable 20-minute demo uses a local 10-minute and 2-minute policy. Fulfillment schedules only thresholds after creation and start. On recovery after downtime, the latest useful due reminder can send before actual expiry. Expiry notices are useful for 24 hours after expiry. Revocation, disabled access and the optional Buyer preference suppress relevant notices. The preference controls upcoming reminders. Payment obligations and the expiry status stay visible.

## Admin and privileges

**Orders & Payments → Telegram** shows checkout outcomes and notification metadata. An authenticated Admin can schedule an eligible isolated-test fulfillment retry after resolving the underlying exception. The request carries the failed lease identity. PostgreSQL revalidates canonical payment plus ledger evidence, customer ownership and status, the original claim, compatibility and the remaining paid interval. The request clears only eligible retry state and writes audit in the same transaction. The existing worker owns fulfillment and revalidates again. A stale request, conflict, elapsed interval or unusable reserved Source keeps the order in Needs Attention.

Migration 044 adds the notice ledger, preference and policy, checkout label snapshots, bounded worker operations and scoped Admin/customer projections. Runtime roles receive explicit function permissions. Notification tables and internal helpers are private to the database owner. Gateway and PUBLIC have no new Telegram access. Startup validates migration checksums, table and function privilege expectations and active triggers. Historical migrations 001–043 and Git attributes are retained.

## Focused final correction

- **F20** routes both customer entry points through the same signed five-minute confirmation. A command with an owned eligible reference opens the warning. Confirmation checks the Buyer and the current generation before the existing key operation runs.
- **F21** keeps Source status independent of Gateway access. For a fulfilled package, the read checks the exact owned assignment from the receipt. For older packages it uses recorded Entitlement-to-assignment history or an owned assignment whose current reviewed profile identifies the exact Plan Version for an unambiguous historical package. A Source already dedicated to another purchase is excluded. The view reports known disabled, ended or expired Sources as unavailable and unverified associations as unknown. The Gateway authorization path is unchanged.
- Local verification records show 044 applied to disposable PostgreSQL. Migration 045 updates the existing read function in place and preserves 044 byte-for-byte. The Source projection reports status for display. Gateway authorization and canonical allocation remain with the existing domain logic.

**Deferred** F22 covers event identity for a separate terminal fulfillment exception after Admin retry. F23 covers reminder scheduling for historical and manual grants. F24 covers explicit commercial integration for payments, fulfillment, self-service and notifications.

## Technical acceptance and follow-ups

The reviewer inspected the refreshed archive, verified its 263 entries and 31 changed-file hashes, and reviewed the F20 and F21 source and test assertions. Automated execution results come from the recorded implementation runs. Live Stars, protected Telegram credential delivery and real AI Agent verification remain deferred.

Task 3.6 covers commercial integration and safety requirements as well as end-to-end verification. Commercial authority, terms, support and refund handling remain open. F02 covers production polling recovery and health. F08 covers evidence persistence and pre-checkout availability. F09 covers the local Stars amount ceiling and provider rejection handling. F11 covers historical Stars reconciliation pagination. F12 covers explicit payment conflict resolution. F17 covers the final commercial key recovery policy. The one-minute cooldown and five-replacement limit continue to apply in isolated tests. F18 covers the authoritative Customer Gateway Base URL. F07 stock query contention and F19 worker retry fairness remain operational backlog.

F05 and F06 add visible duration and product context to the existing Catalog hierarchy. F15 adds audited Admin retry and F16 adds pagination.

### Representative safe transcripts

> **Đơn hàng của tôi**<br>
> Đơn hàng: Đã thanh toán<br>
> Thanh toán: Đã thanh toán<br>
> Cấp gói: Cần hỗ trợ<br>
> Gửi khóa: Chưa bắt đầu<br>
> Vui lòng không thanh toán lại cho đơn này. Dùng /paysupport nếu cần kiểm tra.

> **Gói của tôi**<br>
> Trạng thái gói: Đang trong thời hạn<br>
> Gói thử nghiệm · Chưa hỗ trợ suy luận AI.<br>
> Gateway: Đang tắt.<br>
> Khóa giới hạn: …1234abcd · Lần cấp 1<br>
> **Cấp lại API Key** · **Hướng dẫn sử dụng**

> Cấp lại API Key cho đơn 0123456789ABCDEF0123? Khóa cũ sẽ bị thu hồi ngay và công cụ đang dùng khóa cũ sẽ cần cấu hình lại. Thời hạn gói giữ nguyên.<br>
> **Xác nhận cấp lại** · **Quay lại**

## Final correction verification

Backend `npm.cmd run test:telegram` builds the Backend and passed 14 checks on disposable PostgreSQL with mocked Telegram. Coverage includes command confirmation, wrong Buyer, stale and concurrent presses, recovery limits, historical Source status and upgrade from the applied 044 checksum to 045. The restricted Gateway role still cannot run the package projection. Secret and Git whitespace checks passed.

## Original Task 3.5 verification

- Backend `npm.cmd run test:telegram` passed 13 checks. This includes populated 042→043→044 upgrade, repeat migration, runtime privilege checks, private Telegram navigation, paid and unpaid history, expired/revoked/historical packages, fenced key reissue, bounded notices and Admin recovery.
- Backend `npm.cmd run accept:telegram -- --verify` passed with disposable PostgreSQL, an Admin session, synthetic stock, Gateway Off and both Telegram Admin read endpoints. Telegram transport stayed disabled for this launcher check.
- Frontend `npm.cmd run build` passed. `npm.cmd test -- src/features/commerce/identifiers.test.tsx src/api/client.test.ts` passed 28 tests. Vite reported its chunk-size warning and JSDOM reported stylesheet parsing warnings.
- The configuration-free Commerce, Subscription authorization, privilege and Gateway startup comparison returned 91 passes and the same five legacy failures on the Task 3.4 baseline and Task 3.5 candidate. The underlying assertions cover extra fields in an old checkout snapshot, direct Source table access, and a stale migration-range message. Two parent tests inherit the failures.
- The operational Gateway, Source allocation, Subscription Catalog and upgrade run passed 25 checks. One Gateway fixture expired during the slow initial parallel run. Its isolated rerun passed all 11 checks on both baseline and candidate.
- Repository secret scan, Git whitespace checks and byte-for-byte comparison of migrations 001–043 and `.gitattributes` passed.
