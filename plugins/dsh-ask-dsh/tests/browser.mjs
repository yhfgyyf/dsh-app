// Standalone integration check. PLAYWRIGHT_CORE can point to the host's bundled playwright-core.
import {createRequire} from 'node:module'
import {cpSync,mkdtempSync,readFileSync,writeFileSync,rmSync,appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {strict as assert} from 'node:assert'
import {webHost} from '../src/web.js'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE||'playwright-core')
const home=mkdtempSync(join(tmpdir(),'ask-browser-')),dir=join(home,'extension')
const cleanup=[],requests=[],images=[]
let api,browser
try{
  cpSync(new URL('../extension',import.meta.url),dir,{recursive:true})
  const file=join(dir,'manifest.json'),manifest=JSON.parse(readFileSync(file))
  assert(!manifest.host_permissions && !manifest.optional_host_permissions)
  assert.deepEqual(manifest.permissions,['activeTab','contextMenus','scripting','storage','nativeMessaging'])
  // No OS context menu in headless CI. Give this disposable copy capture access;
  // all its HTTP(S) traffic is intercepted below. The release manifest is untouched.
  manifest.host_permissions=['<all_urls>']
  writeFileSync(file,JSON.stringify(manifest))
  appendFileSync(join(dir,'worker.js'),'\nglobalThis.testAction=act\n')
  const scale=2
  browser=await chromium.launchPersistentContext(join(home,'profile'),{
    ...process.env.CHROME_TEST?{executablePath:process.env.CHROME_TEST}:{channel:'chromium'},
    headless:true,viewport:{width:980,height:660},deviceScaleFactor:scale,
    args:['--force-device-scale-factor=2','--disable-extensions-except='+dir,'--load-extension='+dir,'--no-first-run','--disable-sync']
  })
  const worker=browser.serviceWorkers()[0]||await browser.waitForEvent('serviceworker',{timeout:10000})
  const url=worker.url().replace(/worker.js$/,'')
  const commands=await worker.evaluate(()=>chrome.commands.getAll())
  console.log('Registered commands',process.platform,commands.map(({name,shortcut})=>[name,shortcut]))
  webHost({
    effect:fn=>cleanup.push(fn()),connection:{fetch:{register(route){api=route.fetch;return ()=>{}}}},
    attachments:{saveImage:async({data})=>{images.push(data);return {id:'image'}}},
    get:()=>({currentSelection:()=>({provider:'fixture',model:'vision'})}),
    llm:{listProviders:()=>[{id:'fixture'}],listModels:()=>[{id:'vision',inputModalities:['image']}],resolveModelInfo:()=>({}),
      async *stream({messages}){
        const translate=messages[0].content[0].text.includes('翻译')
        yield {type:'text-delta',text:translate?'[{"box":[100,100,800,700],"text":"翻译结果"}]':'CROP 2048'}
        yield {type:'finish',reason:{kind:'stop'}}
      }}
  })
  const fixture='http://127.0.0.1:33333'
  const site='<style>body{font:16px system-ui;margin:40px}main{margin-top:120px}#sample{position:fixed;top:140px;left:120px;background:#38a763;width:240px;height:100px}</style>'+
    '<section><h2>Test Board</h2><div><header style="margin-left:160px;width:180px"><span style="display:block">Latency</span></header>'+
    '<div><a href="/model" style="display:inline-block;width:160px">Model One</a><a href="/metric?secret=NO#private" aria-label="Lower is better" style="display:inline-block;width:180px">7.25 ms</a></div>'+
    '<div>Another row</div></div></section><div id="sample"></div><main>'+
    '<table><tr><th>Name</th><th>Cost</th></tr><tr><th>A</th><td>$8</td></tr><tr><th>B</th><td>$14</td></tr></table>'+
    '<p>Read <a href="/doc">this document</a><span hidden>hidden</span><span style="opacity:0">private</span><input value="EXCLUDED"></p>'+
    '<pre>one\n  two</pre><input type="password"><div contenteditable>private</div><a href="/same">X</a><a href="/same">Y</a>'+
    '<section><div class="head" style="display:flex"><span style="width:90px">Device</span><span style="width:90px">Speed</span></div>'+
    '<div style="display:flex"><span style="width:90px">A1</span><span id="speed" style="width:90px">60 fps</span></div></section></main>'
  await browser.route(/^https?:/,async route=>{
    const req=route.request()
    if(!req.url().startsWith(fixture+'/'))return route.abort()
    if(req.url()===fixture+'/api/ask-dsh'){
      const body=req.postDataJSON()
      requests.push(body.op)
      const response=await api(new Request(req.url(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
      return route.fulfill({contentType:'application/json',body:await response.text()})
    }
    return route.fulfill({contentType:'text/html; charset=utf-8',body:req.url()===fixture+'/web'?'<meta name="ask-dsh-web">':site})
  })
  const web=await browser.newPage()
  await web.goto(fixture+'/web')
  await web.evaluate(()=>{
    const marker=document.querySelector('meta')
    window.materials=[]
    marker.addEventListener('ask-dsh-material',e=>{
      window.materials.push(JSON.parse(e.detail))
      marker.dispatchEvent(new CustomEvent('ask-dsh-reply',{detail:'{"ok":true}'}))
    })
  })
  await worker.evaluate(()=>chrome.storage.local.set({backend:'web'}))
  const popup=await browser.newPage()
  await popup.goto(url+'popup.html')
  await web.bringToFront()
  await popup.waitForSelector('#bind:visible',{timeout:7000})
  await popup.locator('#bind').evaluate(b=>b.click())
  await popup.waitForFunction(()=>document.querySelector('#status').textContent==='WebUI 已连接',null,{timeout:7000})
  const page=await browser.newPage()
  await page.goto(fixture+'/demo')
  const act=(info,wait=true)=>worker.evaluate(async({info,wait})=>{
    const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true})
    const work=testAction(info,tab)
    if(wait)return work
    globalThis.outcome=work.then(()=>'',e=>e.message)
  },{info,wait})
  async function quote(selector,info={}){
    await page.bringToFront()
    await page.locator(selector).first().hover()
    const [q]=await Promise.all([browser.waitForEvent('page',{timeout:7000}),act({menuItemId:'text',frameId:0,...info})])
    await q.waitForSelector('#excerpt:not(:empty)',{timeout:6000})
    const result=await q.textContent('#excerpt')
    assert.equal(await q.locator('#messages>*').count(),0)
    await q.close()
    return result
  }
  const metric=await quote('h2',{linkUrl:fixture+'/metric?secret=NO#private'})
  for(const s of ['Model One','Latency','7.25 ms','Lower is better',fixture+'/metric'])assert(metric.includes(s),metric)
  assert.doesNotMatch(metric,/Another row|secret|private/)
  const autoSelected=await quote('h2',{linkUrl:fixture+'/metric?secret=NO#private',selectionText:'7.25 ms'})
  assert.equal(autoSelected,metric)
  assert.equal(await quote('p a',{linkUrl:fixture+'/doc',selectionText:'this'}),'this')
  assert.equal(await quote('td',{selectionText:'$8'}),'A · Cost · $8')
  assert.equal(await quote('td',{shortcut:true}),'A · Cost · $8')
  assert.equal(await quote('#speed',{shortcut:true}),'Device · A1\nSpeed · 60 fps')
  assert.equal(await quote('pre'),'one\n  two')
  const paragraph=await quote('p a',{linkUrl:fixture+'/doc'})
  assert.match(paragraph,/Read this document/)
  assert.doesNotMatch(paragraph,/private|EXCLUDED|hidden/)
  assert.equal(await quote('td',{selectionText:'only selected'}),'only selected')
  await page.bringToFront()
  await page.locator('input[type=password]').hover()
  await assert.rejects(act({menuItemId:'text',shortcut:true}),/无法定位/)
  await assert.rejects(act({menuItemId:'text',linkUrl:fixture+'/same'}),/无法定位/)
  assert(!requests.includes('submit'))
  console.log('PASS linked chart, table, selection, code, hidden data, ambiguous and editable targets, independent unsent questions')
  const overlay=page.locator('[data-ask-dsh=capture]')
  const inspect=()=>worker.evaluate(async()=>{
    const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true})
    const [data]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
      const host=document.querySelector('[data-ask-dsh]')
      if(!host)return []
      const root=chrome.dom.openOrClosedShadowRoot(host)
      return [...root.querySelectorAll('button,pre,[data-block]')].filter(el=>el.offsetWidth).map(el=>{
        const r=el.getBoundingClientRect()
        return [el.innerText,r.left+r.width/2,r.top+r.height/2]
      })
    }})
    return data.result
  })
  const draw=async()=>{
    await overlay.waitFor({timeout:5000})
    await page.mouse.move(350,230)
    await page.mouse.down()
    await page.mouse.move(130,150,{steps:7})
    await page.mouse.up()
  }
  const end=async()=>assert.equal(await worker.evaluate(()=>globalThis.outcome),'')
  await page.locator('input[type=password]').focus()
  await popup.locator('#capture').evaluate(b=>b.click())
  await draw()
  await page.keyboard.press('Escape')
  await overlay.waitFor({state:'detached',timeout:2000})
  assert.equal(images.length,0)
  console.log('PASS popup activates crop and Escape cancels without a model request')
  for(const action of ['双击','翻译','提问']){
    // Chrome limits captureVisibleTab to two calls per second.
    if(action==='提问')await new Promise(resolve=>setTimeout(resolve,1050))
    await page.bringToFront()
    await act({menuItemId:'capture'},false)
    await draw()
    const menu=await inspect()
    assert.deepEqual(menu.map(b=>b[0]),['提取文字','翻译','提问','×'])
    if(action==='双击')await page.mouse.dblclick(211,192)
    else{
      const [,x,y]=menu.find(b=>b[0]===action)
      await page.mouse.click(x,y)
    }
    await end()
    let data
    if(action==='提问'){
      const items=await web.evaluate(()=>window.materials)
      assert.deepEqual(items.map(m=>m.op),['reserve','image'])
      assert.equal(items[0].id,items[1].id)
      data=Buffer.from(items[1].data,'base64')
    }else{
      data=images.at(-1)
      const result=(await inspect()).map(i=>i[0])
      assert(result.includes(action==='双击'?'CROP 2048':'翻译结果'),JSON.stringify(result))
      await page.keyboard.press('Escape')
    }
    assert.equal(data.readUInt32BE(16),220*scale)
    assert.equal(data.readUInt32BE(20),80*scale)
    const color=await page.evaluate(async src=>{
      const img=new Image();img.src=src;await img.decode()
      const c=document.createElement('canvas');c.width=img.width;c.height=img.height
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0)
      const pixels=ctx.getImageData(0,0,c.width,c.height).data
      return pixels.every((x,i)=>x===[56,167,99,255][i%4])
    },'data:image/png;base64,'+data.toString('base64'))
    assert(color,'pixels outside crop or visible overlay')
    console.log('PASS',action,'only selected pixels at 2x scale')
  }
  assert.equal(images.length,2)
  for(const [name,key] of [['capture','X'],['ask','D']]){
    assert(commands.find(c=>c.name===name)?.shortcut.endsWith(key),'Unassigned shortcut: '+name)
  }
}finally{
  await browser?.close()
  for(const dispose of cleanup)dispose()
  rmSync(home,{recursive:true,force:true})
}
