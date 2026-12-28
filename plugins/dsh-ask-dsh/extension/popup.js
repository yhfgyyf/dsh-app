import {active,native,profile,source} from './api.js'
const $=id=>document.getElementById(id)
const tab=await active()
const site=source(tab.url)
const pattern=site?new URL(tab.url).protocol+'//'+site+'/*':''
const rule='site-'+btoa(pattern).replace(/\W/g,'')
const {code}=await profile()
$('code').textContent=code
async function check(op='status') {
  $('error').textContent=''
  try {
    await native(op)
    $('status').textContent='已连接'
    $('status').dataset.ready=''
    $('pair').hidden=true
  } catch(e){
    $('status').textContent='未连接'
    delete $('status').dataset.ready
    $('pair').hidden=false
    $('error').textContent=e.message
  }
}
$('connect').onclick=()=>check('pair')
$('test').onclick=()=>check()
$('enable').disabled=!site
$('enable').checked=!!(await chrome.scripting.getRegisteredContentScripts({ids:[rule]})).length
$('enable').onchange=async e=>{
  try {
    if(e.target.checked) {
      if(!await chrome.permissions.request({origins:[pattern]}))throw Error('未授权，仍可使用右键菜单。')
      await chrome.scripting.registerContentScripts([{id:rule,matches:[pattern],js:['selection.js'],runAt:'document_idle'}])
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['selection.js']})
    } else {
      await chrome.scripting.unregisterContentScripts({ids:[rule]})
      for(const t of await chrome.tabs.query({url:pattern}))await chrome.tabs.sendMessage(t.id,{op:'hide-selection'}).catch(()=>{})
      await chrome.permissions.remove({origins:[pattern]})
    }
  }catch(err){$('error').textContent=err.message;e.target.checked=!e.target.checked}
}
$('quote').onclick=async()=>{
  try {
    const [{result:text}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
      const s=getSelection()
      if([s?.anchorNode,s?.focusNode,document.activeElement].some(n=>(n?.nodeType===1?n:n?.parentElement)?.closest('input,textarea,[contenteditable],[role=textbox]')))return ''
      return s?.toString()
    }})
    const result=await chrome.runtime.sendMessage({op:'text',text,tab})
    if(!result.ok)throw Error(result.error)
    window.close()
  }catch(e){$('error').textContent=e.message}
}
$('crop').onclick=()=>{
  void chrome.runtime.sendMessage({op:'crop',tab})
  window.close()
}
$('reset').hidden=!(await chrome.storage.local.get('approved')).approved
$('reset').onclick=async()=>{await chrome.storage.local.remove('approved');$('reset').hidden=true}
await check()
