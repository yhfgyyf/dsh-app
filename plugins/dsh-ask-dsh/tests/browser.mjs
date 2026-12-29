// Standalone integration check. PLAYWRIGHT_CORE can point to the host's bundled playwright-core.
import {createRequire} from 'node:module'
import {cpSync,mkdtempSync,readFileSync,writeFileSync,rmSync,appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {strict as assert} from 'node:assert'
import {webHost} from '../src/web.js'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE||'playwright-core')
const home=mkdtempSync(join(tmpdir(),'ask-browser-')),dir=join(home,'extension')
const cleanup=[],requests=[],images=[],translations=[]
let api,browser,pendingTranslation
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
  const followup=Promise.withResolvers()
  webHost({
    effect:fn=>cleanup.push(fn()),connection:{fetch:{register(route){api=route.fetch;return ()=>{}}}},
    attachments:{saveImage:async({data})=>{images.push(data);return {id:'image'}}},
    get:()=>({currentSelection:()=>({provider:'fixture',model:'vision'})}),
    llm:{listProviders:()=>[{id:'fixture'}],listModels:()=>[{id:'vision',inputModalities:['image']}],resolveModelInfo:()=>({}),
      async *stream({messages,tools,system}){
        if(messages.at(-1).content[0].text==='继续')await followup.promise
        if(messages.at(-1).content[0].text==='截图有什么？'){
          yield {type:'text-delta',text:'## 结果\n\n- **横'}
          yield {type:'text-delta',text:'轴**：显存\n- `VRAM`\n\n|项目|值|\n|---|---:|\n|显存|8 GB|\n\n'}
          yield {type:'text-delta',text:'<img src="x" onerror="alert(1)">\n\n[危险](javascript:alert) ![图](https://invalid.test/private)'}
          yield {type:'finish',reason:{kind:'stop'}}
          return
        }
        if(messages[0].content[0].text.startsWith('[[')){
          const segments=JSON.parse(messages[0].content[0].text)
          translations.push({segments,tools,system})
          await pendingTranslation
          yield {type:'text-delta',text:segments.length===1?'[[1,"<em>阅读</em>"]]':'[[1,"阅读⟦1⟧文档"],[2,"下一步"]]'}
          yield {type:'finish',reason:{kind:'stop'}}
          return
        }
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
      return route.fulfill({contentType:response.headers.get('content-type'),body:await response.text()})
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
  await popup.waitForFunction(()=>document.querySelector('#status').textContent==='已连接',null,{timeout:7000})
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
  const metric=await quote('h2',{menuItemId:'ask',linkUrl:fixture+'/metric?secret=NO#private'})
  for(const s of ['Model One','Latency','7.25 ms','Lower is better',fixture+'/metric'])assert(metric.includes(s),metric)
  assert.doesNotMatch(metric,/Another row|secret|private/)
  const autoSelected=await quote('h2',{linkUrl:fixture+'/metric?secret=NO#private',selectionText:'7.25 ms'})
  assert.equal(autoSelected,metric)
  assert.equal(await quote('p a',{linkUrl:fixture+'/doc',selectionText:'this'}),'this')
  assert.equal(await quote('p a',{menuItemId:'ask',selectionText:'this'}),'this')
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
  const select=async()=>page.evaluate(()=>{
    const box=document.createElement('article')
    box.innerHTML='<p>Before Read <a href="/doc">the guide</a><span hidden>SECRET</span></p><p><b>Next step here</b></p>'
    document.querySelector('article')?.remove()
    document.body.prepend(box)
    window.link=box.querySelector('a')
    const s=getSelection()
    s.setBaseAndExtent(box.querySelector('b').firstChild,9,box.querySelector('p').firstChild,7)
    return s.toString()
  })
  const translate=selectionText=>act({menuItemId:'translate-text',selectionText,frameId:0})
  const article=page.locator('article')
  const chosen=await select()
  const html=await article.innerHTML()
  const count=requests.length
  await translate(chosen)
  assert.equal(await article.innerText(),'Before 阅读文档\n\n下一步 here')
  assert.deepEqual(translations[0].segments,[[1,'Read ⟦1⟧the guide'],[2,'Next step']])
  assert.deepEqual(translations[0].tools,[])
  assert.match(translations[0].system,/简体中文/)
  const switchText=async label=>{
    const [,x,y]=(await inspect()).find(([s])=>s===label)
    await page.mouse.click(x,y)
  }
  await switchText('原文')
  assert.equal(await article.innerHTML(),html)
  await switchText('译文')
  assert.equal(await article.locator('a').innerText(),'文档')
  assert(await article.evaluate(a=>window.link===a.querySelector('a')))
  await page.keyboard.press('Escape')
  assert.equal(await article.innerHTML(),html)
  assert.deepEqual(requests.slice(count),['status','translate-text'])
  assert.equal(translations.length,1)
  await assert.rejects(translate('stale'),/重新选择/)
  const badBoundary=await page.evaluate(()=>{
    const p=document.querySelector('article p')
    getSelection().setBaseAndExtent(p.firstChild,7,p.querySelector('a').firstChild,9)
    return getSelection().toString()
  })
  // This one-row fixture omits the link boundary. No partial replacement.
  await translate(badBoundary)
  assert.equal(await article.innerHTML(),html)
  await page.keyboard.press('Escape')
  await translate(await select())
  await article.locator('a').evaluate(a=>a.firstChild.data='Page update')
  await page.keyboard.press('Escape')
  assert.equal(await article.innerHTML(),html.replace('the guide','Page update'))
  for(const cancel of ['escape','edited']){
    let release
    pendingTranslation=new Promise(resolve=>{release=resolve})
    const selectionText=await select()
    const work=translate(selectionText)
    await page.waitForSelector('[data-ask-dsh]',{timeout:3000})
    if(cancel==='escape')await page.keyboard.press('Escape')
    else await article.locator('a').evaluate(a=>a.firstChild.data='New content')
    release()
    await work
    assert.equal(await article.innerHTML(),cancel==='escape'?html:html.replace('the guide','New content'))
    assert.equal(await page.locator('[data-ask-dsh]').count(),0)
  }
  const word=await page.evaluate(()=>{
    const text=document.querySelector('article p').firstChild
    getSelection().setBaseAndExtent(text,7,text,11)
    return getSelection().toString()
  })
  await translate(word)
  assert.equal(await article.locator('p').first().evaluate(p=>p.firstChild.data),'Before <em>阅读</em> ')
  assert.equal(await article.locator('em').count(),0)
  await page.keyboard.press('Escape')
  assert.equal(await article.locator('p').first().evaluate(p=>p.firstChild.data),'Before Read ')
  await article.evaluate(a=>a.remove())
  console.log('PASS reversible partial selection across paragraphs and links, one request, safe page changes')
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
      assert.deepEqual(items,[])
      const q=browser.pages().at(-1)
      await q.waitForSelector('#preview img:visible',{timeout:5000})
      assert.equal(await q.locator('header').count(),0)
      assert.doesNotMatch(await q.locator('body').innerText(),/临时对话|关闭后清空/)
      assert.match(q.url(),/question\.html#/)
      assert.equal(images.length,2)
      assert(!requests.includes('submit'))
      assert.equal(await q.locator('#messages>*').count(),0)
      data=Buffer.from((await q.locator('#preview img').getAttribute('src')).split(',')[1],'base64')
      await q.click('#preview')
      assert.equal(await q.getAttribute('#preview','aria-expanded'),'true')
      await q.fill('#question','截图有什么？')
      await q.press('#question','Enter')
      await q.waitForSelector('.assistant:not(:empty)',{timeout:5000})
      await q.waitForSelector('textarea:not([readonly])',{timeout:5000})
      assert.deepEqual(images.at(-1),data)
      assert.equal(await q.locator('.assistant h3').textContent(),'结果')
      assert.equal(await q.locator('.assistant li').count(),2)
      assert.equal(await q.locator('.assistant strong').textContent(),'横轴')
      assert.equal(await q.locator('.assistant code').textContent(),'VRAM')
      assert.equal(await q.locator('.assistant td').last().textContent(),'8 GB')
      assert.equal(await q.locator('.assistant :is(a,img,script)').count(),0)
      assert.equal(await q.getAttribute('#send','aria-label'),'发送')
      await q.fill('#question','继续')
      await q.click('#send')
      await q.waitForSelector('#send[aria-label="停止"]',{timeout:5000})
      await q.locator('.assistant strong').evaluate(el=>{
        document.getElementById('thread').scrollTop=0
        getSelection().selectAllChildren(el)
      })
      followup.resolve()
      await q.waitForSelector('textarea:not([readonly])',{timeout:5000})
      assert.equal(await q.locator('.assistant').count(),2)
      assert.deepEqual(await q.evaluate(()=>[getSelection().toString(),document.getElementById('thread').scrollTop]),['横轴',0])
      console.log('PASS formatted reply, safe Markdown, stop control and retained selection on completion')
      await q.close()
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
  assert.equal(images.length,3)
  await page.bringToFront()
  const srcUrl=await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=400;c.height=210
    const image=new Image()
    image.src=c.toDataURL()
    document.body.prepend(image)
    return image.src
  })
  const [whole]=await Promise.all([browser.waitForEvent('page',{timeout:5000}),act({menuItemId:'ask',mediaType:'image',srcUrl})])
  await whole.waitForSelector('#preview img:visible',{timeout:5000})
  assert.equal(await whole.locator('#preview img').evaluate(n=>n.naturalWidth),400)
  await whole.click('#remove')
  await whole.fill('#question','不要图片')
  await whole.click('#send')
  await whole.waitForSelector('textarea:not([readonly])',{timeout:5000})
  assert.equal(images.length,3)
  assert.deepEqual(await web.evaluate(()=>window.materials),[])
  await whole.close()
  console.log('PASS image popup, manual submit, followup, removal and no main draft writes')
  await page.bringToFront()
  await page.evaluate(async src=>{
    document.body.innerHTML='<table><caption>Bench</caption><thead><tr><th>Model</th><th>Latency</th></tr></thead>'+
      '<tbody><tr><th scope="row">Orion</th><td><a href="/alpha"><img width="160"></a> <a id="metric" href="/time?private=1">8 ms</a> <a href="/other">Other</a></td></tr>'+
      '<tr><th scope="row">Vega</th><td><a href="/beta"><img width="160"></a> 22 ms</td></tr></tbody></table>'
    await Promise.all([...document.images].map(img=>{img.src=src;return img.decode()}))
  },srcUrl)
  const linked={menuItemId:'ask',mediaType:'image',srcUrl,linkUrl:fixture+'/beta'}
  const before=requests.filter(op=>op==='submit').length
  const info={menuItemId:'ask',linkUrl:fixture+'/time?private=1'}
  assert.equal(await quote('#metric',info),'Bench\nOrion · Latency · 8 ms\n'+fixture+'/time')
  assert.equal(await quote('#metric',{...info,selectionText:'8'}),'8')
  assert.equal(await quote('img',{...linked,selectionText:'selected excerpt'}),'selected excerpt')
  await page.bringToFront()
  const [photo]=await Promise.all([browser.waitForEvent('page',{timeout:5000}),act(linked)])
  await photo.waitForSelector('#preview img:visible',{timeout:5000})
  assert.deepEqual(await photo.locator('#preview img').evaluate(i=>[i.naturalWidth,i.naturalHeight]),[400,210])
  assert.equal(await photo.locator('#messages>*').count(),0)
  assert.equal(requests.filter(op=>op==='submit').length,before)
  await photo.close()
  await page.bringToFront()
  const box=await page.locator('img').last().boundingBox()
  await act({...linked,menuItemId:'translate'})
  const block=(await inspect()).find(([s])=>s==='翻译结果')
  assert(block && block[1]>box.x && block[1]<box.x+box.width && block[2]>box.y && block[2]<box.y+box.height)
  await switchText('原图')
  assert(!(await inspect()).some(([s])=>s==='翻译结果'))
  await switchText('译文')
  assert((await inspect()).some(([s])=>s==='翻译结果'))
  await switchText('')
  assert.equal(await page.locator('[data-ask-dsh]').count(),0)
  await act({...linked,menuItemId:'ocr'})
  assert((await inspect()).some(([s])=>s==='CROP 2048'))
  await page.keyboard.press('Escape')
  assert.equal(page.url(),fixture+'/demo')
  assert.deepEqual(await web.evaluate(()=>window.materials),[])
  console.log('PASS mixed table, multiple links, selection, linked image preview, translation on the correct duplicate thumbnail and OCR')
  // Hold the old image read while the user translates a link in the same tab.
  const slow=fixture+'/delayed.png'
  let release
  const held=new Promise(resolve=>{release=resolve})
  await browser.route(slow,async route=>{
    await held
    await route.fulfill({status:404,body:''}).catch(()=>{})
  })
  await Promise.all([browser.waitForEvent('request',{predicate:req=>req.url()===slow,timeout:4000}),act({...linked,srcUrl:slow},false)])
  const selected=await page.locator('#metric').evaluate(a=>{
    getSelection().selectAllChildren(a)
    return getSelection().toString()
  })
  try{await translate(selected)}finally{release()}
  await end()
  assert.equal(await overlay.count(),0)
  assert.equal(await page.locator('#metric').innerText(),'<em>阅读</em>')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#metric').innerText(),'8 ms')
  console.log('PASS a late failed image read cannot replace a later translation with a crop')
  for(const [name,key] of [['capture','X'],['ask','D']]){
    assert(commands.find(c=>c.name===name)?.shortcut.endsWith(key),'Unassigned shortcut: '+name)
  }
}finally{
  await browser?.close()
  for(const dispose of cleanup)dispose()
  rmSync(home,{recursive:true,force:true})
}
