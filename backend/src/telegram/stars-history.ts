import { createHash } from 'node:crypto';
import type { Bot } from 'grammy';

type Transaction = Awaited<ReturnType<Bot['api']['getStarTransactions']>>['transactions'][number];
export type HistoryCursor = { offset: number; anchor: string | null };
type Checkpoint = HistoryCursor & { state: 'SCANNING' | 'END_REACHED' | 'HISTORY_CHANGED' };

const pageSize = 100;
const overlap = 25;
const start: HistoryCursor = { offset: 0, anchor: null };
const identity = (entry: Transaction) => createHash('sha256').update(JSON.stringify([
  entry.id, entry.date, entry.amount, entry.nanostar_amount ?? 0, entry.source?.type, entry.receiver?.type,
])).digest('hex');

export async function scanStarsHistory(cursor: HistoryCursor,
  load: (offset: number, limit: number) => Promise<Transaction[]>,
  observe: (entries: Transaction[]) => Promise<void>,
  checkpoint: (next: Checkpoint) => Promise<void>) {
  // Revisit the head on every run. Offset is positional, so only advance a saved
  // cursor when its previous boundary is still visible in the overlapping page.
  const head = await load(0,pageSize);
  await observe(head);
  for (let page = 0; page < 3; page++) {
    const offset = Math.max(0,cursor.offset-overlap);
    const entries = offset === 0 ? head : await load(offset,pageSize);
    if (offset !== 0) await observe(entries);
    const keys = entries.map(identity);
    const boundary = cursor.anchor === null ? -1 : keys.indexOf(cursor.anchor);
    const lastHead = head.at(-1);
    if ((cursor.anchor !== null && boundary < 0) || new Set(keys).size !== keys.length ||
      (offset > 0 && lastHead && keys.at(-1) === identity(lastHead))) {
      await checkpoint({ ...start, state: 'HISTORY_CHANGED' });
      return;
    }
    if (entries.length < pageSize) {
      await checkpoint({ ...start, state: 'END_REACHED' });
      return;
    }
    if (boundary === keys.length-1 || offset+keys.length <= cursor.offset) {
      await checkpoint({ ...start, state: 'HISTORY_CHANGED' });
      return;
    }
    cursor = { offset: offset+keys.length, anchor: keys.at(-1)! };
    await checkpoint({ ...cursor, state: 'SCANNING' });
  }
}
