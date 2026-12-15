import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

export const sepayReference = /^SE[A-F0-9]{20}$/;
const MAX_CLOCK_SKEW_SECONDS = 300;

export function verifySePayWebhook(raw: unknown, timestamp: unknown, signature: unknown, secret: string, now = Date.now()) {
  if (!Buffer.isBuffer(raw) || typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) ||
      typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature) ||
      Math.abs(Math.floor(now / 1000) - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
    throw new UnauthorizedException();
  }
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) throw new UnauthorizedException();

  let payload: unknown;
  try { payload = JSON.parse(raw.toString('utf8')); }
  catch { throw new BadRequestException(); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new BadRequestException();
  return payload as Record<string, unknown>;
}

export function normalizeSePayPayment(payload: Record<string, unknown>) {
  if (payload.transferType === 'out') return null;
  const { id, gateway, accountNumber, subAccount, code, referenceCode, transactionDate, transferAmount } = payload;
  if (payload.transferType !== 'in' || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 ||
      typeof accountNumber !== 'string' || !/^\d{4,30}$/.test(accountNumber) ||
      typeof gateway !== 'string' || !/^[A-Za-z0-9 ._-]{2,40}$/.test(gateway) ||
      typeof transactionDate !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(transactionDate) ||
      typeof transferAmount !== 'number' || !Number.isSafeInteger(transferAmount) || transferAmount < 1) {
    throw new BadRequestException();
  }
  const occurredAt = new Date(transactionDate.replace(' ', 'T') + '+07:00');
  if (Number.isNaN(occurredAt.valueOf()) ||
      new Date(occurredAt.valueOf() + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ') !== transactionDate) {
    throw new BadRequestException();
  }
  return {
    transactionId: String(id), account: accountNumber,
    subAccount: typeof subAccount === 'string' ? subAccount.slice(0, 50) : '',
    gateway, code: typeof code === 'string' && sepayReference.test(code) ? code : null,
    amountVnd: String(transferAmount), occurredAt: occurredAt.toISOString(),
    bankReference: typeof referenceCode === 'string' ? referenceCode.slice(0, 100) : null,
  };
}
