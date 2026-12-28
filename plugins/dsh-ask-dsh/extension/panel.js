import {native,destination} from './api.js'
const $=id=>document.getElementById(id), key=location.hash.slice(1)
const payload=(await chrome.storage.session.get(key))[key]
await chrome.storage.session.remove(key)
$('close').onclick=()=>window.close()
const fail=e=>{$('error').textContent=e.message}
if(!payload || payload.expires<Date.now())fail(Error('内容已过期。请重新选择。'))
else {
  const {site,pic,error}=payload
  $('error').textContent=error||''
  if(payload.text) {
    const pre=document.createElement('pre'),retry=document.createElement('button')
    pre.textContent=payload.text
    retry.textContent='在 DSH 新窗口提问';retry.className='main full'
    retry.onclick=async()=>{
      retry.disabled=true
      try {await native('text',{text:payload.text,site});window.close()}
      catch(e){fail(e);retry.disabled=false}
    }
    $('close').before(pre,retry)
  }
  if(pic){
    $('site').textContent=site
    $('preview').src='data:'+pic.mime+';base64,'+pic.data
    $('content').hidden=false
    $('ask').onclick=async()=>{
      $('ask').disabled=true
      try{
        const id=crypto.randomUUID(),link=await destination()
        await native('reserve',{},id,link)
        await native('image',pic,id,link)
        window.close()
      }catch(e){fail(e);$('ask').disabled=false}
    }
  }
}
