import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,copyFileSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {randomBytes,randomUUID} from 'node:crypto'
import {createServer} from 'node:net'
import {platform} from '../src/install.js'

const origin='chrome-extension://test/'
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'ask-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const secret=randomBytes(32).toString('hex')
  const entry=join(dir,'context.mjs'),host=join(dir,'native.cjs')
  const endpoint=platform(process.platform,{},dir,dir,dir).endpoint
  const configure=bundles=>writeFileSync(join(dir,'package.json'),JSON.stringify({dsh:{profile:{bundles}}}))
  configure(['dsh-ask-dsh'])
  copyFileSync(new URL('../src/native.cjs',import.meta.url),host)
  writeFileSync(join(dir,'native.json'),JSON.stringify({origin,endpoint,background:{entry,anchor:host,profile:dir}}))
  writeFileSync(entry,`
    export function background(){
      console.log('provider output is not a Chrome frame')
      let n=0
      return {handle:async(req,delta)=>{
        if(req.op==='text')return {ok:true,ticket:'private'}
        if(req.op==='open')return {ok:true,draft:true}
        if(req.op==='submit'){delta({delta:'字'});return {ok:true,turn:++n,ticket:req.ticket}}
        return {ok:true,models:[]}
      },dispose(){}}
    }
  `)
  const start=()=>{
    const p=spawn(process.execPath,[host,origin],{windowsHide:true,timeout:12000})
    const done=once(p,'close')
    t.after(()=>{if(p.exitCode===null)p.kill()})
    let receive,buffer=Buffer.alloc(0),deltas=''
    p.stdout.on('data',part=>{
      buffer=Buffer.concat([buffer,part])
      while(buffer.length>=4 && buffer.length>=4+buffer.readUInt32LE()){
        const end=4+buffer.readUInt32LE()
        const frame=JSON.parse(buffer.subarray(4,end))
        buffer=buffer.subarray(end)
        if(frame.delta)deltas+=frame.delta
        else {receive?.({...frame,deltas});receive=null;deltas=''}
      }
    })
    p.on('exit',()=>receive?.({error:'early exit'}))
    return {async close(){p.stdin.end();assert.equal((await done)[0],0)},ask(op,data={}){
      const bytes=Buffer.from(JSON.stringify({id:randomUUID(),secret,op,...data}))
      const len=Buffer.alloc(4)
      len.writeUInt32LE(bytes.length)
      return new Promise(r=>{receive=r;p.stdin.write(len);p.stdin.write(bytes)})
    }}
  }
  return {start,endpoint,dir,secret,configure}
}
test('cold starts reuse authorization, isolate windows, support streaming and honor revocation',async t=>{
  const {start,secret,dir,configure}=fixture(t)
  assert.equal((await start().ask('models')).unpaired,true)
  assert.equal((await start().ask('authorize')).ok,true)
  assert(!readFileSync(join(dir,'profiles.json'),'utf8').includes(secret))
  assert.equal((await start().ask('discover')).authorized,true)
  assert.equal((await start().ask('status')).background,true)
  assert.equal((await start().ask('picture')).background,true)
  const a=start(),b=start()
  for(const port of [a,b]){
    assert.equal((await port.ask('local-open',{text:'demo'})).draft,true)
    const frame=await port.ask('submit',{ticket:'untrusted'})
    assert.equal(frame.deltas,'字')
    assert.equal(frame.ticket,'private')
    assert.equal(frame.turn,1)
  }
  assert.equal((await a.ask('submit')).turn,2)
  await a.close()
  assert.equal((await start().ask('forget')).ok,true)
  assert.equal((await b.ask('submit')).unpaired,true)
  assert.equal((await start().ask('models')).unpaired,true)
  configure([])
  assert.equal((await start().ask('authorize')).ok,false)
})
test('Desktop disconnect after accepting a request never triggers a second dispatch',async t=>{
  const {start,dir,endpoint}=fixture(t)
  const server=createServer(c=>c.once('data',()=>c.destroy()))
  if(process.platform!=='win32') (await import('node:fs')).mkdirSync(join(dir,'ask-dsh'))
  server.listen(endpoint)
  await once(server,'listening')
  t.after(()=>server.close())
  await start().ask('authorize')
  assert.equal((await start().ask('models')).ok,false)
})
