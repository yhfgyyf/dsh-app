import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

const desktopHost='io.dsh.ask'
const origin='chrome-extension://aaolngmaabbdffggmiihabclplofakim/'
export function platform(os,env,user,home,root,harness=false) {
  const paths=os==='win32'?win32:posix
  const dir=paths.join(home,'ask-dsh')
  const name=harness?desktopHost+'.harness':desktopHost
  const test=env.DSH_DESKTOP_DATA_DIR
  const folder=test ? paths.join(test,'chrome','NativeMessagingHosts') :
    os==='darwin' ? posix.join(user,'Library/Application Support/Google/Chrome/NativeMessagingHosts') :
    os==='win32' ? dir : posix.join(env.XDG_CONFIG_HOME||posix.join(user,'.config'),'lbrowser/NativeMessagingHosts')
  if(os==='win32')return {
    dir,folder,name,endpoint:'\\\\.\\pipe\\ask-dsh-'+createHash('sha256').update(home.toLowerCase()).digest('hex').slice(0,26),
    registry:test?undefined:'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\'+name,
    path:win32.join(dir,'ask-dsh-0.6.exe'),
  }
  const socket=posix.join(dir,'bridge.sock')
  if(!harness && Buffer.byteLength(socket)>103)throw Error('本机助手数据目录过长。')
  return {dir,folder,name,endpoint:socket,path:posix.join(dir,'ask-dsh'),
    node:!harness && os==='linux' && root ? posix.join(root,'bin/node') : process.execPath}
}
export function location(home,harness=false) {
  const config=platform(process.platform,process.env,homedir(),home,process.env.DSH_DESKTOP_RUNTIME_ROOT,harness)
  mkdirSync(config.dir,{recursive:true,mode:0o700})
  return config
}
export function save(path,value,mode=0o600) {
  const part=path+'.'+crypto.randomUUID()+'.tmp'
  writeFileSync(part,value,{mode,flag:'wx'})
  renameSync(part,path)
}
// reg query uses the console code page. A .reg export preserves Unicode paths.
export function matchesRegistration(bytes,manifest) {
  const section=bytes.toString('utf16le').split(/^\[/m,2)[1]
  const value=section?.match(/^@=(.*)$/m)?.[1]
  return value?.toLowerCase()===JSON.stringify(manifest).toLowerCase()
}
export function service(profile,home) {
  if(!profile?.installAnchor || !profile.dir || !home)throw Error('Missing DSH profile')
  return {anchor:profile.installAnchor,profile:profile.dir,home,entry:join(import.meta.dirname,'background.js')}
}

// Keep local harness and Desktop registrations independent so updating either
// installation cannot redirect an existing authorization to the other.
export function installHarness(profile) {
  const {home}=profile
  const config=location(home,true)
  install({...config,endpoint:undefined,background:service(profile,home)})
}
export function install({dir,endpoint,folder,path,registry,background,name=desktopHost,node=process.execPath}) {
  const target=join(dir,'extension')
  const extDir=join(import.meta.dirname,'../extension')
  const key=JSON.parse(readFileSync(join(extDir,'manifest.json'))).key
  const id=createHash('sha256').update(Buffer.from(key,'base64')).digest('hex').slice(0,32)
    .replace(/./g,c=>'abcdefghijklmnop'[parseInt(c,16)])
  if(origin!=='chrome-extension://'+id+'/')throw Error('Extension identity mismatch')
  const manifest=join(folder,name+'.json')
  if(existsSync(manifest)){
    const existing=JSON.parse(readFileSync(manifest))
    if(existing.name!==name || existing.allowed_origins?.join()!==origin)throw Error('Native host conflict')
  }
  cpSync(extDir,target,{recursive:true})
  cpSync(join(import.meta.dirname,'native.cjs'),join(dir,'native.cjs'))
  if(process.platform==='win32') {
    const launcher=readFileSync(join(import.meta.dirname,'ask-dsh.exe'))
    if(!existsSync(path) || !readFileSync(path).equals(launcher))save(path,launcher,0o700)
    save(join(dir,'node.path'),Buffer.from(node,'utf16le'))
  } else {
    const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
    save(path,'#!/bin/sh\nexec '+quote(node)+' '+quote(join(dir,'native.cjs'))+' "$@"\n',0o700)
  }
  save(join(dir,'native.json'),JSON.stringify({origin,endpoint,background}))
  mkdirSync(folder,{recursive:true,mode:0o700})
  save(manifest,JSON.stringify({name,description:'Ask DSH',path,type:'stdio',allowed_origins:[origin]},null,2))
  if(registry){
    const reg=join(process.env.SystemRoot,'System32','reg.exe')
    const options={windowsHide:true,timeout:5000,stdio:'ignore'}
    const query=spawnSync(reg,['query',registry,'/ve'],options)
    if(query.status===1) {
      execFileSync(reg,['add',registry,'/ve','/t','REG_SZ','/d',manifest],options)
    } else {
      if(query.status!==0)throw Error('Cannot check native host')
      const tmp=join(dir,crypto.randomUUID()+'.reg')
      try {
        execFileSync(reg,['export',registry,tmp],options)
        if(!matchesRegistration(readFileSync(tmp),manifest))throw Error('Native host conflict')
      } finally { if(existsSync(tmp))unlinkSync(tmp) }
    }
  }
}
