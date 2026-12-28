const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
export async function profile(){
  let {key}=await chrome.storage.local.get('key')
  if(!key) {
    key=hex(crypto.getRandomValues(new Uint8Array(32)))
    await chrome.storage.local.set({key})
  }
  return {key,code:hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))).slice(0,6).toUpperCase()}
}
export async function native(op,body={},id=crypto.randomUUID()) {
  const {key}=await profile()
  if(op==='text')body={...body,choice:(await chrome.storage.local.get('chat')).chat}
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
