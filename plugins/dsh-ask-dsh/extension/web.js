// Runs in the isolated world of the tab explicitly granted with activeTab.
// Recheck the origin and server generation before sending any selected material.
export async function callWeb(link,body){
  const offline={ok:false,error:'请在已登录的 DSH WebUI 标签页中重新连接 Ask DSH。'}
  try{
    const {protocol,hostname,origin}=location
    if(protocol!=='https:' && !(protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(hostname)))
      return {ok:false,error:'请使用本机 WebUI 或 HTTPS 地址。'}
    const marker=document.head.querySelector('meta[name="ask-dsh-web"]')
    const endpoint=new URL('./api/ask-dsh',document.baseURI)
    if(!marker || origin!==endpoint.origin || (link && link.origin!==origin))return offline
    const post=data=>fetch(endpoint,{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',
      headers:{'content-type':'application/json'},body:JSON.stringify(data)})
    const status=await (await post({op:'status'})).json()
    if(!status.ok || typeof status.instance!=='string' || !status.instance || link && status.instance!==link.instance)return offline
    if(body.op==='status')return {ok:true,origin,instance:status.instance}
    if(!link)return offline
    const response=await post({...body,instance:status.instance})
    if(!response.ok)return {ok:false,error:'WebUI 请求失败（'+response.status+'）。请检查连接或图片大小。'}
    if(!response.headers.get('content-type')?.startsWith('application/x-ndjson'))return await response.json()
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer=''
    for(;;){
      const chunk=await reader.read()
      if(chunk.done)break
      const lines=(buffer+chunk.value).split('\n')
      buffer=lines.pop()
      for(const line of lines){
        const item=JSON.parse(line)
        if(item.done)return {ok:true,...item}
        if(item.delta)chrome.runtime.sendMessage({kind:'ask-dsh-stream',ticket:body.ticket,id:body.id,delta:item.delta}).catch(()=>{})
      }
    }
  }catch{}
  return offline
}
export async function webRequest(link,body){
  const offline='请在已登录的 WebUI 标签页中点开 Ask DSH 设置，连接当前 WebUI。'
  if(!Number.isInteger(link?.tabId) || (body.op!=='status' && !link.instance))throw Error(offline)
  const {tabId}=link
  const [frame]=await chrome.scripting.executeScript({
    target:{tabId},func:callWeb,args:[link.instance?link:null,body]
  }).catch(()=>[])
  const result=frame?.result
  if(!result?.ok)throw Error(result?.error || offline)
  if(body.op==='text')await openQuestion(result.ticket,link)
  return result
}
export async function openQuestion(ticket,link,image,material){
  if(!/^[a-f0-9-]{36}$/.test(ticket))throw Error('请更新 Ask DSH 插件并重新加载扩展。')
  const url=chrome.runtime.getURL('question.html')+'#'+ticket
  // One-time handoff. No text or pixels in the URL or storage.
  const preview=material?{material,image}:image
  let timer,finish
  const handedOff=preview && new Promise(resolve=>{finish=resolve})
  function clear(){
    clearTimeout(timer)
    chrome.runtime.onMessage.removeListener(take)
  }
  function take(msg,sender,reply){
    if(msg?.kind!=='ask-dsh-preview' || msg.ticket!==ticket || sender.id!==chrome.runtime.id || sender.url!==url)return
    clear()
    reply(preview)
    finish()
  }
  if(preview){
    chrome.runtime.onMessage.addListener(take)
    timer=setTimeout(()=>{clear();finish()},15000)
  }
  try{
    await chrome.storage.session.set({[ticket]:{link,picture:!!image,background:!!material,expires:Date.now()+60000}})
    await chrome.windows.create({url,type:'popup',width:640,height:660,focused:true})
    // A retry can be initiated in the error panel. Keep it alive until the popup reads the image.
    if(preview)await handedOff
  }catch(e){
    clear()
    await chrome.storage.session.remove(ticket)
    throw e
  }
}
export async function bindWeb(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  const tabId=tab?.id
  const {origin,instance}=await webRequest({tabId},{op:'status'})
  await chrome.storage.session.set({webLink:{tabId,origin,instance}})
  await chrome.storage.local.set({backend:'web'})
}
