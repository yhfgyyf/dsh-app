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
import {popupQuestions} from '../src/questions.js'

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
  const popup=popupQuestions({
    get:()=>null,
    attachments:{saveImage:async({data})=>{seen.push(data.toString('base64'));return {id:'shot'}}},
    llm:{listProviders:()=>[{id:'a'}],listModels:()=>[{id:'vision',inputModalities:['image']}],
      async *stream(){
        yield {type:'text-delta',text:'图片\n'}
        yield {type:'text-delta',text:'内容'}
        yield {type:'finish',reason:{kind:'stop'}}
      }}
  })
  const handle=bridge({authorize:key=>key===secret,popup,question:q=>{seen.push(q.text);return {ok:true}}})
  const server=createServer(client=>{
    let input=''
    client.setEncoding('utf8')
    client.on('data',async chunk=>{
      input+=chunk
      if(input.endsWith('\n'))client.end(JSON.stringify(await handle(JSON.parse(input),v=>client.write(JSON.stringify(v)+'\n'))))
    })
  })
  server.listen(endpoint)
  await once(server,'listening')
  try{
    const ask=async item=>{
      const payload=Buffer.from(JSON.stringify({id:crypto.randomUUID(),secret,...item}))
      const len=Buffer.alloc(4)
      len.writeUInt32LE(payload.length)
      const child=spawn(process.execPath,[host,origin],{timeout:5000,windowsHide:true})
      const chunks=[]
      child.stdout.on('data',c=>chunks.push(c))
      child.stdin.end(Buffer.concat([len,payload]))
      assert.equal((await once(child,'close'))[0],0)
      const reply=Buffer.concat(chunks),frames=[]
      for(let i=0;i<reply.length;){
        const n=reply.readUInt32LE(i)
        frames.push(JSON.parse(reply.subarray(i+4,i+4+n)))
        i+=4+n
      }
      return frames
    }
    assert.equal((await ask({op:'text',text:'示例 · 0.052 ms'}))[0].ok,true)
    const [{ticket}]=await ask({op:'picture',site:'test.example'})
    assert.ok(ticket)
    assert.equal((await ask({op:'open',ticket}))[0].site,'test.example')
    assert.deepEqual(seen,['示例 · 0.052 ms'])
    const image={mime:'image/png',data:'iVBORw0KGgo='}
    const frames=await ask({op:'submit',ticket,index:0,quote:true,prompt:'描述',image})
    assert.deepEqual(frames,[{delta:'图片\n'},{delta:'内容'},{ok:true,done:true,text:'图片\n内容'}])
    assert.deepEqual(seen,['示例 · 0.052 ms',image.data])
    assert.equal((await ask({op:'close',ticket}))[0].ok,true)
  }finally{
    popup.dispose()
    server.close()
    await once(server,'close')
  }
})
