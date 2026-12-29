import test from 'node:test'
import assert from 'node:assert/strict'
import {webHost} from '../src/web.js'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

function fixture(){
  const routes=new Map(),calls=[],dispose=[]
  const ctx={effect(fn){dispose.push(fn())},connection:{fetch:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}}},
    get:()=>({currentSelection:()=>({provider:'local',model:'demo'})}),llm:{
      listProviders:()=>[{id:'local'}],listModels:()=>[{id:'demo',inputModalities:['image']}],resolveModelInfo:()=>({}),
      async *stream(o){calls.push(o);yield {type:'text-delta',text:'answer'};yield {type:'finish',reason:{kind:'stop'}}}
    },attachments:{saveImage:async()=>({id:'test'})}}
  webHost(ctx)
  async function post(body,headers={'content-type':'application/json'}){
    const req=new Request('http://localhost/api/ask-dsh',{method:'POST',headers,body:JSON.stringify({id:crypto.randomUUID(),...body})})
    const res=await routes.get('/api/ask-dsh').fetch(req)
    if(res.headers.get("content-type")==="application/x-ndjson")return JSON.parse((await res.text()).trim().split("\n").at(-1))
    return res.json()
  }
  return {post,calls,routes,close:()=>dispose.reverse().forEach(fn=>fn?.())}
}
test('WebUI only mounts owner routes, rejects wrong generation and does not use native pairing',async()=>{
 const {post,calls,close,routes}=fixture()
 const {instance}=await post({op:'status'})
 assert.ok(instance)
 assert.equal((await post({op:'models'})).ok,false)
 assert.equal((await post({op:'models',instance:'old'})).ok,false)
 assert.equal((await post({op:'models',instance},{'content-type':'text/plain'})).ok,false)
 assert.equal((await post({op:'pair',instance})).ok,false)
 assert.equal((await post({op:'models',instance})).models[0].model,'demo')
 assert.equal(calls.length,0)
 close();assert.equal(routes.size,0)
})
test('WebUI reuses direct vision path and handles isolated followups without invoking tools',async()=>{
 const {post,calls,close}=fixture()
 const {instance}=await post({op:'status'})
 const api=request=>post({instance,...request})
 assert.equal((await api({op:'ocr',provider:'',model:'',data:'iVBORw0KGgo=',mime:'image/png'})).original,'answer')
 const {ticket}=await api({op:'text',text:'quoted',site:'example.test'})
 assert.ok(ticket);assert.equal(calls.length,1)
 const draft=await api({op:'open',ticket})
 assert.equal(draft.text,'quoted')
 assert.equal((await api({op:'open',ticket})).ok,false)
 for(const prompt of ['one','two']){
   const reply=await api({op:'submit',ticket,index:0,prompt,quote:true})
   assert.equal(reply.text,'answer')
 }
 assert.equal(calls[2].messages.length,3)
 assert.ok(calls[1].messages[0].content[0].text.includes('quoted'))
 assert.equal(calls[2].messages[2].content[0].text,'two')
 assert.deepEqual(calls[2].tools,[])
 await api({op:'close',ticket})
 assert.equal((await api({op:'submit',ticket,index:0,prompt:'three'})).ok,false)
 close()
})
test('图片提问不写入主会话，发送时才添加图片，后续问题复用同一份图片',async()=>{
  const {post,calls,close}=fixture()
  try{
    const {instance}=await post({op:'status'})
    const {ticket}=await post({instance,op:'picture',site:'example.test'})
    assert.ok(ticket)
    const api=request=>post({instance,ticket,...request})
    const draft=await api({op:'open'})
    assert.equal(draft.site,'example.test')
    assert.equal(draft.models[draft.index].vision,true)
    assert.equal(calls.length,0)
    const question={op:'submit',index:0,prompt:'这是什么？',quote:true}
    assert.ok((await api(question)).error)
    assert.equal(calls.length,0)
    const image={data:'iVBORw0KGgo=',mime:'image/png'}
    assert.equal((await api({...question,image})).text,'answer')
    assert.equal((await api({...question,prompt:'继续'})).text,'answer')
    assert.equal(calls[0].messages[0].content[0].text,question.prompt)
    assert.deepEqual(calls[0].messages[0].content[1],{type:'image',attachment:{id:'test'}})
    assert.equal(calls[1].messages.length,3)
    assert.equal(calls[1].messages.flatMap(m=>m.content).filter(c=>c.type==='image').length,1)
    await api({op:'close'})
    assert.equal((await api(question)).ok,false)
  }finally{close()}
})

test('Desktop hides legacy pairing instructions without registering a WebUI target',()=>{
 let plugin
 const window={dshDesktop:{},__ModuleLoader__:{load:p=>plugin=p.factory()}}
 window.top=window
 let style,dispose
 const document={createElement(tag){assert.equal(tag,'style');return {remove(){style=null}}},head:{append(el){style=el}}}
 runInNewContext(readFileSync(new URL('../src/client.js',import.meta.url),'utf8'),{window,document})
 plugin.apply({effect:fn=>{dispose=fn()}})
 assert.match(style.textContent,/^\[data-ask-dsh\]>p:not\(\[role\]\)/)
 dispose()
 assert.equal(style,null)
})

test('Chrome selection stays on WebUI after tab loss and never hands the Desktop secret to the page',async t=>{
  const {native,preferences,destination}=await import('../extension/api.js')
  const obsolete={provider:'removed',model:'old'}
  const local={backend:'web',key:'desktop-only',language:'English',web_language:'简体中文',chat:obsolete,web_chat:obsolete}
  const session={}
  const storage=data=>({get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,data[k]]))})
  let desktop=0
  globalThis.chrome={
    storage:{local:storage(local),session:storage(session)},
    scripting:{executeScript:async({args:[link,body],target})=>{
      assert.equal(link.origin,'https://example.test')
      assert.equal(target.tabId,42)
      assert.equal(body.secret,undefined)
      assert.equal('choice' in body,false)
      return [{result:{ok:true,models:[]}}]
    }},
    runtime:{sendNativeMessage:async(name,body)=>{
      ++desktop
      assert.equal(body.secret,local.key)
      assert.equal('choice' in body,false)
      return {ok:true}
    }}
  }
  t.after(()=>delete globalThis.chrome)
  await assert.rejects(native('text',{text:'private'}),/WebUI/)
  session.webLink={tabId:42,origin:'https://example.test',instance:'one'}
  const pinned=await destination()
  assert.equal((await preferences(pinned)).language,'简体中文')
  assert.equal('chat' in await preferences(pinned),false)
  local.backend='desktop'
  assert.equal((await preferences(await destination())).language,'English')
  assert.deepEqual((await native('models',{},undefined,pinned)).models,[])
  assert.equal(desktop,0)
  await native('text',{text:'selection'})
  assert.equal(desktop,1)
})

test('the settings popup keeps the model picker in the question window',()=>{
  const html=readFileSync(new URL('../extension/popup.html',import.meta.url),'utf8')
  assert.doesNotMatch(html,/关闭推理|仅用于 Ask DSH|文字提问|id="chat"/)
  assert.match(html,/<select id="vision"/)
  assert.match(html,/<select id="language"/)
  assert.match(readFileSync(new URL('../extension/question.html',import.meta.url),'utf8'),/<select id="model"/)
})

test('Chrome checks the WebUI origin and generation before posting a selection',async()=>{
  const {callWeb}=await import('../extension/web.js')
  const requests=[]
  const location=new URL('http://127.0.0.1:1234/?unrelated=1')
  const document={head:{querySelector:()=>({})},baseURI:location.href}
  const call=runInNewContext('('+callWeb.toString()+')',{
    location,document,URL,fetch:async(url,init)=>{
      assert.equal(url.href,location.origin+'/api/ask-dsh')
      assert.equal(init.redirect,'error')
      const data=JSON.parse(init.body)
      requests.push(data)
      return Response.json({ok:true,instance:'live'})
    }
  })
  const body={op:'text',text:'example'}
  assert.equal((await call({origin:'https://example.test',instance:'live'},body)).ok,false)
  assert.equal(requests.length,0)
  assert.equal((await call({origin:location.origin,instance:'restarted'},body)).ok,false)
  assert.deepEqual(requests,[{op:'status'}])
  assert.ok((await call({origin:location.origin,instance:'live'},body)).ok)
  assert.deepEqual(requests.at(-1),{...body,instance:'live'})
})
