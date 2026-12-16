import { createHash } from 'node:crypto';
import { record } from './language.js';

export const pointer = (parent: string, key: string | number) =>
  parent + '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1');

export type JsonIssue = 'DEPTH_LIMIT' | 'STRING_LIMIT' | 'INVALID_JSON' | 'SIZE_LIMIT';

export function inspectJson(value: unknown, maxBytes: number, issue: (path: string, code: JsonIssue) => void) {
  let bytes = 0;
  const ancestors = new Set<object>();
  const count = (value: string) => { bytes += Buffer.byteLength(value); };
  function visit(value: unknown, path: string, depth: number) {
    if (bytes > maxBytes) return;
    if (depth > 32) { issue(path, 'DEPTH_LIMIT'); return; }
    if (typeof value === 'string' && value.length > 4096) {
      bytes += value.length;
      issue(path, 'STRING_LIMIT');
      return;
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'string'
        || (typeof value === 'number' && Number.isFinite(value))) {
      count(JSON.stringify(value));
      return;
    }
    if ((!record(value) && !Array.isArray(value)) || ancestors.has(value)) {
      issue(path, 'INVALID_JSON');
      return;
    }
    ancestors.add(value);
    const array = Array.isArray(value);
    const keys = Reflect.ownKeys(value);
    count('[]');
    if (array && keys.length !== value.length + 1) issue(path, 'INVALID_JSON');
    for (const key of keys) {
      if (bytes > maxBytes) break;
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) {
        issue(path, 'INVALID_JSON');
        continue;
      }
      const child = pointer(path, key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
        issue(child, 'INVALID_JSON');
        continue;
      }
      if (!array) {
        if (key.length > 4096) issue(child, 'STRING_LIMIT');
        count(JSON.stringify(key) + ':');
      }
      visit(descriptor.value, child, depth + 1);
      bytes++;
    }
    if (keys.length > (array ? 1 : 0)) bytes--;
    ancestors.delete(value);
  }
  visit(value, '', 0);
  if (bytes > maxBytes) issue('', 'SIZE_LIMIT');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (record(value)) {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export function canonicalDigest(document: unknown): string {
  inspectJson(document, Infinity, () => { throw new Error('Tài liệu JSON không hợp lệ.'); });
  return sha256(canonical(document));
}
