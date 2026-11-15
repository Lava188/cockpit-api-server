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
