import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import {
  Refine,
  useInvalidateAuthStore,
  useIsAuthenticated,
} from "@refinedev/core";
import routerProvider from "@refinedev/react-router";
import { Alert, App, Button, ConfigProvider, Result, Spin } from "antd";
import viVN from "antd/locale/vi_VN";
import "dayjs/locale/vi";
import { Navigate, Outlet, Route, Routes } from "react-router";
import { authProvider } from "./providers/auth";
import { dataProvider } from "./providers/data";
import { api } from "./api/client";
import { theme } from "./theme";
import { Shell } from "./components/Shell";
import { Login } from "./features/Login";
import { Categories } from "./features/Categories";
import { ProductDetail, Products } from "./features/catalog/Products";
import { ServiceTiers } from "./features/catalog/Tiers";
import { PlanDetail, Plans } from "./features/catalog/Plans";
import { catalogKey } from "./features/catalog/queries";
import { CustomerDetail, Customers } from "./features/commerce/Customers";
import { SubscriptionDetail, Subscriptions } from "./features/commerce/Subscriptions";
import { ApiKeys, KeyDetail } from "./features/commerce/Keys";
import { OrderDetail, OrdersAndPayments, PaymentDetail } from "./features/commerce/Orders";
import { commerceKey } from "./features/commerce/data";
import { Overview } from "./features/Overview";
import { operationsKey } from "./features/operations/data";
import { sourceKey } from "./features/sources/data";
import { ErrorState } from "./components/shared";
import { useQueryClient } from "@tanstack/react-query";

const UsageAndExecutions = lazy(() => import("./features/operations/Usage").then(module => ({ default: module.UsageAndExecutions })));
const ExecutionRecord = lazy(() => import("./features/operations/Usage").then(module => ({ default: module.ExecutionRecord })));
const AuditLogs = lazy(() => import("./features/operations/Audit").then(module => ({ default: module.AuditLogs })));
const AuditRecord = lazy(() => import("./features/operations/Audit").then(module => ({ default: module.AuditRecord })));
const OperationalSettings = lazy(() => import("./features/operations/Settings").then(module => ({ default: module.OperationalSettings })));
const SourceDetail = lazy(() => import("./features/sources/Inventory").then(module => ({ default: module.SourceDetail })));
const SourceInventory = lazy(() => import("./features/sources/Inventory").then(module => ({ default: module.SourceInventory })));
const SupplierConnectors = lazy(() => import("./features/sources/SupplierConnectors").then(module => ({ default: module.SupplierConnectors })));

const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
const reducedMotionTheme = { ...theme, token: { ...theme.token, motion: false } };
const subscribeMotionPreference = (listener: () => void) => {
  motionPreference.addEventListener("change", listener);
  return () => motionPreference.removeEventListener("change", listener);
};
const prefersReducedMotion = () => motionPreference.matches;

const subscribeSession = (listener: () => void) => api.subscribe(listener);
const sessionRevision = () => api.sessionRevision();

function ProtectedShell() {
  const revision = useSyncExternalStore(subscribeSession, sessionRevision);
  const hasSession = api.hasSession();
  const auth = useIsAuthenticated({
    queryOptions: { enabled: hasSession, retry: false, refetchInterval: 60000 },
  });
  if (!hasSession) return <Navigate to="/login" replace />;
  // R7 (QA5-01): once the session was confirmed, a later check that fails with anything but 401 (backend down, 5xx,
  // transport loss) keeps the Shell mounted and shows a banner; open forms keep their state. A 401 clears the session
  // in the API client and still logs out. Only a first check that fails shows the error page.
  const degraded = auth.isError && auth.data?.authenticated === true;
  if (auth.isError && !degraded)
    return (
      <div className="route-loading">
        <ErrorState error={auth.error} retry={() => void auth.refetch()} />
      </div>
    );
  if (auth.isPending || (auth.isFetching && !auth.data?.authenticated))
    return (
      <div className="route-loading">
        <Spin />
        <p role="status">Đang kiểm tra phiên đăng nhập…</p>
      </div>
    );
  return auth.data?.authenticated ? (
    <>
      {degraded && (
        <Alert banner type="warning" className="session-check-banner" role="alert"
          message="Chưa kiểm tra lại được phiên đăng nhập vì API quản trị đang lỗi. Trang và các biểu mẫu đang mở được giữ nguyên; thao tác ghi có thể thất bại cho đến khi API hoạt động lại."
          action={<Button size="small" onClick={() => void auth.refetch()} loading={auth.isFetching}>Thử lại</Button>} />
      )}
      <Suspense fallback={<div className="route-loading" role="status"><Spin /> Đang tải trang quản trị…</div>}>
        <Shell key={revision} />
      </Suspense>
    </>
  ) : (
    <Navigate to="/login" replace />
  );
}
function SessionBoundary() {
  const invalidate = useInvalidateAuthStore();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      api.subscribe(() => {
        // Discard data belonging to the previous administrator session.
        const revision = api.sessionRevision();
        const previousSession = {
          predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
            (queryKey[0] === catalogKey || queryKey[0] === sourceKey || queryKey[0] === commerceKey || queryKey[0] === operationsKey || queryKey[0] === "admin-identity") &&
            Number(queryKey[1]) < revision,
        };
        void queryClient.cancelQueries(previousSession);
        queryClient.removeQueries(previousSession);
        void invalidate();
      }),
    [invalidate, queryClient],
  );
  return <Outlet />;
}
export function DashboardApp() {
  const reduceMotion = useSyncExternalStore(subscribeMotionPreference, prefersReducedMotion);
  return (
    <ConfigProvider theme={reduceMotion ? reducedMotionTheme : theme} locale={viVN}>
      <App>
        <Refine
          authProvider={authProvider}
          dataProvider={dataProvider}
          routerProvider={routerProvider}
          resources={[
            {
              name: "categories",
              list: "/catalog/categories",
              show: "/catalog/categories/:id",
            },
            { name: "products", list: "/catalog/products", show: "/catalog/products/:productId" },
            { name: "service-tiers", list: "/catalog/tiers" },
            { name: "plans", list: "/catalog/plans", show: "/catalog/plans/:planId" },
            { name: "executions", list: "/usage", show: "/usage/executions/:executionId" },
            { name: "audit", list: "/audit", show: "/audit/:auditId" },
            { name: "settings", list: "/settings" },
          ]}
          options={{
            disableTelemetry: true,
            reactQuery: {
              clientConfig: {
                defaultOptions: {
                  queries: { retry: false, refetchOnWindowFocus: true },
                },
              },
            },
          }}
        >
          <Routes>
            <Route element={<SessionBoundary />}>
              <Route path="/login" element={<Login />} />
              <Route element={<ProtectedShell />}>
                <Route index element={<Overview />} />
                <Route
                  path="catalog/categories/:id?"
                  element={<Categories />}
                />
                <Route path="catalog/products" element={<Products />} />
                <Route path="catalog/products/:productId" element={<ProductDetail />} />
                <Route path="catalog/tiers" element={<ServiceTiers />} />
                <Route path="catalog/plans" element={<Plans />} />
                <Route path="catalog/plans/:planId" element={<PlanDetail />} />
                <Route path="customers" element={<Customers />} />
                <Route path="customers/:customerId" element={<CustomerDetail />} />
                <Route path="subscriptions" element={<Subscriptions />} />
                <Route path="subscriptions/:customerId/:subscriptionId" element={<SubscriptionDetail />} />
                <Route path="keys" element={<ApiKeys />} />
                <Route path="keys/:customerId/:keyId" element={<KeyDetail />} />
                <Route path="orders" element={<OrdersAndPayments />} />
                <Route path="orders/:orderId" element={<OrderDetail />} />
                <Route path="orders/payments/:paymentId" element={<PaymentDetail />} />
                <Route path="sources" element={<SourceInventory />} />
                <Route path="sources/:sourceId" element={<SourceDetail />} />
                <Route path="suppliers" element={<SourceInventory suppliers />} />
                <Route path="suppliers/connectors/:supplierId?" element={<SupplierConnectors />} />
                <Route path="usage" element={<UsageAndExecutions />} />
                <Route path="usage/executions/:executionId" element={<ExecutionRecord />} />
                <Route path="audit" element={<AuditLogs />} />
                <Route path="audit/:auditId" element={<AuditRecord />} />
                <Route path="settings" element={<OperationalSettings />} />
                <Route
                  path="*"
                  element={
                    <Result
                      status="404"
                      title="Không tìm thấy trang"
                      subTitle="Chọn một mục trong thanh điều hướng để tiếp tục."
                    />
                  }
                />
              </Route>
            </Route>
          </Routes>
        </Refine>
      </App>
    </ConfigProvider>
  );
}
