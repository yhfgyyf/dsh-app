import {native,modelIndex,destination,preferences,prefKey,discover,localLink,remote} from './api.js'
import {bindWeb} from './web.js'
const $=id=>document.getElementById(id)
let generation=0
function expand(open){
  $('preferences').hidden=!open
  $('settings').setAttribute('aria-expanded',String(open))
}
const names={desktop:'DSH Desktop',harness:'DeepSeek Harness'}
function manage(open){
  $('connections').hidden=!open
  $('manage').setAttribute('aria-expanded',String(open))
  if(open)$('models').hidden=true
}
async function choose(source,forget=false){
  const link=localLink(source.backend)
  try{
    if(forget || !source.authorized)await native(forget?'forget':'authorize',{},undefined,link)
    if(!forget)await chrome.storage.local.set({backend:source.backend})
    await connect()
  }catch(e){$('error').textContent=e.message}
}
async function sources(link,run){
  const rows=await discover()
  if(run!==generation)return
  $('sources').replaceChildren()
  for(const row of rows.filter(r=>r.available)){
    const name=names[row.backend],active=!remote(link) && !!link===!!localLink(row.backend)
    const item=document.createElement('div')
    const title=document.createElement('span')
    title.textContent=name
    const button=document.createElement('button')
    const forget=row.authorized && active
    button.textContent=forget?'撤销授权':row.authorized?'切换':'允许连接'
    button.setAttribute('aria-label',button.textContent+' · '+name)
    if(forget)button.className='revoke'
    button.onclick=async()=>{button.disabled=true;await choose(row,forget);button.disabled=false}
    item.append(title,button)
    $('sources').append(item)
  }
}
async function connect(){
  const run=++generation
  const link=await destination()
  if(run!==generation)return
  $('active').textContent=remote(link)?link.origin||'WebUI':names[link?'harness':'desktop']
  $('error').textContent=''
  $('models').hidden=true
  $('status').textContent='连接中'
  delete $('status').dataset.ready
  try{
    await native('status',{},undefined,link)
    if(run!==generation)return
    $('status').textContent='已连接'
    $('status').dataset.ready=''
    manage(false)
    if(!$('preferences').hidden)await loadModels(link,run)
  }catch{
    if(run!==generation)return
    $('status').textContent='未连接'
    $('active').textContent=''
    expand(true)
    manage(true)
    await sources(link,run)
  }
}
$('manage').onclick=async()=>{
  if(!$('connections').hidden)return connect()
  manage(true)
  const run=++generation
  await sources(await destination(),run)
}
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
await connect()
