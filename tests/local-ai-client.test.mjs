import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeLocalBase,saveLocalConfig,readLocalConfig,partsToMessages,generateViaLocal,fetchLocalModels} from '../assets/js/local-ai.mjs';
import {createSecureAiClient} from '../assets/js/secure-ai.mjs';

const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};};
const ok=text=>new Response(JSON.stringify({choices:[{message:{content:text},finish_reason:'stop'}]}),{status:200});

test('chỉ nhận HTTPS *.ts.net, chuẩn hóa về /v1',()=>{
  assert.equal(normalizeLocalBase('https://desktop-c297lue.tail676a86.ts.net'),'https://desktop-c297lue.tail676a86.ts.net/v1');
  assert.equal(normalizeLocalBase('https://a.b.ts.net:8443/v1/chat/completions'),'https://a.b.ts.net:8443/v1');
  for (const bad of ['http://a.b.ts.net','https://evil.com','https://a.b.ts.net.evil.com','https://x@a.b.ts.net','https://a.b.ts.net/admin','https://a.b.ts.net/v1?x=1','']) assert.equal(normalizeLocalBase(bad),'',bad);
});
test('lưu/đọc cấu hình và từ chối địa chỉ sai',()=>{
  const s=mem(); assert.throws(()=>saveLocalConfig(s,{base:'https://evil.com'}));
  saveLocalConfig(s,{base:'https://a.b.ts.net',model:'gemini-3-flash',mode:'fallback'});
  assert.deepEqual(readLocalConfig(s),{base:'https://a.b.ts.net/v1',model:'gemini-3-flash',mode:'fallback'});
});
test('ảnh → image_url, PDF → null, bỏ <think>',async()=>{
  assert.equal(partsToMessages([{inline_data:{mime_type:'application/pdf',data:'AA'}}]),null);
  let sent; const cfg={base:'https://a.b.ts.net/v1',model:'m'};
  const r=await generateViaLocal({config:cfg,token:'jwt',parts:[{text:'x'},{inline_data:{mime_type:'image/png',data:'AAAA'}}],genConfig:{responseMimeType:'application/json'},
    fetchImpl:async(u,o)=>{sent=[u,o];return ok('<think>a</think>{"ok":1}');}});
  assert.equal(r.output,'{"ok":1}'); assert.equal(r.provider,'local');
  assert.equal(sent[0],'https://a.b.ts.net/v1/chat/completions'); assert.equal(sent[1].headers.Authorization,'Bearer jwt');
  assert.equal(JSON.parse(sent[1].body).messages[1].content[1].image_url.url,'data:image/png;base64,AAAA');
  for (const f of [async()=>new Response('{}',{status:500}),async()=>{throw new Error('x')},async()=>ok('không json')])
    assert.equal(await generateViaLocal({config:cfg,token:'j',parts:[{text:'x'}],genConfig:{responseMimeType:'application/json'},fetchImpl:f}),null);
});
test('danh sách mô hình và lỗi 401 hiển thị thông báo của cầu nối',async()=>{
  assert.deepEqual(await fetchLocalModels({base:'https://a/v1',token:'t',fetchImpl:async()=>new Response(JSON.stringify({data:[{id:'gemini-3-flash'},{id:'text-embedding-x'}]}))}),['gemini-3-flash']);
  await assert.rejects(fetchLocalModels({base:'https://a/v1',token:'t',fetchImpl:async()=>new Response(JSON.stringify({error:{message:'Cầu nối từ chối token'}}),{status:401})}),/Cầu nối từ chối/);
  await assert.rejects(fetchLocalModels({base:'https://a/v1',token:'t',fetchImpl:async()=>{throw new Error('net')}}),/Tailscale/);
});
test('secureAi.generate: priority dùng máy trước, lỗi thì rơi về server; fallback ngược lại',async()=>{
  const owner='11111111-1111-4111-8111-111111111111';
  const mk=(mode,localFn)=>{const storage=mem();saveLocalConfig(storage,{base:'https://a.b.ts.net',model:'m',mode});let server=0;
    const supabase={auth:{getSession:async()=>({data:{session:{user:{id:owner},access_token:'jwt'}}})},functions:{invoke:async()=>{server++;return {data:{output:'cloud',provider:'gemini'}};}}};
    return {client:createSecureAiClient({supabase,getOwner:()=>owner,storage,fetchImpl:localFn}),count:()=>server};};
  let a=mk('priority',async()=>ok('local')); assert.equal((await a.client.generate([{text:'x'}],{},{provider:'gemini',model:'gemini-3.8-flash'})).output,'local'); assert.equal(a.count(),0);
  a=mk('priority',async()=>{throw new Error('down')}); assert.equal((await a.client.generate([{text:'x'}],{},{})).output,'cloud'); assert.equal(a.count(),1);
  a=mk('fallback',async()=>ok('local')); assert.equal((await a.client.generate([{text:'x'}],{},{})).output,'cloud');
});
