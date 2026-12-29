// Find long, straight separators before asking the model for any translations.
// Keep pixel coordinates local. A model's approximate boxes drift across dense rows.
export function tableLabels({data,width:w,height:h}){
  const vertical=new Uint32Array(w),horizontal=new Uint32Array(h)
  const light=i=>data[i]+data[i+1]+data[i+2]
  for(let y=1;y<h;y++)for(let x=1;x<w;x++){
    const i=4*(y*w+x),v=light(i)
    if(Math.abs(v-light(i-4))>=20)vertical[x]++
    if(Math.abs(v-light(i-4*w))>=20)horizontal[y]++
  }
  function lines(counts,length){
    const peaks=[]
    for(let i=1;i<counts.length-1;i++){
      if(counts[i]<length*.45)continue
      const prev=peaks.at(-1)
      if(i-prev<=5){
        if(counts[i]>counts[prev])peaks[peaks.length-1]=i
      }else peaks.push(i)
    }
    return peaks
  }
  const xs=lines(vertical,h),ys=lines(horizontal,w)
  // A compact chart can have a stack of labels beside the bars. Use the
  // same numbered strips as a table only if a clear gutter separates them.
  if(xs.length>=4 && ys.length<4 && (xs[0]>w/2 || xs.at(-1)<w/2)){
    const base=light(0)
    let last=-1,gap=0,cut=0
    for(let x=0;x<w;x++){
      let y=0
      while(y<h && Math.abs(light(4*(y*w+x))-base)<90)y++
      if(y===h)continue
      if(last>=0 && x-last>gap){gap=x-last;cut=Math.floor((last+x)/2)}
      last=x
    }
    if(gap>w*.06 && cut>w*.2 && cut<w*.8){
      const labels=cut<xs[0]?scan(0,0,cut,h):cut>xs.at(-1)?scan(cut,0,w,h):[]
      if(labels.length>=2 && labels.length<=6 && labels.every(({rect},i)=>
        !i || rect[1]>labels[i-1].rect[1]+labels[i-1].rect[3]))return labels
    }
  }
  if(xs.length<4 || ys.length<4 || xs.length*ys.length>2500 ||
      xs.at(-1)-xs[0]<w*.45 || ys.at(-1)-ys[0]<h*.45)return null

  // Project ink inside a cell onto rows, then separate neighbouring captions.
  function scan(left,top,right,bottom){
    const labels=[]
    const l=left+4,r=right-4,t=top+4,b=bottom-4
    if(r-l<8 || b-t<6)return labels
    const base=4*(t*w+l)
    const rgb=i=>'rgb('+data[i]+','+data[i+1]+','+data[i+2]+')'
    const contrast=i=>Math.abs(light(i)-light(base))
    const bands=[]
    for(let y=t;y<b;y++){
      let ink=0
      for(let x=l;x<r;x++)if(contrast(4*(y*w+x))>110)ink++
      if(ink<2 || ink>(r-l)*.93)continue
      const last=bands.at(-1)
      if(y-last?.[1]<=1)last[1]=y+1
      else bands.push([y,y+1])
    }
    for(const [a,z] of bands){
      const height=z-a
      if(height<5)continue
      const words=[]
      for(let x=l;x<r;x++){
        let pixel=base
        for(let y=a;y<z;y++){
          const i=4*(y*w+x)
          if(contrast(i)>contrast(pixel))pixel=i
        }
        if(contrast(pixel)<90)continue
        const last=words.at(-1)
        if(!last || x-last.end>height*(last.end-last.start<=height ? .5 : 1.25))words.push({start:x,end:x+1,fg:pixel})
        else {
          last.end=x+1
          if(contrast(pixel)>contrast(last.fg))last.fg=pixel
        }
      }
      for(const {start,end,fg} of words){
        const width=end-start
        if(width<height*1.15)continue
        const centered=Math.abs(start+end-left-right)<(right-left)*.12
        const pad=Math.max(2,Math.round(height*.1))
        const x=Math.max(l,start-pad),y=Math.max(t,a-pad)
        labels.push({rect:[x,y,Math.min(r,end+pad)-x,Math.min(b,z+pad)-y],
          align:centered?'center':'left',height,background:rgb(base),color:rgb(fg),
          bold:left!==0 && contrast(fg)>570})
      }
    }
    return labels
  }
  const labels=scan(0,0,w,ys[0])
  for(let i=1;i<xs.length;i++){
    const rows=ys.slice(1).map((bottom,j)=>scan(xs[i-1],ys[j],xs[i],bottom))
    // A column of compact centred values is data. Keep its heading and every
    // value (including prices, percentages and gaps) as the original pixels.
    const body=rows.slice(1).filter(row=>row.length)
    const values=body.filter(row=>row.every(label=>label.rect[1]===row[0].rect[1] &&
      (row.length>1 || label.align==='center') && label.rect[2]<label.height*6))
    if(body.length && values.length>=body.length*.6)continue
    for(const row of rows)labels.push(...row)
  }
  labels.push(...scan(0,ys.at(-1),w,h))
  return labels.length && labels.length<=96?labels:null
}

// Numbered strips make even small row headings legible in one vision request.
export function labelSheet(canvas,labels){
  const pitch=Math.min(56,Math.floor(4096/labels.length))
  const sheet=new OffscreenCanvas(2048,pitch*labels.length)
  const ctx=sheet.getContext('2d')
  ctx.fillStyle='white'
  ctx.fillRect(0,0,sheet.width,sheet.height)
  ctx.fillStyle='#154a93'
  ctx.font='bold 24px sans-serif'
  ctx.textBaseline='middle'
  labels.forEach(({rect:[x,y,w,h]},i)=>{
    const scale=Math.min((pitch-8)/h,(sheet.width-90)/w)
    const cy=pitch*(i+.5)
    ctx.fillText(String(i+1),12,cy)
    ctx.drawImage(canvas,x,y,w,h,74,cy-h*scale/2,w*scale,h*scale)
  })
  return sheet
}
