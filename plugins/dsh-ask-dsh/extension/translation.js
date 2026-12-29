import {tableLabels,labelSheet} from './table.js'

// The model supplies rough paragraph boxes. Snap them to actual ink so a few
// pixels of localization error don't leave half of an original line visible.
function paragraph({data,width:w,height:h},block,blocks){
  const {box,text}=block
  let [l,t,r,b]=box.map((n,i)=>Math.round(n*(i%2?h:w)/1000))
  if(r-l<6 || b-t<5)return
  const samples=new Map(),step=Math.max(1,Math.floor(Math.sqrt((r-l)*(b-t)/4000)))
  let count=0,mode=0,background
  for(let y=t;y<b;y+=step)for(let x=l;x<r;x+=step){
    const i=4*(y*w+x),key=data[i]*65536+data[i+1]*256+data[i+2]
    const n=(samples.get(key)||0)+1
    samples.set(key,n);count++
    if(n>mode){background=[data[i],data[i+1],data[i+2]];mode=n}
  }
  const [red,green,blue]=background
  const dark=red*.299+green*.587+blue*.114<138
  let color=dark?'#fafafa':'#17191c'
  const ink=(x,y)=>{
    const i=4*(y*w+x)
    return Math.abs(data[i]-red)+Math.abs(data[i+1]-green)+Math.abs(data[i+2]-blue)>165
  }
  let line=b-t
  if(mode>count*.32){
    const pad=Math.min(Math.ceil(h*.18),2*line)
    const bands=[]
    let start=-1
    const end=Math.min(h,b+pad)
    for(let y=Math.max(0,t-pad);y<=end;y++){
      let dots=0
      if(y<end)for(let x=l;x<r;x++)if(ink(x,y))dots++
      if(dots>Math.max(1,(r-l)*.004) && dots<(r-l)*.94){
        if(start<0)start=y
      }else if(start>=0){
        const last=bands.at(-1)
        if(last && start-last[1]===1)last[1]=y
        else if(y-start>=3)bands.push([start,y])
        start=-1
      }
    }
    const rows=bands.filter(([a,z])=>Math.min(z,b)-Math.max(a,t)>(z-a)*.28)
    const taken=([a,z])=>{
      const mid=(a+z)*500/h
      return blocks.some(other=>other!==block && other.box[0]<box[2] && other.box[2]>box[0] &&
        other.box[1]<=mid && other.box[3]>=mid)
    }
    if(!rows.length){
      // A small caption can be shifted by its full height. Match only an unambiguous line.
      const nearby=bands.filter(([a,z])=>Math.abs(a+z-t-b)<line*2.7 &&
        z-a>line*.5 && z-a<line*1.6 && !taken([a,z]))
      if(nearby.length===1)rows.push(nearby[0])
    }
    if(rows.length){
      // Include missed lines only when the spacing and glyph height match the paragraph.
      if(rows.length>=2){
        const pitch=(rows.at(-1)[0]-rows[0][0])/(rows.length-1)
        const follows=(row,edge)=>{
          if(!row || taken(row))return false
          const [a,z]=row
          return Math.abs(Math.abs(a-edge[0])-pitch)<pitch*.22 &&
            Math.abs(z-a-(edge[1]-edge[0]))<(edge[1]-edge[0])*.35
        }
        let first=bands.indexOf(rows[0]),last=bands.indexOf(rows.at(-1))
        while(follows(bands[first-1],rows[0]))rows.unshift(bands[--first])
        while(follows(bands[last+1],rows.at(-1)))rows.push(bands[++last])
      }
      t=rows[0][0];b=rows.at(-1)[1]
      line=Math.max(...rows.map(([a,z])=>z-a))
      // Extend through the last letter, stopping at a gap before neighbouring graphics.
      const edge=(x,dir)=>{
        const limit=Math.min(w*.08,line*2)
        let last=x
        for(let i=x;i>=0&&i<w&&Math.abs(i-x)<limit;i+=dir){
          if(Math.abs(i-last)>Math.max(3,line*(last===x ? .2 : .46)))break
          for(let y=t;y<b;y++)if(ink(i,y)){last=i;break}
        }
        return last
      }
      l=edge(l,-1);r=edge(r,1)
      const colors=new Map()
      let best=0
      for(let y=t;y<b;y+=step)for(let x=l;x<r;x+=step){
        if(!ink(x,y))continue
        const i=4*(y*w+x),rgb=[data[i],data[i+1],data[i+2]].join(',')
        const n=(colors.get(rgb)||0)+1
        colors.set(rgb,n)
        if(n>best){color='rgb('+rgb+')';best=n}
      }
    }
  }
  const dx=Math.max(2,line*.07),dy=Math.max(3,line*.17)
  l=Math.max(0,l-dx);t=Math.max(0,t-dy)
  r=Math.min(w,r+dx);b=Math.min(h,b+dy)
  return {text,box:[l/w*100,t/h*100,(r-l)/w*100,(b-t)/h*100],size:112*line/w,
    background:'rgb('+background.join(',')+')',color}
}

export function layout(image,blocks){
  const regions=[]
  for(const block of blocks){
    const region=paragraph(image,block,blocks)
    if(!region)return []
    const [x,y,w,h]=region.box
    for(const other of regions){
      const [a,b,c,d]=other.box
      const dx=Math.min(x+w,a+c)-Math.max(x,a),dy=Math.min(y+h,b+d)-Math.max(y,b)
      if(dx>0 && dy>0 && dx*dy>Math.min(w*h,c*d)*.12)return []
    }
    regions.push(region)
  }
  return regions
}

export async function prepareTranslation({mime,data}){
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0))
  const bitmap=await createImageBitmap(new Blob([bytes],{type:mime}))
  try {
    const scale=Math.min(1,3072/Math.max(bitmap.width,bitmap.height))
    const canvas=new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)))
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='white'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
    const image=ctx.getImageData(0,0,canvas.width,canvas.height)
    const labels=tableLabels(image)
    if(!labels)return {image}
    return {width:image.width,height:image.height,labels,sheet:await labelSheet(canvas,labels).convertToBlob()}
  } finally {bitmap.close()}
}

export function placeTranslation(plan,result){
  if(plan.labels){
    if(!result.labels?.length)throw Error('未收到表格译文，请更新 DSH 中的 Ask DSH 插件。')
    const {width,height,labels}=plan
    const values=new Map(result.labels),blocks=[]
    labels.forEach(({rect:[x,y,w,h],align,color,background,height:ink,bold},i)=>{
      const text=values.get(i+1)
      if(!text)return
      blocks.push({text,align,color,background,bold,size:100*ink/width,
        box:[100*x/width,100*y/height,100*w/width,100*h/height]})
    })
    return {translation:blocks.map(b=>b.text).join('\n'),blocks}
  }
  const {translation,blocks}=result
  if(!translation)throw Error('未收到译文，请更新 DSH 中的 Ask DSH 插件。')
  if(!blocks?.length || blocks.map(b=>b.text).join('\n\n')!==translation)return {translation,blocks:[]}
  return {translation,blocks:layout(plan.image,blocks)}
}
