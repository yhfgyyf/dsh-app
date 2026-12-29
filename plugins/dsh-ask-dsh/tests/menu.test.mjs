import test from 'node:test'
import assert from 'node:assert/strict'

test('Chrome 同时命中多个上下文时只有一个 Ask DSH 和一层操作',async t=>{
  const items=[],unused={addListener(){}}
  let install
  globalThis.chrome={
    runtime:{onInstalled:{addListener:fn=>{install=fn}},onMessage:unused},
    commands:{onCommand:unused},storage:{local:{setAccessLevel(){}}},
    scripting:{getRegisteredContentScripts:()=>[]},
    contextMenus:{onClicked:unused,removeAll:()=>{items.length=0},create:item=>items.push(item)}
  }
  t.after(()=>{delete globalThis.chrome})
  await import('../extension/worker.js')
  await install()
  for(const contexts of ['image link','image','link','selection','selection link','selection link image','image selection','page']){
    const active=contexts.split(' ')
    const shown=items.filter(item=>item.contexts.some(c=>active.includes(c)))
    const roots=shown.filter(item=>!item.parentId)
    assert.deepEqual(roots.map(item=>item.title),['Ask DSH'],contexts)
    const children=shown.filter(item=>item.parentId)
    assert(children.every(item=>item.parentId===roots[0].id),contexts)
    assert.deepEqual(children.filter(item=>item.type!=='separator').map(item=>item.title),[
      ...active.includes('image')?['提取文字','翻译图片']:[],
      ...active.includes('selection')?['翻译文字']:[],
      ...contexts==='page'?[]:['提问']
    ],contexts)
  }
})
