import test from 'node:test'
import assert from 'node:assert/strict'
import {readImage,catalog} from '../src/vision.js'
import {bridge} from '../src/bridge.js'

const off={efforts:[{id:'off'},{id:'high'}],defaultEffort:'high'}
const req={op:'ocr',mime:'image/png',data:'iVBORw0KGgo=',provider:'',model:''}
function fixture(text='Meeting at 10:30'){
  const calls=[]
  const models={
    other:[{id:'forced',inputModalities:['image'],reasoning:{efforts:[{id:'low'},{id:'high'}]}},{id:'plain',inputModalities:['image']}],
    'deepseek-official':[{id:'deepseek-flash',inputModalities:['image'],reasoning:off}],
  }
  const ctx={get:()=>({currentSelection:()=>({provider:'other',model:'forced'})}),
    attachments:{async saveImage(){return 'fixture'}},llm:{
      listProviders:()=>Object.keys(models).map(id=>({id})),listModels:p=>models[p].map(({id,inputModalities})=>({id,inputModalities})),
      resolveModelInfo:(p,id)=>models[p].find(m=>m.id===id),
      async *stream(options){
        calls.push(options)
        yield {type:'text-delta',text}
        yield {type:'block-end',block:{type:'text',text}}
        yield {type:'finish',reason:{kind:'stop'}}
      },
    }}
  return {ctx,calls,models}
}
test('右键只调用一次识图，不开工具或推理。自动模式避开强制思考的模型',async()=>{
  const {ctx,calls}=fixture()
  const result=await readImage(ctx,req,new AbortController().signal)
  assert.equal(result.original,'Meeting at 10:30')
  assert.equal(calls.length,1)
  assert.equal(calls[0].model,'deepseek-flash')
  assert.equal(calls[0].reasoningEffort,'off')
  assert.deepEqual(calls[0].tools,[])
  assert.equal(calls[0].sessionId,undefined)
  const list=await catalog(ctx)
  assert.equal(list.find(m=>m.autoVision).model,'deepseek-flash')
  assert.equal(list.find(m=>m.model==='forced').vision,true)
})
test('显式选择失效时不改送另一家。无推理选项的普通模型不传推理参数',async()=>{
  const {ctx,calls}=fixture()
  const request=model=>readImage(ctx,{...req,provider:'other',model},new AbortController().signal)
  assert.equal((await request('gone')).ok,false)
  assert.equal(calls.length,0)
  assert.equal((await request('plain')).ok,true)
  assert.equal('reasoningEffort' in calls[0],false)
})
test('强制推理的图片模型可手动选择，只有这种模型时自动识图可用',async()=>{
  const {ctx,calls,models}=fixture()
  const signal=new AbortController().signal
  assert.equal((await readImage(ctx,{...req,provider:'other',model:'forced'},signal)).ok,true)
  delete models['deepseek-official']
  models.other.length=1
  assert.equal((await readImage(ctx,req,signal)).ok,true)
  assert.deepEqual(calls.map(c=>c.model),['forced','forced'])
  for(const call of calls)assert.equal('reasoningEffort' in call,false)
})
test('图片能力不受列表长度与推理选项影响，缺少列表元数据时读取模型详情',async()=>{
  const {ctx,models}=fixture()
  models.other=Array.from({length:301},(_,i)=>({id:String(i),inputModalities:['text']}))
  models.other.push({id:'last',inputModalities:['image']},{id:'detail'})
  ctx.llm.resolveModelInfo=async(_p,id)=>{
    if(id==='last')throw Error('暂时不可用')
    return {inputModalities:['text','image']}
  }
  const list=await catalog(ctx)
  assert.deepEqual(list.filter(m=>m.vision).map(m=>m.model),['last','detail','deepseek-flash'])
})
test('整段翻译返回按原图定位的纯文本块，适配代码围栏。拒绝越界、空块',async()=>{
  const {ctx,calls}=fixture('```json\n[{"box":[50,180,950,650],"text":"会议时间 10:30"},{"box":[-50,0,1,2],"text":"越界"},{"box":[300,300,300,300],"text":""}]\n```')
  const res=await readImage(ctx,{...req,op:'translate',language:'简体中文',provider:'deepseek-official',model:'deepseek-flash'},new AbortController().signal)
  assert.deepEqual(res.blocks,[{box:[50,180,950,650],text:'会议时间 10:30'}])
  assert.equal(calls[0].reasoningEffort,'off')
})
test('直接读图需要已配对的扩展。重复事件去重，非配对请求和未知语言不会送入模型',async()=>{
  let count=0
  const secret='f'.repeat(64)
  const handle=bridge({authorize:id=>id===secret,vision:()=>{count++;return {ok:true}}})
  const click={...req,id:crypto.randomUUID(),secret,op:'translate',language:'简体中文'}
  for(const labelCount of [-2,0,1.2,97,'2'])
    assert.equal((await handle({...click,id:crypto.randomUUID(),labelCount})).ok,false)
  assert.equal((await handle({...click,secret:'a'.repeat(64)})).ok,false)
  assert.equal((await handle({...click,id:crypto.randomUUID(),language:'bogus'})).ok,false)
  assert.equal((await handle(click)).ok,true)
  assert.equal((await handle(click)).ok,true)
  assert.equal(count,1)
})
test('表格翻译按本机文字编号关联，乱序、缺项、重复、数字以及越界编号不串行',async()=>{
  const {ctx,calls}=fixture('[[3,"多模态理解"],["1","视觉识别"],[1,"重复"],[2,"75.4%"],[4,"Metric-2"],[5,"越界"]]')
  const response=await readImage(ctx,{...req,op:'translate',language:'简体中文',labelCount:4},new AbortController().signal)
  assert.deepEqual(response.labels,[[3,'多模态理解'],[1,'视觉识别']])
  assert.equal(calls.length,1)
  assert.equal(calls[0].reasoningEffort,'off')
  assert.deepEqual(calls[0].tools,[])
})
