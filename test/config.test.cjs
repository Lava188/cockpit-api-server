const {test}=require('node:test');
const assert=require('node:assert/strict');
test('configuration rejects insecure origins, missing secrets and invalid limits without exposing values',async()=>{
  const {validateConfig}=await import('../dist/config.js');
  const valid={UPSTREAM_BASE_URL:'http://127.0.0.1:62509/v1',UPSTREAM_API_KEY:'test-upstream-secret',API_KEY_HASH_SECRET:'test-hash-secret-32-characters-long',DATABASE_URL:'postgresql://user:private-password@127.0.0.1/gateway',ALLOWED_MODELS:'test-model'};
  assert.equal(validateConfig(valid).HOST,'127.0.0.1');assert.equal(validateConfig(valid).RATE_LIMIT_RPM,60);
  for(const override of [ {UPSTREAM_BASE_URL:'http://remote.example/v1'}, {UPSTREAM_BASE_URL:'https://user:private-password@remote.example/v1'}, {UPSTREAM_BASE_URL:'https://remote.example/v1?q=private-password'}, {UPSTREAM_BASE_URL:'not a URL private-password'}, {UPSTREAM_API_KEY:''}, {API_KEY_HASH_SECRET:'short'}, {DATABASE_URL:'not a URL private-password'}, {RATE_LIMIT_RPM:'0'}, {REQUEST_TIMEOUT_MS:'invalid'}, {ALLOWED_MODELS:'test-model, '} ]){
    assert.throws(()=>validateConfig({...valid,...override}),error=>!error.message.includes('private-password'));
  }
});
