import test from 'node:test'
import assert from 'node:assert/strict'
import {layout,placeTranslation} from '../extension/translation.js'
import {tableLabels} from '../extension/table.js'

function sample(dark,extra=[]){
  const data=new Uint8ClampedArray(400*300*4).fill(dark?20:250)
  function row(y,left,right){
    for(let x=left;x<right;x+=12)for(let k=y;k<y+14;k++){
      data.fill(dark?235:23,(k*400+x)*4,(k*400+x+7)*4)
    }
  }
  row(15,20,110)
  row(80,20,370)
  row(105,20,280)
  for(const y of extra)row(y,20,185)
  row(225,20,180)
  return {data,width:400,height:300}
}
test('文字边缘向外取整，盖住原文但保留相邻内容，兼容深浅底色',()=>{
  for(const dark of [false,true]){
    const [area]=layout(sample(dark),[{box:[70,280,905,385],text:'翻译正文'}])
    assert.ok(area)
    const [x,y,w,h]=area.box
    assert(x<=5 && x+w>=91 && y<=80/3 && y+h>=119/3)
    assert(y>10 && y+h<70)
    assert.notEqual(area.color,area.background)
  }
})
test('不可靠的重叠位置不应覆盖原图',()=>{
  const same={box:[70,280,905,385],text:'翻译正文'}
  assert.deepEqual(layout(sample(false),[same,same]),[])
})

test('图表缩略图在本地分出数值和说明，翻译下方说明不会盖住上方数值或柱形图',()=>{
  const width=600,height=220,data=new Uint8ClampedArray(width*height*4).fill(28)
  const rect=(x,y,w,h)=>{for(let i=y;i<y+h;i++)data.fill(235,4*(i*width+x),4*(i*width+x+w))}
  for(let i=0;i<8;i++)rect(30+i*25,60,18,36)
  for(let i=0;i<10;i++)rect(30+i*14,128,10,22)
  for(let i=0;i<6;i++)rect(315+i*45,140-20*i,28,50+20*i)
  for(const mirrored of [false,true]){
    const image=mirrored?data.slice():data
    if(mirrored)for(let y=0;y<height;y++)image.subarray(4*width*y,4*width*(y+1)).reverse()
    const labels=tableLabels({width,height,data:image})
    assert.equal(labels?.length,2)
    const {blocks}=placeTranslation({width,height,labels},{labels:[[2,'吞吐量']]})
    assert.equal(blocks.length,1)
    const [x,y,w,h]=blocks[0].box
    assert(y>45 && y<=12800/height && y+h>=15000/height)
    assert(mirrored?x>50:x+w<50)
  }
})

test('浅色表格先按横纵线定位，区分行名与数据，不能覆盖分隔线',()=>{
  const width=540,height=320,data=new Uint8ClampedArray(width*height*4).fill(255)
  const rect=(x,y,w,h,c)=>{for(let i=y;i<y+h;i++)data.fill(c,4*(i*width+x),4*(i*width+x+w))}
  rect(180,60,110,221,236)
  for(const x of [20,180,290,400,510])rect(x,60,1,221,207)
  for(const y of [60,104,148,192,236,280])rect(20,y,490,1,207)
  const word=(x,y,len)=>{for(let i=0;i<len;i++)rect(x+i*7,y,4,11,35)}
  word(185,20,22)
  for(let y=122;y<=254;y+=44){
    word(34,y,17)
    for(const x of [220,330,440])word(x,y,4)
  }
  const labels=tableLabels({width,height,data})
  assert.equal(labels.length,5)
  assert.equal(labels[0].align,'center')
  for(const [i,{rect:[x,y,w,h]}] of labels.slice(1).entries()){
    assert(x>20 && x<=34 && x+w<180)
    assert(y>104+i*44 && y+h<148+i*44)
  }
  assert.equal(tableLabels(sample(false)),null)
  const plan={width,height,labels}
  const {blocks}=placeTranslation(plan,{labels:[[5,'末行'],[1,'标题'],[2,'首行']]})
  assert.deepEqual(blocks.map(b=>b.text),['标题','首行','末行'])
  assert.ok(blocks[2].box[1]>236*100/height)
  assert.ok(blocks[1].box[0]+blocks[1].box[2]<180*100/width)
  const negative=tableLabels({width,height,data:data.map(n=>255-n)})
  assert.deepEqual(negative.map(b=>b.rect),labels.map(b=>b.rect))
})
test('模型框少一行时补齐同段文字，保留行距不同的图注和相邻译文',()=>{
  const body={box:[50,265,935,412],text:'正文'}
  const [fixed]=layout(sample(false,[130,173]),[body])
  const [,y,,h]=fixed.box
  assert(y+h>=144/3 && y+h<173/3)
  const caption={box:[50,430,480,485],text:'图注'}
  const divided=layout(sample(false,[130]),[body,caption])
  assert.equal(divided.length,2)
  assert(divided[0].box[1]+divided[0].box[3]<130/3)
})
test('字形内部的细间隙不打断行距，向上偏移一行的图注贴合最近的文字',()=>{
  const image=sample(false,[130,155,180])
  image.data.fill(250,4*400*114,4*400*115)
  const [body,note]=layout(image,[
    {box:[50,262,935,567],text:'正文'},
    {box:[50,698,470,744],text:'图注'},
  ])
  assert(body.box[1]+body.box[3]>=194/3)
  assert(note.box[1]>200/3 && note.box[1]<=225/3 && note.box[1]+note.box[3]>=239/3)
})
