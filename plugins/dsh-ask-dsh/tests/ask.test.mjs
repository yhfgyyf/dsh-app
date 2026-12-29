import test from 'node:test'
import assert from 'node:assert/strict'
import {receiver} from '../../../src/renderer/ask-draft.ts'
import {bridge} from '../src/bridge.js'
const id=crypto.randomUUID(), secret='a'.repeat(64)
function fixture(){
 let owner='main', released=0, calls=[], state={phase:'plain',draftRev:4,draft:'保留原文',attachmentIds:['existing']}
 const input={state:{getSnapshot:()=>state},insertQuote:(...a)=>!!calls.push(a),focus(){},addAttachments:ids=>!!calls.push(ids)}
 const conversation={input:{for:()=>input},createDrafts:()=>[{id:'new'}],releaseDraftAttachments(){released++}}
 const send=receiver({sidebarRight:{mounted:{getSnapshot:()=>owner}},sessions:{scope:()=>input},conversation})
 return {send,calls,state,input,change:()=>owner='other',released:()=>released}
}
test('主窗口拒绝旧式文字请求，保留原草稿和附件',()=>{
 const {send,calls,state}=fixture()
 assert.equal(send({id,op:'text',text:'正文',site:'sample.test'}).ok,false)
 assert.equal(calls.length,0)
 assert.equal(state.draft,'保留原文')
 assert.deepEqual(state.attachmentIds,['existing'])
})
test('图片准备期间切会话、编辑或提交，均拒绝旧请求',()=>{
 for(const cause of ['switch','edit','lock']){
 const {send,calls,state,change}=fixture()
 assert.ok(send({id,op:'reserve'}).ok)
 if(cause==='switch')change();else if(cause==='edit')state.draftRev++;else state.phase='sending'
 assert.equal(send({id,op:'image',data:'iVBORw0KGgo=',mime:'image/png'}).ok,false)
 assert.equal(calls.length,0)
 }
})
test('只添加图片，万一被拒绝清理本次暂存',()=>{
 for(const success of [true,false]){
 const {send,input,released,calls}=fixture()
 if(!success)input.addAttachments=()=>false
 assert.ok(send({id,op:'reserve'}).ok)
 assert.equal(send({id,op:'image',data:'iVBORw0KGgo=',mime:'image/png'}).ok,success)
 assert.equal(released(),success?0:1);assert.deepEqual(calls,success?[['new']]:[])
 }
})
test('配对、校验、拒绝未授权请求、重复请求和隐式调用',async()=>{
 let paired=false, forwarded=[], count=0
 const handle=bridge({authorize:key=>paired&&key===secret,pair:async()=>paired=true,question:async req=>{forwarded.push(req);return {ok:true}},vision:async()=>{count++;return {ok:true}}})
 const req={secret,id,op:'text',text:'原文',site:'test.example'}
 assert.equal((await handle(req)).ok,false);assert.equal(forwarded.length,0)
 assert.ok((await handle({secret,id:crypto.randomUUID(),op:'pair'})).ok)
 assert.ok((await handle(req)).ok);assert.ok((await handle(req)).ok)
 assert.equal(forwarded.length,1);assert.equal(forwarded[0].secret,undefined)
 for(const invalid of [{op:'execute'},{op:'image',data:'notAnImage',mime:'image/png'},{op:'ocr'},{op:'translate'},{text:' '},{text:'x'.repeat(100001)}]){
 assert.equal((await handle({...req,...invalid,id:crypto.randomUUID()})).ok,false)}
 assert.equal(count,0);assert.equal(forwarded.length,1)
})
test('文字只发往独立窗口，忽略旧版模型偏好、工作目录和自动发送',async()=>{
 const drafts=[],questions=[]
 const handle=bridge({authorize:()=>true,forward:x=>drafts.push(x),question:x=>{questions.push(x);return {ok:true}}})
 const choice={provider:'local',model:'one'}
 const req={secret,id,op:'text',text:'quote',choice,site:'sample.org',cwd:'/old',autoSend:true}
 assert.equal((await handle(req))?.ok,true)
 await handle(req)
 assert.deepEqual(drafts,[])
 assert.deepEqual(questions,[{id,text:'quote',site:'sample.org'}])
})
test('提问窗口提供已启用的文本模型，识图限定支持图片的模型',async()=>{
 const {catalog}=await import('../src/vision.js')
 const ctx={get:()=>({currentSelection:()=>({provider:'p',model:'a'})}),llm:{listProviders:()=>[{id:'p'}],resolveModelInfo:async()=>({}),listModels:async()=>[{id:'a',inputModalities:['text']},{id:'b',inputModalities:['text','image']}]}}
 const models=await catalog(ctx)
 assert.deepEqual(models.map(x=>[x.model,x.vision,x.selected]),[['a',false,true],['b',true,false]])
})
