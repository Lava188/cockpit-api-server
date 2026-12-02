const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
class Sink extends EventEmitter {
 constructor(){super();this.frames=[];this.headers={};this.headersSent=false;this.destroyed=false;this.writableEnded=false;this.code=200;}
 setHeader(k,v){this.headers[k]=v;return this;}
 status(code){this.code=code;return this;}
 set(headers){Object.assign(this.headers,headers);return this;}
 flushHeaders(){this.headersSent=true;}
 json(value){this.value=value;this.headersSent=true;this.end();}
 write(frame){this.headersSent=true;this.frames.push(frame);this.emit('frame',frame);return true;}
 end(){this.writableEnded=true;}
 destroy(){this.destroyed=true;this.emit('close');}
}
const terminal=(status='completed',usage={input_tokens:3,output_tokens:2,total_tokens:5})=>'data: '+JSON.stringify({type:'response.'+status,response:{model:'private-model',usage}})+'\n\n';

test('billing-independent JSON and SSE via real secured synthetic loopback ProviderService',async t=>{
 const {ProviderService}=await import('../dist/provider/provider.module.js');
 const {SourceCredentials}=await import('../dist/sources/credentials.js');
 const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
 const {GatewayTransport}=await import('../dist/gateway/transport.js');
 const secret='synthetic-transport-secret"escaped';
 const received=[];let handler=(_req,res)=>res.end('{}');
 const sockets=new Set();
 const server=createServer(async(req,res)=>{
  let bytes='';for await(const c of req)bytes+=c;
  received.push({url:req.url,body:JSON.parse(bytes),authorization:req.headers.authorization});handler(req,res);
 });
 server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));});
 const base='http://127.0.0.1:'+server.address().port+'/v1';
 const credentials=new SourceCredentials({SOURCE_ENCRYPTION_KEYS:JSON.stringify({v1:'11'.repeat(32)}),SOURCE_ENCRYPTION_VERSION:'v1',SOURCE_FINGERPRINT_KEY:'22'.repeat(32)});
 const source={id:randomUUID(),assignment_id:randomUUID(),base_url:base,supported_models:['private-model']};Object.assign(source,credentials.encrypt(secret,source.id));
 const provider=new ProviderService(credentials,new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:base,addresses:['127.0.0.1']}])}));
 const monitor=[];const claimed=new Set();let monitoringFails=false;
 const transport=new GatewayTransport(provider,{claim:async ref=>{
  if(claimed.has(ref.executionId))throw Error('Already claimed');claimed.add(ref.executionId);
  return {...ref,deadline:Date.now()+1000,source,publicModel:'public-model',upstreamModel:'private-model'};
 }},{record:async o=>{if(monitoringFails)throw Error('Unavailable');monitor.push(o);}});
 const run=async(body={},sink=new Sink(),signal)=>{
  const before=received.length,ref={requestId:randomUUID(),executionId:randomUUID()};
  const result=await transport.forward(ref,{model:'public-model',input:'synthetic',...body},sink,signal);
  assert.ok(received.length-before<=1,'at most one attempted POST');
  assert.equal(JSON.stringify(result).includes(secret),false);return {...result,sink,ref};
 };
 await t.test('JSON forwards body, maps model, normalizes public metadata, redacts keys and values',async()=>{
  handler=(_req,res)=>res.end(JSON.stringify({object:'response',id:'resp_synthetic',status:'completed',model:'private-model',output:[],usage:{input_tokens:3,output_tokens:2,total_tokens:5},[secret]:{nested:secret}}));
  const r=await run({instructions:'synthetic instructions',tools:[{type:'function',name:'synthetic'}]});
  const sent=received.at(-1);assert.equal(sent.url,'/v1/responses');assert.equal(sent.authorization,'Bearer '+secret);
  assert.equal(sent.body.model,'private-model');assert.equal(sent.body.instructions,'synthetic instructions');assert.equal(sent.body.tools[0].name,'synthetic');
  assert.equal('max_output_tokens' in sent.body,false);assert.equal(r.sink.value.model,'public-model');
  assert.equal(r.outcome.status,'completed');assert.equal(r.outcome.usage.totalTokens,'5');assert.match(JSON.stringify(r.sink.value),/REDACTED/);assert.equal(JSON.stringify(r.sink.value).includes(JSON.stringify(secret).slice(1,-1)),false);
 });
 await t.test('caller output cap is unchanged; monitoring failure never repeats a POST',async()=>{
  monitoringFails=true;const before=received.length;const r=await run({max_output_tokens:9000000});monitoringFails=false;
  assert.equal(received.at(-1).body.max_output_tokens,9000000);assert.equal(r.monitoringDelivered,false);assert.equal(received.length,before+1);
 });
 for(const http of [401,403,429,400,500])await t.test('upstream HTTP '+http+' is sanitized without retry',async()=>{
  handler=(_req,res)=>{res.writeHead(http);res.end(JSON.stringify({status:'failed',usage:{input_tokens:1,output_tokens:0},error:{message:secret}}));};
  const before=received.length,r=await run();assert.equal(r.outcome.status,'failed');assert.equal(r.sink.code,[401,403,500].includes(http)?502:http);assert.equal(received.length,before+1);assert.doesNotMatch(JSON.stringify(r.sink.value),/synthetic-transport/);
 });
 await t.test('HTTP 200 malformed/empty envelope does not fabricate success or zero usage',async()=>{
  handler=(_req,res)=>res.end('{}');const r=await run();assert.equal(r.outcome.status,'incomplete');assert.equal(r.outcome.usage.inputTokens,null);
 });
 await t.test('redirect rejection does not follow or retry POST',async()=>{
  handler=(_req,res)=>{res.writeHead(307,{location:base+'/responses'});res.end();};const before=received.length;
  const r=await run();assert.equal(r.sink.code,502);assert.equal(received.length,before+1);
 });
 await t.test('bounded JSON parsing rejects oversized and malformed responses',async()=>{
  handler=(_req,res)=>res.end('x'.repeat(16*1024*1024+1));assert.equal((await run()).outcome.status,'failed');
  handler=(_req,res)=>res.end('{broken');assert.equal((await run()).outcome.status,'failed');
 });
 await t.test('deadline interrupts a hanging upstream',async()=>{
  handler=()=>{};const r=await run();assert.equal(r.outcome.status,'timeout');assert.equal(r.sink.code,504);assert.equal(r.outcome.usage.inputTokens,null);
 });
 await t.test('client abort before dispatch sends zero POSTs and abort during JSON sends once',async()=>{
  const before=received.length;assert.equal((await run({},new Sink(),AbortSignal.abort())).outcome.status,'cancelled');assert.equal(received.length,before);
  const c=new AbortController();handler=()=>c.abort();const r=await run({},new Sink(),c.signal);assert.equal(r.outcome.status,'cancelled');assert.equal(received.length,before+1);
 });
 await t.test('SSE delivers before EOF with UTF-8 fragmentation and multiple frames per chunk',async()=>{
  const sink=new Sink();let first=false,eof=false;
  sink.once('frame',frame=>{assert.equal(eof,false);assert.match(frame,/Xin chào 👋/);first=true;finish();});
  let finish;
  const gate=new Promise(r=>finish=r);
  handler=async(_req,res)=>{
   res.writeHead(200,{'content-type':'text/event-stream'});
   const bytes=Buffer.from('data: '+JSON.stringify({type:'response.output_text.delta',delta:'Xin chào 👋',model:'private-model',[secret]:secret})+'\n\n');
   for(const byte of bytes)res.write(Buffer.from([byte]));await gate;eof=true;res.end(terminal()+terminal());
  };
  const before=received.length,r=await run({stream:true},sink);assert.equal(first,true);assert.equal(received.length,before+1);
  assert.equal(r.outcome.status,'completed');assert.equal(r.outcome.usage.totalTokens,'5');assert.equal(sink.frames.length,3);assert.doesNotMatch(sink.frames.join(''),/private-model/);assert.match(sink.frames[0],/REDACTED/);
 });
 for(const state of ['failed','incomplete'])await t.test('SSE explicit '+state+' terminal retains outcome',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(terminal(state));};
  const r=await run({stream:true});assert.equal(r.outcome.status,state);assert.equal(r.sink.frames.length,1);assert.doesNotMatch(r.sink.frames.join(''),/response.completed/);
 });
 await t.test('EOF without terminal, truncated tail and malformed frame stay incomplete',async()=>{
  for(const frame of ['data: {"type":"response.output_text.delta","delta":"synthetic"}\n\n',terminal()+'data: {', 'data: {broken\n\n']){
   handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame);};
   const r=await run({stream:true});assert.equal(r.outcome.status,'incomplete');assert.equal(r.outcome.usage.inputTokens,null);
  }
 });
 await t.test('conflicting terminal usage is uncertain and never last-wins',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(terminal()+terminal('completed',{input_tokens:9,output_tokens:0}));};
  const r=await run({stream:true});assert.equal(r.outcome.usage.state,'conflicting');assert.equal(r.outcome.usage.totalTokens,null);
 });
 await t.test('conflicting terminal statuses do not report completed',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(terminal('failed')+terminal());};
  assert.equal((await run({stream:true})).outcome.status,'incomplete');
 });
 await t.test('SSE oversized frames fail without fake success',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+ 'x'.repeat(2*1024*1024+1));};
  const r=await run({stream:true});assert.equal(r.outcome.status,'incomplete');assert.equal(r.sink.frames.length,0);assert.equal(r.sink.destroyed,true);
 });
 await t.test('client cancellation and backpressure cancellation stop incremental transport',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"response.output_text.delta","delta":"synthetic"}\n\n');};
  for(const blocked of [false,true]){
   const c=new AbortController(),sink=new Sink();sink.write=frame=>{sink.frames.push(frame);sink.headersSent=true;queueMicrotask(()=>c.abort());return !blocked;};
   const r=await run({stream:true},sink,c.signal);assert.equal(r.outcome.status,'cancelled');assert.equal(r.outcome.usage.inputTokens,null);assert.equal(sink.listenerCount('drain'),0);assert.equal(sink.listenerCount('close'),0);
  }
 });

 await t.test('F01 duplicate-property encoded credential never reaches strict downstream or monitoring',async()=>{
  const encoded=[...secret].map(c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')).join('');
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(
   ': '+encoded+'\nunknown: '+encoded+'\nid: '+encoded+'\nevent: response.output_text.delta\ndata: { "type":"response.output_text.delta","delta":"'+encoded+'","delta":"safe" }\n\n'+terminal());};
  const before=received.length,r=await run({stream:true});assert.equal(received.length,before+1);
  const output=r.sink.frames.join('');assert.equal(output.includes(encoded),false);assert.equal(output.includes(JSON.stringify(secret).slice(1,-1)),false);
  assert.match(output,/id: \[REDACTED\]/);assert.match(output,/event: response.output_text.delta/);assert.match(output,/public-model/);
  assert.equal(r.outcome.status,'completed');assert.equal(JSON.stringify(monitor.at(-1)).includes(encoded),false);
 });
 const usage={input_tokens:3,output_tokens:2,total_tokens:5};
 const invalidTerminals=[
  ['missing response',{type:'response.completed'}],
  ['nested failed status',{type:'response.completed',response:{status:'failed',usage}}],
  ['failed header',{type:'response.completed',response:{usage}},'response.failed'],
  ['invalid discriminator',{type:'response.completed',response:{object:'other',usage}}],
  ['null response',{type:'response.completed',response:null}]
 ];
 for(const [label,value,event] of invalidTerminals)await t.test('F02 rejects '+label+' in frames and monitoring',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end((event?'event: '+event+'\n':'')+'data: '+JSON.stringify(value)+'\n\n');};
  const before=received.length,r=await run({stream:true});assert.equal(received.length,before+1);
  assert.equal(r.outcome.status,'incomplete');assert.equal(r.outcome.usage.state,'incomplete');assert.equal(r.outcome.usage.inputTokens,null);
  assert.equal(r.outcome.usage.totalTokens,null);assert.equal(r.sink.frames.length,0);assert.equal(monitor.at(-1).status,'incomplete');
 });
 for(const status of ['completed','failed','incomplete'])await t.test('strict explicit '+status+' envelope retains authoritative valid Usage',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('event: response.'+status+'\ndata: '+JSON.stringify({type:'response.'+status,response:{status,object:'response',usage,model:'private-model'}})+'\n\n');};
  const r=await run({stream:true});assert.equal(r.outcome.status,status);assert.equal(r.outcome.usage.state,'valid');assert.equal(r.outcome.usage.totalTokens,'5');assert.match(r.sink.frames[0],new RegExp('response.'+status));
 });
 await t.test('generic SSE error cannot supply authoritative response Usage',async()=>{
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('event: error\ndata: '+JSON.stringify({type:'error',response:{usage},usage,error:{message:secret}})+'\n\n');};
  const r=await run({stream:true});assert.equal(r.outcome.status,'failed');assert.equal(r.outcome.usage.state,'missing');assert.equal(r.outcome.usage.totalTokens,null);assert.doesNotMatch(r.sink.frames[0],/input_tokens|response.completed/);
 });
 for(const conflict of ['status','usage'])await t.test('terminal '+conflict+' conflicts across proven separate chunks stay uncertain',async()=>{
  const sink=new Sink();let firstDelivered;const gate=new Promise(r=>firstDelivered=r);
  sink.once('frame',()=>firstDelivered());
  handler=async(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write(conflict==='status'?terminal('failed'):terminal());await gate;
   res.end(conflict==='status'?terminal():terminal('completed',{input_tokens:9,output_tokens:0}));};
  const r=await run({stream:true},sink);assert.equal(r.outcome.usage.totalTokens,null);
  if(conflict==='status'){assert.equal(r.outcome.status,'incomplete');assert.equal(sink.frames.length,1);assert.doesNotMatch(sink.frames[0],/response.completed/);}
  else {assert.equal(r.outcome.usage.state,'conflicting');assert.equal(sink.frames.length,2);}
 });
 for(const action of ['timeout','cancel'])await t.test(action+' after terminal before EOF invalidates observation lifecycle',async()=>{
  const sink=new Sink(),controller=new AbortController();
  if(action==='cancel')sink.once('frame',()=>queueMicrotask(()=>controller.abort()));
  handler=(_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write(terminal());};
  const r=await run({stream:true},sink,controller.signal);assert.equal(r.outcome.status,action==='cancel'?'cancelled':'timeout');assert.equal(sink.frames.length,1);assert.equal(r.outcome.usage.state,'incomplete');assert.equal(r.outcome.usage.totalTokens,null);
 });
 await t.test('metadata monitoring contains only normalized allowlisted fields',()=>{
  for(const o of monitor){assert.deepEqual(Object.keys(o).sort(),['requestId','executionId','status','httpStatus','durationMs','reason','usage'].sort());assert.ok(Number.isInteger(o.durationMs));assert.equal(JSON.stringify(o).includes('synthetic'),false);}
 });
 await t.test('authority denial and already claimed reference cannot reach provider',async()=>{
  const ref={requestId:randomUUID(),executionId:randomUUID()};claimed.add(ref.executionId);const before=received.length;
  await assert.rejects(transport.forward(ref,{model:'public-model'},new Sink()));assert.equal(received.length,before);
 });
});
test('backpressure waits for drain and disconnect interrupts the wait',async()=>{
 const {writeFrame}=await import('../dist/gateway/transport.js');
 const sink=new Sink();sink.write=()=>false;let done=false;
 const p=writeFrame(sink,'synthetic',new AbortController().signal).then(()=>done=true);
 await Promise.resolve();assert.equal(done,false);sink.emit('drain');await p;assert.equal(done,true);
 const q=writeFrame(sink,'synthetic',new AbortController().signal);sink.destroy();await assert.rejects(q);assert.equal(sink.listenerCount('drain'),0);
});
