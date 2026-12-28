new Promise(resolve=>{
  const layer=document.createElement('div')
  layer.style.cssText='all:initial;position:fixed;inset:0;cursor:crosshair;z-index:2147483647;user-select:none;touch-action:none;background:#0004'
  const root=layer.attachShadow({mode:'closed'}),rect=document.createElement('div'),hint=document.createElement('div')
  rect.style.cssText='display:none;position:fixed;outline:2px solid white;box-shadow:0 0 0 10000px #0006'
  hint.style.cssText='position:fixed;top:26px;left:50%;transform:translateX(-50%);font:14px system-ui;color:white;padding:8px 14px;border-radius:12px;background:#181818'
  hint.textContent='请框选要处理的图片 · Esc 取消'
  root.append(rect,hint);document.documentElement.append(layer)
  let x,y,region
  const finish=box=>{
    layer.remove();clearTimeout(timer)
    window.removeEventListener('keydown',key,true);window.removeEventListener('blur',cancel)
    window.removeEventListener('resize',cancel)
    requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(box||null)))
  }
  const cancel=()=>finish(),key=e=>{if(e.key==='Escape'){e.stopPropagation();cancel()}}
  const timer=setTimeout(cancel,45000)
  window.addEventListener('keydown',key,true);window.addEventListener('blur',cancel);window.addEventListener('resize',cancel)
  layer.onpointerdown=e=>{e.preventDefault();if(e.button!==0)return cancel()
    hint.remove();layer.style.background='transparent'
    x=e.clientX;y=e.clientY;layer.setPointerCapture(e.pointerId)}
  layer.onpointermove=e=>{
    if(x===undefined)return
    region={x:Math.min(x,e.clientX),y:Math.min(y,e.clientY),w:Math.abs(x-e.clientX),h:Math.abs(y-e.clientY),vw:innerWidth,vh:innerHeight}
    Object.assign(rect.style,{display:'block',top:region.y+'px',left:region.x+'px',width:region.w+'px',height:region.h+'px'})
  }
  layer.onpointerup=()=>finish(region?.w>3&&region.h>3?region:null)
  layer.onpointercancel=cancel
})
