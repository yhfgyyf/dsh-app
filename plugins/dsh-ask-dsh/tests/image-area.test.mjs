import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {imageBounds,pixelCrop} from '../extension/image-area.js'

test('从提问窗口返回后，位图底边裁短仍按原位置取图，越界拒绝',()=>{
  const box={x:200,y:212,w:580,h:138,vw:1800,vh:1030}
  assert.deepEqual(pixelCrop(box,{width:1800,height:943}),{x:200,y:212,w:580,h:138})
  assert.deepEqual(pixelCrop(box,{width:3600,height:1886}),{x:400,y:424,w:1160,h:276})
  assert.throws(()=>pixelCrop({...box,y:830},{width:1800,height:943}),/选区/)
})

// A lightbox vertically offsets the full-height image. Only visible pixels may be copied.
function measure(top,occluded=false,direct=false) {
  class Image {
    currentSrc='https://cdn.test/photo'
    naturalWidth=1206
    naturalHeight=956
    checkVisibility(){return true}
    getBoundingClientRect(){return {left:288,top,width:936,height:742}}
  }
  const photo=new Image()
  const value=runInNewContext('('+imageBounds.toString()+')(src,null,direct)',{
    direct,document:{querySelectorAll:()=>[photo],elementFromPoint:x=>occluded===true||occluded==='edge'&&x<450?null:photo},
    innerWidth:1512,innerHeight:742,src:photo.currentSrc,HTMLImageElement:Image,
    getComputedStyle:()=>({objectFit:'contain',objectPosition:'50% 50%',visibility:'visible'}),
  })
  return value && {...value}
}
test('灯箱高 742 像素，图片上移 8 像素时只取视口中的图片',()=>{
  const result=measure(-8)
  assert.ok(result)
  assert.equal(result.y,0)
  assert.equal(Math.round(result.h),734)
  assert.equal(Math.round(result.w),936)
  assert.equal(Math.round(measure(8).h),734)
})
test('明显越界或被遮挡时不能把其他内容当作图片',()=>{
  assert.equal(measure(-120),null)
  assert.equal(measure(-8,true),null)
})
test('原文件可读取时保留完整坐标，边角有灯箱按钮时仍可贴合，中间完全遮挡时不误认',()=>{
  assert.ok(measure(-120,false,true).y<0)
  assert.equal(measure(0,'edge'),null)
  assert.ok(measure(0,'edge',true))
  assert.equal(measure(0,true,true),null)
})

test('透明图片与同址背景叠放的灯箱可直接定位，不把无关背景当作目标',()=>{
  const src='https://cdn.test/chart.png'
  const rect={left:40,top:20,width:800,height:550}
  class Image {
    currentSrc=src
    naturalWidth=1600
    naturalHeight=1000
    checkVisibility(opts){return !opts?.checkOpacity}
    getBoundingClientRect(){return rect}
  }
  const photo=new Image(),bg={getBoundingClientRect:()=>rect}
  photo.parentElement={children:[bg,photo]}
  const locate=url=>runInNewContext('('+imageBounds.toString()+')(src)',{
    src,innerWidth:1100,innerHeight:650,HTMLImageElement:Image,
    document:{querySelectorAll:()=>[photo],elementFromPoint:()=>photo},
    getComputedStyle:el=>el===photo?{visibility:'visible',opacity:'0'}:
      {visibility:'visible',backgroundImage:'url("'+url+'")',backgroundPosition:'50% 50%',backgroundSize:'contain'},
  })
  const area=locate(src)
  assert.ok(area)
  assert.deepEqual([area.x,area.y,area.w,area.h],[40,45,800,500])
  assert.equal(locate(src+'2'),null)
})
