import { useEffect, useSyncExternalStore } from "react";
import {
  Refine,
  useInvalidateAuthStore,
  useIsAuthenticated,
} from "@refinedev/core";
import routerProvider from "@refinedev/react-router";
import { App, ConfigProvider, Result, Spin } from "antd";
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
import { Overview } from "./features/Overview";
import { ErrorState } from "./components/shared";
import { useQueryClient } from "@tanstack/react-query";

const subscribeSession = (listener: () => void) => api.subscribe(listener);
const sessionRevision = () => api.sessionRevision();

function ProtectedShell() {
  const revision = useSyncExternalStore(subscribeSession, sessionRevision);
  const auth = useIsAuthenticated({
    queryOptions: { retry: false, refetchInterval: 60000 },
  });
  if (!api.hasSession()) return <Navigate to="/login" replace />;
  if (auth.isError)
    return (
      <div className="route-loading">
        <ErrorState error={auth.error} retry={() => void auth.refetch()} />
      </div>
    );
  if (auth.isPending)
    return (
      <div className="route-loading">
        <Spin />
        <p role="status">Checking session…</p>
      </div>
    );
  return auth.data?.authenticated ? (
    <Shell key={revision} />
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
            (queryKey[0] === catalogKey || queryKey[0] === "admin-identity") &&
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
  return (
    <ConfigProvider theme={theme}>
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
                <Route
                  path="*"
                  element={
                    <Result
                      status="404"
                      title="Page unavailable"
                      subTitle="Use the workspace navigation to open an available module."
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
