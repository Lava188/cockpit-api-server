import type { AuthProvider } from "@refinedev/core";
import { api, ApiError, errorText } from "../api/client";
import type { Identity, Session } from "../api/contracts";
export const authProvider: AuthProvider = {
  login: async ({ login, password }) => {
    try {
      const session = await api.request<Session>("/admin/auth/login", {
        method: "POST",
        body: { login, password },
        anonymous: true,
      });
      api.setSession(session);
      await api.request<Identity>("/admin/auth/me");
      return { success: true, redirectTo: "/" };
    } catch (error) {
      api.clear();
      return {
        success: false,
        error: { name: "Đăng nhập thất bại", message: errorText(error) },
      };
    }
  },
  logout: async () => {
    try {
      if (api.hasSession())
        await api.request("/admin/auth/logout", { method: "POST" });
      api.clear();
      return { success: true, redirectTo: "/login" };
    } catch (error) {
      return {
        success: false,
        error: { name: "Đăng xuất thất bại", message: errorText(error) },
      };
    }
  },
  check: async () => {
    if (!api.hasSession())
      return { authenticated: false, redirectTo: "/login" };
    try {
      await api.request("/admin/auth/me");
      return { authenticated: true };
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401)
        return { authenticated: false, logout: true, redirectTo: "/login" };
      throw error;
    }
  },
  getIdentity: () => api.request<Identity>("/admin/auth/me"),
  onError: async (error) =>
    error.statusCode === 401
      ? { logout: true, redirectTo: "/login" }
      : { error },
};
