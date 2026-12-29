// Injected only for the context-menu action. Keep text nodes in the isolated
// world and pass only the selected substrings to the extension worker.
export function textSelection(id,selected){
  globalThis.__askTarget?.close?.()
  const selection=getSelection()
  const compact=s=>s.replace(/\s+/g,'').toLowerCase()
  if(!selected || !selection?.rangeCount || selection.isCollapsed ||
      compact(selection.toString())!==compact(selected))return
  const range=selection.getRangeAt(0)
  const root=range.commonAncestorContainer
  const blocked='input,textarea,select,option,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],[role=combobox],[hidden],[inert],[aria-hidden=true],[data-ask-dsh],script,style,template,noscript'
  const parts=[],groups=[]
  const canGroup=!selected.includes('⟦')
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  walker.currentNode=range.startContainer
  let size=0
  for(let node=walker.currentNode;node;node=walker.nextNode()){
    if(node.nodeType!==Node.TEXT_NODE)continue
    if(range.comparePoint(node,0)>0)break
    if(!range.intersectsNode(node))continue
    const parent=node.parentElement
    const original=node.data
    const start=node===range.startContainer?range.startOffset:0
    const chunk=original.slice(start,node===range.endContainer?range.endOffset:undefined)
    const text=chunk.trim()
    if(!text || !parent || parent.closest(blocked) || !parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) ||
       getComputedStyle(parent).webkitTextSecurity!=='none')continue
    size+=text.length
    if(size>12000 || parts.length>=200)return {error:'选区过长，请分段翻译。'}
    let block=parent
    while(block && ['inline','contents'].includes(getComputedStyle(block).display))block=block.parentElement
    const part={node,parent,original,expected:original,start,end:start+chunk.length}
    if(!canGroup || !groups.length || groups.at(-1).block!==block)groups.push({block,items:[]})
    groups.at(-1).items.push(part)
    parts.push(part)
  }
  const slice=p=>p.original.slice(p.start,p.end)
  if(!parts.length || compact(parts.map(slice).join(''))!==compact(selected))return
  // Translate whole paragraphs. Numbered boundaries preserve inline styles
  // without disclosing markup or forcing the model to translate sentence fragments.
  const segments=groups.map(({items})=>{
    const first=items[0],last=items.at(-1)
    first.start+=slice(first).length-slice(first).trimStart().length
    last.end-=slice(last).length-slice(last).trimEnd().length
    return items.map((p,i)=>(i?'⟦'+i+'⟧':'')+slice(p)).join('')
  })
  function unpack(rows){
    if(!Array.isArray(rows) || rows.length!==groups.length)return
    const values=[]
    for(const [i,row] of rows.entries()){
      if(typeof row!=='string')return
      const pieces=canGroup?row.split(/⟦(\d+)⟧/):[row]
      if(pieces.length!==2*groups[i].items.length-1)return
      for(let j=0;j<pieces.length;j+=2){
        if(!pieces[j].trim() || j && pieces[j-1]!==String(j/2))return
        values.push(pieces[j])
      }
    }
    return values
  }
  const url=location.href
  const valid=()=>location.href===url && parts.every(p=>p.node.isConnected && p.node.parentElement===p.parent && p.node.data===p.expected)
  function restore(){
    for(const p of parts){
      if(p.expected!==p.original && p.node.data===p.expected)p.node.data=p.original
      p.expected=p.original
    }
  }
  function bounds(){
    if(!valid())return
    const first=parts[0],last=parts.at(-1),r=document.createRange()
    r.setStart(first.node,first.start)
    r.setEnd(last.node,last.end+last.expected.length-last.original.length)
    return r.getBoundingClientRect()
  }
  function replace(values){
    if(!valid() || values.length!==parts.length)return false
    for(const [i,p] of parts.entries()){
      p.expected=p.original.slice(0,p.start)+values[i]+p.original.slice(p.end)
      if(p.node.data!==p.expected)p.node.data=p.expected
    }
    return true
  }
  globalThis.__askTarget={id,bounds,unpack,replace,restore}
  selection.removeAllRanges()
  return {segments}
}
