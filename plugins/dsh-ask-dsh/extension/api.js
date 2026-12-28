import {webRequest} from './web.js'
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
export async function profile(){
  let {key}=await chrome.storage.local.get('key')
  if(!key) {
    key=hex(crypto.getRandomValues(new Uint8Array(32)))
    await chrome.storage.local.set({key})
  }
  return {key,code:hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))).slice(0,6).toUpperCase()}
}
export async function destination(){
  if((await chrome.storage.local.get('backend')).backend!=='web')return null
  // An expired WebUI binding must never fall back to a paired desktop.
  return (await chrome.storage.session.get('webLink')).webLink || {}
}
export const prefKey=(link,key)=>link?'web_'+key:key
export async function preferences(link){
  const keys=['vision','language']
  const stored=await chrome.storage.local.get(keys.map(key=>prefKey(link,key)))
  return Object.fromEntries(keys.map(key=>[key,stored[prefKey(link,key)]]))
}
export async function native(op,body={},id=crypto.randomUUID(),link) {
  if(link===undefined)link=await destination()
  if(link)return webRequest(link,{...body,id,op})
  const {key}=await profile()
  try {
    const result=await chrome.runtime.sendNativeMessage('io.dsh.ask',{...body,id,secret:key,op})
    if(!result.ok)throw new Error(result.error)
    return result
  }catch(e){
    if(/native host|native messaging|connecting to|message port/i.test(e.message))
      throw new Error('未连上本机助手。请在 DSH 插件页启用 Ask DSH，并点击「安装到 Chrome」。')
    throw e
  }
}
export const modelIndex=(models,pick)=>models.findIndex(m=>m.model===pick?.model && m.provider===pick?.provider)
export function source(url){
  try { const u=new URL(url); if(/^https?:$/.test(u.protocol)) return u.hostname } catch {}
  return ''
}
