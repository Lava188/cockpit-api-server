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
} from "@ant-design/icons";
import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router";
import type { Identity } from "../api/contracts";
import { api, errorText } from "../api/client";
import { desktop } from "../platform/desktop";
const operationLabels: Record<string, string> = { usage: "Usage & Executions", audit: "Audit Logs", settings: "Settings" };
const commerceLabels: Record<string, string> = {
  orders: "Orders & Payments", customers: "Customers", subscriptions: "Subscriptions", keys: "API Keys",
};
export function Shell() {
  const [collapsed, setCollapsed] = useState(false);
  const location = useLocation(),
    navigate = useNavigate(),
    identity = useGetIdentity<Identity>({ queryOptions: { queryKey: ["admin-identity", api.sessionRevision()] } }),
    logout = useLogout(),
    { message } = App.useApp();
  const catalogLabels: Record<string, string> = {
    categories: "Categories", products: "Products", tiers: "Service Tiers", plans: "Plans & Pricing",
  };
  const [, section, module, record] = location.pathname.split("/");
  const catalog = section === "catalog" && catalogLabels[module];
  const supply = section === "sources" ? "Source Inventory" : section === "suppliers" ? "Suppliers" : undefined;
  const commerce = commerceLabels[section];
  const operations = operationLabels[section];
  return (
    <Layout className="app-layout">
      <a className="skip-link" href="#main" onClick={desktop ? (event) => {
        event.preventDefault();
        document.getElementById("main")?.focus();
      } : undefined}>
        Skip to main content
      </a>
      <Layout.Sider
        theme="light"
        width={228}
        collapsedWidth={60}
        collapsed={collapsed}
        breakpoint="md"
        onBreakpoint={setCollapsed}
        trigger={null}
        className="sidebar"
      >
        <div className="brand">
          <b>TN</b>
          {!collapsed && (
            <div>
              Shop TNS<small>Administration</small>
            </div>
          )}
        </div>
        <Menu
          mode="inline"
          triggerSubMenuAction="click"
          inlineCollapsed={collapsed}
          selectedKeys={[catalog ? module : supply || commerce || operations ? section : "overview"]}
          defaultOpenKeys={["catalog"]}
          onClick={({ key }) =>
            navigate(key === "overview" ? "/" : (["sources", "suppliers"].includes(key) || Object.hasOwn(commerceLabels, key) ||
              Object.hasOwn(operationLabels, key)) ? `/${key}` : `/catalog/${key}`)
          }
          items={[
            {
              type: "group",
              label: "Workspace",
              children: [
                {
                  key: "overview",
                  icon: <DashboardOutlined aria-hidden="true" />,
                  label: "Overview",
                },
              ],
            },
            {
              type: "group",
              label: "Commerce",
              children: [
                {
                  key: "catalog",
                  icon: <FolderOutlined aria-hidden="true" />,
                  label: "Catalog",
                  children: [
                    {
                      key: "categories",
                      icon: <AppstoreOutlined aria-hidden="true" />,
                      label: "Categories",
                    },
                    { key: "products", label: catalogLabels.products, icon: <InboxOutlined aria-hidden="true" /> },
                    { key: "tiers", label: catalogLabels.tiers, icon: <ApartmentOutlined aria-hidden="true" /> },
                    { key: "plans", label: catalogLabels.plans, icon: <TagsOutlined aria-hidden="true" /> },
                  ],
                },
                {
                  key: "orders", label: "Orders & Payments",
                  icon: <ShoppingOutlined aria-hidden="true" />,
                },
              ],
            },
            {
              type: "group",
              label: "Customers",
              children: [
                {
                  key: "customers", label: "Customers",
                  icon: <TeamOutlined aria-hidden="true" />,
                },
                { key: "subscriptions", label: "Subscriptions" },
                { key: "keys", label: "API Keys" },
              ],
            },
            {
              type: "group",
              label: "Supply",
              children: [
                {
                  key: "sources", label: "Source Inventory",
                  icon: <CloudServerOutlined aria-hidden="true" />,
                },
                { key: "suppliers", label: "Suppliers" },
              ],
            },
            {
              type: "group",
              label: "Operations",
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
        <div className="sidebar-footer">
          <Tooltip title={identity.data?.display_name || "Administrator"}>
            <span>
              {collapsed
                ? "Admin"
                : identity.data?.display_name ||
                  identity.data?.login ||
                  "Administrator"}
            </span>
          </Tooltip>
          {!collapsed && (
            <small>{identity.data?.role || "Identity loading"}</small>
          )}
        </div>
      </Layout.Sider>
      <Layout>
        <Layout.Header className="app-header">
          <div>
            <Button
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              type="text"
              icon={
                collapsed ? (
                  <MenuUnfoldOutlined aria-hidden="true" />
                ) : (
                  <MenuFoldOutlined aria-hidden="true" />
                )
              }
              onClick={() => setCollapsed((v) => !v)}
            />
            <Breadcrumb
              items={
                catalog
                  ? [
                      { title: "Catalog" },
                      { title: catalog },
                      {
                        title:
                          record
                            ? "Detail"
                            : undefined,
                      },
                    ].filter((i) => i.title)
                  : supply ? [{ title: "Supply" }, { title: supply }, ...(module ? [{ title: "Detail" }] : [])]
                    : commerce ? [
                      ...(section === "customers" ? [] : [{ title: section === "orders" ? "Commerce" : "Customers" }]),
                      { title: commerce }, ...(module ? [{ title: "Detail" }] : []),
                    ] : operations ? [{ title: "Operations" }, { title: operations }, ...(module ? [{ title: "Detail" }] : [])]
                      : [{ title: "Workspace" }, { title: "Overview" }]
              }
            />
          </div>
          <Button
            icon={<LogoutOutlined aria-hidden="true" />}
            loading={logout.isPending}
            onClick={() =>
              logout.mutate(undefined, {
                onSuccess: (r) => {
                  if (!r.success)
                    message.error(r.error?.message || "Logout failed. Retry.");
                },
                onError: (e) => message.error(errorText(e)),
              })
            }
          >
            Log out
          </Button>
        </Layout.Header>
        <main id="main" tabIndex={-1} className="workspace">
          <Outlet />
        </main>
      </Layout>
    </Layout>
  );
}
