import {native,source,preferences,destination,askImage} from './api.js'
import {imageBounds,pixelCrop} from './image-area.js'
import {elementQuote} from './element.js'
import {selectArea} from './crop.js'
import {showInlineResult} from './inline.js'
import {textSelection} from './text-selection.js'
import {prepareTranslation,placeTranslation} from './translation.js'
chrome.runtime.onInstalled.addListener(async()=>{
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
  const old=await chrome.scripting.getRegisteredContentScripts()
  const ids=old.filter(item=>item.js?.includes('selection.js')).map(item=>item.id)
  if(ids.length)await chrome.scripting.unregisterContentScripts({ids})
  await chrome.contextMenus.removeAll()
  // Chrome matches link, selection and image together. Separate roots would
  // be grouped under yet another Ask DSH menu before we receive the click.
  const contexts=['image','link','selection']
  chrome.contextMenus.create({id:'text',title:'Ask DSH',contexts:['page']})
  chrome.contextMenus.create({id:'content',title:'Ask DSH',contexts})
  const add=(id,title,contexts)=>chrome.contextMenus.create({id,title,contexts,parentId:'content'})
  add('ocr','提取文字',['image'])
  add('translate','翻译图片',['image'])
  add('translate-text','翻译文字',['selection'])
  chrome.contextMenus.create({id:'separator',type:'separator',contexts:['image'],parentId:'content'})
  add('ask','提问',contexts)
})
async function panel(value) {
  const key=crypto.randomUUID()
  const now=Date.now()
  for(const [id,stored] of Object.entries(await chrome.storage.session.get(null)))
    if(stored.expires<now) await chrome.storage.session.remove(id)
  await chrome.storage.session.set({[key]:{...value,expires:now+60000}})
  try { await chrome.windows.create({type:'popup',url:'panel.html#'+key,width:420,height:620,focused:true}) }
  catch(e){await chrome.storage.session.remove(key);throw e}
}
async function verifyTab(tab){
  const [now]=await chrome.tabs.query({active:true,windowId:tab.windowId})
  if(now?.id!==tab.id || now.url!==tab.url) throw Error('页面已切换，请重新选择。')
}
export async function encode(blob,crop){
  if(blob.size>25*1024*1024 || !/^image\/(jpeg|png|webp|avif|gif|bmp)$/.test(blob.type))throw Error('无法读取该图片，请重新选择范围。')
  const image=await createImageBitmap(blob)
  try {
    const area=crop?pixelCrop(crop,image):{x:0,y:0,w:image.width,h:image.height}
    const scale=Math.min(1,4096/Math.max(area.w,area.h))
    const c=new OffscreenCanvas(Math.max(1,Math.round(area.w*scale)),Math.max(1,Math.round(area.h*scale)))
    c.getContext('2d').drawImage(image,area.x,area.y,area.w,area.h,0,0,c.width,c.height)
    let out=await c.convertToBlob({type:blob.type==='image/jpeg'?'image/jpeg':'image/png',quality:0.95})
    if(out.size>6*1024*1024)throw Error('图片大于 6 MB，请缩小截图范围。')
    const bytes=new Uint8Array(await out.arrayBuffer())
    let raw=''
    for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768))
    return {mime:out.type,data:btoa(raw)}
  } finally {image.close()}
}
async function captureRegion(tab,target,box,id,selection){
  const check=async()=>{
    await verifyTab(tab)
    const [frame]=await chrome.scripting.executeScript({target,func:(id,box,pos)=>
      globalThis.__askTarget?.id===id && document.visibilityState==='visible' &&
      innerWidth===box.vw && innerHeight===box.vh && (!pos || (scrollX===pos.sx && scrollY===pos.sy)),
      args:[id,box,selection||null]})
    if(!frame?.result)throw Error('页面已变化，请重新截图。')
  }
  await check()
  const whole=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'}).catch(e=>{
    if(e.message.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND'))throw Error('截图过于频繁，请稍后重试。')
    throw e
  })
  await check()
  return {pic:await encode(await (await fetch(whole)).blob(),box),box,target}
}
async function crop(tab,target,id,action,signal){
  await verifyTab(tab)
  if(signal?.aborted)return
  const [frame]=await chrome.scripting.executeScript({target,func:selectArea,args:[id,action||null]})
  if(!frame?.result)return
  target.documentIds=[frame.documentId]
  return frame.result
}
async function readPicture(info,tab,id,op,signal) {
  const url=info.srcUrl
  if(!url)throw Error('请在图片上使用右键菜单。')
  await verifyTab(tab)
  const target={tabId:tab.id}
  async function locate(first,direct=false){
    const [area]=await chrome.scripting.executeScript({target,func:imageBounds,args:[info.frameId?null:url,first?id:null,direct,info.linkUrl||null]})
    if(first && area.documentId)target.documentIds=[area.documentId]
    return info.frameId?null:area?.result
  }
  // The browser already tells us exactly which file was clicked. Occlusion
  // checks protect a screen crop, they must not block reading that file.
  if(signal.aborted)return
  const direct=await locate(true,true)
  if(url.startsWith('data:image/') || /^https?:/i.test(url)){
    let pic
    try {
      const res=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])})
      if(res.ok && Number(res.headers.get('content-length')||0)<=25*1024*1024)
        pic=await encode(await res.blob())
    } catch { /* CDN access may be restricted even when the image is visible. */ }
    if(signal.aborted)return
    if(pic){
      await verifyTab(tab)
      return {pic,box:direct,target}
    }
  }
  const bounds=await locate(false)
  if(signal.aborted)return
  if(!bounds){
    // An iframe, a clipped image or several visible copies need an explicit crop.
    const region=await crop(tab,target,id,op,signal)
    return region && captureRegion(tab,target,region.box,id,region)
  }
  const image=await captureRegion(tab,target,bounds,id)
  if(JSON.stringify(bounds)!==JSON.stringify(await locate()))throw Error('图片位置变化，请重新选择。')
  return image
}
// A page cannot invoke the model. Only a click in the extension's closed result view
// can quote text into a fresh DSH window. The user still sends the question there.
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(msg?.kind==='ask-dsh-capture' && sender.id===chrome.runtime.id && sender.url===chrome.runtime.getURL('popup.html')){
    reply(true)
    void runCommand('capture',msg.tabId)
    return
  }
  if(msg?.kind==='ask-dsh-close' && sender.id===chrome.runtime.id && sender.url===chrome.runtime.getURL('question.html')+'#'+msg.ticket){
    native('close',{ticket:msg.ticket},undefined,msg.link).then(()=>reply(true),()=>reply(false))
    return true
  }
  const site=source(sender.url)
  if(msg?.kind!=='ask-dsh-quote' || !sender.tab || sender.id!==chrome.runtime.id || !site)return
  native('text',{site,text:msg.text}).then(()=>reply({ok:true}),e=>reply({error:e.message}))
  return true
})
async function readInPlace({pic,box,target,segments},op,id,link){
  const display=async value=>{
    const [result]=await chrome.scripting.executeScript({target,func:showInlineResult,args:[id,op,box??null,value]})
    return result?.result
  }
  if(!await display(null))return
  let output
  try {
    const {vision,language='简体中文'}=await preferences(link)
    if(op==='translate-text'){
      output=await native(op,{segments,language},id,link)
    }else{
      const plan=op==='translate'?await prepareTranslation(pic):null
      const input=plan?.sheet?{...await encode(plan.sheet),labelCount:plan.labels.length}:pic
      const result=await native(op,{...input,provider:vision?.provider||'',model:vision?.model||'',language},id,link)
      output=op==='ocr'?{text:result.original}:placeTranslation(plan,result)
    }
  } catch(e){output={error:e.message}}
  // The original document or the picture itself may have disappeared in the meantime.
  await display(output).catch(()=>{})
}
async function notify(tab) {
  await chrome.action.setBadgeBackgroundColor({tabId:tab.id,color:'#187457'})
  await chrome.action.setBadgeText({tabId:tab.id,text:'✓'})
  setTimeout(()=>chrome.action.setBadgeText({tabId:tab.id,text:''}).catch(()=>{}),2200)
}
// A slow CDN must not start a crop or open a window over a later action.
const reading=new Map()
export async function act(info,tab) {
  let op=info.menuItemId
  if(op==='ask'){
    const picture=info.mediaType?info.mediaType==='image':!!info.srcUrl
    op=picture && !info.selectionText?.trim()?'image':'text'
  }
  const site=source(tab.url)
  if(!site || info.editable)throw Error('请在普通网页中选择非编辑区域的内容。')
  if(info.pageUrl && info.pageUrl!==tab.url)throw Error('页面已切换，请重新选择。')
  reading.get(tab.id)?.abort()
  const reader=new AbortController()
  reading.set(tab.id,reader)
  let link,image
  const id=crypto.randomUUID()
  try{
    link=await destination()
    if(reader.signal.aborted)return
    if(['image','ocr','translate'].includes(op)){
      image=await readPicture(info,tab,id,op,reader.signal)
      if(!image || reader.signal.aborted)return
    }
  }catch(e){
    if(!reader.signal.aborted)throw e
    return
  }finally{
    if(reading.get(tab.id)===reader)reading.delete(tab.id)
  }
  if(op==='translate-text'){
    await verifyTab(tab)
    const [frame]=await chrome.scripting.executeScript({
      target:{tabId:tab.id,frameIds:[info.frameId||0]},func:textSelection,args:[id,info.selectionText||'']
    })
    if(!frame?.result?.segments)throw Error(frame?.result?.error || '无法定位选中文字，请重新选择。')
    await verifyTab(tab)
    const target={tabId:tab.id,documentIds:[frame.documentId]}
    return readInPlace({target,segments:frame.result.segments},op,id,link)
  } else if(op==='text') {
    await verifyTab(tab)
    const target={tabId:tab.id,frameIds:[info.frameId||0]}
    const [frame]=await chrome.scripting.executeScript({
      target,func:elementQuote,args:[info.linkUrl||null,!!info.shortcut,info.selectionText||'']
    }).catch(()=>[])
    await verifyTab(tab)
    if(frame?.result===false)throw Error('编辑区不支持摘录。')
    const text=frame?.result||info.selectionText
    if(!text?.trim())throw Error('无法定位此内容，请划词或使用局部截图。')
    const origin=source(info.frameUrl)||site
    try {await native('text',{text,site:origin},undefined,link)}
    catch(e){return panel({text,site:origin,error:e.message})}
  } else if(image || op==='capture') {
    if(op==='capture'){
      const target={tabId:tab.id}
      const region=await crop(tab,target,id)
      if(!region)return
      op=region.op
      image=await captureRegion(tab,target,region.box,id,region)
    }
    const {pic}=image
    if(op!=='image') return readInPlace(image,op,id,link)
    try {await askImage(pic,site,link)}
    catch(e){return panel({pic,site,link,error:e.message})}
  } else throw Error('操作无效。')
  await notify(tab).catch(()=>{})
  return true
}
async function runCommand(command,tabId){
  try{
    const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true})
    if(!tab || tabId!==undefined && tab.id!==tabId)throw Error('页面已切换，请重试。')
    await act({menuItemId:command==='capture'?'capture':'text',shortcut:true},tab)
  }catch(e){await panel({error:e.message})}
}
chrome.commands.onCommand.addListener((command,tab)=>void runCommand(command,tab?.id))
chrome.contextMenus.onClicked.addListener((info,tab)=>{void act(info,tab).catch(e=>panel({error:e.message}))})
