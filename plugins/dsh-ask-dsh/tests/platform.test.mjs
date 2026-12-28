import test from 'node:test'
import assert from 'node:assert/strict'
import {platform} from '../src/install.js'
test('Windows user registry and private pipe, not PowerShell',()=>{
 const env={APPDATA:'C:\\Users\\Tester\\AppData\\Roaming'}
 const config=platform('win32',env,'C:\\Users\\Tester','C:\\Users\\Tester\\AppData\\Roaming\\DSH Desktop\\core','D:\\Programs\\DSH Desktop\\resources\\runtime')
 assert.equal(config.path,'D:\\Programs\\DSH Desktop\\resources\\runtime\\bin\\ask-dsh.exe')
 assert.equal(config.command,'D:\\Programs\\DSH Desktop\\DSH Desktop.exe')
 assert(config.endpoint.startsWith('\\\\.\\pipe\\ask-dsh-'))
 assert(config.registry.startsWith('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\'))
 assert.notEqual(config.endpoint,platform('win32',env,'C:\\Users\\Tester','D:\\test','D:\\runtime').endpoint)
})
test('麒麟本机助手走龙芯浏览器的用户配置目录，摘录不启动调试端口',()=>{
 const cfg=platform('linux',{XDG_CONFIG_HOME:'/tmp/xdg'},'/home/user','/home/user/.config/DSH Desktop/core','/opt/dsh-desktop/resources/runtime')
 assert.equal(cfg.folder,'/tmp/xdg/lbrowser/NativeMessagingHosts')
 assert.equal(cfg.command,'/usr/bin/dsh-desktop')
 assert(!JSON.stringify(cfg).includes('9222'))
 assert(cfg.endpoint.endsWith('/ask-dsh/bridge.sock'))
})
test('Mac 与测试资料的本机助手注册分开',()=>{
 const args=['/Users/test','/Users/test/Library/Application Support/DSH Desktop/core','/Applications/DSH Desktop.app/Contents/Resources/runtime']
 assert.equal(platform('darwin',{},...args).folder,'/Users/test/Library/Application Support/Google/Chrome/NativeMessagingHosts')
 assert.equal(platform('darwin',{DSH_DESKTOP_DATA_DIR:'/tmp/test'},...args).folder,'/tmp/test/chrome/NativeMessagingHosts')
})
