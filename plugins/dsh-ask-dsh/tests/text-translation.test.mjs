import {test} from 'node:test'
import assert from 'node:assert/strict'
import {materials} from '../src/bridge.js'
import {translateText} from '../src/translate.js'

const request={op:'translate-text',segments:['How are you?','More'],language:'Français'}
function fixture(result,finish='stop'){
  const calls=[]
  const ctx={
    get:()=>({currentSelection:()=>({provider:'configured',model:'text-only'})}),
    llm:{
      resolveModelInfo:async()=>({reasoning:{efforts:[{id:'off'}]}}),
      async *stream(options){
        calls.push(options)
        yield {type:'text-delta',text:'partial'}
        yield {type:'block-end',block:{type:'text',text:result}}
        yield {type:'finish',reason:{kind:finish}}
      },
    },
  }
  const controller=new AbortController()
  const accept=materials({translateText:req=>translateText(ctx,req,controller.signal)})
  return {accept,calls}
}

test('划词只发送选段到默认文字模型，不使用图片模型、工具或主会话',async()=>{
  const {accept,calls}=fixture('```json\n[[1,"Comment ça va ?"],[2,"Plus"]]\n```')
  const result=await accept({...request,site:'example.org',provider:'other',model:'image'})
  assert.deepEqual(result,{ok:true,translations:['Comment ça va ?','Plus']})
  assert.equal(calls.length,1)
  const [call]=calls
  assert.equal(call.provider,'configured')
  assert.equal(call.model,'text-only')
  assert.equal(call.reasoningEffort,'off')
  assert.deepEqual(call.tools,[])
  assert.equal(call.messages.length,1)
  assert.deepEqual(call.messages[0].content,[{type:'text',text:'[[1,"How are you?"],[2,"More"]]'}])
  assert.match(call.system,/Français/)
})

test('不完整、错位、重复、非文字或截断的译文整组丢弃',async()=>{
  for(const result of ['error','[[1,"a"]]','[[2,"b"],[1,"a"]]','[[1,"a"],[1,"b"]]','[[1,"a"],[2," "]]','[[1,0],[2,"b"]]']){
    assert.equal((await fixture(result).accept(request)).ok,false)
  }
  assert.equal((await fixture('[[1,"a"],[2,"b"]]','length').accept(request)).ok,false)
})

test('空白、越界选区和非法目标语言均不调用模型',async()=>{
  const {accept,calls}=fixture('[]')
  for(const segments of [[],null,[{}],[' '],['a'.repeat(12001)],Array(201).fill('a')]){
    assert.equal((await accept({...request,segments})).ok,false)
  }
  assert.equal((await accept({...request,language:'unexpected'})).ok,false)
  assert.equal(calls.length,0)
})
