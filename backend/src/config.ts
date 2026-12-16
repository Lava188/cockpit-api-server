import { isIP } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { databaseOptions } from './database/connection.js';
import { validateSePay } from './sepay/config.js';
import { readTelegramTokenFile } from './telegram/token-file.js';

export function validateConfig(env: Record<string, unknown>) {
  const value = { ...env };
  for (const name of ['DATABASE_URL', 'API_KEY_HASH_SECRET']) {
    if (typeof env[name] !== 'string' || !(env[name] as string).trim() || /CHANGE_ME|replace-me/.test(env[name] as string)) throw new Error(`Configure ${name}`);
  }
  if ((env.API_KEY_HASH_SECRET as string).length < 32) throw new Error('API_KEY_HASH_SECRET must be at least 32 characters');
  const parseUrl = (raw: string) => { try { return new URL(raw); } catch { throw new Error('Invalid URL configuration'); } };
  if (env.CUSTOMER_GATEWAY_BASE_URL !== undefined) {
    if (typeof env.CUSTOMER_GATEWAY_BASE_URL !== 'string') throw new Error('Invalid CUSTOMER_GATEWAY_BASE_URL');
    const url=parseUrl(env.CUSTOMER_GATEWAY_BASE_URL);
    const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if (!(url.protocol==='https:' || url.protocol==='http:' && loopback) || url.username || url.password ||
      url.search || url.hash || url.pathname.replace(/\/$/,'')!=='/v1') throw new Error('Invalid CUSTOMER_GATEWAY_BASE_URL');
    value.CUSTOMER_GATEWAY_BASE_URL=url.href.replace(/\/$/,'');
  }
  if (env.UPSTREAM_BASE_URL !== undefined) {
    if (!env.UPSTREAM_API_KEY) throw new Error('Configure UPSTREAM_API_KEY');
    const upstream = parseUrl(env.UPSTREAM_BASE_URL as string);
    if (!['http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password || upstream.search || upstream.hash) throw new Error('Invalid UPSTREAM_BASE_URL');
    if (upstream.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(upstream.hostname)) throw new Error('Remote upstream requires HTTPS');
  }
  databaseOptions(env.DATABASE_URL as string);
  if (env.DATABASE_DIRECT_URL) databaseOptions(env.DATABASE_DIRECT_URL as string, 'DATABASE_DIRECT_URL');
  if (env.ADMIN_DATABASE_URL) databaseOptions(env.ADMIN_DATABASE_URL as string, 'ADMIN_DATABASE_URL');
  const telegramEnabled = env.TELEGRAM_BOT_ENABLED ?? 'false';
  if (telegramEnabled !== 'true' && telegramEnabled !== 'false') throw new Error('Invalid TELEGRAM_BOT_ENABLED');
  value.TELEGRAM_BOT_ENABLED = telegramEnabled === 'true';
  const telegramEnvironment = env.TELEGRAM_BOT_ENVIRONMENT ?? 'prod';
  const testPayments = env.TELEGRAM_TEST_PAYMENTS_ENABLED ?? 'false';
  const livePayments = env.TELEGRAM_CONTROLLED_LIVE_ENABLED ?? 'false';
  if (telegramEnvironment !== 'prod' && telegramEnvironment !== 'test') throw new Error('Invalid TELEGRAM_BOT_ENVIRONMENT');
  if (testPayments !== 'true' && testPayments !== 'false') throw new Error('Invalid TELEGRAM_TEST_PAYMENTS_ENABLED');
  value.TELEGRAM_BOT_ENVIRONMENT = telegramEnvironment;
  value.TELEGRAM_TEST_PAYMENTS_ENABLED = testPayments === 'true';
  if (livePayments !== 'true' && livePayments !== 'false') throw new Error('Invalid TELEGRAM_CONTROLLED_LIVE_ENABLED');
  value.TELEGRAM_CONTROLLED_LIVE_ENABLED = livePayments === 'true';
  // Legacy Stars rollout stays available for the isolated pilot only.
  // A bot using SePay must not open new Stars invoices for the same catalog.
  const rollout = env.TELEGRAM_ROLLOUT_ENABLED ?? 'false';
  if (rollout !== 'true' && rollout !== 'false') throw new Error('Invalid TELEGRAM_ROLLOUT_ENABLED');
  if (rollout === 'true' && livePayments !== 'true') throw new Error('TELEGRAM_ROLLOUT_ENABLED requires TELEGRAM_CONTROLLED_LIVE_ENABLED');
  value.TELEGRAM_ROLLOUT_ENABLED = rollout === 'true';
  if (env.SEPAY_TELEGRAM_CHECKOUT_ENABLED === 'true' && (rollout === 'true' || livePayments === 'true' || testPayments === 'true')) {
    throw new Error('SePay Telegram checkout cannot open alongside Stars checkout');
  }
  // Task 3.9: TELEGRAM_BOT_TOKEN_FILE names a private (0600) file holding the token, so it never sits in .env.
  if (env.TELEGRAM_BOT_TOKEN_FILE !== undefined && env.TELEGRAM_BOT_TOKEN_FILE !== '') {
    if (env.TELEGRAM_BOT_TOKEN !== undefined && env.TELEGRAM_BOT_TOKEN !== '') {
      throw new Error('Configure either TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_TOKEN_FILE');
    }
    value.TELEGRAM_BOT_TOKEN = readTelegramTokenFile(env.TELEGRAM_BOT_TOKEN_FILE);
    delete value.TELEGRAM_BOT_TOKEN_FILE;
  }
  if (value.TELEGRAM_BOT_ENABLED) {
    const token = value.TELEGRAM_BOT_TOKEN;
    if (typeof token !== 'string' || !/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
      throw new Error('Configure a valid TELEGRAM_BOT_TOKEN');
    }
    if (!env.ADMIN_DATABASE_URL) throw new Error('Telegram requires ADMIN_DATABASE_URL');
    const support = env.TELEGRAM_BOT_SUPPORT_CONTACT ?? '';
    if (typeof support !== 'string' || support.length > 200 || /[\x00-\x1f\x7f]/.test(support)) {
      throw new Error('Invalid TELEGRAM_BOT_SUPPORT_CONTACT');
    }
    value.TELEGRAM_BOT_SUPPORT_CONTACT = support.trim();
  }
  if (testPayments === 'true' && (!value.TELEGRAM_BOT_ENABLED || telegramEnvironment !== 'test'
    || !value.TELEGRAM_BOT_SUPPORT_CONTACT || env.GATEWAY_EXECUTION_MODE && env.GATEWAY_EXECUTION_MODE !== 'off')) {
    throw new Error('Telegram test payments require the test bot, support contact and Gateway Off');
  }
  if (value.TELEGRAM_BOT_ENABLED && telegramEnvironment === 'test') {
    if ((env.GATEWAY_EXECUTION_MODE ?? 'off') !== 'off') throw new Error('Telegram test bots require Gateway Off');
    for (const name of ['DATABASE_URL','ADMIN_DATABASE_URL']) {
      const url = parseUrl(env[name] as string);
      if (url.hostname !== '127.0.0.1' || url.pathname !== '/shop_tns_telegram_test' || url.search || url.hash) {
        throw new Error('Telegram test bots require the isolated local shop_tns_telegram_test database');
      }
    }
  }
  if (telegramPilotDatabase(env.DATABASE_URL) !== telegramPilotDatabase(env.ADMIN_DATABASE_URL)) {
    throw new Error('Pilot runtime pools must target the same dedicated database');
  }
  if (telegramPilotDatabase(env.DATABASE_URL)) {
    if ((parseUrl(env.DATABASE_URL as string).port || '5432') !== (parseUrl(env.ADMIN_DATABASE_URL as string).port || '5432')) {
      throw new Error('Pilot runtime pools must target the same port');
    }
    if ((env.HOST ?? '127.0.0.1') !== '127.0.0.1') throw new Error('Pilot Backend requires an IPv4 loopback listener');
  }
  if (livePayments === 'true' && (!value.TELEGRAM_BOT_ENABLED || telegramEnvironment !== 'prod'
    || env.GATEWAY_EXECUTION_MODE !== 'commercial' || !value.TELEGRAM_BOT_SUPPORT_CONTACT
    || !value.CUSTOMER_GATEWAY_BASE_URL || !telegramPilotDatabase(env.DATABASE_URL)
    || !telegramPilotDatabase(env.ADMIN_DATABASE_URL))) {
    throw new Error('Controlled Stars checkout requires the local pilot databases, ordinary bot, commercial Gateway and payment support');
  }
  if (value.CUSTOMER_GATEWAY_BASE_URL && telegramPilotDatabase(env.DATABASE_URL)) {
    const gateway = parseUrl(value.CUSTOMER_GATEWAY_BASE_URL as string);
    if (gateway.protocol === 'http:' && (gateway.hostname !== '127.0.0.1' ||
      Number(gateway.port || '80') !== Number(env.PORT ?? 3000))) {
      throw new Error('Local pilot Gateway URL must match the IPv4 loopback listener');
    }
  }
  if (env.ADMIN_TRUST_PROXY !== undefined) {
    if (typeof env.ADMIN_TRUST_PROXY !== 'string' || !env.ADMIN_TRUST_PROXY.split(',').every(entry=>{
      const [address,prefix,...extra]=entry.trim().split('/');
      const family=isIP(address);
      return family && !extra.length && (prefix===undefined || (/^\d+$/.test(prefix) && Number(prefix)>0 && Number(prefix)<=(family===4?32:128)));
    })) throw new Error('ADMIN_TRUST_PROXY must contain explicit proxy IPs or nonzero CIDRs');
  }
  if (env.ALLOWED_MODELS !== undefined && !(env.ALLOWED_MODELS as string).split(',').every(m => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(m.trim()))) throw new Error('Invalid ALLOWED_MODELS');
  const gatewayMode=env.GATEWAY_EXECUTION_MODE ?? 'off';
  if (!['off','commercial','internal'].includes(String(gatewayMode))) throw new Error('Invalid GATEWAY_EXECUTION_MODE');
  value.GATEWAY_EXECUTION_MODE=gatewayMode;
  if (gatewayMode==='internal' && !internalGatewayAllowed({host:env.HOST,nodeEnv:env.NODE_ENV})) {
    throw new Error('Internal Gateway requires a non-production IPv4 loopback listener');
  }
  for (const [key, fallback, min, max] of [ ['PORT', 3000, 0, 65535], ['REQUEST_TIMEOUT_MS', 120000, 10, 3600000], ['RATE_LIMIT_RPM', 60, 1, 100000], ['BODY_LIMIT_BYTES', 1048576, 1024, 10485760], ['GATEWAY_MAX_CONCURRENT', 8, 1, 32], ['GATEWAY_RESPONSE_BYTES', 16777216, 65536, 67108864], ['GATEWAY_CONNECT_TIMEOUT_MS', 10000, 100, 60000], ['GATEWAY_SSE_IDLE_TIMEOUT_MS', 60000, 100, 300000], ['ADMIN_SESSION_TTL_SECONDS', 28800, 60, 604800], ['ADMIN_LOGIN_LIMIT', 10, 1, 100] ] as const) {
    const n = Number(env[key] ?? fallback);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${key}`);
    value[key] = n;
  }
  if (gatewayMode!=='off' && Number(value.GATEWAY_MAX_CONCURRENT)*Number(value.GATEWAY_RESPONSE_BYTES)>256*1024*1024) {
    throw new Error('Operational concurrent response byte budget exceeds 256 MiB');
  }
  value.HOST = env.HOST ?? '127.0.0.1';
  validateSePay(env, value);
  return value;
}

export function telegramPilotDatabase(raw: unknown) {
  if (typeof raw !== 'string') return false;
  const url = URL.parse(raw);
  return !!url && ['postgres:','postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' && url.pathname === '/shop_tns_telegram_pilot' && !url.search && !url.hash;
}
export function models(config: ConfigService): Set<string> {
  return new Set(config.getOrThrow<string>('ALLOWED_MODELS').split(',').map(s => s.trim()).filter(Boolean));
}

export function internalGatewayAllowed(config: {host: unknown; nodeEnv: unknown}) {
  return (config.host ?? '127.0.0.1')==='127.0.0.1' && config.nodeEnv!=='production';
}
