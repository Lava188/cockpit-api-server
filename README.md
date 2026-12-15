<p align="center">
  <img src="frontend/src-tauri/icons/128x128.png" width="80" height="80" alt="Shop TNS application icon">
</p>

# Shop TNS

**Centralized subscription management for AI Agents.**

![React](https://img.shields.io/badge/Admin-React-17668a) ![Tauri 2](https://img.shields.io/badge/Desktop-Tauri%202-17668a) ![PostgreSQL](https://img.shields.io/badge/Data-PostgreSQL-17668a)

Shop TNS gives operators one workspace to publish subscription packages, allocate dedicated AI capacity, manage customer access and monitor Gateway usage. Administrators use the same dashboard in the browser and in the Shop TNS Admin desktop client.

**[Desktop downloads](#download-shop-tns-admin)** · **[Dashboard screenshots](#dashboard-screenshots)** · **[Development setup](#development-setup)**

## Product goals

- Manage the lifecycle of AI subscriptions from Catalog publication through expiration and revocation.
- Tie customer access and Gateway usage to the subscription and its dedicated Source.
- Give operators a clear record of fulfillment, access changes and service health.

## Implemented features

| Workspace | Capabilities |
| --- | --- |
| **Catalog** | Organize AI Agents by category and product, configure service tiers and publish versioned subscription packages. |
| **Source Inventory** | Inspect Source credentials by metadata, discover reported models, review compatibility and manage dedicated allocation eligibility. |
| **Customers and subscriptions** | Manage accounts, grant complimentary subscriptions, and allocate eligible inventory automatically or by operator selection. Review effective access, expiry and fulfillment. |
| **API keys and Gateway** | Issue scoped keys with one-time delivery, revoke access, and route authorized requests to eligible AI upstreams when execution is enabled. |
| **Telegram shop** | Browse the Catalog, view owned packages and orders, request a replacement Restricted key, and receive service notices for isolated test purchases and the controlled Stars pilot. Pilot intake defaults to Off. |
| **Operations** | Review Usage Analytics, Execution History, Audit Logs and Settings. |

The [Task 3.6 pilot runbook](docs/task-3.6-commercial-telegram-pilot.md) covers the dedicated Windows database, ordinary Telegram Stars, Owner approval gates and purchased Agent verification. Live acceptance is pending.

## Dashboard screenshots

Screenshots show the current dashboard populated with synthetic demonstration data.

![Overview showing customer, subscription, Source inventory and Gateway usage metrics](docs/assets/dashboard-overview.png)

![Products workspace showing example AI Agent products and Catalog filters](docs/assets/dashboard-catalog.png)

## Download Shop TNS Admin

**[Open GitHub Releases](https://github.com/Lava188/cockpit-api-server/releases)**

The first multi-platform release, **0.2.0**, is proposed. Installer downloads will appear here once a release is published. The Windows and Ubuntu packaging results below are from local **0.1.0** builds.

| Platform | Package | Status |
| --- | --- | --- |
| Windows x64 | NSIS installer (.exe) | Core functionality accepted. Installer verified |
| macOS Apple Silicon | Disk image (.dmg) | Build and native acceptance pending |
| macOS Intel | Disk image (.dmg) | Build and native acceptance pending |
| Ubuntu 24.04 LTS x64 | Debian package (.deb) or AppImage | Packages verified on Ubuntu 24.04. Graphical acceptance pending |

### Install and connect

1. Choose the package for your OS and CPU. Verify its SHA-256 against the release checksum file.
2. Run the installer on Windows, drag **Shop TNS Admin** to **Applications** from the macOS disk image, or install the Debian package with your package manager. On Ubuntu you can also make the AppImage executable and launch it directly.
3. Open **Shop TNS Admin**, enter the authorized Backend HTTPS origin, then select **Test connection → Save and sign in**. For a Backend running on the same machine, select **Local development** and use **http://127.0.0.1:3000**.

The desktop client includes its dashboard assets and uses the operating system’s WebView. It needs an authorized Shop TNS Backend and an Admin account. Node.js, Rust and PostgreSQL are only needed in development or on the server. [Platform prerequisites and installation details](docs/task-2.8-multiplatform-release.md#native-build-and-installation)

## Architecture

```mermaid
flowchart LR
    Web["Web Admin"] --> Backend["NestJS Backend"]
    Desktop["Desktop Admin · Tauri"] --> Backend
    Client["Authorized AI clients"] --> Gateway
    subgraph Server["Shop TNS server"]
        Backend --> DB[("PostgreSQL")]
        Gateway["AI Gateway"] --> DB
    end
    Gateway --> Upstreams["Authorized AI upstreams"]
```

The AI Gateway runs inside the NestJS service alongside the Admin API. Both Admin clients share the React dashboard and API contracts.

| Layer | Technology |
| --- | --- |
| Admin dashboard | React, TypeScript, Vite, Refine, Ant Design, TanStack Query |
| Desktop shell | Tauri 2 and Rust |
| Server | NestJS and Node.js 24 |
| Data | PostgreSQL |

<a name="current-application-layout-and-windows-startup"></a>

## Development setup

Use Node.js 24 and an authorized local Backend configuration. The Windows staging commands below assume the existing PostgreSQL service is running and the Owner-managed environment is configured.

Start the Backend from the repository root in PowerShell:

```powershell
Set-Location backend
npm.cmd ci --ignore-scripts
npm.cmd run start:staging
```

Start the dashboard in a separate terminal from the repository root:

```powershell
Set-Location frontend
npm.cmd ci --ignore-scripts
npm.cmd run dev
```

Open **http://127.0.0.1:5173**. The dashboard proxies Admin requests to **http://127.0.0.1:3000**. Run **npm run build** from **frontend/** to typecheck and package the web dashboard. [Vietnamese operator guide](docs/operator-guide.md) · [Dashboard development](frontend/README.md)

The optional Telegram bot runs in the Backend and is disabled by default. Visitors can browse published packages and Source availability in a private chat without registering. Tasks 3.3 and 3.4 add opt-in test Stars checkout, automatic fulfillment and private delivery of a test-only Restricted key. The isolated test environment uses synthetic stock and Gateway Off. Task 3.5 adds private order and package history, recovery confirmation, support and durable notices. An enabled Bot requires migration 045. Commercial payments remain disabled. [Telegram checkout](docs/task-3.3-telegram-stars-checkout.md) · [Fulfillment and recovery](docs/task-3.4-telegram-fulfillment.md) · [Self-service and notifications](docs/task-3.5-telegram-self-service.md)

## Security and project status

Admin sessions stay in memory. Desktop requests use a scoped native transport with TLS validation. Remote connections require HTTPS. The Gateway starts with execution off. Keep Backend environment files and supplier credentials on the server.

The Admin workflows and Windows desktop core have been exercised on local staging. The Owner accepted Tasks 3.1 and 3.2 for Telegram navigation, Customer identity and Catalog browsing. Task 3.3 has technical acceptance with live payment verification deferred. Task 3.4 technical closeout is committed. Task 3.5 status is **Technically accepted — Live Telegram payment, credential delivery and real AI Agent verification deferred**. Run `npm.cmd run test:telegram` from `backend/` for the isolated PostgreSQL and mocked Telegram acceptance checks. Task 3.6 covers commercial integration, safety requirements and end-to-end verification. Production deployment follows on the roadmap. Task 3.7 adds automated Source procurement: a separate worker process (`npm run procurement:start` from `backend/`, entry `dist/procurement-worker.js`, database role `procurement_worker`) buys from registered suppliers within Admin-approved budgets and periodically re-verifies Source evidence. Set the same `PROCUREMENT_CONNECTORS` on the Backend (Admin quotes) and on the worker. Only a loopback fixture connector exists; real supplier connectors are placeholders that fail closed. [Procurement](docs/task-3.7-procurement.md) [Vietnamese operator guide](docs/operator-guide.md#task-34--cấp-gói-và-gửi-khóa-thử-nghiệm)
