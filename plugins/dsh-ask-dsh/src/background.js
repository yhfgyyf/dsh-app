// A Chrome native port owns this model context. Never boot a workspace, HTTP
// server, agent, third-party profile plugin or tool in the background process.
import {createRequire} from 'node:module'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {bridge} from './bridge.js'
import {popupQuestions} from './questions.js'
import {catalog,readImage} from './vision.js'
import {translateText} from './translate.js'

export async function background({anchor,profile,home},authorize){
  process.env.DSH_HOME=home
  const require=createRequire(anchor)
  const resolve=id=>require.resolve('@deepseek-ai/'+id)
  const load=id=>import(pathToFileURL(resolve(id)).href)
  const {Context}=await load('cordis')
  const {loadLayeredEnv}=await load('dsh-app-boot')
  const ctx=new Context()
  if(loadLayeredEnv)ctx.provide('launchEnvironment',loadLayeredEnv('ask-dsh'))
  const yaml=require('yaml')
  const settings=new Map()
  const base=resolve('dsh-base/cordis.patch.yml')
  for(const path of [base,join(home,'cordis.patch.yml'),join(profile,'cordis.patch.yml')]){
    if(!existsSync(path))continue
    const doc=yaml.parseDocument(readFileSync(path,'utf8'))
    if(doc.errors.length)throw Error('Invalid DSH model configuration')
    const rows=doc.toJS()
    if(!Array.isArray(rows))continue
    for(const row of rows.flatMap(r=>Array.isArray(r?.insert)?r.insert:r)){
      if(path===base && row?.id!=='agent-default-model')continue
      if(row?.id)settings.set(row.id,{...settings.get(row.id),...row})
    }
  }
  if(settings.get('ask-dsh')?.disabled===true)throw Error('Ask DSH disabled')
  let account='deepseek-account'
  try{resolve('dsh-deepseek-account-platform');account='deepseek-account-platform'}catch{}
  for(const name of ['llm','credentials-local','authorization','attachment-local','deepseek-llm-api-extensions',
    'deepseek-auth',account,'llm-deepseek-api-key','llm-deepseek-account',
    'llm-pi-ai','agent-default-model']){
    const id=name==='llm-deepseek-api-key'?'llm-deepseek':name==='deepseek-account-platform'?'deepseek-account':name
    const row=settings.get(id)
    if(row?.disabled===true || row?.enabled===false)continue
    const pkg='dsh-'+name
    try{resolve(pkg)}catch(e){if(e.code==='MODULE_NOT_FOUND')continue;throw e}
    const plugin=await load(pkg)
    await ctx.plugin(plugin.default??plugin,row?.config??{})
  }
  const shutdown=new AbortController()
  const popup=popupQuestions(ctx)
  const handle=bridge({
    authorize,popup,
    models:()=>catalog(ctx),
    vision:req=>readImage(ctx,req,shutdown.signal),
    translateText:req=>translateText(ctx,req,shutdown.signal),
  })
  return {handle,dispose(){shutdown.abort();popup.dispose();ctx.fiber.dispose()}}
}
