import {materials} from './bridge.js'
import {questions} from './questions.js'
import {catalog,readImage} from './vision.js'

// Use the authenticated owner-only /api carrier from dsh web. No listener,
// native messaging registration, browser cookie or launcher token of our own.
export function webHost(ctx){
  const instance=crypto.randomUUID(),shutdown=new AbortController()
  const windows=new Map()
  const chat=questions(ctx,({data:{id,...value}})=>windows.get(id)?.send?.(value))
  const expired={ok:false,error:'临时提问已结束，请重新选择文字。'}
  function forget(id){
    const row=windows.get(id)
    if(!row)return
    clearTimeout(row.timer)
    windows.delete(id)
    row.send?.({done:true,error:'已关闭'})
    void chat.act({action:'close',id})
  }
  function touch(id,row,ms=3600000){
    clearTimeout(row.timer)
    row.timer=setTimeout(()=>forget(id),ms).unref()
  }
  const accept=materials({
    models:()=>catalog(ctx),
    vision:req=>readImage(ctx,req,shutdown.signal),
    async question(data){
      if(windows.size>=32)return {ok:false,error:'请先关闭不用的临时提问窗口。'}
      return chat.open({...data,models:await catalog(ctx)},({id,...draft})=>{
        const row={draft}
        windows.set(id,row)
        touch(id,row,60000)
        return {ok:true,ticket:id}
      })
    },
  })
  const json=value=>Response.json(value,{headers:{'cache-control':'no-store'}})
  async function handle(request){
    if(request.headers.get('content-type')!=='application/json')
      return json({ok:false,error:'无效请求。'})
    const body=await request.json()
    if(body?.op==='status')return json({ok:true,instance})
    if(!body || body.instance!==instance)return json({ok:false,error:'WebUI 已重启，请重新连接。'})
    const {op,ticket:id}=body
    if(!['open','submit','stop','close'].includes(op))return json(await accept(body))
    const row=windows.get(id)
    if(!row)return json(expired)
    touch(id,row)
    if(op==='close'){forget(id);return json({ok:true})}
    if(op==='open' && row.draft){
      const draft=row.draft
      row.draft=null
      return json({ok:true,...draft})
    }
    if(row.draft || op==='open')return json(expired)
    if(op==='stop'){await chat.act({id,action:'stop'});return json({ok:true})}
    if(row.send)return json({ok:false,error:'正在回答，请稍后。'})
    const encoder=new TextEncoder()
    const stream=new ReadableStream({
      start(controller){
        row.send=value=>{
          controller.enqueue(encoder.encode(JSON.stringify(value)+'\n'))
          if(value.done){row.send=null;controller.close()}
        }
        void chat.act({id,action:'submit',index:body.index,prompt:body.prompt,quote:body.quote===true})
      },
      cancel(){row.send=null;forget(id)},
    })
    return new Response(stream,{headers:{'content-type':'application/x-ndjson','cache-control':'no-store'}})
  }
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/ask-dsh',methods:['POST'],requestBody:'buffered',
    fetch:request=>handle(request).catch(()=>json({ok:false,error:'WebUI 无法处理请求，请检查模型和插件状态。'})),
  }))
  ctx.effect(()=>()=>{
    shutdown.abort()
    for(const id of windows.keys())forget(id)
    chat.dispose()
  })
}
