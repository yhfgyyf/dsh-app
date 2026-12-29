// Chrome can clip the bottom of captureVisibleTab when focus returns from a
// popup. A shorter bitmap does not mean the page has been scaled vertically.
export function pixelCrop(box,image) {
  const ratio=image.width/box.vw
  const x=Math.round(box.x*ratio),y=Math.round(box.y*ratio)
  const right=Math.round((box.x+box.w)*ratio),bottom=Math.round((box.y+box.h)*ratio)
  if(x<0 || y<0 || right>image.width || bottom>image.height || right<=x || bottom<=y)
    throw Error('截图没有完整覆盖选区，请重新框选。')
  return {x,y,w:right-x,h:bottom-y}
}

// Runs only in the active document after the user's image menu action.
// Never return page content or pick a different image by proximity.
export function imageBounds(src,id,direct=false,linkUrl) {
  // Only the extension's isolated world can access this reference.
  if(id && globalThis.__askTarget?.id!==id){
    globalThis.__askTarget?.close?.()
    globalThis.__askTarget={id}
  }
  if(!src)return null
  const matches=[]
  function visit(root) {
    for(const el of root.querySelectorAll('*')){
      if(el.shadowRoot)visit(el.shadowRoot)
      if(!(el instanceof HTMLImageElement) || !el.naturalWidth ||
        (el.currentSrc!==src && el.src!==src))continue
      const link=linkUrl && el.closest('a[href]')
      if(link && link.href!==linkUrl)continue
      const style=getComputedStyle(el),r=el.getBoundingClientRect()
      if(!r.width || !r.height || style.visibility!=='visible')continue
      let fit=style.objectFit,position=style.objectPosition,backdrop
      if(!el.checkVisibility({checkOpacity:true})){
        // Lightboxes can use a transparent img as the right-click target over
        // a CSS copy. Match both URL and geometry, never a nearby thumbnail.
        if(style.opacity!=='0' || !el.checkVisibility())continue
        const parent=el.parentNode || el.parentElement
        for(const item of [...(parent?.children || []),el.parentElement]){
          if(!item?.getBoundingClientRect || item===el)continue
          const bg=getComputedStyle(item),rect=item.getBoundingClientRect()
          if(bg.backgroundImage!=='url("'+src+'")' || bg.visibility!=='visible' ||
            item.checkVisibility?.({checkOpacity:true})===false ||
            ['left','top','width','height'].some(k=>Math.abs(rect[k]-r[k])>1))continue
          backdrop=item;fit=bg.backgroundSize;position=bg.backgroundPosition
          break
        }
        if(!backdrop)continue
      }
      let {width:w,height:h,left:x,top:y}=r
      if(['contain','scale-down'].includes(fit)){
        const scale=Math.min(w/el.naturalWidth,h/el.naturalHeight,fit==='contain'?Infinity:1)
        const [px,py]=position.split(' ')
        if(!px?.endsWith('%')||!py?.endsWith('%')) continue
        w=el.naturalWidth*scale; h=el.naturalHeight*scale
        x+=(r.width-w)*parseFloat(px)/100; y+=(r.height-h)*parseFloat(py)/100
      } else if(fit==='none')continue
      // Some full-height lightboxes translate the photo a few pixels beyond the viewport.
      const left=Math.max(0,x),top=Math.max(0,y)
      const width=Math.min(innerWidth,x+w)-left,height=Math.min(innerHeight,y+h)-top
      if(width<4||height<4)continue
      if(!direct){
        if(w-width>Math.min(16,w*.02)||h-height>Math.min(16,h*.02))continue
        x=left; y=top; w=width; h=height
      }
      const visible=(dx,dy)=>{
        const a=left+width*dx,b=top+height*dy
        let hit=document.elementFromPoint(a,b)
        while(hit?.shadowRoot){
          const next=hit.shadowRoot.elementFromPoint(a,b)
          if(!next||next===hit)break
          hit=next
        }
        return hit===el || !!backdrop && (hit===backdrop || hit===el.parentElement)
      }
      if(visible(.5,.5)&&(direct || visible(.1,.1)&&visible(.9,.9)&&visible(.9,.1)&&visible(.1,.9)))
        matches.push({el,box:{x,y,w,h,vw:innerWidth,vh:innerHeight}})
    }
  }
  visit(document)
  // The same thumbnail can occur in multiple rows with different destinations.
  const candidates=matches.length>1 && linkUrl?matches.filter(m=>m.el.closest('a[href]')?.href===linkUrl):matches
  if(candidates.length!==1)return null
  const {el,box}=candidates[0]
  if(id)Object.assign(globalThis.__askTarget,{el,src:el.currentSrc})
  return box
}
