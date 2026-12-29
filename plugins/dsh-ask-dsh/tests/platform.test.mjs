import test from 'node:test'
import assert from 'node:assert/strict'
import {platform} from '../src/install.js'
test('Windows user registry and private pipe, not PowerShell',()=>{
 const env={APPDATA:'C:\\Users\\Tester\\AppData\\Roaming'}
 const config=platform('win32',env,'C:\\Users\\Tester','C:\\Users\\Tester\\AppData\\Roaming\\DSH Desktop\\core','D:\\Programs\\DSH Desktop\\resources\\runtime')
 assert.equal(config.path,config.dir+'\\ask-dsh-0.6.exe')
 assert(config.endpoint.startsWith('\\\\.\\pipe\\ask-dsh-'))
 assert(config.registry.startsWith('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\'))
 assert.notEqual(config.endpoint,platform('win32',env,'C:\\Users\\Tester','D:\\test','D:\\runtime').endpoint)
})
test('麒麟本机助手走龙芯浏览器的用户配置目录，摘录不启动调试端口',()=>{
 const cfg=platform('linux',{XDG_CONFIG_HOME:'/tmp/xdg'},'/home/user','/home/user/.config/DSH Desktop/core','/opt/dsh-desktop/resources/runtime')
 assert.equal(cfg.folder,'/tmp/xdg/lbrowser/NativeMessagingHosts')
 assert(!JSON.stringify(cfg).includes('9222'))
 assert(cfg.endpoint.endsWith('/ask-dsh/bridge.sock'))
})
test('Mac 与测试资料的本机助手注册分开',()=>{
 const args=['/Users/test','/Users/test/Library/Application Support/DSH Desktop/core','/Applications/DSH Desktop.app/Contents/Resources/runtime']
 assert.equal(platform('darwin',{},...args).folder,'/Users/test/Library/Application Support/Google/Chrome/NativeMessagingHosts')
 assert.equal(platform('darwin',{DSH_DESKTOP_DATA_DIR:'/tmp/test'},...args).folder,'/tmp/test/chrome/NativeMessagingHosts')
})
test('Windows 重复注册使用 Unicode 默认值，拒绝冲突路径、相似前缀或子项',async()=>{
  const {matchesRegistration}=await import('../src/install.js')
  const manifest='C:\\Users\\测试 人员\\AppData\\Roaming\\DSH Desktop\\core\\ask-dsh\\io.dsh.ask.json'
  const reg=value=>Buffer.from('\ufeffWindows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Host]\r\n'+value+'\r\n','utf16le')
  assert(matchesRegistration(reg('@='+JSON.stringify(manifest)),manifest))
  assert(matchesRegistration(reg('@='+JSON.stringify(manifest.toLowerCase())),manifest))
  assert(!matchesRegistration(reg('@='+JSON.stringify(manifest+'.previous')),manifest))
  assert(!matchesRegistration(reg('"other"='+JSON.stringify(manifest)),manifest))
  assert(!matchesRegistration(reg('[HKEY_CURRENT_USER\\Software\\Host\\Other]\r\n@='+JSON.stringify(manifest)),manifest))
})

test('standalone harness has its own Windows registration and no Desktop path dependency',()=>{
 const c=platform('win32',{},'C:\\User','C:\\User\\.dsh',undefined,true)
 assert(c.registry.endsWith('\\io.dsh.ask.harness'))
 assert(!c.path.includes('Desktop'))
 assert.equal(c.name,'io.dsh.ask.harness')
})
test('LoongArch uses the packaged Node wrapper on desktop and the CLI runtime independently',()=>{
 const c=platform('linux',{},'/home/u','/home/u/core','/opt/dsh/resources/runtime')
 assert.equal(c.node,'/opt/dsh/resources/runtime/bin/node')
 const cli=platform('linux',{},'/home/u','/home/u/.dsh',undefined,true)
 assert.equal(cli.node,process.execPath)
 assert.equal(cli.folder,'/home/u/.config/lbrowser/NativeMessagingHosts')
})
