// Self-contained for chrome.scripting. State and handlers stay in Chrome's isolated world.
export function showInlineResult(id,op,box,result){
  const target=globalThis.__askTarget
  if(target?.id!==id)return false
  if(result){target.render?.(result);return true}
  const {el,src}=target
  const host=document.createElement('div')
  host.setAttribute('data-ask-dsh','')
  host.style.cssText='all:initial!important;position:fixed!important;inset:0!important;margin:0!important;border:0!important;padding:0!important;background:transparent!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important'
  const root=host.attachShadow({mode:'closed'})
  function node(parent,tag,cls='',text=''){
    const item=document.createElement(tag)
    item.className=cls
    item.textContent=text
    parent.append(item)
    return item
  }
  node(root,'style','',`
    *{box-sizing:border-box}
    .paper{color-scheme:light dark;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
      --ink:light-dark(#202124,#fafafa);--low:light-dark(#646870,#b9bcc1);--fill:light-dark(#f0f1f3,#414245);
      --bg:light-dark(#fff,#242528);--edge:light-dark(#e9eaec,#414346);background:var(--bg);color:var(--ink);
      border:1px solid light-dark(#1112,#fff2);box-shadow:0 10px 34px #0b10201c,0 2px 7px #0b102014;
      pointer-events:auto;position:absolute;border-radius:17px;display:flex;align-items:center;gap:5px;padding:5px}
    .card{display:flex;align-items:stretch;flex-direction:column;gap:0;padding:0;overflow:hidden;max-height:min(550px,100% - 24px)}
    header,footer,button{display:flex;align-items:center;gap:7px}
    header{font-weight:600;padding:11px 11px 7px 16px}
    header svg{color:var(--low)}
    button{font-family:inherit;line-height:1.2;white-space:nowrap;justify-content:center;color:inherit;cursor:pointer;
      gap:6px;font-size:13px;font-weight:500;border:0;padding:8px 11px;border-radius:10px;background:none}
    button:hover{background:var(--fill)}
    button:focus-visible{outline:2px solid #478aff}
    button.close{color:var(--low);padding:6px;margin-left:auto}
    button.main{background:var(--ink);color:var(--bg)}
    button.main:hover{opacity:.85}
    pre{font:400 15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;white-space:pre-wrap;
      word-break:normal;overflow-wrap:anywhere;cursor:text;user-select:text;-webkit-user-select:text;overflow:auto;
      overscroll-behavior:contain;margin:0;padding:2px 16px 13px}
    pre::selection{background:#448cf64d;color:inherit}
    footer{border-top:1px solid var(--edge);padding:10px 12px;justify-content:space-between}
    .chip{font-size:13px;padding-left:13px;border-radius:24px;max-width:min(330px,100% - 20px)}
    .ring{width:13px;height:13px;border-radius:100%;border:2px solid var(--edge);border-top-color:var(--ink);margin-right:3px}
    @media(prefers-reduced-motion:no-preference){.ring{animation:spin .75s linear infinite}@keyframes spin{to{transform:rotate(1turn)}}}
    .toggle{padding:4px;gap:1px;border-radius:15px;box-shadow:0 1px 4px #0b102018}
    .toggle button[aria-pressed=true]{background:var(--fill);font-weight:600}
    .toggle .close{margin-left:3px}
    .layer{position:absolute;pointer-events:none;overflow:hidden;container-type:size}
    .block{position:absolute;display:flex;align-items:center;white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden;
      font:400 16px/1.36 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
      text-wrap-style:balance;line-break:strict;text-autospace:normal}
    .label{white-space:nowrap;line-height:1}
    .note{font-size:12px;line-height:1.4;color:var(--low);padding:0 16px 8px}
    [hidden]{display:none!important}
  `)
  const icons={
    close:'M5 5l10 10M15 5L5 15',
    copy:'M7 7h10v10H7zM4 13H3V3h10v1',
    ask:'M5 15 15 5M6 5h9v9',
    scan:'M3 7V3h4m6 0h4v4m0 6v4h-4m-6 0H3v-4M6 8h8m-8 4h5',
    done:'M3 10l4 4 10-10',
  }
  function icon(parent,name){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
    svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('width','16');svg.setAttribute('height','16')
    svg.setAttribute('aria-hidden','true');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor')
    svg.setAttribute('stroke-width','1.6');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round')
    path.setAttribute('d',icons[name]);svg.append(path);parent.append(svg)
  }
  function button(parent,label,fn,cls='',name){
    const btn=node(parent,'button',cls)
    btn.type='button'
    if(name)icon(btn,name)
    if(cls==='close')btn.setAttribute('aria-label','关闭')
    else btn.append(label)
    btn.onmousedown=e=>e.preventDefault()
    btn.onclick=e=>{if(e.isTrusted)fn()}
    return btn
  }
  const layer=node(root,'div','layer'),paper=node(root,'section','paper chip')
  paper.setAttribute('aria-live','polite')
  node(paper,'span','ring')
  node(paper,'span','',op==='ocr'?'提取文字中…':'翻译中…')
  const closeButton=parent=>button(parent,'',close,'close','close')
  closeButton(paper)
  const detached=!box
  box??={x:innerWidth-16,y:8,w:1,h:1}
  const start=el?.getBoundingClientRect(),sx=scrollX,sy=scrollY
  let frame,style='chip',timer
  const guard=new AbortController()
  function close(){
    if(globalThis.__askTarget===target)delete globalThis.__askTarget
    clearTimeout(timer);cancelAnimationFrame(frame);guard.abort();observer.disconnect();host.remove()
    target.restore?.()
  }
  function place(){
    if(!host.isConnected || el && (!el.isConnected || el.currentSrc!==src))return close()
    if(target.bounds){
      const rect=target.bounds()
      if(!rect || !rect.width || !rect.height)return close()
      const w=paper.offsetWidth,h=paper.offsetHeight
      const x=rect.left+(rect.width-w)/2
      const y=rect.top>h+16?rect.top-h-8:rect.bottom+8
      paper.style.left=Math.max(8,Math.min(innerWidth-w-8,x))+'px'
      paper.style.top=Math.max(8,Math.min(innerHeight-h-8,y))+'px'
      return
    }
    const r=el?.getBoundingClientRect()
    if(r && (!r.width || !r.height))return close()
    const xScale=r?r.width/start.width:1,yScale=r?r.height/start.height:1
    const x=r?r.left+(box.x-start.left)*xScale:box.x+sx-scrollX
    const y=r?r.top+(box.y-start.top)*yScale:box.y+sy-scrollY
    const w=box.w*xScale,h=box.h*yScale
    const vw=innerWidth,vh=innerHeight,gap=12
    const visible=x+w>0&&y+h>0&&x<vw&&y<vh
    paper.hidden=!visible
    if(!visible)return
    Object.assign(layer.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'})
    const right=vw-x-w-gap*2,left=x-gap*2,available=Math.max(right,left)
    const width=Math.min(332,vw-2*gap,available>=248?Math.floor(available):332)
    if(style==='card')paper.style.width=width+'px'
    const pw=paper.offsetWidth,ph=paper.offsetHeight
    let a=x+w+gap,b=Math.max(y,0)+gap
    if(right<pw){
      if(left>=pw)a=x-gap-pw
      else{
        a=x+w-pw-gap
        if(vh-y-h>ph+gap*2)b=y+h+gap
        else if(y>ph+gap*2)b=y-ph-gap
        else if(style==='toggle')b=y+h-ph-gap
      }
    }
    paper.style.left=Math.max(gap,Math.min(vw-pw-gap,a))+'px'
    paper.style.top=Math.max(gap,Math.min(vh-ph-gap,b))+'px'
  }
  function queue(){cancelAnimationFrame(frame);frame=requestAnimationFrame(place)}
  const observer=new ResizeObserver(queue)
  target.close=close
  const parent=document.querySelector('dialog:modal') || document.fullscreenElement || document.documentElement
  host.popover='manual'
  parent.append(host)
  host.showPopover?.()
  observer.observe(paper)
  if(el)observer.observe(el)
  for(const type of ['resize','scroll'])window.addEventListener(type,queue,{capture:true,passive:true,signal:guard.signal})
  window.addEventListener('pagehide',close,{signal:guard.signal})
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.stopImmediatePropagation();e.preventDefault();close()}
  },{capture:true,signal:guard.signal})
  if(el)el.addEventListener('load',queue,{signal:guard.signal})
  for(const type of ['click','pointerdown','pointerup','mousedown','mouseup','wheel'])root.addEventListener(type,e=>e.stopPropagation())
  function extracted(text,title='图片文字'){
    style='card'
    paper.className='paper card'
    const head=node(paper,'header')
    icon(head,'scan');node(head,'span','',title);closeButton(head)
    const body=node(paper,'pre','',text)
    body.tabIndex=0
    const note=node(paper,'div','note'),actions=node(paper,'footer')
    note.hidden=true
    function selection(){
      const s=root.getSelection?.() || window.getSelection()
      return body.contains(s?.anchorNode) && body.contains(s?.focusNode) && s.toString().trim()?s.toString():''
    }
    const copy=button(actions,'复制',async()=>{
      const content=selection()||text
      try{
        await navigator.clipboard.writeText(content)
        copy.replaceChildren();icon(copy,'done');copy.append('已复制')
        clearTimeout(timer);timer=setTimeout(()=>{copy.replaceChildren();icon(copy,'copy');copy.append(selection()?'复制选段':'复制')},1500)
      }catch{
        const s=root.getSelection?.()||window.getSelection()
        if(!selection())s.selectAllChildren(body)
        note.hidden=false;note.textContent='请按 '+(/Mac/.test(navigator.platform)?'⌘C':'Ctrl+C')+' 复制'
      }
    },'','copy')
    const ask=button(actions,'在 DSH 中提问',async()=>{
      ask.disabled=true
      try{
        const res=await chrome.runtime.sendMessage({kind:'ask-dsh-quote',text:selection()||text})
        if(!res?.ok)throw Error(res?.error || '请检查 DSH 连接。')
        note.hidden=true
      }catch(e){note.hidden=false;note.textContent=e.message}
      finally{ask.disabled=false}
    },'main','ask')
    copy.title=ask.title='选中文字后只使用选中的部分'
    document.addEventListener('selectionchange',()=>{
      if(copy.lastChild?.textContent!=='已复制')copy.lastChild.textContent=selection()?'复制选段':'复制'
    },{signal:guard.signal})
  }
  function switcher(label,switchTo){
    style='toggle'
    paper.className='paper toggle'
    const original=button(paper,label,()=>toggle(false))
    const translated=button(paper,'译文',()=>toggle(true))
    closeButton(paper)
    function toggle(on){
      switchTo(on)
      original.setAttribute('aria-pressed',String(!on))
      translated.setAttribute('aria-pressed',String(on))
    }
    toggle(true)
  }
  function translated({blocks,translation}){
    if(detached || !blocks.length)return extracted(translation,'图片译文')
    switcher('原图',on=>{layer.hidden=!on})
    for(const {box:[x,y,w,h],color,background,size,text,align,bold} of blocks){
      const nodeText=node(layer,'div','block',text)
      nodeText.dataset.block=''
      Object.assign(nodeText.style,{left:x+'%',top:y+'%',width:w+'%',height:h+'%',background,color,fontSize:size+'cqw'})
      if(align){
        nodeText.classList.add('label')
        if(align==='center'){
          nodeText.style.justifyContent='center'
          nodeText.style.fontFamily='Georgia,"Songti SC",serif'
        }
        if(bold)nodeText.style.fontWeight='600'
      }
      let fs=size
      const overflow=()=>nodeText.scrollHeight>nodeText.clientHeight+1 || nodeText.scrollWidth>nodeText.clientWidth+1
      while(overflow() && fs>size*.45){
        fs*=.94;nodeText.style.fontSize=fs+'cqw'
      }
      if(overflow())nodeText.remove()
    }
    if(!layer.childElementCount){
      paper.replaceChildren()
      extracted(translation,'图片译文')
    }
  }
  target.render=value=>{
    place()
    if(!host.isConnected)return
    paper.replaceChildren()
    const values=target.unpack?.(value.translations)
    if(value.error || target.unpack && !values){
      node(paper,'span','',value.error || '无法对齐译文，请重试或缩小选区。')
      closeButton(paper)
    }
    else if(op==='ocr')extracted(value.text)
    else if(op==='translate-text')switcher('原文',on=>{
      if(!on)target.restore()
      else if(!target.replace(values))return close()
      place()
    })
    else translated(value)
    place()
  }
  place()
  return host.isConnected
}
