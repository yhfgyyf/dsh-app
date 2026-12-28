import {native,profile,modelIndex,destination,preferences,prefKey} from './api.js'
import {bindWeb} from './web.js'
const $=id=>document.getElementById(id)
let generation=0
function expand(open){
  $('preferences').hidden=!open
  $('settings').setAttribute('aria-expanded',String(open))
}
function showTarget(web){
  $('web').setAttribute('aria-pressed',String(web))
  $('desktop').setAttribute('aria-pressed',String(!web))
  $('webOptions').hidden=!web
  $('pair').hidden=true
  $('models').hidden=true
  $('error').textContent=''
}
async function connect(pair=false){
  const run=++generation
  const link=await destination()
  if(run!==generation)return
  showTarget(!!link)
  $('status').textContent='正在连接…'
  delete $('status').dataset.ready
  $('connect').disabled=true
  $('address').textContent=link?.origin || '尚未连接'
  $('bind').hidden=false
  $('bind').textContent='连接当前 WebUI'
  try{
    await native(pair?'pair':'status',{},undefined,link)
    if(run!==generation)return
    $('status').textContent=link?'WebUI 已连接':'已连接'
    $('status').dataset.ready=''
    if(link){
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
      if(run!==generation)return
      $('bind').hidden=tab?.id===link.tabId
      $('bind').textContent='改用当前 WebUI'
    }
    if(pair)expand(false)
    else if(!$('preferences').hidden)await loadModels(link,run)
  }catch(e){
    if(run!==generation)return
    $('status').textContent='未连接'
    $('pair').hidden=!!link
    $('error').textContent=e.message
    expand(true)
  }finally{if(run===generation)$('connect').disabled=false}
}
$('connect').onclick=()=>connect(true)
chrome.commands.getAll().then(commands=>{
  const key=commands.find(c=>c.name==='capture')?.shortcut
  if(key)$('capture').title+=' · '+key
})
$('capture').onclick=async()=>{
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  if(!/^https?:/.test(tab?.url||'')){
    $('error').textContent='请在普通网页中截图。'
    return
  }
  await chrome.runtime.sendMessage({kind:'ask-dsh-capture',tabId:tab.id})
  window.close()
}
$('settings').onclick=async()=>{
  expand($('preferences').hidden)
  if(!$('preferences').hidden)await connect()
}
$('desktop').onclick=async()=>{
  await chrome.storage.local.set({backend:'desktop'})
  await connect()
}
$('web').onclick=async()=>{
  await chrome.storage.local.set({backend:'web'})
  if((await chrome.storage.session.get('webLink')).webLink)return connect()
  ++generation
  showTarget(true)
  $('status').textContent='未连接'
  delete $('status').dataset.ready
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  $('address').textContent=tab?.url?.startsWith('http')?'将连接到 '+new URL(tab.url).origin:'请先打开 WebUI。'
}
$('bind').onclick=async()=>{
  $('bind').disabled=true
  try{await bindWeb();await connect()}
  catch(e){$('error').textContent=e.message}
  finally{$('bind').disabled=false}
}
async function loadModels(link,run){
  const vision=$('vision'),language=$('language')
  try{
    const [{models},saved]=await Promise.all([native('models',{},undefined,link),preferences(link)])
    if(run!==generation)return
    const images=models.filter(m=>m.vision)
    const auto=images.find(m=>m.autoVision)
    const title=auto?'自动 · '+auto.model:images.length?'自动':'暂无可用模型'
    vision.replaceChildren(new Option(title,''),...images.map(({model,provider},i)=>new Option(model+' · '+provider,String(i))))
    if(auto)vision.options[0].title=auto.provider+' / '+auto.model
    const index=modelIndex(images,saved.vision)
    if(index>=0)vision.value=String(index)
    else if(saved.vision)vision.add(new Option('已选模型不可用，请重新选择','missing',true,true))
    vision.disabled=!images.length
    vision.onchange=async()=>{
      if(vision.value==='missing')return
      const model=vision.value===''?undefined:images[Number(vision.value)]
      const key=prefKey(link,'vision')
      if(model)await chrome.storage.local.set({[key]:{provider:model.provider,model:model.model}})
      else await chrome.storage.local.remove(key)
    }
    language.value=saved.language||'简体中文'
    language.onchange=()=>chrome.storage.local.set({[prefKey(link,'language')]:language.value})
    $('models').hidden=false
  }catch(e){if(run===generation)$('error').textContent=e.message}
}
$('code').textContent=(await profile()).code
await connect()
