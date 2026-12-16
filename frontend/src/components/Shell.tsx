import { useGetIdentity, useLogout } from "@refinedev/core";
import { App, Breadcrumb, Button, Layout, Menu, Tooltip } from "antd";
import {
  AppstoreOutlined,
  ApartmentOutlined,
  InboxOutlined,
  TagsOutlined,
  DashboardOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  LogoutOutlined,
  FolderOutlined,
  ShoppingOutlined,
  TeamOutlined,
  CloudServerOutlined,
  BarChartOutlined,
  FileSearchOutlined,
  SettingOutlined,
  KeyOutlined,
  SolutionOutlined,
  ShopOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router";
import type { Identity } from "../api/contracts";
import { api, errorText } from "../api/client";
import { desktop } from "../platform/desktop";
import { codeLabel, text } from "../text";
const operationLabels: Record<string, string> = { usage: "Sử dụng & lượt chạy", audit: "Nhật ký quản trị", settings: "Cài đặt" };
const commerceLabels: Record<string, string> = {
  orders: "Đơn hàng & thanh toán", customers: "Khách hàng", subscriptions: "Gói đăng ký", keys: "Khóa API",
};
export function Shell() {
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const location = useLocation(),
    navigate = useNavigate(),
    identity = useGetIdentity<Identity>({ queryOptions: { queryKey: ["admin-identity", api.sessionRevision()] } }),
    logout = useLogout(),
    { message } = App.useApp();
  const catalogLabels: Record<string, string> = {
    categories: "Danh mục", products: "Sản phẩm", tiers: "Cấp dịch vụ", plans: "Gói dịch vụ & giá",
  };
  const [, section, module, record] = location.pathname.split("/");
  const catalog = section === "catalog" && catalogLabels[module];
  const supply = section === "sources" ? "Kho nguồn" : section === "suppliers" ? "Nhà cung cấp" : undefined;
  const connectors = section === "suppliers" && module === "connectors";
  const commerce = commerceLabels[section];
  const operations = operationLabels[section];
  return (
    <Layout className="app-layout">
      <a className="skip-link" href="#main" onClick={desktop ? (event) => {
        event.preventDefault();
        document.getElementById("main")?.focus();
      } : undefined}>
        Chuyển đến nội dung chính
      </a>
      <Layout.Sider
        theme="light"
        width={246}
        collapsedWidth={64}
        collapsed={collapsed}
        breakpoint="md"
        onBreakpoint={(broken) => {
          setNarrow(broken);
          setCollapsed(broken);
        }}
        trigger={null}
        className="sidebar"
        id="admin-sidebar"
      >
        <div className="brand">
          <b>TN</b>
          {!collapsed && (
            <div>
              {text.brand}<small>{text.admin}</small>
            </div>
          )}
        </div>
        <nav aria-label="Điều hướng quản trị">
          <Menu
            mode="inline"
            triggerSubMenuAction="click"
            selectedKeys={[connectors ? "suppliers/connectors" : catalog ? module : supply || commerce || operations ? section : "overview"]}
            defaultOpenKeys={["catalog"]}
            onClick={({ key }) => {
              navigate(key === "overview" ? "/" : (["sources", "suppliers", "suppliers/connectors"].includes(key) || Object.hasOwn(commerceLabels, key) ||
                Object.hasOwn(operationLabels, key)) ? `/${key}` : `/catalog/${key}`);
              if (narrow) setCollapsed(true);
            }}
            items={[
              {
                type: "group",
                label: "Không gian quản trị",
                children: [
                  {
                    key: "overview",
                    icon: <DashboardOutlined aria-hidden="true" />,
                    label: "Tổng quan",
                  },
                ],
              },
              {
                type: "group",
                label: "Kinh doanh",
                children: [
                  {
                    key: "catalog",
                    popupClassName: "admin-menu-popup",
                    icon: <FolderOutlined aria-hidden="true" />,
                    label: "Danh mục kinh doanh",
                    children: [
                      {
                        key: "categories",
                        icon: <AppstoreOutlined aria-hidden="true" />,
                        label: "Danh mục",
                      },
                      { key: "products", label: catalogLabels.products, icon: <InboxOutlined aria-hidden="true" /> },
                      { key: "tiers", label: catalogLabels.tiers, icon: <ApartmentOutlined aria-hidden="true" /> },
                      { key: "plans", label: catalogLabels.plans, icon: <TagsOutlined aria-hidden="true" /> },
                    ],
                  },
                  {
                    key: "orders", label: "Đơn hàng & thanh toán",
                    icon: <ShoppingOutlined aria-hidden="true" />,
                  },
                ],
              },
              {
                type: "group",
                label: "Khách hàng",
                children: [
                  {
                    key: "customers", label: "Khách hàng",
                    icon: <TeamOutlined aria-hidden="true" />,
                  },
                  { key: "subscriptions", icon: <SolutionOutlined aria-hidden="true" />, label: "Gói đăng ký" },
                  { key: "keys", icon: <KeyOutlined aria-hidden="true" />, label: "Khóa API" },
                ],
              },
              {
                type: "group",
                label: "Nguồn cung",
                children: [
                  {
                    key: "sources", label: "Kho nguồn",
                    icon: <CloudServerOutlined aria-hidden="true" />,
                  },
                  { key: "suppliers", icon: <ShopOutlined aria-hidden="true" />, label: "Nhà cung cấp" },
                  { key: "suppliers/connectors", label: "Kết nối nguồn" },
                ],
              },
              {
                type: "group",
                label: "Vận hành",
                children: [
                  {
                    key: "usage", label: operationLabels.usage,
                    icon: <BarChartOutlined aria-hidden="true" />,
                  },
                  { key: "audit", label: operationLabels.audit, icon: <FileSearchOutlined aria-hidden="true" /> },
                  { key: "settings", label: operationLabels.settings, icon: <SettingOutlined aria-hidden="true" /> },
                ],
              },
            ]}
          />
        </nav>
        <div className="sidebar-footer">
          <Tooltip title={identity.data?.display_name || identity.data?.login || "Quản trị viên"}>
            <span className="sidebar-avatar"><UserOutlined aria-hidden="true" /></span>
          </Tooltip>
          {!collapsed && (
            <div className="sidebar-user">
              <strong>{identity.data?.display_name || identity.data?.login || "Quản trị viên"}</strong>
              <small>{identity.data ? codeLabel(identity.data.role) : "Đang tải tài khoản…"}</small>
            </div>
          )}
        </div>
      </Layout.Sider>
      <Layout>
        <Layout.Header className="app-header">
          <div>
            <Button
              aria-label={collapsed ? "Mở rộng thanh điều hướng" : "Thu gọn thanh điều hướng"}
              aria-expanded={!collapsed}
              aria-controls="admin-sidebar"
              type="text"
              icon={
                collapsed ? (
                  <MenuUnfoldOutlined aria-hidden="true" />
                ) : (
                  <MenuFoldOutlined aria-hidden="true" />
                )
              }
              onClick={() => setCollapsed(value => !value)}
            />
            <Breadcrumb
              items={
                catalog
                  ? [
                      { title: "Danh mục kinh doanh" },
                      { title: catalog },
                      {
                        title:
                          record
                            ? "Chi tiết"
                            : undefined,
                      },
                    ].filter((i) => i.title)
                  : supply ? [{ title: "Nguồn cung" }, { title: supply },
                    ...(connectors ? [{ title: "Kết nối nguồn" }, ...(record ? [{ title: "Chi tiết" }] : [])]
                      : module ? [{ title: "Chi tiết" }] : [])]
                    : commerce ? [
                      ...(section === "customers" ? [] : [{ title: section === "orders" ? "Kinh doanh" : "Khách hàng" }]),
                      { title: commerce }, ...(module ? [{ title: "Chi tiết" }] : []),
                    ] : operations ? [{ title: "Vận hành" }, { title: operations }, ...(module ? [{ title: "Chi tiết" }] : [])]
                      : [{ title: "Không gian quản trị" }, { title: "Tổng quan" }]
              }
            />
          </div>
          <Button
            icon={<LogoutOutlined aria-hidden="true" />}
            aria-label="Đăng xuất"
            loading={logout.isPending}
            onClick={() =>
              logout.mutate(undefined, {
                onSuccess: (r) => {
                  if (!r.success)
                    message.error(r.error?.message || "Đăng xuất thất bại. Hãy thử lại.");
                },
                onError: (e) => message.error(errorText(e)),
              })
            }
          >
            <span className="logout-label">Đăng xuất</span>
          </Button>
        </Layout.Header>
        <main id="main" tabIndex={-1} className="workspace">
          <Outlet />
        </main>
      </Layout>
    </Layout>
  );
}
