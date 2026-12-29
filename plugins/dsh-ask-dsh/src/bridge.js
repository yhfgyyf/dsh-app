import { createHash } from 'node:crypto'

export const fingerprint = secret => createHash('sha256').update(secret).digest('hex')
export function validImage({data,mime}={}) {
  return typeof data === 'string' && data.length <= 8*1024*1024 &&
    /^[a-zA-Z0-9+/]+={0,2}$/.test(data) &&
    ((mime === 'image/png' && data.startsWith('iVBORw0KGgo')) || (mime === 'image/jpeg' && data.startsWith('/9j/')))
}
const languages=['简体中文','繁體中文','English','日本語','한국어','Français','Deutsch']
export function materials({question, vision, models, translateText}) {
  return async function accept({op, id, site, text, segments, mime, data, provider, model, language, labelCount},openQuestion=question) {
    site = typeof site === 'string' && /^[a-z0-9.-]{1,253}$/i.test(site) ? site : ''
    if (op === 'status') return {ok:true}
    if (op === 'models') return {ok:true, models:await models()}
    if (op === 'reserve' || op === 'image') return {ok:false,error:'请更新并重新加载 Ask DSH 扩展，在独立窗口提问。'}
    if (op === 'text' && typeof text === 'string' && text.trim() && text.length <= 100000) {
      return openQuestion({id,site,text})
    }
    if (op==='translate-text') {
      if (!languages.includes(language) || !Array.isArray(segments) || !segments.length || segments.length>200 ||
          !segments.every(s=>typeof s==='string' && s.trim()) || segments.join('').length>12000)
        return {ok:false,error:'请缩小选区并检查翻译语言。'}
      return translateText({segments,language})
    }
    if (['ocr','translate'].includes(op) && validImage({data,mime})) {
      if (typeof model === 'string' && typeof provider === 'string' &&
          (labelCount===undefined || op==='translate' && Number.isInteger(labelCount) && labelCount>=1 && labelCount<=96) &&
          (op === 'ocr' || languages.includes(language)))
        return vision({op,provider,model,mime,data,language,labelCount})
    }
    return {ok:false,error:'材料为空、超过限制（10 万字或 6 MB）或请求无效。'}
  }
}
export function bridge({authorize, pair, popup, ...services}) {
  const seen = new Map()
  let pairing = false
  const accept=materials(services)
  return async (request,delta) => {
    const {op, id, secret} = request || {}
    const denied = {ok:false,error:'请点击 Chrome 工具栏的 Ask DSH，连接本机 DSH。',unpaired:true}
    if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9]{64}$/.test(secret)) return denied
    if (!authorize(secret)) {
      if (op !== 'pair' || pairing) return denied
      pairing = true
      try { return await pair(secret) ? {ok:true} : denied } finally { pairing = false }
    }
    if (op === 'pair') return {ok:true}
    const owner = fingerprint(secret)
    const key = owner + ':' + op + ':' + id
    for (const [k,entry] of seen) if (entry.until < Date.now()) seen.delete(k)
    if (!seen.has(key)) {
      if (seen.size >= 512) return {ok:false,error:'请求过多，请稍后重试。'}
      // Old extensions still expect Desktop to create the window itself.
      const open = op==='text' && request.popup===true && popup ? data=>popup.open(data,owner) : undefined
      const result = (popup && ['picture','open','submit','stop','close'].includes(op)
        ? popup.request(request,delta,owner) : accept(request,open))
        .catch(()=>({ok:false,error:'未能处理，请检查 DSH 的连接与模型设置。'}))
      seen.set(key, {result,until:Date.now()+120000})
    }
    return seen.get(key).result
  }
}
