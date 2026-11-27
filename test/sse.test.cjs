const {test}=require('node:test');
const assert=require('node:assert/strict');
test('SSE observes split UTF-8, split CRLF and multiline data without changing ordered bytes',async()=>{
  const {SseObserver}=await import('../dist/gateway/sse.js');
  const source=': heartbeat\r\n\r\nevent: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"Xin chào 👋"}\r\n\r\ndata: {"type":"response.completed",\r\ndata: "response":{"usage":{"input_tokens":4,"output_tokens":2,"total_tokens":6}}}\r\n\r\ndata: [DONE]\r\n\r\n';
  const parser=new SseObserver();let output='';for(const byte of Buffer.from(source)){output+=parser.push(Uint8Array.of(byte)).join('');}
  assert.equal(output,source);assert.equal(parser.complete,true);assert.deepEqual(parser.usage,{input_tokens:4,output_tokens:2,total_tokens:6});
});
test('SSE frame memory is bounded',async()=>{const {SseObserver}=await import('../dist/gateway/sse.js');assert.throws(()=>new SseObserver().push(Buffer.from('x'.repeat(2*1024*1024+1))));});
test('SSE sanitizes errors identified by event name and escaped secrets',async()=>{
  const {SseObserver}=await import('../dist/gateway/sse.js');
  const parser=new SseObserver('secret"value');
  const source='event: error\ndata: {"message":"private provider details"}\n\n';
  assert.ok(!parser.push(Buffer.from(source)).join('').includes('private provider details'));assert.equal(parser.failed,true);
  const delta='data: '+JSON.stringify({type:'response.output_text.delta',delta:'secret"value'})+'\n\n';
  assert.ok(parser.push(Buffer.from(delta)).join('').includes('[REDACTED]'));
});

test('strict SSE patch protects raw representations and terminal authority',async t=>{
 const {SseObserver}=await import('../dist/gateway/sse.js');
 const secret='synthetic-parser"secret';
 const encoded=[...secret].map(c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')).join('');
 const usage={input_tokens:3,output_tokens:2,total_tokens:5};
 const frame=value=>'data: '+JSON.stringify(value)+'\n\n';
 const safe=output=>{assert.equal(output.includes(secret),false);assert.equal(output.includes(encoded),false);assert.equal(output.includes(JSON.stringify(secret).slice(1,-1)),false);};
 await t.test('duplicate discarded encoded properties never survive strict serialization',()=>{
  const parser=new SseObserver(secret,'public-model',true);
  const raw='data: { "type" : "response.output_text.delta", "delta":"'+encoded+'","delta":"safe" }\r\n\r\n';
  const output=parser.push(Buffer.from(raw)).join('');safe(output);
  assert.equal(output,'data: {"type":"response.output_text.delta","delta":"safe"}\n\n');
 });
 await t.test('unchanged semantic data is canonicalized even with no credential transformation',()=>{
  const raw='data: { "type" : "response.output_text.delta", "delta" : "safe" }\n\n';
  const output=new SseObserver(secret,undefined,true).push(Buffer.from(raw)).join('');
  assert.equal(output,frame({type:'response.output_text.delta',delta:'safe'}));assert.notEqual(output,raw);
 });
 await t.test('escaped property names/values and normalized public model remain credential safe',()=>{
  const value={type:'response.output_text.delta',[secret]:{nested:secret},model:'private-model',response:{model:'private-model'}};
  const output=new SseObserver(secret,'public-'+secret,true).push(Buffer.from(frame(value))).join('');safe(output);
  const data=JSON.parse(output.slice(6));assert.equal(data.model,'public-[REDACTED]');assert.equal(data.response.model,'public-[REDACTED]');assert.deepEqual(data['[REDACTED]'],{nested:'[REDACTED]'});
 });
 await t.test('metadata is normalized safely, comments/unknown fields omitted and event identity retained',()=>{
  const raw=': '+encoded+'\r\nunknown: '+encoded+'\r\nid: '+encoded+'\r\nevent: response.output_text.delta\r\nretry: 250\r\ndata: {"type":"response.output_text.delta","delta":"safe"}\r\n\r\n';
  const parser=new SseObserver(secret,'public-model',true),output=parser.push(Buffer.from(raw)).join('');safe(output);
  assert.match(output,/id: \[REDACTED\]/);assert.match(output,/event: response.output_text.delta/);assert.match(output,/retry: 250/);assert.doesNotMatch(output,/unknown:/);assert.equal(parser.frameObservations.length,1);
  assert.equal(new SseObserver(secret,undefined,true).push(Buffer.from('id: safe\\nINJECTED\nretry: invalid\ndata: {}\n\n')).join(''),'data: {}\n\n');
 });
 await t.test('strict CRLF/multiline UTF-8 remains incremental across single-byte fragments',()=>{
  const parser=new SseObserver(secret,'public-model',true),outputs=[];
  const raw=': heartbeat\r\n\r\ndata: {"type":"response.output_text.delta",\r\ndata: "delta":"Xin chào 👋","model":"private-model"}\r\n\r\n';
  for(const byte of Buffer.from(raw))outputs.push(...parser.push(Uint8Array.of(byte)));
  assert.equal(outputs.length,2);assert.equal(parser.frameObservations.length,1);assert.match(outputs[1],/Xin chào 👋/);assert.match(outputs[1],/public-model/);assert.equal(parser.finish(),true);
 });
 const invalid=[
  ['missing response',{type:'response.completed'}],
  ['null response',{type:'response.completed',response:null}],
  ['array response',{type:'response.completed',response:[]}],
  ['contradictory nested failed status',{type:'response.completed',response:{status:'failed',usage}}],
  ['failed header with completed type',{type:'response.completed',response:{usage}},'response.failed'],
  ['encoded failed header with completed type',{type:'response.completed',response:{usage}},'\\u0072esponse.failed'],
  ['invalid discriminator',{type:'response.completed',response:{object:'other',usage}}],
  ['null nested status',{type:'response.completed',response:{status:null,usage}}]
 ];
 for(const [label,value,event] of invalid)await t.test('rejects '+label+' without completion or Usage',()=>{
  const parser=new SseObserver(secret,'public-model',true);let output='';
  assert.throws(()=>output=parser.push(Buffer.from((event?'event: '+event+'\n':'')+frame(value))).join(''),/Invalid SSE terminal/);
  assert.equal(output,'');assert.equal(parser.complete,false);assert.equal(parser.usage,undefined);
 });
 for(const status of ['completed','failed','incomplete'])await t.test('accepts consistent explicit '+status,()=>{
  const parser=new SseObserver(secret,'public-model',true);
  const output=parser.push(Buffer.from('event: response.'+status+'\n'+frame({type:'response.'+status,response:{status,object:'response',usage,model:'private-model'}}))).join('');
  assert.equal(parser.frameObservations[0].outcome,status);assert.deepEqual(parser.frameObservations[0].usage,usage);assert.equal(parser.complete,status==='completed');assert.match(output,new RegExp('response.'+status));
 });
 await t.test('optional nested metadata can be omitted, including header-only event identity',()=>{
  for(const value of [{type:'response.completed',response:{usage}},{response:{usage}}]){
   const parser=new SseObserver(secret,'public-model',true);
   parser.push(Buffer.from('event: response.completed\n'+frame(value)));assert.equal(parser.complete,true);assert.deepEqual(parser.usage,usage);
  }
 });
 await t.test('generic error ignores otherwise valid numeric Usage and provider details',()=>{
  const parser=new SseObserver(secret,'public-model',true);
  const output=parser.push(Buffer.from('event: error\n'+frame({response:{usage},usage,error:{message:secret}}))).join('');
  safe(output);assert.equal(parser.complete,false);assert.equal(parser.usage,undefined);assert.equal(parser.frameObservations[0].outcome,'failed');assert.doesNotMatch(output,/input_tokens/);
 });
 await t.test('duplicate terminals are supported; cross-chunk status conflict cannot emit a later completion',()=>{
  const parser=new SseObserver(secret,'public-model',true);
  const completed=frame({type:'response.completed',response:{usage}});
  parser.push(Buffer.from(completed));parser.push(Buffer.from(completed));assert.equal(parser.complete,true);
  assert.throws(()=>parser.push(Buffer.from(frame({type:'response.failed',response:{usage}}))),/Invalid SSE terminal/);assert.equal(parser.complete,false);assert.equal(parser.usage,undefined);
  const failedFirst=new SseObserver(secret,'public-model',true);failedFirst.push(Buffer.from(frame({type:'response.failed',response:{usage}})));
  assert.throws(()=>failedFirst.push(Buffer.from(completed)),/Invalid SSE terminal/);assert.equal(failedFirst.complete,false);
 });
 await t.test('malformed, oversized and trailing partial frames cannot establish a complete lifecycle',()=>{
  assert.throws(()=>new SseObserver(secret,undefined,true).push(Buffer.from('data: {broken\n\n')),/Malformed SSE/);
  assert.throws(()=>new SseObserver(secret,undefined,true).push(Buffer.from('data: '+'x'.repeat(2*1024*1024+1))),/limit/);
  const p=new SseObserver(secret,undefined,true);p.push(Buffer.from(frame({type:'response.completed',response:{usage}})+'data: {'));assert.equal(p.finish(),false);assert.equal(p.complete,false);assert.equal(p.usage,undefined);
 });
});
