import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

export const desktop = isTauri();
export const localOrigin = "http://127.0.0.1:3000";

interface Profile { origin: string; revision: number }
export type Health = "reachable" | "readiness_unavailable";

const failures: Record<string, string> = {
  invalid_origin: "Enter an HTTPS server origin or an explicit loopback HTTP origin, without a path, credentials, query or fragment.",
  unreachable: "Cannot reach the backend. Check the server address and whether the backend is running, then retry.",
  tls: "The server’s TLS certificate or handshake could not be verified. Check the hostname and certificate chain.",
  invalid_response: "The server returned an unsupported response. Check that the address points to the Shop TNS backend.",
  backend_unavailable: "The server responded with an error. Check backend startup and PostgreSQL, then retry.",
  redirect: "The server redirected the request. Enter the final backend origin directly.",
  profile_changed: "The server connection changed. Reopen the app and sign in again.",
  unsupported_request: "This request is outside the desktop Admin API scope.",
  local: "The desktop connection settings could not be read or saved.",
};

export function connectionError(error: unknown) {
  return typeof error === "string" && Object.hasOwn(failures, error)
    ? failures[error]
    : "The desktop connection could not complete this request. Try again.";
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
