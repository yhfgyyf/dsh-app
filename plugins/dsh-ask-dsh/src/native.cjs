// Chrome starts one host for each sendNativeMessage. stdout contains only the reply frame.
const {readFileSync}=require('node:fs')
const {join}=require('node:path')
const {createHash}=require('node:crypto')
const net=require('node:net')
const {spawn}=require('node:child_process')
const config=JSON.parse(readFileSync(join(__dirname,'native.json'),'utf8'))
if (process.argv[2]!==config.origin) process.exit(1)
let done=false
function reply(value){
  if(done)return
  done=true
  const bytes=Buffer.from(JSON.stringify(value))
  const header=Buffer.alloc(4)
  header.writeUInt32LE(bytes.length)
  process.stdout.write(Buffer.concat([header,bytes]),()=>process.exit(0))
}
setTimeout(()=>reply({ok:false,error:'DSH 未及时响应，请检查插件状态。'}),95000)
function send(payload){
  const request=JSON.parse(payload)
  const hash=createHash('sha256').update(String(request.secret)).digest('hex')
  let paired=false
  try {paired=JSON.parse(readFileSync(join(__dirname,'profiles.json'),'utf8')).includes(hash)}catch{}
  const launch=paired && ['reserve','text','models','ocr','translate'].includes(request.op) || request.op==='pair'
  const deadline=Date.now()+60000
  let launched=false
  function connect(){
    let sent=false, body='', error=false
    const client=net.createConnection(config.endpoint)
    client.once('connect',()=>{sent=true;client.write(payload+'\n')})
    client.setEncoding('utf8')
    client.on('data',part=>{body+=part;if(body.length>900000) client.destroy()})
    client.on('error',()=>{error=true})
    client.on('close',()=>{
      if(!error && body){try {reply(JSON.parse(body));return}catch{}}
      // Only retry before writing. Never replay a possibly chargeable request.
      if(sent||!launch||Date.now()>=deadline)return reply({ok:false,error:'请打开 DSH Desktop 并启用 Ask DSH。'})
      if(!launched){
        launched=true
        const child=spawn(config.command,config.args,{stdio:'ignore',detached:true,windowsHide:true})
        child.on('error',()=>reply({ok:false,error:'无法启动 DSH Desktop。'}))
        child.unref()
      }
      setTimeout(connect,350)
    })
  }
  connect()
}
let chunks=[],size=0
process.stdin.on('data',chunk=>{
  chunks.push(chunk);size+=chunk.length
  if(size<4)return
  const head=chunks[0].length>=4?chunks[0]:Buffer.concat(chunks)
  const n=head.readUInt32LE()
  if(n>9*1024*1024||size>n+4)return reply({ok:false,error:'图片过大，请使用框选截图。'})
  if(size===n+4){process.stdin.pause();try{send(Buffer.concat(chunks).subarray(4).toString('utf8'))}catch{reply({ok:false,error:'请求无效。'})}}
})
