const { createHmac } = require('node:crypto');

const ID_PROFILES = Object.freeze({
  synthetic: { header: 'x-request-id', request: /^req_[A-Za-z0-9_-]{1,96}$/, response: /^resp_[A-Za-z0-9_-]{1,96}$/ },
  openai: { header: 'x-request-id', request: /^req_[A-Za-z0-9_-]{1,96}$/, response: /^resp_[A-Za-z0-9_-]{1,96}$/ },
});

function createCorrelationCollector(profile, key, credential) {
  if (!Object.hasOwn(ID_PROFILES, profile) || !Buffer.isBuffer(key) || key.length !== 32 ||
      typeof credential !== 'string' || credential.length === 0) throw new Error('Invalid correlation configuration');
  const rules = ID_PROFILES[profile];
  let requestAlias = null, responseAlias = null;
  const alias = (name, value, match) => {
    if (typeof value !== 'string' || value.length > 101 || /[\r\n]/.test(value) ||
        !match.test(value) || value.includes(credential)) return null;
    return createHmac('sha256', key).update(name).update('\0').update(value).digest('hex').slice(0, 32);
  };
  return {
    observeHeaders(headers) {
      const raw = headers instanceof Headers ? headers.get(rules.header) : headers?.[rules.header];
      const value = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : null) : raw;
      requestAlias = alias('provider-request', value, rules.request);
    },
    observeResponseId(id) { responseAlias = alias('provider-response', id, rules.response); },
    summary() { return { providerRequestAlias: requestAlias, providerResponseAlias: responseAlias }; },
  };
}

module.exports = { createCorrelationCollector };
