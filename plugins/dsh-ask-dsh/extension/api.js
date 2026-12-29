import {webRequest,openQuestion} from './web.js'
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
export async function profile(){
  let {key}=await chrome.storage.local.get('key')
  if(!key) {
    key=hex(crypto.getRandomValues(new Uint8Array(32)))
    await chrome.storage.local.set({key})
  }
  return {key}
}

const host=link=>link?.local?'io.dsh.ask.harness':'io.dsh.ask'
export const remote=link=>!!link && !link.local
export const localLink=backend=>backend==='harness'?{local:true}:null
export async function discover(){
  const {key}=await profile()
  return Promise.all(['desktop','harness'].map(async backend=>{
    const link=localLink(backend)
    try{
      const v=await chrome.runtime.sendNativeMessage(host(link),{id:crypto.randomUUID(),secret:key,op:'discover'})
      return {backend,available:v.ok,authorized:v.authorized===true}
    }catch{return {backend,available:false,authorized:false}}
  }))
}
export async function destination(){
  const {backend}=await chrome.storage.local.get('backend')
  if(backend==='web')return (await chrome.storage.session.get('webLink')).webLink || {}
  if(backend)return localLink(backend)
  // Migrate the existing paired Chrome profile. Never fail over after selection.
  const sources=await discover()
  const first=sources.find(v=>v.authorized) || sources.find(v=>v.available)
  if(first?.authorized)await chrome.storage.local.set({backend:first.backend})
  return localLink(first?.backend)
}
export const prefKey=(link,key)=>remote(link)?'web_'+key:link?.local && key==='vision'?'harness_vision':key
export async function preferences(link){
  const keys=['vision','language']
  const stored=await chrome.storage.local.get(keys.map(key=>prefKey(link,key)))
  return Object.fromEntries(keys.map(key=>[key,stored[prefKey(link,key)]]))
}
export async function native(op,body={},id=crypto.randomUUID(),link) {
  if(link===undefined)link=await destination()
  if(remote(link))return webRequest(link,{...body,id,op})
  const {key}=await profile()
  try {
    const request={...body,id,secret:key,op}
    if(op==='text')request.popup=true
    const result=await chrome.runtime.sendNativeMessage(host(link),request)
    if(!result.ok)throw new Error(result.error)
    if(op==='text' && result.ticket)await openQuestion(result.ticket,link,null,result.background?{text:body.text,site:body.site}:null)
    return result
  }catch(e){
    if(/native host|native messaging|connecting to|message port/i.test(e.message))
      throw new Error('本机助手未连接。')
    throw e
  }
}
export async function askImage(image,site,link){
  if(link===undefined)link=await destination()
  const {ticket,background}=await native('picture',{site},undefined,link)
  await openQuestion(ticket,link,image,background?{picture:true,site}:null)
}
export async function submitQuestion(body,update){
  const {key}=await profile()
  return new Promise((resolve,reject)=>{
    const port=chrome.runtime.connectNative('io.dsh.ask')
    port.onDisconnect.addListener(()=>{
      void chrome.runtime.lastError
      reject(Error('DSH 已断开，请重新打开提问窗口。'))
    })
    port.onMessage.addListener(value=>{
      if('delta' in value)return update(value)
      if(value.ok)resolve(value)
      else reject(Error(value.error))
      port.disconnect()
    })
    port.postMessage({...body,id:crypto.randomUUID(),secret:key,op:'submit'})
  })
}
export const modelIndex=(models,pick)=>models.findIndex(m=>m.model===pick?.model && m.provider===pick?.provider)
export function source(url){
  try { const u=new URL(url); if(/^https?:$/.test(u.protocol)) return u.hostname } catch {}
  return ''
}

// A dedicated port keeps the selected runtime and conversation alive only
// while its window exists. Followups stay on that port even if Desktop opens.
export async function localChat(link,update){
  const {key}=await profile()
  const port=chrome.runtime.connectNative(host(link))
  let pending,closed=false
  port.onDisconnect.addListener(()=>{
    void chrome.runtime.lastError
    closed=true
    pending?.reject(Error('连接已断开。'))
    pending=null
  })
  port.onMessage.addListener(value=>{
    if('delta' in value)return update(value)
    if(value.ok)pending?.resolve(value)
    else pending?.reject(Error(value.error))
    pending=null
  })
  return {
    close:()=>port.disconnect(),
    request(op,body){
      if(closed)throw Error('连接已断开。')
      const req={...body,op,secret:key,id:crypto.randomUUID()}
      if(op==='stop')return port.postMessage(req)
      if(pending)throw Error('正在回答。')
      return new Promise((resolve,reject)=>{
        pending={resolve,reject}
        port.postMessage(req)
      })
    }
  }
}
