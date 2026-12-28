import {webRequest} from './web.js'
import {native,source,preferences,destination} from './api.js'
import {imageBounds} from './image-area.js'
import {elementQuote} from './element.js'
import {selectArea} from './crop.js'
import {showImageResult} from './inline.js'
import {prepareTranslation,placeTranslation} from './translation.js'
chrome.runtime.onInstalled.addListener(async()=>{
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
  const old=await chrome.scripting.getRegisteredContentScripts()
  const ids=old.filter(item=>item.js?.includes('selection.js')).map(item=>item.id)
  if(ids.length)await chrome.scripting.unregisterContentScripts({ids})
  await chrome.contextMenus.removeAll()
  const add=(id,title,contexts=['image'],parentId)=>chrome.contextMenus.create({id,title,contexts,parentId})
  add('text','Ask DSH',['selection','link','page'])
  add('picture','Ask DSH')
  add('ocr','提取文字',['image'],'picture')
  add('translate','翻译图片',['image'],'picture')
  chrome.contextMenus.create({id:'separator',type:'separator',contexts:['image'],parentId:'picture'})
  add('image','提问',['image'],'picture')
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
    const area=crop?{
      x:Math.floor(crop.x*image.width/crop.vw),y:Math.floor(crop.y*image.height/crop.vh),
      w:Math.round(crop.w*image.width/crop.vw),h:Math.round(crop.h*image.height/crop.vh)
    }:{x:0,y:0,w:image.width,h:image.height}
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
async function crop(tab,target,id,action){
  await verifyTab(tab)
  const [frame]=await chrome.scripting.executeScript({target,func:selectArea,args:[id,action||null]})
  if(!frame?.result)return
  target.documentIds=[frame.documentId]
  return frame.result
}
async function readPicture(info,tab,id) {
  const url=info.srcUrl
  if(!url)throw Error('请在图片上使用右键菜单。')
  await verifyTab(tab)
  const target={tabId:tab.id}
  async function locate(first,direct=false){
    const [area]=await chrome.scripting.executeScript({target,func:imageBounds,args:[info.frameId?null:url,first?id:null,direct]})
    if(first && area.documentId)target.documentIds=[area.documentId]
    return info.frameId?null:area?.result
  }
  // The browser already tells us exactly which file was clicked. Occlusion
  // checks protect a screen crop, they must not block reading that file.
  const direct=await locate(true,true)
  if(url.startsWith('data:image/') || /^https?:/i.test(url)){
    let pic
    try {
      const res=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000)})
      if(res.ok && Number(res.headers.get('content-length')||0)<=25*1024*1024)
        pic=await encode(await res.blob())
    } catch { /* CDN access may be restricted even when the image is visible. */ }
    if(pic){
      await verifyTab(tab)
      return {pic,box:direct,target}
    }
  }
  const bounds=await locate(false)
  if(!bounds){
    // An iframe, a clipped image or several visible copies need an explicit crop.
    const region=await crop(tab,target,id,info.menuItemId)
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
    webRequest(msg.link,{op:'close',ticket:msg.ticket}).then(()=>reply(true),()=>reply(false))
    return true
  }
  const site=source(sender.url)
  if(msg?.kind!=='ask-dsh-quote' || !sender.tab || sender.id!==chrome.runtime.id || !site)return
  native('text',{site,text:msg.text}).then(()=>reply({ok:true}),e=>reply({error:e.message}))
  return true
})
async function readInPlace({pic,box,target},op,id,link){
  const display=async value=>{
    const [result]=await chrome.scripting.executeScript({target,func:showImageResult,args:[id,op,box,value]})
    return result?.result
  }
  if(!await display(null))return
  let output
  try {
    const {vision,language='简体中文'}=await preferences(link)
    const plan=op==='translate'?await prepareTranslation(pic):null
    const input=plan?.sheet?{...await encode(plan.sheet),labelCount:plan.labels.length}:pic
    const result=await native(op,{...input,provider:vision?.provider||'',model:vision?.model||'',language},id,link)
    output=op==='ocr'?{text:result.original}:placeTranslation(plan,result)
  } catch(e){output={error:e.message}}
  // The original document or the picture itself may have disappeared in the meantime.
  await display(output).catch(()=>{})
}
async function notify(tab) {
  await chrome.action.setBadgeBackgroundColor({tabId:tab.id,color:'#187457'})
  await chrome.action.setBadgeText({tabId:tab.id,text:'✓'})
  setTimeout(()=>chrome.action.setBadgeText({tabId:tab.id,text:''}).catch(()=>{}),2200)
}
export async function act(info,tab) {
  let op=info.menuItemId
  const site=source(tab.url)
  if(!site || info.editable)throw Error('请在普通网页中选择非编辑区域的内容。')
  if(info.pageUrl && info.pageUrl!==tab.url)throw Error('页面已切换，请重新选择。')
  const link=await destination()
  if(op==='text') {
    let text=info.selectionText
    if(!text?.trim()){
      await verifyTab(tab)
      const target={tabId:tab.id,frameIds:[info.frameId||0]}
      const [frame]=await chrome.scripting.executeScript({target,func:elementQuote,args:[info.linkUrl||null,!!info.shortcut]})
      await verifyTab(tab)
      text=frame?.result
      if(!text)throw Error('无法定位此内容，请划词或使用局部截图。')
    }else if(info.frameId!==undefined) {
      try {
        const [selection]=await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[info.frameId]},func:()=>{
          const s=getSelection()
          if([s?.anchorNode,s?.focusNode,document.activeElement].some(n=>(n?.nodeType===1?n:n?.parentElement)?.closest('input,textarea,[contenteditable],[role=textbox]')))return null
          return s?.toString()
        }})
        if(selection.result===null)throw Error('编辑区不支持摘录。')
        const compact=s=>s.replace(/\s+/g,' ').trim()
        if(selection.result && compact(selection.result)===compact(text))text=selection.result
      }catch(e){if(e.message==='编辑区不支持摘录。')throw e}
    }
    const origin=source(info.frameUrl)||site
    try {await native('text',{text,site:origin},undefined,link)}
    catch(e){return panel({text,site:origin,error:e.message})}
  } else if(['ocr','translate','image','capture'].includes(op)) {
    const id=crypto.randomUUID()
    const target={tabId:tab.id}
    let region
    if(op==='capture'){
      region=await crop(tab,target,id)
      if(!region)return
      op=region.op
    }
    if(op==='image')await native('reserve',{},id,link)
    const image=region?await captureRegion(tab,target,region.box,id,region):await readPicture(info,tab,id)
    if(!image)return
    const {pic}=image
    if(op!=='image') return readInPlace(image,op,id,link)
    try {await native('image',pic,id,link)}
    catch(e){return panel({pic,op:'crop',site,error:e.message})}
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
