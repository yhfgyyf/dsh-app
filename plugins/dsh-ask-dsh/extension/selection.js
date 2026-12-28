(()=>{
  if(globalThis.askDshStop)return
  const events=new AbortController(),opts={signal:events.signal,capture:true}
  let timer,button,drag=false
  function hide(){clearTimeout(timer);button?.remove();button=null}
  globalThis.askDshStop=()=>{events.abort();hide();delete globalThis.askDshStop}
  chrome.runtime.onMessage.addListener(function stop(msg){
    if(msg?.op==='hide-selection'){chrome.runtime.onMessage.removeListener(stop);globalThis.askDshStop?.()}
  })
  function show(){
    hide()
    if(drag || !chrome.runtime?.id)return
    const s=getSelection(),text=s?.toString()
    if(!text?.trim()||s.isCollapsed||!s.rangeCount)return
    if([s.anchorNode,s.focusNode,document.activeElement].some(n=>(n?.nodeType===1?n:n?.parentElement)?.closest('input,textarea,[contenteditable],[role=textbox]')))return
    const boxes=s.getRangeAt(0).getClientRects(),r=boxes[boxes.length-1]
    if(!r||r.bottom<=0||r.top>=innerHeight)return
    button=document.createElement('div')
    button.style.cssText='all:initial;position:fixed;z-index:2147483647;left:'+Math.max(5,Math.min(innerWidth-144,r.right-55))+'px;top:'+(r.top>=49?r.top-44:r.bottom+6)+'px'
    const b=document.createElement('button')
    b.style.cssText='border:1px solid #0002;border-radius:12px;background:white;color:#202022;padding:7px 12px;font:600 14px system-ui;cursor:pointer;box-shadow:0 4px 16px #0002;white-space:nowrap'
    const img=new Image(17,17);img.src=chrome.runtime.getURL('icon32.png');img.style.cssText='vertical-align:middle;margin-right:7px'
    b.append(img,'Ask DSH');button.attachShadow({mode:'closed'}).append(b)
    b.onmousedown=e=>e.preventDefault()
    b.onclick=async e=>{
      if(!e.isTrusted||text!==getSelection()?.toString())return hide()
      b.disabled=true
      try {const result=await chrome.runtime.sendMessage({op:'text',text})
        if(!result.ok)throw Error()
        hide()
      }catch{b.textContent='请检查 DSH 连接';setTimeout(hide,2200)}
    }
    document.documentElement.append(button)
  }
  const later=()=>{hide();if(!drag)timer=setTimeout(show,160)}
  document.addEventListener('selectionchange',later,opts)
  document.addEventListener('pointerdown',e=>{if(e.target!==button){drag=true;hide()}},opts)
  document.addEventListener('pointerup',e=>{if(e.target!==button){drag=false;later()}},opts)
  document.addEventListener('keydown',e=>{if(e.key==='Escape')hide()},opts)
  window.addEventListener('blur',hide,opts);window.addEventListener('scroll',hide,opts)
})()
