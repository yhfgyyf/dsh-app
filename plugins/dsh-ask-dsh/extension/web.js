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
    if(body.op==='image'||body.op==='reserve'){
      let result
      const reply=e=>{result=JSON.parse(e.detail)}
      marker.addEventListener('ask-dsh-reply',reply)
      try{marker.dispatchEvent(new CustomEvent('ask-dsh-material',{detail:JSON.stringify(body)}))}
      finally{marker.removeEventListener('ask-dsh-reply',reply)}
      return result || offline
    }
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
  if(body.op==='image'){
    // Focusing the draft is best-effort. Never retry a successful insertion.
    await chrome.tabs.update(tabId,{active:true}).then(tab=>chrome.windows.update(tab.windowId,{focused:true})).catch(()=>{})
  }
  if(body.op==='text'){
    const {ticket}=result
    if(!/^[a-f0-9-]{36}$/.test(ticket))throw Error(offline)
    await chrome.storage.session.set({[ticket]:{link,expires:Date.now()+60000}})
    await chrome.windows.create({url:chrome.runtime.getURL('question.html')+'#'+ticket,type:'popup',width:640,height:660,focused:true})
  }
  return result
}
export async function bindWeb(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  const tabId=tab?.id
  const {origin,instance}=await webRequest({tabId},{op:'status'})
  await chrome.storage.session.set({webLink:{tabId,origin,instance}})
  await chrome.storage.local.set({backend:'web'})
}
