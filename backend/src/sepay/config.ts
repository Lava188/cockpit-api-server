const flagNames = ['SEPAY_ENABLED', 'SEPAY_WEB_CHECKOUT_ENABLED', 'SEPAY_TELEGRAM_CHECKOUT_ENABLED', 'SEPAY_SOURCE_REQUESTS_ENABLED'] as const;
export const sepayUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateSePay(env: Record<string, unknown>, value: Record<string, unknown>) {
  for (const name of flagNames) {
    const flag = env[name] ?? 'false';
    if (flag !== 'true' && flag !== 'false') throw new Error(`Invalid ${name}`);
    value[name] = flag === 'true';
  }
  if (!value.SEPAY_ENABLED) {
    if (value.SEPAY_WEB_CHECKOUT_ENABLED || value.SEPAY_TELEGRAM_CHECKOUT_ENABLED || value.SEPAY_SOURCE_REQUESTS_ENABLED) {
      throw new Error('Checkout requires SEPAY_ENABLED');
    }
    return;
  }
  if (!env.ADMIN_DATABASE_URL) throw new Error('SePay requires ADMIN_DATABASE_URL');
  if (value.SEPAY_TELEGRAM_CHECKOUT_ENABLED && !value.TELEGRAM_BOT_ENABLED) {
    throw new Error('SePay Telegram checkout requires TELEGRAM_BOT_ENABLED');
  }
  const rules: Record<string, RegExp> = {
    SEPAY_WEBHOOK_SECRET: /^[^\x00-\x20\x7f]{32,256}$/,
    SEPAY_CHECKOUT_SECRET: /^[A-Fa-f0-9]{64}$/,
    SEPAY_BANK_CODE: /^[A-Za-z0-9]{2,20}$/,
    SEPAY_WEBHOOK_GATEWAY: /^[A-Za-z0-9 ._-]{2,40}$/,
    SEPAY_BANK_ACCOUNT: /^\d{4,30}$/,
    SEPAY_BANK_NAME: /^[^\p{Cc}\p{Cf}]{1,80}$/u,
    SEPAY_ACCOUNT_NAME: /^[^\p{Cc}\p{Cf}]{1,100}$/u,
    SEPAY_PLAN_VERSION_ID: sepayUuid,
    SEPAY_PRICE_VND: /^[1-9]\d{0,9}$/,
  };
  for (const [name, pattern] of Object.entries(rules)) {
    const field = env[name];
    if (typeof field !== 'string' || !pattern.test(field) || !field.trim()) throw new Error(`Configure ${name}`);
  }
  const subAccount = env.SEPAY_SUB_ACCOUNT;
  if (subAccount !== undefined && (typeof subAccount !== 'string' || !/^[A-Za-z0-9-]{1,50}$/.test(subAccount))) {
    throw new Error('Invalid SEPAY_SUB_ACCOUNT');
  }
  const webSupport = env.SEPAY_WEB_SUPPORT_CONTACT;
  if (webSupport !== undefined && (typeof webSupport !== 'string' || !/^[^\p{Cc}\p{Cf}]{1,200}$/u.test(webSupport))) {
    throw new Error('Invalid SEPAY_WEB_SUPPORT_CONTACT');
  }
  const alertChat = env.SEPAY_ALERT_CHAT_ID;
  if (alertChat !== undefined && (typeof alertChat !== 'string' || !/^-?[1-9]\d{0,15}$/.test(alertChat) || !value.TELEGRAM_BOT_ENABLED)) {
    throw new Error('SEPAY_ALERT_CHAT_ID requires a valid chat ID and Telegram bot');
  }
  if (!value.CUSTOMER_GATEWAY_BASE_URL) throw new Error('SePay requires CUSTOMER_GATEWAY_BASE_URL');
  if ((value.SEPAY_WEB_CHECKOUT_ENABLED || value.SEPAY_TELEGRAM_CHECKOUT_ENABLED) &&
    env.GATEWAY_EXECUTION_MODE !== 'commercial') throw new Error('SePay checkout requires commercial Gateway');
}
