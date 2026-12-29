import {materials} from './bridge.js'
import {popupQuestions} from './questions.js'
import {catalog,readImage} from './vision.js'
import {translateText} from './translate.js'

// Use the authenticated owner-only /api carrier from dsh web. No listener,
// native messaging registration, browser cookie or launcher token of our own.
export function webHost(ctx){
  const instance=crypto.randomUUID(),shutdown=new AbortController()
  const popup=popupQuestions(ctx)
  const accept=materials({
    models:()=>catalog(ctx),
    vision:req=>readImage(ctx,req,shutdown.signal),
    translateText:req=>translateText(ctx,req,shutdown.signal),
    question:data=>popup.open(data),
  })
  const json=value=>Response.json(value,{headers:{'cache-control':'no-store'}})
  async function handle(request){
    if(request.headers.get('content-type')!=='application/json')
      return json({ok:false,error:'无效请求。'})
    const body=await request.json()
    if(body?.op==='status')return json({ok:true,instance})
    if(!body || body.instance!==instance)return json({ok:false,error:'WebUI 已重启，请重新连接。'})
    const {op,ticket}=body
    if(['picture','open','stop','close'].includes(op))return json(await popup.request(body))
    if(op!=='submit')return json(await accept(body))
    const encoder=new TextEncoder()
    let cancelled=false
    const stream=new ReadableStream({
      async start(controller){
        const write=value=>{
          if(!cancelled)controller.enqueue(encoder.encode(JSON.stringify(value)+'\n'))
        }
        const result=await popup.request(body,write)
        write({...result,done:true})
        if(!cancelled)controller.close()
      },
      cancel(){cancelled=true;return popup.request({op:'close',ticket})},
    })
    return new Response(stream,{headers:{'content-type':'application/x-ndjson','cache-control':'no-store'}})
  }
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/ask-dsh',methods:['POST'],requestBody:'buffered',
    fetch:request=>handle(request).catch(()=>json({ok:false,error:'WebUI 无法处理请求，请检查模型和插件状态。'})),
  }))
  ctx.effect(()=>()=>{
    shutdown.abort()
    popup.dispose()
  })
}
