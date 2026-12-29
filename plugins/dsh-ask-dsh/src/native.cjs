// One request per host, except a background chat which owns one native port
// for its entire lifetime. Only length-prefixed Chrome messages go to stdout.
const {readFileSync,writeFileSync,renameSync,existsSync}=require('node:fs')
const {join}=require('node:path')
const {homedir}=require('node:os')
const {pathToFileURL}=require('node:url')
const {createHash,randomUUID}=require('node:crypto')
const net=require('node:net')
const config=JSON.parse(readFileSync(join(__dirname,'native.json'),'utf8'))
if(process.argv[2]!==config.origin)process.exit(1)
const profiles=join(__dirname,'profiles.json')
const hash=secret=>createHash('sha256').update(secret).digest('hex')
const read=()=>new Set(existsSync(profiles)?JSON.parse(readFileSync(profiles,'utf8')):[])
const authorized=secret=>read().has(hash(secret))
const write=process.stdout.write.bind(process.stdout)
let done=false,started=false,worker,ticket,owner
function reply(value,final=true){
  if(done)return
  done=final
  const bytes=Buffer.from(JSON.stringify(value))
  if(bytes.length>=1024*1024){
    done=false
    return reply({ok:false,error:'回复过长，请缩小范围。'})
  }
  const header=Buffer.alloc(4)
  header.writeUInt32LE(bytes.length)
  write(Buffer.concat([header,bytes]),final?()=>process.exit(0):undefined)
}
const timeout=()=>reply({ok:false,error:'DSH 未及时响应。'})
let timer=setTimeout(timeout,95000)
function reset(ms){clearTimeout(timer);timer=setTimeout(timeout,ms)}
function fail(){reply({ok:false,error:'本机模型服务不可用，请检查 Ask DSH。'})}
const denied={ok:false,unpaired:true,error:'请在 Ask DSH 中允许连接。'}
async function local(req){
  if(!authorized(req.secret))return reply(denied)
  if(req.op==='status')return reply({ok:true,background:true})
  if(req.op==='text' && req.popup || req.op==='picture')
    return reply({ok:true,ticket:randomUUID(),background:true})
  if(!['local-open','models','ocr','translate','translate-text'].includes(req.op))return fail()
  if(req.op==='local-open')owner=req.secret
  process.chdir(homedir())
  process.env.DSH_TELEMETRY_DISABLED='1'
  // Runtime providers may log on activation. Preserve the framing above.
  process.stdout.write=()=>true
  const {background}=await import(pathToFileURL(config.background.entry).href)
  worker=await background(config.background,authorized)
  if(req.op!=='local-open')return reply(await worker.handle(req))
  const result=await worker.handle({...req,op:req.picture?'picture':'text',popup:true})
  if(!result.ok)return reply(result)
  ticket=result.ticket
  const draft=await worker.handle({op:'open',ticket,secret:owner,id:randomUUID()})
  reset(3600000)
  reply(draft,!draft.ok)
}
async function follow(req){
  if(!ticket || req.secret!==owner || !authorized(owner))return reply(denied)
  if(!['submit','stop'].includes(req.op))return fail()
  reset(3600000)
  const result=await worker.handle({...req,ticket},delta=>reply(delta,false))
  if(req.op==='submit')reply(result,false)
}
function start(request,payload){
  const {secret,op}=request
  if(!/^[a-f0-9-]{36}$/.test(request.id)||!/^[a-f0-9]{64}$/.test(secret))return reply(denied)
  if(started)return follow(request).catch(fail)
  started=true
  if(op==='submit')reset(190000)
  if(config.background){
    const {entry,profile,anchor}=config.background
    if(!existsSync(entry) || !existsSync(anchor))return fail()
    const manifest=JSON.parse(readFileSync(join(profile,'package.json'),'utf8'))
    if(!manifest.dsh?.profile?.bundles?.includes('dsh-ask-dsh'))return fail()
    if(op==='authorize' || op==='forget'){
      // Only the installed extension's trusted popup sends these actions.
      const keys=read()
      if(op==='authorize')keys.add(hash(secret))
      else keys.delete(hash(secret))
      const tmp=profiles+'.'+randomUUID()
      writeFileSync(tmp,JSON.stringify([...keys]),{mode:0o600,flag:'wx'})
      renameSync(tmp,profiles)
      return reply({ok:true})
    }
    if(op==='discover')return reply({ok:true,authorized:authorized(secret)})
    if(op==='local-open'||!config.endpoint)return local(request).catch(fail)
  }
  let sent=false,body='',error=false
  const client=net.createConnection(config.endpoint)
  client.once('connect',()=>{sent=true;client.write(payload+'\n')})
  client.setEncoding('utf8')
  client.on('data',part=>{
    body+=part
    if(op==='submit'){
      let end
      while((end=body.indexOf('\n'))>=0){
        try{reply(JSON.parse(body.slice(0,end)),false)}
        catch{client.destroy();return}
        body=body.slice(end+1)
      }
    }
    if(body.length>900000)client.destroy()
  })
  client.on('error',()=>{error=true})
  client.on('close',()=>{
    if(!error && body){try{reply(JSON.parse(body));return}catch{}}
    // Never replay a request once written, even when the desktop exits.
    if(!sent && config.background)return local(request).catch(fail)
    fail()
  })
}
let buffer=Buffer.alloc(0)
process.stdin.on('data',chunk=>{
  buffer=Buffer.concat([buffer,chunk])
  while(buffer.length>=4){
    const n=buffer.readUInt32LE()
    if(n>9*1024*1024)return reply({ok:false,error:'图片过大，请使用框选截图。'})
    if(buffer.length<n+4)return
    const payload=buffer.subarray(4,n+4).toString('utf8')
    buffer=buffer.subarray(n+4)
    try{start(JSON.parse(payload),payload)}catch{return fail()}
  }
})
process.stdin.on('end',()=>{
  if(owner){worker?.dispose();process.exit(0)}
})
