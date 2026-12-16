import { useState } from "react";
import { Button, InputNumber, Select, Space, Table, Tag } from "antd";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../../api/client";
import { connectorsPath, type ConnectorList, type ConnectorSupplier, type Credit,
  type Operation, type Revision } from "../../api/connectors";
import { ErrorState, PageTitle } from "../../components/shared";
import { when } from "../commerce/shared";
import { AccountBindings, ProfileEditor, RevisionApproval, RevisionDiff } from "./ConnectorForms";
import { ConnectorTests } from "./ConnectorTests";
import { ConnectorWallet, WalletListBalance } from "./ConnectorWallet";
import { connectorKey, exactMoney, operations, revisionStatus, segment,
  useConnectorAccounts, useConnectorDetail, useCredit } from "./connectorData";
import { useCatalogData, type CatalogItem, type Supplier } from "./SupplierCatalog";

const base = "/suppliers/connectors";
const supplierPath = (id: string) => base + "/" + segment(id);
const environmentLabels = { FIXTURE: "Thử nghiệm nội bộ", SANDBOX: "Môi trường thử nghiệm", LIVE: "Bán thật" };

interface SupplierRow extends ConnectorSupplier {
  profile?: ConnectorList["items"][number];
}

function CapabilityTags({ revision }: { revision?: Revision | null }) {
  if (!revision) return <>—</>;
  const enabled = (Object.keys(operations) as Operation[]).filter(operation => revision.capabilities[operation]);
  return enabled.length ? <Space size={[0, 4]} wrap>
    {enabled.map(operation => <Tag key={operation}>{operations[operation]}</Tag>)}
  </Space> : <>Chưa có khả năng được khai báo</>;
}

function CurrentRevision({ row }: { row: SupplierRow }) {
  const revision = row.profile?.latest;
  const approval = revision?.approvals[row.environment];
  const detail = useConnectorDetail(revision && !approval?.read && !approval?.create ? row.profile?.id : undefined);
  if (!revision) return row.purchaseMode === "API" ? <>Chưa có cấu hình</> : <>—</>;
  const reviews = detail.isError ? undefined : detail.data?.reviews;
  return <>#{revision.revision} · {detail.isFetching && !reviews ? "Đang tải trạng thái…"
    : revisionStatus(revision, row.environment, reviews)}</>;
}

function shopLink(url: string | null | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

function estimate(item: CatalogItem | undefined, quantity: number | null, credit?: Credit) {
  if (!item || !quantity || !Number.isSafeInteger(quantity) || quantity < item.minQuantity || quantity > item.maxQuantity) return null;
  const price = item.native ?? item;
  if (price.unitMinor === null || !/^\d+$/.test(price.unitMinor)) return null;
  let remaining = BigInt(price.unitMinor) * BigInt(quantity);
  if (price.currency === "VND" && price.minorScale === 0) return remaining.toString();
  if (!credit?.native || credit.native.currency !== price.currency || credit.native.scale !== price.minorScale) return null;
  let cost = 0n;
  for (const lot of credit.lots) {
    if (remaining === 0n) break;
    if (!/^\d+$/.test(lot.remainingNativeMinor) || !/^\d+$/.test(lot.remainingVnd)) return null;
    const available = BigInt(lot.remainingNativeMinor);
    if (available === 0n) continue;
    const take = remaining < available ? remaining : available;
    cost += (take * BigInt(lot.remainingVnd) + available - 1n) / available;
    remaining -= take;
  }
  return remaining === 0n ? cost.toString() : null;
}

function WalletEstimate({ walletId, item, quantity }: { walletId: string; item?: CatalogItem; quantity: number | null }) {
  const wallet = useCredit(walletId);
  const value = estimate(item, quantity, wallet.isError ? undefined : wallet.data);
  return <>{value === null ? "Chưa đủ dữ liệu để ước tính" : exactMoney(value, 0, "VND")}</>;
}

export function ManualChecklist({ supplier, catalog, walletId }: { supplier: ConnectorSupplier; catalog?: Supplier; walletId?: string }) {
  const [sku, setSku] = useState<string>();
  const [quantity, setQuantity] = useState<number | null>(1);
  const item = catalog?.items.find(row => row.code === sku);
  const price = item?.native ?? item;
  const url = shopLink(catalog?.websiteUrl);
  const estimated = estimate(item, quantity);
  return <section className="surface commerce-section connector-panel" aria-label="Mua thủ công có hướng dẫn">
    <h2>Mua thủ công có hướng dẫn</h2>
    <ol className="connector-checklist">
      <li>Nhà cung cấp <strong>{supplier.name}</strong></li>
      <li>
        <Select className="connector-select" aria-label="Mặt hàng hoặc SKU" placeholder="Chọn mặt hàng hoặc SKU"
          options={catalog?.items.map(row => ({ label: row.code + " – " + row.title, value: row.code })) ?? []}
          value={sku} onChange={value => {
            setSku(value);
            setQuantity(catalog?.items.find(row => row.code === value)?.minQuantity ?? 1);
          }} notFoundContent="Chưa có mặt hàng đã ghi nhận" />
      </li>
      <li>Số lượng <InputNumber aria-label="Số lượng" min={item?.minQuantity ?? 1} max={item?.maxQuantity}
        precision={0} value={quantity} onChange={setQuantity} /></li>
      <li>Giá gần nhất <strong>{price ? exactMoney(price.unitMinor, price.minorScale, price.currency) : "Chưa có dữ liệu"}</strong>
        {item && <> · {when(item.lastSeenAt)}</>}</li>
      <li>Ước tính VND <strong>{estimated !== null ? exactMoney(estimated, 0, "VND")
        : item && walletId ? <WalletEstimate walletId={walletId} item={item} quantity={quantity} />
          : "Chưa đủ dữ liệu để ước tính"}</strong></li>
      <li>{url ? <a href={url} target="_blank" rel="noopener noreferrer">Mở trang nhà cung cấp</a>
        : "Chưa có địa chỉ trang nhà cung cấp."} Kiểm tra giá và tự hoàn tất đơn trên trang của nhà cung cấp.</li>
      <li><Link to="/suppliers?tab=manual#supplier-catalog">Ghi nhận mua thủ công</Link></li>
    </ol>
  </section>;
}

function ProfilePanel({ detail, edit }: { detail: NonNullable<ReturnType<typeof useConnectorDetail>["data"]>; edit: (document: object) => void }) {
  const [selected, setSelected] = useState<string>();
  const [comparing, setComparing] = useState(false);
  const revision = detail.revisions.find(row => row.id === selected) ?? detail.revisions[0];
  const { environment } = detail.supplier;
  if (!revision) return <ErrorState error={new Error("Cấu hình không có phiên bản.")} />;
  return <section className="surface commerce-section connector-panel" aria-label="Phiên bản cấu hình">
    <h2>Phiên bản cấu hình</h2>
    <Space wrap className="connector-actions">
      <Button type="primary" onClick={() => edit(revision.document)}>Tạo phiên bản mới</Button>
      <Button disabled={detail.revisions.length < 2} onClick={() => setComparing(true)}>So sánh</Button>
    </Space>
    <Table size="small" rowKey="id" dataSource={detail.revisions} scroll={{ x: 820 }} columns={[
      { title: "Phiên bản", dataIndex: "revision" },
      { title: "Trạng thái", render: (_, row) => revisionStatus(row, environment, detail.reviews) },
      { title: "Mã băm", render: (_, row) => <code title={row.digest}>{row.digest.slice(0, 12)}</code> },
      { title: "Người tạo", render: (_, row) => <code>{row.createdBy}</code> },
      { title: "Thời điểm", render: (_, row) => when(row.createdAt) },
      { title: "Thao tác", render: (_, row) => <Button size="small" type={row.id === revision.id ? "primary" : "default"}
        aria-pressed={row.id === revision.id} onClick={() => setSelected(row.id)}>
        {row.id === revision.id ? "Đang chọn" : "Chọn phiên bản " + row.revision}</Button> },
    ]} />
    <CapabilityTags revision={revision} />
    {comparing && <RevisionDiff revisions={detail.revisions} close={() => setComparing(false)} />}
    <ConnectorTests key={"test-" + revision.id} revision={revision} environment={environment}
      accounts={detail.accounts} bindings={detail.bindings} />
    <RevisionApproval key={"approval-" + revision.id} revision={revision} environment={environment} />
    <AccountBindings key={"binding-" + revision.id} detail={detail} revision={revision} />
  </section>;
}

function SupplierDetail({ row, catalog, wallets }: {
  row: SupplierRow; catalog?: Supplier; wallets: { id: string; label: string }[];
}) {
  const navigate = useNavigate();
  const profile = useConnectorDetail(row.profile?.id);
  const [editor, setEditor] = useState<{ document?: object }>();
  const [selectedWallet, setSelectedWallet] = useState<string>();
  const walletId = wallets.find(wallet => wallet.id === selectedWallet)?.id ?? wallets[0]?.id;
  const automatic = profile.data?.bindings.some(binding => binding.state === "ACTIVE" && binding.scope === "CREATE" &&
    profile.data?.revisions.some(revision => revision.id === binding.revisionId && revision.approvals[row.environment].create));
  return <>
    <Link to={base}>← Danh sách nguồn</Link>
    <PageTitle title={row.name} description={environmentLabels[row.environment] + " · " + (row.purchaseMode === "API" ? "Tự động API" : "Thủ công")}
      action={automatic && !profile.isError && <Link to="/suppliers#procurement-purchase">Mở luồng mua tự động</Link>} />
    {profile.isError ? <ErrorState error={profile.error} retry={() => void profile.refetch()} />
      : profile.data ? <ProfilePanel detail={profile.data} edit={document => setEditor({ document })} />
        : row.profile ? <p role="status">Đang tải cấu hình…</p> : row.purchaseMode === "API" &&
        <section className="surface commerce-section connector-panel">
          <h2>Phiên bản cấu hình</h2>
          <p>Nhà cung cấp chưa có cấu hình kết nối. Tạo phiên bản, kiểm tra kết nối bằng tên tham chiếu khoá trên máy chủ,
            rồi duyệt quyền đọc và gắn tài khoản trước khi lấy báo giá qua cấu hình này.</p>
          <Button type="primary" onClick={() => setEditor({})}>Tạo phiên bản mới</Button>
        </section>}
    {editor && <ProfileEditor supplierId={row.id} detail={profile.data} initial={editor.document} close={() => setEditor(undefined)}
      done={() => navigate(supplierPath(row.id), { replace: true })} />}
    {walletId && <section className="surface commerce-section connector-panel" aria-label="Ví coin">
      <h2>Ví coin</h2>
      {wallets.length > 1 && <Select className="connector-select" aria-label="Ví của tài khoản" value={walletId}
        options={wallets.map(wallet => ({ value: wallet.id, label: wallet.label }))} onChange={setSelectedWallet} />}
      <ConnectorWallet key={walletId} id={walletId} />
    </section>}
    <ManualChecklist supplier={row} catalog={catalog} walletId={walletId} />
  </>;
}

export function SupplierConnectors() {
  const { supplierId } = useParams();
  const query = useQuery({
    queryKey: [...connectorKey(), "list"],
    queryFn: ({ signal }) => api.request<ConnectorList>(connectorsPath, { signal }),
  });
  const catalog = useCatalogData();
  const accounts = useConnectorAccounts();
  const catalogById = new Map((catalog.isError ? [] : catalog.data?.suppliers ?? []).map(supplier => [supplier.id, supplier]));
  const rows: SupplierRow[] = query.isError || !query.data ? [] : [
    ...query.data.items.map(profile => ({ ...profile.supplier, profile })),
    ...query.data.suppliersWithoutProfile.map(supplier => ({ ...supplier, purchaseMode: "API" as const })),
    ...Array.from(catalogById.values()).filter(supplier => supplier.purchaseMode === "MANUAL"),
  ].sort((left, right) => left.name.localeCompare(right.name, "vi"));
  const wallets = (row: SupplierRow) => Array.from(new Map((accounts.isError ? [] : accounts.data?.accounts ?? [])
    .filter(account => account.supplier === row.code)
    .map(account => [account.walletId, { id: account.walletId, label: account.wallet }])).values());
  const row = rows.find(item => item.id === supplierId);
  return <>
    {!row && <PageTitle title="Kết nối nguồn" description="Cấu hình kết nối, quản lý ví coin và chuẩn bị mua từ nhà cung cấp."
      action={<Link to="/suppliers">Nhà cung cấp</Link>} />}
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
    {catalog.isError && <ErrorState error={catalog.error} retry={() => void catalog.refetch()} />}
    {accounts.isError && <ErrorState error={accounts.error} retry={() => void accounts.refetch()} />}
    {query.isPending ? <p role="status">Đang tải danh sách nguồn…</p> : !query.isError && (supplierId
      ? row ? <SupplierDetail key={row.id} row={row} catalog={catalogById.get(row.id)} wallets={wallets(row)} />
        : <p>{catalog.isPending ? "Đang tải nhà cung cấp…" : "Không tìm thấy nhà cung cấp."} <Link to={base}>Danh sách nguồn</Link></p>
      : <section className="surface commerce-section" aria-label="Danh sách nguồn">
        <h2>Danh sách nguồn</h2>
        <Table size="small" rowKey="id" dataSource={rows} scroll={{ x: 1040 }}
          locale={{ emptyText: catalog.isPending ? "Đang tải nhà cung cấp…" : "Chưa có nhà cung cấp." }}
          columns={[
            { title: "Nhà cung cấp", render: (_, item) => <Link to={supplierPath(item.id)}>{item.name}</Link> },
            { title: "Chế độ", render: (_, item) => item.purchaseMode === "API" ? "Tự động API" : "Thủ công" },
            { title: "Phiên bản hiện tại", render: (_, item) => <CurrentRevision row={item} /> },
            { title: "Khả năng", render: (_, item) => <CapabilityTags revision={item.profile?.latest} /> },
            { title: "Tài khoản", render: (_, item) => item.profile?.activeBindings ? `Đã gắn ${item.profile.activeBindings} tài khoản` : "Chưa gắn" },
            { title: "Số dư ví coin", render: (_, item) => accounts.isError ? "Chưa tải được số dư" : accounts.isPending
              ? "Đang tải…" : wallets(item).length ? wallets(item).map(wallet =>
                <WalletListBalance key={wallet.id} id={wallet.id} label={wallet.label} />) : "Chưa có ví" },
          ]} />
      </section>)}
  </>;
}
