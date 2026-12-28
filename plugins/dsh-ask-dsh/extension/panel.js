import {native,modelIndex} from './api.js'
const $=id=>document.getElementById(id), key=location.hash.slice(1)
const payload=(await chrome.storage.session.get(key))[key]
await chrome.storage.session.remove(key)
$('close').onclick=()=>window.close()
const fail=e=>{$('error').textContent=e.message}
if(!payload || payload.expires<Date.now())fail(Error('内容已过期。请重新选择。'))
else {
  const {site,pic,op,error}=payload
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
    const guard=fn=>async e=>{
      const btn=e?.currentTarget
      if(btn)btn.disabled=true
      $('error').textContent=''
      try {await fn()}catch(err){fail(err)}finally{if(btn)btn.disabled=false}
    }
    $('ask').onclick=guard(async()=>{
      const id=crypto.randomUUID()
      await native('reserve',{},id)
      await native('image',pic,id)
      $('progress').textContent='图片已加入草稿'
    })
    function output(label,text){
      const box=document.createElement('section'),title=document.createElement('strong'),pre=document.createElement('pre')
      box.className='box'
      title.textContent=label;pre.textContent=text
      const actions=document.createElement('div')
      actions.className='line'
      const copy=document.createElement('button'),quote=document.createElement('button')
      copy.textContent='复制'
      copy.onclick=guard(async()=>{await navigator.clipboard.writeText(text);copy.textContent='已复制'})
      quote.textContent='在新窗口提问'
      quote.onclick=guard(async()=>{await native('text',{text,site});quote.textContent='已打开'})
      actions.append(copy,quote);box.append(title,pre,actions);$('results').append(box)
    }
    let operation,models,performing=false
    const selected=()=>models[Number($('model').value)]
    const scope=()=>JSON.stringify([selected().provider,selected().model])
    async function processImage(){
      if(performing)return
      performing=true
      $('approval').hidden=true;$('actions').hidden=true
      $('progress').textContent=operation==='ocr'?'正在提取文字…':'正在翻译图片…'
      $('results').replaceChildren()
      try {
        const {provider,model}=selected()
        const {original,translation}=await native(operation,{...pic,model,provider,language:$('language').value,consent:true})
        if($('remember').checked)await chrome.storage.local.set({approved:scope()})
        output('原文',original)
        if(translation)output('译文',translation)
        else if(operation==='translate')fail(Error('未收到分开的译文，已保留完整结果。'))
      } finally {performing=false;$('progress').textContent='';$('actions').hidden=false}
    }
    async function choose(action,initial=false){
      operation=action
      $('progress').textContent='读取 DSH 可用模型…'
      try {models=(await native('models')).models.filter(m=>m.vision!==false)} finally {$('progress').textContent=''}
      if(!models?.length)throw Error('未找到支持图片的模型。请在 DSH 配置识图模型，或仅加入草稿。')
      $('model').replaceChildren(...models.map((m,i)=>new Option(m.provider+' / '+m.model,String(i))))
      const {vision,approved}=await chrome.storage.local.get(['vision','approved'])
      const preferred=modelIndex(models,vision)
      if(preferred>=0)$('model').value=String(preferred)
      if(vision && preferred<0)fail(Error('已选识图模型不可用，请重新选择。'))
      $('target').hidden=action==='ocr'
      $('what').textContent=action==='ocr'?'提取文字':'翻译图片'
      $('remember').checked=false;$('allow').textContent='仅允许本次'
      $('approval').hidden=false
      if(initial && !payload.cropped && (!vision || preferred>=0) && approved===scope())await processImage()
    }
    $('remember').onchange=()=>{$('allow').textContent=$('remember').checked?'允许并记住':'仅允许本次'}
    $('ocr').onclick=guard(()=>choose('ocr'))
    $('translate').onclick=guard(()=>choose('translate'))
    $('allow').onclick=guard(processImage)
    if(op!=='crop')await guard(()=>choose(op,true))()
  }
}
