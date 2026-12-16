import { own, record, skuPartPattern, type Expression, type OperationInputs, type ProfileDocument } from './language.js';
import { checkedMinor, decimalToMinor } from './money.js';

export interface Evaluation {
  root: unknown;
  now: Date;
  inputs: OperationInputs;
  money: ProfileDocument['money'];
  row?: Row;
  index?: number;
}

export class Row {
  constructor(readonly item: unknown, readonly parent?: unknown, readonly child = false) {}
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 2000) throw new Error('INVALID_ITEMS');
  return value;
}

export function readPath(path: string, scope: Evaluation, base = scope.row?.item): unknown {
  const tokens = path.slice(2).split('.').filter(Boolean);
  function read(value: unknown, index: number): unknown {
    if (index === tokens.length || value === undefined) return value;
    const token = tokens[index];
    if (!record(value)) throw new Error('INVALID_PATH');
    if (!token.endsWith('[*]')) return read(own(value, token), index + 1);
    return array(own(value, token.slice(0, -3))).map(item => read(item, index + 1));
  }
  return read(path.startsWith('$') ? scope.root : base, 0);
}

export function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error('INVALID_TEXT');
  return value;
}

export function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('INVALID_BOOLEAN');
  return value;
}

export function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new Error('INVALID_INTEGER');
  return value;
}

export function date(value: unknown): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error('INVALID_DATE');
  return new Date(value.getTime());
}

function isoDate(value: unknown) {
  const source = string(value);
  const match = /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(source);
  if (!match) throw new Error('INVALID_DATE');
  const calendar = new Date(match[1] + '-' + match[2] + '-' + match[3] + 'T00:00:00Z');
  if (calendar.getUTCDate() !== Number(match[3])) throw new Error('INVALID_DATE');
  return date(new Date(source));
}

export function filterItems(items: unknown[], field: string, expected: unknown, scope: Evaluation) {
  if (expected === undefined) throw new Error('MISSING_FILTER_INPUT');
  return items.filter(item => {
    const actual = readPath(field, scope, item);
    if (typeof actual !== typeof expected) throw new Error('INVALID_FILTER_FIELD');
    return actual === expected;
  });
}

export function evaluate(expression: Expression, scope: Evaluation): unknown {
  const get = (expr: Expression) => evaluate(expr, scope);
  switch (expression.op) {
    case 'literal': return expression.value;
    case 'now': return scope.now;
    case 'index': return scope.index;
    case 'input': return scope.inputs[expression.name];
    case 'path': return readPath(expression.path, scope);
    case 'parentPath': return readPath(expression.path, scope, scope.row?.parent ?? scope.row?.item);
    case 'childPath': return scope.row?.child ? readPath(expression.path, scope) : undefined;
    case 'exists': return get(expression.value) !== undefined;
    case 'equals': {
      const left = get(expression.left);
      if (left === undefined) throw new Error('INVALID_COMPARISON');
      const right = get(expression.right);
      if (right === undefined) throw new Error('INVALID_COMPARISON');
      return left === right;
    }
    case 'decimalToMinor': return decimalToMinor(get(expression.value), scope.money);
    case 'subtractMinor': return checkedMinor(checkedMinor(get(expression.left)) - checkedMinor(get(expression.right)));
    case 'unixSecondsToDate': return date(new Date(integer(get(expression.value)) * 1000));
    case 'isoToDate': return isoDate(get(expression.value));
    case 'firstLine': return string(string(get(expression.value)).split(/\r?\n/, 1)[0]);
    case 'map': {
      const value = get(expression.value);
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error('UNKNOWN_VALUE');
      const mapped = own(expression.table, String(value));
      if (mapped === undefined) throw new Error('UNKNOWN_VALUE');
      return mapped;
    }
    case 'concat': return expression.parts.map(part => {
      const value = get(part);
      return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value);
    }).join('');
    case 'sku': {
      const product = string(get(expression.product));
      const variant = expression.variant && get(expression.variant);
      if (!skuPartPattern.test(product) || (variant !== undefined && !skuPartPattern.test(string(variant)))) throw new Error('INVALID_SKU');
      const code = variant === undefined ? product : product + ':' + variant;
      if (code.length > 128) throw new Error('INVALID_SKU');
      return code;
    }
    case 'filterEquals': return filterItems(array(get(expression.items)), expression.field, scope.inputs[expression.input], scope);
    case 'flatten': {
      const rows: Row[] = [];
      for (const parent of array(get(expression.items))) {
        if (!record(parent)) throw new Error('INVALID_ITEM');
        const children = readPath(expression.children, scope, parent);
        const variants = children === undefined ? [] : array(children);
        if (variants.length) {
          for (const child of variants) {
            if (!record(child)) throw new Error('INVALID_ITEM');
            rows.push(new Row(child, parent, true));
            if (rows.length > 2000) throw new Error('INVALID_ITEMS');
          }
        } else rows.push(new Row(parent));
        if (rows.length > 2000) throw new Error('INVALID_ITEMS');
      }
      return rows;
    }
  }
}
