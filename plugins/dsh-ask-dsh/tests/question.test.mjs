import test from 'node:test'
import assert from 'node:assert/strict'
import {bridge} from '../src/bridge.js'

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
  const open=text=>chat.open({text,site:'a.test',models:choices,choice:choices[1]},async data=>({ok:true,id:data.id}))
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
test('模型选项失效时需要重选，不会换用其他供应商或将材料发给文本模型识图',async()=>{
  const {questions}=await import('../src/questions.js')
  const {readImage}=await import('../src/vision.js')
  const client={get:()=>null,llm:{listProviders:()=>[{id:'ds'}],listModels:async()=>[{id:'one',inputModalities:['text']}]}}
  const chat=questions(client,()=>{})
  const result=await chat.open({text:'hello',models:[{provider:'ds',model:'one',selected:true}],choice:{provider:'gone',model:'one'}},async value=>({ok:true,index:value.index}))
  assert.equal(result.index,-1)
  assert.equal((await readImage(client,{provider:'ds',model:'one'})).ok,false)
  chat.dispose()
})
