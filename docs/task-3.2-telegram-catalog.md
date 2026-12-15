# Task 3.2 — Telegram Catalog and Customer Experience

Starting checkpoint on `main` was the Owner-accepted Task 3.1 commit `dc40da159536bd13d8d4ee891f7e95c48166a58b`. Task 3.2 is pending Owner acceptance.

## Customer flow

In a private chat, open `/start` or `/menu` and choose **🛒 Mua gói AI Agent**. The bot shows Categories → Products → Service Tiers → Plans → package detail. Each list displays up to six choices at a time and retains each hierarchy level. Back and home are available from the catalog. Returning from package detail opens the first page for its tier. The bot normally edits the same Telegram message and limits replacement replies for inaccessible messages.

Plan buttons show the exact published Stars price and current availability. Package detail shows the exact duration, the configured tier or product description when present, and how a dedicated package will work once purchasing and delivery are available. The purchase action rechecks the selected version and stock and displays that payment is unavailable. Stock can change between views. Retired and replaced versions prompt the visitor to reopen the catalog.

## Data and permissions

- Catalog rows come from the existing hierarchy. The shop shares the Admin current-version predicate and uses `subscription_models_available` for inherited and historical explicit model rights. Active Catalog entities with a current paid XTR subscription version can appear even when stock is zero. Drafts, retired versions, legacy Credit plans and zero-price versions are excluded. The operational checkout contract rejects zero-price purchases.
- Availability uses `commerce_public_stock`, the same PostgreSQL quote used by Admin Plan inventory, with the approved public HTTPS endpoint policy used by commercial checkout. Admin inventory can also be queried with the broader operational endpoint policy. The quote applies the existing checkout window, recorded Source evidence, canonical allowance deduplication, existing claims, and allocation history. Telegram displays only the availability boolean. Catalog browsing works with Gateway Off, makes no upstream requests, and creates no claims.
- Callbacks carry compact entity IDs and page offsets. Each selection rechecks the hierarchy or the exact published version. Callback payloads contain no price, stock quantity or credentials. Database failures produce a temporary-unavailability message. Visiting the shop reads an existing Customer link and blocks disabled linked Customers. The bot stores no visitor profile or browsing history.
- F01 extends the Admin and Gateway effective privilege validators to migration 041 whenever its ledger record or table is present. Enabled Telegram requires both on Admin startup. The validators check the recorded checksum, table owner, two permitted Admin SELECT and INSERT columns, column grant options, dangerous table privileges, and the absence of Gateway and PUBLIC access. Historical 040 databases can still start with Telegram disabled. The existing provisioning grants already match the policy. Schema, migrations and grants scripts require no changes.

## Automated verification

| Command | Result |
| --- | --- |
| `npm.cmd run test:telegram` | Backend build and both Telegram test entries passed. The PostgreSQL test exercised actual Admin and Gateway roles, Catalog and stock changes, safe callback handling, and read-only row snapshots. |
| `node --test --test-concurrency=1 test/gateway-startup.test.cjs test/subscription-catalog.test.cjs` | 45 entries passed on disposable PostgreSQL. |
| `npm.cmd run check:secrets` and `git diff --check` | Passed. Migrations 001–041 and their Git attributes matched the starting checkpoint. |

## Owner verification and roadmap

The acceptance check uses the existing Windows staging runtime and real Telegram bot. Restart the Backend, compare one published package with Admin, and confirm one Admin Catalog name change appears when reopening Telegram. The automated tests use disposable PostgreSQL and mocked Telegram API calls. [Staging startup and smoke test](operator-guide.md#task-32--kiểm-tra-danh-mục-telegram)

Task 3.3 covers checkout, Source reservation and Telegram Stars payment. A first-time Buyer needs a reservation before a Customer exists, and a verified payment must remain durable if later Customer resolution or fulfillment fails. Task 3.4 covers automated fulfillment and key delivery, Task 3.5 covers Customer self-service and notifications, and Task 3.6 covers end-to-end acceptance. Production VPS deployment is Task 4. Automated Source procurement was moved into Task 3.7 ([procurement](task-3.7-procurement.md)).

The deferred findings remain F02 for Telegram polling recovery and operational health, F03 for durable payment processing and transaction-level idempotency, and F04 for safe staging migration commands.
