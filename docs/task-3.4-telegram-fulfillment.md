# Task 3.4 — Automated Telegram fulfillment and key delivery

Implementation starts at Task 3.3 commit `30e90c05d588e48a46e72acf6388c9f0a701fe4f` on `main`. Live Stars verification is deferred. Task 3.4 is pending Owner review. Persistent staging was last confirmed at 041 and was outside this implementation's test scope.

## Payment and fulfillment

The existing Telegram poller commits verified payment observations before acknowledging payment updates. Checkout maintenance resolves the Buyer to the existing Customer or creates the Customer, then attaches the canonical payment fact and immutable event. The payment record survives a disabled Customer or a fulfillment exception.

The fulfillment loop runs under the trusted test Bot identity, independently of payment association and Stars history reads. It claims up to five due orders per pass. PostgreSQL serializes claims and writes with the Commerce advisory lock. A two-minute lease fences obsolete attempts after restart. Database errors use bounded backoff and at most eight attempts. Expired intervals, disabled parties, lost compatibility, inconsistent reservations and payment conflicts expose safe reasons for review.

The worker validates the test Bot, private Buyer, Customer association, checkout, immutable purchased terms, timely verified fact and matching ledger event. An adverse observation on the same checkout, provider charge or event identity blocks automatic fulfillment. The original Task 3.3 treatment of an otherwise identical history event with an omitted payload is preserved. F12 conflict resolution remains a commercial launch gate.

Migration 043 extends `commerce_fulfill_scoped` while preserving its previous entry points. The shared writer checks the reserved profile and credential revision, Source status, approved endpoint and protocol evidence, canonical allowance, ownership, and sufficient validity. Within one transaction it writes the existing assignment, entitlement, Restricted API key hash and Commerce fulfillment receipt. The original claim becomes allocated. The entitlement starts at the verified Stars event timestamp and expires exactly one purchased duration later. A deferred validity check protects the commit boundary. The Commerce uniqueness constraints and lease fencing keep replay on the same Order, allowance, entitlement and initial key. An independent purchase gets its own allowance, entitlement and Restricted key.

## Credential delivery

`ApiKeysRepository.generate()` produces a securely random plaintext key and its normal keyed hash. The database transaction commits the hash and a pending delivery obligation together with the Subscription. Only the caller that receives a successful commit for a newly created generation has plaintext. Before sending, it verifies the current key, active Customer and entitlement, Source assignment, payment state and original Bot and Buyer. It records a send attempt and then calls Telegram outside the database transaction. The Bot sends Vietnamese plain text to the original private chat, with a customer-facing order reference, terms, dates, a configured Gateway Base URL, key and guidance. Test messages clearly indicate Gateway Off and test-only access.

| Delivery state | Operational meaning |
| --- | --- |
| Pending | A generation committed and awaits authorization to send. |
| Sending | The send fence committed. A send may be underway or its result may be missing. |
| Accepted by Telegram | The Bot API returned a message identifier and the database recorded it. Customer reading is unconfirmed. |
| Failed | Telegram explicitly rejected the send. |
| Uncertain | A timeout, unknown outcome or expired send fence left the outcome unconfirmed. |
| Recovery required | The generation remained pending past its handoff window. A replacement requires the Buyer. |

Each key generation has at most one send attempt. If the process restarts before sending or loses the database acknowledgment, the stale state advances after one minute. The worker never resends a credential or automatically rotates a key after an ambiguous outcome. If the Gateway Base URL is missing or matches an approved upstream URL, credential delivery waits for explicit recovery after configuration is corrected. No plaintext key or upstream credential is written to the delivery ledger, operational reason or Admin projection.

The original Buyer can run `/recover` in the private chat to find recent paid references, then `/recover <reference>` to request a replacement. The database checks the original Bot, Buyer, Customer and paid package. It applies a one-minute cooldown after the last resolved send, caps replacements at five per Order and deduplicates the Telegram command across workers. The existing restricted reissue writer revokes the previous generation and creates the successor atomically with its delivery obligation. The Subscription, validity interval, allocation and payment stay attached to the original purchase. A disabled Customer, expired or revoked Subscription, or conflicting evidence blocks recovery. These operations resolve F13 without a recoverable key store.

## Isolation and operations

Migration 043 resolves F14 through the additive Telegram order constraint and delivery provenance check. Test checkout and fulfillment require the IPv4-loopback `shop_tns_telegram_test` database. The test Bot requires Gateway Off even after checkout initiation is switched off. Reservation and pre-checkout use the standard compatibility and inventory ranking in its synthetic scope, and the test stock is absent from the public stock count. An Order or payment from the 042 path can still be read. A historical test claim against ordinary stock requires review because it cannot be converted to a synthetic allocation. The Gateway's paid execution and effective-access boundaries exclude Telegram test purchases even under other execution modes. Synthetic payment facts remain outside commercial revenue.

Both startup validators check the 043 checksum, object ownership, restricted table ACLs, definer status and search paths. The Admin database role can execute scoped operations. The Gateway and PUBLIC receive no delivery or payment authority. The current Admin endpoints expose fulfillment and credential outcomes in **Orders & Payments → Telegram**, with links to existing Customer, Subscription, Source and key metadata. Ordinary order and allocation views consume the same receipt and show the Telegram delivery state when available.

The Owner can inspect cases in Admin and keep payment evidence intact while investigating. Terminal exceptions have no bypass action. Commercial payments stay disabled pending real payment and delivery verification, approved terms, support, refund and compensation handling, and reconciliation. F02, F05, F06, F07, F08, F09 and F11 remain in the backlog. Task 3.5 can link to the existing purchase and key-generation records for package menus and notifications. Task 3.6 covers live end-to-end product acceptance.

## Review and rollout

Run `npm.cmd run test:telegram` in `backend/` for the disposable PostgreSQL demonstration with mocked Telegram transport. It exercises the real worker, Commerce writer, Restricted key verifier, delivery and recovery. The optional `npm.cmd run accept:telegram -- --verify` checks the isolated launcher, roles, Admin login, synthetic stock and Gateway Off. The Owner can review source and automated evidence without another Test Server login. Optional Admin UI review can use synthetic data in isolation. Live Stars and AI Agent checks remain deferred.

The Telegram suite passed 11 checks, including a populated 042-to-043 upgrade, concurrent workers and Nest polling through successful delivery and explicit recovery. The operational Gateway, Source allocation, Subscription catalog and upgrade regressions passed 33 checks. Focused Web Admin tests passed 16 checks and both application builds passed. A Commerce, Gateway startup, privilege and Subscription authorization comparison without root private configuration produced 91 passes and the same five failures on Task 3.3 and Task 3.4, including two parent tests. The three failing assertions cover an older checkout snapshot, a direct Source table permission and an earlier migration-range error string. The ZIP manifest records the commands and the initial workspace run separately.

For a later Owner-approved staging rollout, follow the checked 041 or 042 to 043 procedure in the operator guide. [Owner migration procedure](operator-guide.md#owner-nâng-cấp-staging-lên-043-sau-khi-duyệt)
