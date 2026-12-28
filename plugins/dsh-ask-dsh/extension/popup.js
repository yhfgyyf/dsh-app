import {native,profile,modelIndex} from './api.js'
const $=id=>document.getElementById(id)
async function connect(pair=false){
  $('error').textContent=''
  $('connect').disabled=true
  try{
    await native(pair?'pair':'status')
    $('status').textContent='已连接'
    $('status').dataset.ready=''
    $('pair').hidden=true
    $('settings').disabled=false
  }catch(e){
    $('status').textContent='未连接'
    delete $('status').dataset.ready
    $('pair').hidden=false
    $('error').textContent=e.message
  }finally{$('connect').disabled=false}
}
$('connect').onclick=()=>connect(true)
$('settings').onclick=async()=>{
  const open=$('preferences').hidden
  $('preferences').hidden=!open
  $('settings').setAttribute('aria-expanded',String(open))
  $('error').textContent=''
  if(!open)return
  $('saved').textContent='正在读取 DSH 模型…'
  try{
    const {models}=await native('models')
    const saved=await chrome.storage.local.get(['chat','vision','approved'])
    $('reset').hidden=!saved.approved
    for(const key of ['chat','vision']){
      const list=key==='vision'?models.filter(m=>m.vision!==false):models
      const select=$(key)
      select.replaceChildren(new Option(list.length?'跟随 DSH':'暂无可用模型',''),...list.map(({model,provider},i)=>new Option(model+' · '+provider,String(i))))
      const index=modelIndex(list,saved[key])
      if(index>=0)select.value=String(index)
      else if(saved[key])select.add(new Option('已选模型不可用，请重新选择','missing',true,true))
      select.disabled=!list.length
      select.onchange=async()=>{
        if(select.value==='missing')return
        const model=select.value===''?undefined:list[Number(select.value)]
        if(model)await chrome.storage.local.set({[key]:{provider:model.provider,model:model.model}})
        else await chrome.storage.local.remove(key)
        if(key==='vision'){await chrome.storage.local.remove('approved');$('reset').hidden=true}
        $('saved').textContent='已保存 · 仅用于 Ask DSH'
      }
    }
    $('saved').textContent='仅用于 Ask DSH'
  }catch(e){$('error').textContent=e.message;$('saved').textContent=''}
}
$('reset').onclick=async()=>{await chrome.storage.local.remove('approved');$('reset').hidden=true}
$('code').textContent=(await profile()).code
await connect()
