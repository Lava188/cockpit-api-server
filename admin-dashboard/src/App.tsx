import { useEffect } from "react";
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
import { Overview } from "./features/Overview";
import { ErrorState } from "./components/shared";
import { useQueryClient } from "@tanstack/react-query";
function ProtectedShell() {
  const auth = useIsAuthenticated({
    queryOptions: { retry: false, refetchInterval: 60000 },
  });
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
    <Shell />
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
        void queryClient.cancelQueries().then(() => {
          queryClient.removeQueries({
            predicate: (query) =>
              ["categories", "products"].some((resource) =>
                JSON.stringify(query.queryKey).includes(`\"${resource}\"`),
              ),
          });
          void invalidate();
        });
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
