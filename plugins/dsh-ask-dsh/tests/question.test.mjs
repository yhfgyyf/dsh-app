import test from 'node:test'
import assert from 'node:assert/strict'
import {bridge} from '../src/bridge.js'

test('旧扩展和重试请求也不能把图片放入主会话',async()=>{
  const secret='1'.repeat(64),id=crypto.randomUUID(),calls=[]
  const handler=bridge({authorize:()=>true,forward:q=>{calls.push(q);return {ok:true}}})
  for(const op of ['reserve','image']){
    const reply=await handler({op,id,secret,mime:'image/png',data:'iVBORw0KGgo='})
    assert.equal(reply.ok,false)
  }
  assert.deepEqual(calls,[])
})

test('图片窗口只允许配对资料访问，关闭时中止回答，移除图片不再传送',async()=>{
  const {popupQuestions}=await import('../src/questions.js')
  const saved=[],calls=[]
  const popup=popupQuestions({
    get:()=>({currentSelection:()=>({provider:'a',model:'text'})}),
    attachments:{saveImage:async data=>{saved.push(data);return {id:'shot'}}},
    llm:{listProviders:()=>[{id:'a'}],listModels:()=>[{id:'text',inputModalities:['text']},{id:'eye',inputModalities:['image']}],
      async *stream(req){
        calls.push(req)
        if(req.messages[0].content.length===2)await new Promise(resolve=>req.signal.addEventListener('abort',resolve,{once:true}))
        yield {type:'text-delta',text:'ok'}
        yield {type:'finish',reason:{kind:'stop'}}
      }}
  })
  const handle=bridge({authorize:()=>true,popup})
  const ask=(req,secret='a')=>handle({...req,id:crypto.randomUUID(),secret:secret.repeat(64)})
  const submit={op:'submit',index:0,prompt:'test',quote:true,image:{data:'iVBORw0KGgo=',mime:'image/png'}}
  try{
    const {ticket}=await ask({op:'picture'})
    assert.equal((await ask({op:'open',ticket},'b')).ok,false)
    const draft=await ask({op:'open',ticket})
    assert.deepEqual(draft.models.map(m=>m.model),['eye'])
    assert.equal(draft.index,0)
    assert.equal((await ask({...submit,ticket},'b')).ok,false)
    assert.equal(saved.length,0)
    const pending=ask({...submit,ticket})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await ask({op:'close',ticket})).ok,true)
    assert.equal(calls[0].signal.aborted,true)
    assert.ok((await pending).error)
    assert.equal((await ask({...submit,ticket})).ok,false)
    const next=await ask({op:'picture'})
    await ask({op:'open',ticket:next.ticket})
    assert.equal((await ask({...submit,ticket:next.ticket,quote:false})).text,'ok')
    assert.equal(saved.length,1)
    assert.deepEqual(calls[1].messages[0].content,[{type:'text',text:'test'}])
  }finally{popup.dispose()}
})

test('新版文字与图片共用弹窗，文字保留默认模型、用户引用、配对隔离和原窗口的等待时间',async t=>{
  const timeout=t.mock.method(AbortSignal,'timeout')
  const {popupQuestions}=await import('../src/questions.js')
  const calls=[]
  const popup=popupQuestions({
    get:()=>({currentSelection:()=>({provider:'a',model:'text'})}),
    llm:{listProviders:()=>[{id:'a'}],listModels:()=>[{id:'text',inputModalities:['text']},{id:'eye',inputModalities:['image']}],
      async *stream(req){
        calls.push(req)
        yield {type:'text-delta',text:'**ok**'}
        yield {type:'finish',reason:{kind:'stop'}}
      }}
  })
  const handle=bridge({authorize:()=>true,popup,question:()=>assert.fail('重复打开旧窗口')})
  const ask=(req,secret='a')=>handle({...req,id:crypto.randomUUID(),secret:secret.repeat(64)})
  try{
    assert.equal((await ask({op:'text',popup:true,text:' '})).ok,false)
    const {ticket}=await ask({op:'text',popup:true,text:'引用内容',site:'example.org'})
    assert.equal((await ask({op:'open',ticket},'b')).ok,false)
    const draft=await ask({op:'open',ticket})
    assert.equal(draft.text,'引用内容')
    assert.equal(draft.site,'example.org')
    assert.deepEqual(draft.models.map(m=>m.model),['text','eye'])
    assert.equal(draft.index,0)
    assert.equal(calls.length,0)
    assert.equal((await ask({op:'submit',ticket,index:0,prompt:'测试',quote:true})).text,'**ok**')
    assert.equal(timeout.mock.calls.at(-1).arguments[0],180000)
    assert.match(calls[0].messages[0].content[0].text,/引用内容/)
    assert.equal((await ask({op:'close',ticket})).ok,true)
    assert.equal((await ask({op:'open',ticket})).ok,false)
  }finally{popup.dispose()}
})

test('文字提问独立，不向网页开放发送能力',async()=>{
  const secret='1'.repeat(64),id=crypto.randomUUID(),calls=[]
  const handler=bridge({authorize:()=>true,question:x=>calls.push(x),forward:()=>assert.fail('原窗口被修改')})
  assert.equal((await handler({op:'send',secret,id,text:'do not send'})).ok,false)
  await handler({op:'text',secret,id,text:'quoted text',site:'example.org'})
  assert.equal(calls.length,1)
})
test('每个窗口自行保留上下文，只在手动发送后调用所选模型，不加载目录和工具',async()=>{
  const {questions}=await import('../src/questions.js')
  const events=[],calls=[],choices=[{provider:'ds',model:'one'},{provider:'ds',model:'two'}]
  const client={llm:{async *stream(options){
    calls.push(options)
    yield {type:'text-delta',text:'answer'}
    yield {type:'finish',reason:{kind:'stop'}}
  }}}
  const chat=questions(client,event=>events.push(event))
  const open=text=>chat.open({text,site:'a.test',models:choices},async data=>({ok:true,id:data.id}))
  const a=await open('first'),b=await open('second')
  assert.equal(calls.length,0)
  await chat.act({id:a.id,action:'submit',index:1,prompt:'解释',quote:true})
  await chat.act({id:b.id,action:'submit',index:0,prompt:'translate',quote:true})
  await chat.act({id:a.id,action:'submit',index:1,prompt:'继续',quote:false})
  assert.equal(calls[0].model,'two')
  assert.equal(calls[1].model,'one')
  assert.doesNotMatch(JSON.stringify(calls[1].messages),/first/)
  assert.match(calls[0].messages[0].content[0].text,/first/)
  assert.deepEqual(calls[2].messages.map(m=>m.role),['user','assistant','user'])
  for(const call of calls){
    assert.deepEqual(call.tools,[])
    assert.equal(call.cwd,undefined)
    assert.equal(call.sessionId,undefined)
  }
  await chat.act({id:a.id,action:'close'})
  await chat.act({id:a.id,action:'submit',index:1,prompt:'closed'})
  assert.equal(calls.length,3)
  chat.dispose()
})
test('停止时取消请求，不将中断的问题写入下一轮，已关闭的窗口不接收迟到内容',async()=>{
  const {questions}=await import('../src/questions.js')
  const events=[],requests=[]
  const chat=questions({llm:{async *stream(req){
    requests.push(req)
    await new Promise(resolve=>req.signal.addEventListener('abort',resolve,{once:true}))
    yield {type:'text-delta',text:'late'}
  }}},e=>events.push(e))
  const {id}=await chat.open({text:'quote',models:[{provider:'ds',model:'one',selected:true}]},async v=>({id:v.id,ok:true}))
  const submit=()=>chat.act({id,action:'submit',index:0,prompt:'ask',quote:true})
  const a=submit()
  await submit()
  await chat.act({id,action:'stop'})
  await a
  assert.equal(requests.length,1)
  assert.equal(events[0].data.error,'已停止')
  const b=submit()
  await chat.act({id,action:'close'})
  await b
  assert.equal(requests[1].messages.length,1)
  assert.equal(events.length,1)
})
test('提问跟随 DSH 默认模型，不使用旧版偏好，不向文本模型发图',async()=>{
  const {questions}=await import('../src/questions.js')
  const {readImage}=await import('../src/vision.js')
  const client={get:()=>null,llm:{listProviders:()=>[{id:'ds'}],listModels:async()=>[{id:'one',inputModalities:['text']}]}}
  const chat=questions(client,()=>{})
  const result=await chat.open({text:'hello',models:[{provider:'ds',model:'one',selected:true}],choice:{provider:'gone',model:'one'}},async value=>({ok:true,index:value.index}))
  assert.equal(result.index,0)
  assert.equal((await readImage(client,{provider:'ds',model:'one'})).ok,false)
  chat.dispose()
})
