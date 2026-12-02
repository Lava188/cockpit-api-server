// Additional staging invariants; never print environment values.
if (process.env.HOST !== '127.0.0.1' || process.env.PORT !== '3000' ||
    process.env.DATABASE_DIRECT_URL || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
    (process.env.UPSTREAM_BASE_URL === 'http://127.0.0.1:62510/v1' &&
     (process.env.ALLOWED_MODELS !== 'staging-mock' || process.env.UPSTREAM_API_KEY !== 'staging-mock-placeholder'))) {
  console.error('Staging environment policy FAIL; require loopback:3000 and runtime-only verified TLS.');
  process.exitCode = 1;
} else console.log('Staging environment policy PASS');
