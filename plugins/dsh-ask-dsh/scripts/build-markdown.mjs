// The unpacked extension runs offline. Bundle the same parser as Desktop,
// including notices, without a web request or a runtime npm install.
import {build} from 'vite'
import {fileURLToPath} from 'node:url'

await build({
  configFile:false,root:fileURLToPath(new URL('..',import.meta.url)),publicDir:false,
  build:{
    target:'chrome126',outDir:'extension',emptyOutDir:false,license:{fileName:'markdown-NOTICES.txt'},
    lib:{entry:'scripts/markdown.mjs',formats:['es'],fileName:()=> 'markdown.js'},
    rolldownOptions:{output:{minify:true}}
  }
})
