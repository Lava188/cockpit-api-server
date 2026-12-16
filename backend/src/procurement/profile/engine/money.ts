import type { ProfileDocument } from './language.js';

type Money = ProfileDocument['money'];
const maxMinor = 999999999999999999n;

export function checkedMinor(value: unknown): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > maxMinor) throw new Error('INVALID_MONEY');
  return value;
}

export function decimalToMinor(input: unknown, money: Money): bigint {
  const numeric = money.numberFormat === 'json-number';
  if (numeric ? typeof input !== 'number' || !Number.isFinite(input) || Object.is(input, -0) : typeof input !== 'string') {
    throw new Error('INVALID_MONEY');
  }
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(input));
  if (!match || (!numeric && match[3])) throw new Error('INVALID_MONEY');
  const fraction = match[2] ?? '';
  const digits = match[1] + fraction;
  const exponent = Number(match[3] ?? 0);
  const scale = fraction.length - exponent;
  if (scale > money.minorScale || (numeric && digits.replace(/^0+|0+$/g, '').length > 15)) {
    throw new Error('INVALID_MONEY');
  }
  const zeros = money.minorScale - scale;
  if (zeros > 18 || digits.length > 18 + money.minorScale) throw new Error('INVALID_MONEY');
  return checkedMinor(BigInt(digits) * 10n ** BigInt(zeros));
}

export function encodeMinor(input: bigint, money: Money): string | number {
  const digits = checkedMinor(input).toString().padStart(money.minorScale + 1, '0');
  const scale = money.minorScale;
  const decimal = scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits;
  if (money.numberFormat === 'decimal-string') return decimal;
  const numeric = Number(decimal);
  if (decimalToMinor(numeric, money) !== input) throw new Error('INVALID_MONEY');
  return numeric;
}
