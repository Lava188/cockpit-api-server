import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

export const desktop = isTauri();
export const localOrigin = "http://127.0.0.1:3000";

interface Profile { origin: string; revision: number }
export type Health = "reachable" | "readiness_unavailable";

const failures: Record<string, string> = {
  invalid_origin: "Nhập địa chỉ máy chủ HTTPS hoặc HTTP loopback, chỉ gồm giao thức, tên máy chủ và cổng nếu có.",
  unreachable: "Không kết nối được máy chủ. Hãy kiểm tra địa chỉ và tình trạng máy chủ rồi thử lại.",
  tls: "Không xác minh được chứng chỉ hoặc quá trình bắt tay TLS. Hãy kiểm tra tên máy chủ và chuỗi chứng chỉ.",
  invalid_response: "Máy chủ trả về phản hồi không được hỗ trợ. Hãy kiểm tra địa chỉ máy chủ Shop TNS.",
  backend_unavailable: "Máy chủ trả về lỗi. Hãy kiểm tra quá trình khởi động máy chủ và PostgreSQL rồi thử lại.",
  redirect: "Máy chủ đã chuyển hướng yêu cầu. Hãy nhập trực tiếp địa chỉ đích.",
  profile_changed: "Kết nối máy chủ đã thay đổi. Hãy mở lại ứng dụng và đăng nhập lại.",
  unsupported_request: "Yêu cầu nằm ngoài phạm vi API quản trị của ứng dụng máy tính.",
  local: "Không thể đọc hoặc lưu cấu hình kết nối.",
};

export function connectionError(error: unknown) {
  return typeof error === "string" && Object.hasOwn(failures, error)
    ? failures[error]
    : "Không thể hoàn tất yêu cầu qua kết nối của ứng dụng máy tính. Hãy thử lại.";
}

let profile: Promise<Profile> | undefined;
export function connectionProfile() {
  // Keep the WebView bound to this revision until it reloads after a server switch.
  return profile ??= invoke<Profile>("connection_profile").catch((error: unknown) => {
    profile = undefined;
    throw error;
  });
}

export function testConnection(origin: string) {
  return invoke<Health>("test_connection", { origin });
}

export async function saveConnection(origin: string) {
  const { revision } = await connectionProfile();
  await invoke("save_connection", { origin, revision });
}

export class DesktopTransportError extends Error {}

export const desktopFetch: typeof fetch = async (target, init) => {
  const signal = init?.signal;
  const { revision } = await connectionProfile();
  signal?.throwIfAborted();
  const token = new Headers(init?.headers).get("Authorization")?.slice("Bearer ".length);
  try {
    const { status, body } = await invoke<{ status: number; body: string }>("admin_request", {
      request: { target, revision, method: init?.method ?? "GET", token, body: init?.body },
    });
    signal?.throwIfAborted();
    return new Response(body, { status });
  } catch (error) {
    throw new DesktopTransportError(connectionError(error));
  }
};

export function copyText(value: string) {
  return desktop ? writeText(value) : navigator.clipboard.writeText(value);
}
