import {native,source} from './api.js'
import {imageBounds} from './image-area.js'
chrome.runtime.onInstalled.addListener(async()=>{
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
  const old=await chrome.scripting.getRegisteredContentScripts()
  const ids=old.filter(item=>item.js?.includes('selection.js')).map(item=>item.id)
  if(ids.length)await chrome.scripting.unregisterContentScripts({ids})
  await chrome.contextMenus.removeAll()
  const add=(id,title,contexts=['image'],parentId)=>chrome.contextMenus.create({id,title,contexts,parentId})
  add('text','Ask DSH',['selection'])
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
async function readPicture(info,tab) {
  const url=info.srcUrl
  if(!url)throw Error('请在图片上使用右键菜单。')
  if(url.startsWith("data:image/") || /^https?:/i.test(url)){
    try {
      const res=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000)})
      if(res.ok && Number(res.headers.get('content-length')||0)<=25*1024*1024)
        return {pic:await encode(await res.blob())}
    } catch { /* CDN access may be restricted even when the image is visible. */ }
  }
  await verifyTab(tab)
  const target={tabId:tab.id}
  async function locate(){
    if(info.frameId)return null
    const [area]=await chrome.scripting.executeScript({target,func:imageBounds,args:[url]})
    return area?.result
  }
  const bounds=await locate()
  let box=bounds
  if(!box){
    // An iframe, a clipped image or several visible copies need an explicit crop.
    const [region]=await chrome.scripting.executeScript({target,files:['crop.js']})
    box=region?.result
    if(!box)return null
  }
  await verifyTab(tab)
  const whole=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'})
  await verifyTab(tab)
  if(bounds && JSON.stringify(bounds)!==JSON.stringify(await locate()))throw Error('图片位置变化，请重新选择。')
  return {pic:await encode(await (await fetch(whole)).blob(),box),cropped:true}
}
async function notify(tab) {
  await chrome.action.setBadgeBackgroundColor({tabId:tab.id,color:'#187457'})
  await chrome.action.setBadgeText({tabId:tab.id,text:'✓'})
  setTimeout(()=>chrome.action.setBadgeText({tabId:tab.id,text:''}).catch(()=>{}),2200)
}
export async function act(info,tab) {
  const op=info.menuItemId,site=source(tab.url)
  if(!site || info.editable)throw Error('请在普通网页中选择非编辑区域的内容。')
  if(op==='text') {
    if(!info.selectionText?.trim())throw Error('请先在网页中选中文字。')
    let text=info.selectionText
    if(info.frameId!==undefined) {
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
    try {await native('text',{text,site})}
    catch(e){return panel({text,site,error:e.message})}
  } else if(['ocr','translate','image'].includes(op)) {
    const id=crypto.randomUUID()
    if(op==='image')await native('reserve',{},id)
    const image=await readPicture(info,tab)
    if(!image)return
    const {pic}=image
    if(op!=='image') return panel({...image,op,site})
    try {await native('image',pic,id)}
    catch(e){return panel({pic,op:'crop',site,error:e.message})}
  } else throw Error('操作无效。')
  await notify(tab).catch(()=>{})
  return true
}
chrome.contextMenus.onClicked.addListener((info,tab)=>{void act(info,tab).catch(e=>panel({error:e.message}))})
