import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/kgpt-ai/handler.mjs';

const USER='11111111-1111-4111-8111-111111111111';
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
function make({env={},role='user',local,cloud}={}) {
  const urls=[];
  const client={auth:{getUser:async()=>({data:{user:{id:USER}}})},
    from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role,status:'active'}})})})}),
    rpc:async name=>name==='kgpt_ai_consume_rate'?{data:true}:{data:{gemini:{id:'a',key:'AIza-test-key-123'}}}};
  const vars={SUPABASE_URL:'https://t.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'s',LOCAL_AI_URL:'https://pc.tail1.ts.net',LOCAL_AI_MODEL:'qwen-vl',LOCAL_AI_KEY:'secret-local',...env};
  const handler=createHandler({createClient:()=>client,env:n=>vars[n],
    fetchImpl:async(url,opt)=>{urls.push([String(url),opt]);return String(url).includes('pc.tail1')?local(url,opt):cloud(url,opt);}});
  const call=body=>handler(new Request('https://t.supabase.co/f',{method:'POST',headers:{Authorization:'Bearer tok','Content-Type':'application/json'},body:JSON.stringify(body)}));
  return {call,urls};
}
const ask={action:'generate',provider:'gemini',model:'gemini-3.8-flash',parts:[{text:'xin chào'}],config:{responseMimeType:'application/json'}};
const ok=text=>json({choices:[{message:{content:text},finish_reason:'stop'}]});
const gem=()=>json({candidates:[{content:{parts:[{text:'{"from":"gemini"}'}]},finishReason:'STOP'}]});

test('priority: dùng máy trung gian, gửi Bearer key và không gọi Gemini',async()=>{
  const {call,urls}=make({local:()=>ok('<think>x</think>{"a":1}'),cloud:gem});
  const res=await call(ask), data=await res.json();
  assert.equal(data.provider,'local'); assert.equal(data.output,'{"a":1}');
  assert.equal(urls.length,1); assert.equal(urls[0][0],'https://pc.tail1.ts.net/v1/chat/completions');
  assert.equal(urls[0][1].headers.Authorization,'Bearer secret-local');
});
test('priority: máy lỗi/tắt thì tự chuyển Gemini',async()=>{
  for (const local of [()=>json({},500),()=>{throw new Error('down')},()=>ok('không phải json')]) {
    const {call}=make({local,cloud:gem}); const data=await (await call(ask)).json();
    assert.equal(data.provider,'gemini');
  }
});
test('gửi ảnh dạng image_url; PDF bỏ qua máy và dùng Gemini',async()=>{
  const img={action:'generate',provider:'gemini',model:'gemini-3.8-flash',parts:[{text:'đọc'},{inline_data:{mime_type:'image/png',data:'AAAA'}}]};
  let a=make({local:()=>ok('xong'),cloud:gem}); assert.equal((await (await a.call(img)).json()).provider,'local');
  assert.equal(JSON.parse(a.urls[0][1].body).messages[1].content[1].image_url.url,'data:image/png;base64,AAAA');
  const pdf={...img,parts:[{inline_data:{mime_type:'application/pdf',data:'AAAA'}}]};
  a=make({local:()=>ok('xong'),cloud:gem}); assert.equal((await (await a.call(pdf)).json()).provider,'gemini');
});
test('fallback: chỉ gọi máy khi Gemini lỗi; mode off/URL http bị bỏ qua',async()=>{
  let a=make({env:{LOCAL_AI_MODE:'fallback'},local:()=>ok('{"l":1}'),cloud:gem}); assert.equal((await (await a.call(ask)).json()).provider,'gemini');
  a=make({env:{LOCAL_AI_MODE:'fallback'},local:()=>ok('{"l":1}'),cloud:()=>json({error:{}},503)}); assert.equal((await (await a.call(ask)).json()).provider,'local');
  for (const env of [{LOCAL_AI_MODE:'off'},{LOCAL_AI_URL:'http://pc.tail1.ts.net'}]) {
    a=make({env,local:()=>ok('{"l":1}'),cloud:gem}); assert.equal((await (await a.call(ask)).json()).provider,'gemini');
  }
});
test('localCheck chỉ dành cho admin và không lộ key',async()=>{
  let a=make({role:'user',local:()=>json({}),cloud:gem}); assert.equal((await a.call({action:'localCheck'})).status,403);
  a=make({role:'admin',local:url=>String(url).endsWith('/models')?json({data:[{id:'qwen-vl'}]}):ok('OK'),cloud:gem});
  const res=await a.call({action:'localCheck'}), text=await res.text(), data=JSON.parse(text);
  assert.equal(data.ok,true); assert.equal(data.modelFound,true); assert.ok(!text.includes('secret-local'));
});
