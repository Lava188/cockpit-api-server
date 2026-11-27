const {test}=require('node:test');
const assert=require('node:assert/strict');
test('non-financial usage validates exact counts, duplicates, conflicts and lifecycle',async t=>{
 const {UsageObservation}=await import('../dist/protocol/usage.js');
 const {validatedUsage,authoritativeJson}=await import('../dist/protocol/responses.js');
 const u={input_tokens:3,output_tokens:2,total_tokens:5};
 await t.test('authoritative usage and equivalent observations are counted once',()=>{
  const o=new UsageObservation();o.observe(u);o.observe({...u});
  assert.deepEqual(o.summary(true),{state:'valid',inputTokens:'3',outputTokens:'2',totalTokens:'5'});
  o.observe({input_tokens:4,output_tokens:2});o.observe(u);
  assert.equal(o.summary(true).state,'conflicting');assert.equal(o.summary(true).inputTokens,null);
 });
 await t.test('missing, invalid and incomplete remain unknown',()=>{
  for(const [raw,state] of [[undefined,'missing'],[null,'missing'],[{},'invalid']]){
   const o=new UsageObservation();o.observe(raw);assert.equal(o.summary(true).state,state);assert.equal(o.summary(true).totalTokens,null);
  }
  const o=new UsageObservation();o.observe(u);assert.equal(o.summary(false).state,'incomplete');
  assert.equal(o.summary(false).inputTokens,null);
 });
 await t.test('fractional, negative, unsafe, strings and contradictory totals are rejected',()=>{
  for(const raw of [{input_tokens:-1,output_tokens:0},{input_tokens:1.1,output_tokens:0},{input_tokens:2**53,output_tokens:0},
   {input_tokens:'1',output_tokens:0},{input_tokens:NaN,output_tokens:1},{input_tokens:1,output_tokens:Infinity},
   {...u,total_tokens:6},{...u,total_tokens:5.1}]) assert.equal(validatedUsage(raw),undefined);
  const o=new UsageObservation();o.observe({input_tokens:Number.MAX_SAFE_INTEGER,output_tokens:Number.MAX_SAFE_INTEGER});
  assert.equal(o.summary(true).totalTokens,'18014398509481982');
  assert.equal(validatedUsage({input_tokens:Number.MAX_SAFE_INTEGER,output_tokens:1,total_tokens:2**53}),undefined);
 });
 await t.test('HTTP 200 does not imply completed; explicit failure remains failed',()=>{
  assert.equal(authoritativeJson({},true).status,'incomplete');
  assert.equal(authoritativeJson({object:'other',status:'completed',usage:u},true).usage,undefined);
  assert.equal(authoritativeJson({status:'failed',usage:u},false).status,'failed');
 });
});

test('strict SSE terminal classifier keeps envelope authority separate from numeric Usage',async t=>{
 const {classifySseTerminal}=await import('../dist/protocol/responses.js');
 const {UsageObservation}=await import('../dist/protocol/usage.js');
 const usage={input_tokens:3,output_tokens:2,total_tokens:5};
 const invalid=[
  [{type:'response.completed'},undefined],
  [{type:'response.completed',response:{status:'failed',usage}},undefined],
  [{type:'response.completed',response:{usage}},'response.failed'],
  [{type:'response.completed',response:{object:'chat.completion',usage}},undefined],
  [{type:null,response:{usage}},'response.completed']
 ];
 await t.test('invalid envelope never exposes numerically valid Usage',()=>{
  for(const [value,event] of invalid){const result=classifySseTerminal(value,event);assert.equal(result.kind,'invalid');assert.equal(result.usage,undefined);}
 });
 await t.test('optional metadata and all three consistent response terminal states are supported',()=>{
  for(const status of ['completed','failed','incomplete']){
   for(const response of [{usage},{status,object:'response',usage}]){
    const result=classifySseTerminal({type:'response.'+status,response},'response.'+status);
    assert.equal(result.kind,'terminal');assert.equal(result.status,status);assert.deepEqual(result.usage,usage);
   }
  }
 });
 await t.test('generic error is distinct and cannot authorize Usage',()=>{
  assert.deepEqual(classifySseTerminal({type:'error',response:{usage},usage},'error'),{kind:'error'});
  assert.deepEqual(classifySseTerminal({type:'response.output_text.delta',usage}),{kind:'other'});
 });
 await t.test('invalid terminal after valid observation stays unknown at lifecycle finalization',()=>{
  const observation=new UsageObservation();const first=classifySseTerminal({type:'response.completed',response:{usage}});observation.observe(first.usage);
  const invalid=classifySseTerminal({type:'response.completed',response:{status:'failed',usage}});
  const summary=observation.summary(invalid.kind!=='invalid');assert.equal(summary.state,'incomplete');assert.equal(summary.inputTokens,null);
 });
});
