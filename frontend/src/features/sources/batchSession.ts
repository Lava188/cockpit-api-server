import { api } from "../../api/client";

// R7 (QA5-01): the batch confirmation session (selection, quote, max total, batch expiry and an uncertain POST
// outcome) lives in module memory outside the Shell tree, so a remount of the page (for example after a session
// check failed while the backend was down) keeps the same quote re-confirmable. Memory only: never written to
// localStorage or sessionStorage, and dropped whenever the administrator session changes (login, logout, expiry).
export interface BatchSessionState {
  selection: { accountId?: string; offerId?: string; quantity?: number } | null;
  quote: unknown;
  maxTotal: string | null;
  expiresAt: string | null;
  created: { reference: string; replayed: boolean } | null;
  // A confirmation whose outcome is uncertain (no response, transport loss, server error): retried with the same quote.
  uncertain: { quoteId: string; message: string } | null;
}

const empty = (): BatchSessionState =>
  ({ selection: null, quote: null, maxTotal: null, expiresAt: null, created: null, uncertain: null });

let state: BatchSessionState = empty();
let revision = api.sessionRevision();

api.subscribe(() => {
  if (api.sessionRevision() !== revision) { revision = api.sessionRevision(); state = empty(); }
});

const sync = () => { if (api.sessionRevision() !== revision) { revision = api.sessionRevision(); state = empty(); } };

export const batchSession = {
  read(): BatchSessionState {
    sync();
    return state;
  },
  // R8 (R7-01): `at` is the session revision captured when the operation that produced the patch started (for
  // example a confirmation request). A patch of an operation started under another session (it settled after a
  // logout, an expiry or a new login) is dropped and the function returns false; the store of the current session
  // is never written by it. Without `at` the patch belongs to the current session (a synchronous form edit).
  write(patch: Partial<BatchSessionState>, at?: number): boolean {
    sync();
    if (at !== undefined && at !== revision) return false;
    state = { ...state, ...patch };
    return true;
  },
  clear() { state = empty(); },
};
