import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {mkdirSync,mkdtempSync,copyFileSync,writeFileSync,rmSync} from 'node:fs'
import {once} from 'node:events'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {platform} from '../src/install.js'
import {bridge} from '../src/bridge.js'

test('Desktop native messaging transports UTF-8 quotes and cropped images over the platform socket',{timeout:15000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ask-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const {endpoint}=platform(process.platform,{DSH_DESKTOP_DATA_DIR:dir},dir,dir,dir)
  mkdirSync(join(dir,'ask-dsh'))
  const origin='chrome-extension://test/',secret='b'.repeat(64)
  const host=join(dir,'native.cjs')
  copyFileSync(new URL('../src/native.cjs',import.meta.url),host)
  writeFileSync(join(dir,'native.json'),JSON.stringify({origin,endpoint}))
  const seen=[]
  const handle=bridge({authorize:key=>key===secret,question:q=>{seen.push(q.text);return {ok:true}},
    forward:item=>{seen.push(item.op);return {ok:true}}})
  const server=createServer(client=>{
    let input=''
    client.setEncoding('utf8')
    client.on('data',async chunk=>{
      input+=chunk
      if(input.endsWith('\n'))client.end(JSON.stringify(await handle(JSON.parse(input))))
    })
  })
  server.listen(endpoint)
  await once(server,'listening')
  try{
    const id=crypto.randomUUID()
    for(const item of [{op:'text',text:'示例 · 0.052 ms'},{op:'reserve'},{op:'image',mime:'image/png',data:'iVBORw0KGgo='}]){
      const payload=Buffer.from(JSON.stringify({id,secret,...item}))
      const len=Buffer.alloc(4)
      len.writeUInt32LE(payload.length)
      const child=spawn(process.execPath,[host,origin],{timeout:5000,windowsHide:true})
      const chunks=[]
      child.stdout.on('data',c=>chunks.push(c))
      child.stdin.end(Buffer.concat([len,payload]))
      assert.equal((await once(child,'close'))[0],0)
      const reply=Buffer.concat(chunks)
      assert.equal(reply.readUInt32LE(0),reply.length-4)
      assert.equal(JSON.parse(reply.subarray(4)).ok,true)
    }
    assert.deepEqual(seen,['示例 · 0.052 ms','reserve','image'])
  }finally{
    server.close()
    await once(server,'close')
  }
})
