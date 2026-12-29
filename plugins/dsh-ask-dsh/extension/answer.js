import {parseMarkdown} from './markdown.js'

const element=tag=>document.createElement(tag)
const tags={
  paragraph:'p',strong:'strong',emphasis:'em',delete:'del',blockquote:'blockquote',
  listItem:'li',inlineCode:'code',break:'br',thematicBreak:'hr'
}

// Model output is untrusted. Only construct known elements, never parse its HTML
// or load remote media. The native Desktop window also disallows navigation.
function render(node){
  if(node.type==='definition')return document.createDocumentFragment()
  if(node.type==='image' || node.type==='imageReference')return document.createTextNode(node.alt || '')
  if(node.type==='table'){
    const wrap=element('div'),table=element('table')
    wrap.className='table'
    wrap.append(table)
    const head=table.createTHead(),body=table.createTBody()
    node.children.forEach((row,i)=>{
      const tr=(i?body:head).insertRow()
      row.children.forEach((cell,j)=>{
        const td=element(i?'td':'th')
        if(node.align[j])td.dataset.align=node.align[j]
        for(const part of cell.children)td.append(render(part))
        tr.append(td)
      })
    })
    return wrap
  }
  if(node.type==='code'){
    const pre=element('pre'),code=element('code')
    code.textContent=node.value
    pre.append(code)
    return pre
  }
  let tag=tags[node.type]
  if(node.type==='heading')tag='h'+Math.min(6,node.depth+1)
  if(node.type==='list')tag=node.ordered?'ol':'ul'
  if(node.type==='link' && !window.askDsh && /^https?:\/\//i.test(node.url))tag='a'
  if(!tag && !node.children)return document.createTextNode(node.value || '')
  const el=tag?element(tag):document.createDocumentFragment()
  if(tag==='ol' && node.start!==1)el.start=node.start
  if(tag==='a'){
    el.href=node.url
    el.target='_blank'
    el.rel='noopener noreferrer'
  }
  if(node.value)el.textContent=node.value
  if(node.type==='listItem' && typeof node.checked==='boolean')el.dataset.checked=node.checked
  for(const child of node.children || [])el.append(render(child))
  return el
}

export function renderAnswer(container,text){
  try{
    const blocks=parseMarkdown(text).children.filter(node=>node.type!=='definition')
    // Keep finished blocks intact while later tokens arrive, including selection.
    for(const [i,block] of blocks.entries()){
      const prev=container.childNodes[i],next=render(block)
      if(!prev)container.append(next)
      else if(!prev.isEqualNode(next))prev.replaceWith(next)
    }
    while(container.childNodes.length>blocks.length)container.lastChild.remove()
  }catch{
    container.textContent=text
  }
}
