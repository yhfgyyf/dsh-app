// Injected in the isolated world. The image-menu fallback already has an action.
export function selectArea(id,action){
  if(action && globalThis.__askTarget?.id!==id)return
  globalThis.__askTarget?.close?.()
  return new Promise(resolve=>{
    const host=document.createElement('div')
    host.setAttribute('data-ask-dsh','capture')
    host.style.cssText='all:initial!important;position:fixed!important;inset:0!important;margin:0!important;padding:0!important;border:0!important;background:none!important;overflow:hidden!important;z-index:2147483647!important'
    const root=host.attachShadow({mode:'closed'})
    const el=(tag,parent=root)=>parent.appendChild(document.createElement(tag))
    el('style').textContent=[
      '*{box-sizing:border-box;user-select:none} [hidden]{display:none!important}',
      'main{position:absolute;inset:0;background:#080f1d4d;cursor:crosshair;touch-action:none}',
      'section{position:absolute;outline:2px solid #fff;box-shadow:0 0 0 3px #2277ec,0 0 0 10000px #06102773;pointer-events:none}',
      'nav,aside{position:absolute;color-scheme:light dark;background:light-dark(#fff,#242527);color:light-dark(#202124,#f5f6f7);font:13px/1.4 system-ui,"Microsoft YaHei",sans-serif;box-shadow:0 3px 18px #0003;border:1px solid light-dark(#0002,#fff2);border-radius:14px;padding:4px;display:flex;align-items:center;gap:2px;max-width:calc(100% - 12px);flex-wrap:wrap}',
      'aside{left:50%;top:18px;transform:translateX(-50%);padding:7px 13px;border-radius:20px}',
      'button{border:0;background:none;cursor:pointer;padding:7px 10px;color:inherit;font:inherit;white-space:nowrap;border-radius:10px}',
      'button:hover{background:#8882}button:first-child{background:light-dark(#1e2125,#f6f7f8);color:light-dark(white,#202124);font-weight:550}',
      'button:last-child{font:18px/1 system-ui;margin-left:2px;opacity:.72;padding:6px 9px}'
    ].join('')
    const area=el('main'),rect=el('section'),toolbar=el('nav'),size=el('aside')
    toolbar.hidden=rect.hidden=true
    size.textContent='拖动框选'
    host.popover='manual'
    ;(document.querySelector('dialog:modal')||document.fullscreenElement||document.documentElement).append(host)
    host.showPopover?.()
    let start,box,done=false
    const events=new AbortController()
    const cancel=()=>finish()
    const timer=setTimeout(cancel,60000)
    const state=globalThis.__askTarget={id,close:cancel}
    function finish(op){
      if(done)return
      done=true
      events.abort()
      clearTimeout(timer)
      host.remove()
      if(!op || !box || !document.hasFocus()){
        if(globalThis.__askTarget===state)delete globalThis.__askTarget
        resolve(null)
        return
      }
      globalThis.__askTarget={id}
      const result={box,op,sx:scrollX,sy:scrollY}
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(result)))
    }
    for(const [op,label] of [['ocr','提取文字'],['translate','翻译'],['image','提问'],[null,'×']]){
      const b=el('button',toolbar)
      b.type='button'
      b.textContent=label
      if(!op)b.setAttribute('aria-label','取消')
      if(op==='ocr')b.title='双击选区提取文字'
      b.onclick=e=>{if(e.isTrusted)finish(op)}
    }
    const listen=(target,name,fn)=>target.addEventListener(name,fn,{capture:true,signal:events.signal})
    for(const type of ['resize','pagehide','scroll'])listen(window,type,cancel)
    listen(window,'blur',e=>{if(e.target===window)cancel()})
    listen(document,'visibilitychange',cancel)
    listen(window,'keydown',e=>{
      if(e.key==='Escape'){e.stopImmediatePropagation();e.preventDefault();cancel()}
    })
    for(const type of ['pointerdown','pointermove','pointerup','mousedown','mouseup','click','dblclick','contextmenu']){
      root.addEventListener(type,e=>{e.stopPropagation();if(type==='contextmenu')e.preventDefault()})
    }
    root.addEventListener('wheel',e=>e.preventDefault(),{passive:false})
    const inside=e=>box && e.clientX>=box.x && e.clientX<=box.x+box.w && e.clientY>=box.y && e.clientY<=box.y+box.h
    area.onpointerdown=e=>{
      if(!e.isTrusted || !e.isPrimary)return
      if(e.button!==0)return cancel()
      start={x:e.clientX,y:e.clientY}
      area.setPointerCapture(e.pointerId)
    }
    area.onpointermove=e=>{
      if(!e.isTrusted || !e.isPrimary)return
      area.style.cursor=inside(e)?'pointer':'crosshair'
      if(!start)return
      const x=Math.max(0,Math.min(e.clientX,innerWidth)),y=Math.max(0,Math.min(e.clientY,innerHeight))
      const w=Math.abs(x-start.x),h=Math.abs(y-start.y)
      if(!start.dragging && w<4 && h<4)return
      start.dragging=true
      box={x:Math.min(start.x,x),y:Math.min(start.y,y),w,h,vw:innerWidth,vh:innerHeight}
      toolbar.hidden=true
      size.hidden=true
      area.style.background='transparent'
      rect.hidden=false
      Object.assign(rect.style,{left:box.x+'px',top:box.y+'px',width:w+'px',height:h+'px'})
    }
    area.onpointerup=e=>{
      if(!e.isTrusted || !e.isPrimary || !start)return
      const {dragging}=start
      start=null
      if(!dragging)return
      if(box.w<4 || box.h<4)return cancel()
      if(action)return finish(action)
      toolbar.hidden=false
      const top=box.y+box.h+10,height=toolbar.offsetHeight
      const y=top+height<innerHeight-6?top:box.y>height+16?box.y-height-10:innerHeight-height-8
      toolbar.style.top=Math.max(6,y)+'px'
      toolbar.style.left=Math.max(6,Math.min(innerWidth-6,box.x+box.w)-toolbar.offsetWidth)+'px'
    }
    area.ondblclick=e=>{if(e.isTrusted && inside(e) && !toolbar.hidden)finish('ocr')}
    area.onpointercancel=cancel
  })
}
