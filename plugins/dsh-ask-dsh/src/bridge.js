import { createHash } from 'node:crypto'

export const fingerprint = secret => createHash('sha256').update(secret).digest('hex')
export function bridge({authorize, pair, forward, question, vision, models}) {
  const seen = new Map()
  let pairing = false
  async function accept({op, id, site, text, choice, mime, data, provider, model, language, consent}) {
    site = typeof site === 'string' && /^[a-z0-9.-]{1,253}$/i.test(site) ? site : ''
    if (op === 'status') return {ok:true}
    if (op === 'models') return {ok:true, models:await models()}
    if (op === 'reserve') return forward({op,id})
    if (op === 'text' && typeof text === 'string' && text.trim() && text.length <= 100000) {
      const pick = choice && [choice.provider,choice.model].every(v=>typeof v==='string' && v.length>0 && v.length<=512)
        ? {provider:choice.provider,model:choice.model} : undefined
      return question({id,site,text,choice:pick})
    }
    if (['image','ocr','translate'].includes(op) && typeof data === 'string' && data.length <= 8*1024*1024 &&
        /^[a-zA-Z0-9+/]+={0,2}$/.test(data) &&
        ((mime === 'image/png' && data.startsWith('iVBORw0KGgo')) || (mime === 'image/jpeg' && data.startsWith('/9j/')))) {
      if (op === 'image') return forward({op,id,data,mime})
      if (consent === true && typeof model === 'string' && typeof provider === 'string' &&
          (op === 'ocr' || ['简体中文','繁體中文','English','日本語','한국어','Français','Deutsch'].includes(language)))
        return vision({op,provider,model,mime,data,language})
    }
    return {ok:false,error:'材料为空、超过限制（10 万字或 6 MB）或请求无效。'}
  }
  return async request => {
    const {op, id, secret} = request || {}
    const denied = {ok:false,error:'请点击 Chrome 工具栏的 Ask DSH，连接本机 DSH。',unpaired:true}
    if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9]{64}$/.test(secret)) return denied
    if (!authorize(secret)) {
      if (op !== 'pair' || pairing) return denied
      pairing = true
      try { return await pair(secret) ? {ok:true} : denied } finally { pairing = false }
    }
    if (op === 'pair') return {ok:true}
    const key = fingerprint(secret) + ':' + op + ':' + id
    for (const [k,entry] of seen) if (entry.until < Date.now()) seen.delete(k)
    if (!seen.has(key)) {
      if (seen.size >= 512) return {ok:false,error:'请求过多，请稍后重试。'}
      const result = accept(request).catch(()=>({ok:false,error:'未能处理，请检查 DSH 的连接与模型设置。'}))
      seen.set(key, {result,until:Date.now()+120000})
    }
    return seen.get(key).result
  }
}
