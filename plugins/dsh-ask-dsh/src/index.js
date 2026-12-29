import {createServer} from 'node:net'
import {join} from 'node:path'
import {existsSync,readFileSync,unlinkSync,watchFile,unwatchFile} from 'node:fs'
import {homedir} from 'node:os'
import {location,install,save,service,installHarness} from './install.js'
import {bridge,fingerprint} from './bridge.js'
import {questions,popupQuestions} from './questions.js'
import {catalog,readImage} from './vision.js'
import {translateText} from './translate.js'
import {webHost} from './web.js'

export const inject=['llm','attachments']
export async function apply(ctx) {
  const home=process.env.DSH_DESKTOP_STATE_HOME
  if(!home || !process.send || process.env.DSH_ASK_DESKTOP!=='1'){
    ctx.inject(['connection'],child=>{
      webHost(child)
      const profile=child.get('profileContext')
      // A remote WebUI or a temporary test profile must not install a host
      // in the server user's everyday browser.
      const local=['darwin','win32'].includes(process.platform) ||
        process.platform==='linux' && process.arch==='loong64' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
      if(local && !process.env.SSH_CONNECTION &&
        profile?.home===join(homedir(),'.dsh') && profile.name==='web'){
        try{installHarness(profile)}catch{console.warn('[Ask DSH] 本机助手注册失败')}
      }
    })
    return
  }
  const paths=location(home)
  const file=join(paths.dir,'profiles.json')
  const profiles=()=>new Set(existsSync(file)?JSON.parse(readFileSync(file)):[])
  const tasks=new Map(), clients=new Set()
  const shutdown=new AbortController()
  let installed=false, error='', active=true, lastContact=0
  const tell=event=>{if(process.connected)process.send({type:'ask-dsh',...event})}
  const chat=questions(ctx,tell)
  const popup=popupQuestions(ctx)
  const report=()=>tell({kind:'status',active,installed,count:profiles().size,error,lastContact})
  function setup() {
    try { install({...paths,background:service(ctx.get('profileContext'),process.env.DSH_HOME)});installed=true;error='' }
    catch { error='无法注册本机助手，请检查浏览器目录权限或已有的同名注册。' }
    report()
  }
  function request(kind,data) {
    return new Promise(resolve=>{
      const ticket=crypto.randomUUID()
      const timer=setTimeout(()=>finish({ok:false,error:'DSH 接收超时，请检查连接或配对弹窗。'}),kind==='pair'?55000:15000)
      function finish(value){tasks.delete(ticket);clearTimeout(timer);resolve(value)}
      tasks.set(ticket,finish)
      tell({kind,ticket,data})
    })
  }
  const handle=bridge({
    authorize(secret) {
      if(!profiles().has(fingerprint(secret))) return false
      lastContact=Date.now();report();return true
    },
    async pair(secret) {
      const key=fingerprint(secret)
      if(!(await request('pair',key.slice(0,6).toUpperCase())).ok || !active)return false
      save(file,JSON.stringify([...profiles().add(key)]));lastContact=Date.now();report();return true
    },
    popup,
    async question(data) {
      if(process.env.DSH_ASK_WINDOW!=='1')return {ok:false,error:'独立提问窗口需要 DSH Desktop 0.1.70 或更新版本。'}
      return chat.open({...data,models:await catalog(ctx)},value=>request('question',value))
    },
    models:()=>catalog(ctx),
    vision:req=>readImage(ctx,req,shutdown.signal),
    translateText:req=>translateText(ctx,req,shutdown.signal),
  })
  function message(msg) {
    if(msg?.type==='ask-dsh-chat')return void chat.act(msg)
    if(msg?.type!=='ask-dsh-reply')return
    if(msg.action==='setup')setup()
    if(msg.action==='forget'){
      save(file,'[]');lastContact=0;report()
    }
    if(msg.ticket)tasks.get(msg.ticket)?.(msg.result)
  }
  const server=createServer(client=>{
    if(clients.size>=12){client.destroy();return}
    clients.add(client)
    client.on('close',()=>clients.delete(client))
    client.on('error',()=>client.destroy())
    client.setTimeout(94000,()=>client.destroy())
    let input='',received=false
    client.setEncoding('utf8')
    client.on('data',async part=>{
      if(received)return
      input+=part
      if(input.length>9*1024*1024){client.destroy();return}
      if(!input.includes('\n'))return
      received=true
      try {
        const req=JSON.parse(input)
        input=''
        if(req.op==='submit')client.setTimeout(189000)
        const result=await handle(req,delta=>{
          if(client.writable)client.write(JSON.stringify(delta)+'\n')
        })
        if(client.writable)client.end(JSON.stringify(result))
      }catch{client.end(JSON.stringify({ok:false,error:'请求处理失败，请检查 DSH。'}))}
    })
  })
  if(process.platform!=='win32' && existsSync(paths.endpoint)) unlinkSync(paths.endpoint)
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(paths.endpoint,resolve)})
  const onChange=()=>{if(active)report()}
  watchFile(file,{persistent:false,interval:1500},onChange)
  process.on('message',message)
  if(existsSync(join(paths.dir,'native.json')))setup()
  else report()
  ctx.effect(()=>()=>{
    active=false
    unwatchFile(file,onChange)
    chat.dispose()
    popup.dispose()
    shutdown.abort()
    process.off('message',message)
    for(const finish of tasks.values())finish({ok:false})
    for(const client of clients)client.destroy()
    server.close()
    report()
  })
}
