// Runs only in the active document after the user's image menu action.
// Never return page content or pick a different image by proximity.
export function imageBounds(src) {
  const matches=[]
  function visit(root) {
    for(const el of root.querySelectorAll('*')){
      if(el.shadowRoot)visit(el.shadowRoot)
      if(!(el instanceof HTMLImageElement) || !el.naturalWidth ||
        (el.currentSrc!==src && el.src!==src))continue
      const style=getComputedStyle(el),r=el.getBoundingClientRect()
      if(!r.width || !r.height || style.visibility!=='visible' || !el.checkVisibility({checkOpacity:true}))continue
      let {width:w,height:h,left:x,top:y}=r
      if(['contain','scale-down'].includes(style.objectFit)){
        const scale=Math.min(w/el.naturalWidth,h/el.naturalHeight,style.objectFit==='contain'?Infinity:1)
        const [px,py]=style.objectPosition.split(' ')
        if(!px?.endsWith('%')||!py?.endsWith('%')) continue
        w=el.naturalWidth*scale; h=el.naturalHeight*scale
        x+=(r.width-w)*parseFloat(px)/100; y+=(r.height-h)*parseFloat(py)/100
      } else if(style.objectFit==='none')continue
      if(w<4||h<4||x<-.5||y<-.5||x+w>innerWidth+.5||y+h>innerHeight+.5)continue
      const visible=(dx,dy)=>{
        const a=x+w*dx,b=y+h*dy
        let hit=document.elementFromPoint(a,b)
        while(hit?.shadowRoot){
          const next=hit.shadowRoot.elementFromPoint(a,b)
          if(!next||next===hit)break
          hit=next
        }
        return hit===el
      }
      if(visible(.5,.5)&&visible(.1,.1)&&visible(.9,.9)&&visible(.9,.1)&&visible(.1,.9))
        matches.push({x,y,w,h,vw:innerWidth,vh:innerHeight})
    }
  }
  visit(document)
  return matches.length===1 ? matches[0] : null
}
