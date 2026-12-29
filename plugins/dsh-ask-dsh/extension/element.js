// Executed once in the frame granted by activeTab. No page listeners, network or raw HTML.
export function elementQuote(linkUrl,shortcut=false,selected='') {
  const blocked='input,textarea,select,option,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],[role=combobox],[hidden],[inert],[aria-hidden=true],[data-ask-dsh],script,style,template,noscript'
  const visible=el=>el && !el.closest(blocked) && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
  const compact=s=>(s||'').replace(/\s+/g,' ').trim()
  const selection=getSelection()
  const current=selection?.toString()||''
  const element=n=>n?.nodeType===1?n:n?.parentElement
  const cellSelector='td,th,[role=cell],[role=gridcell],[role=rowheader],[role=columnheader]'
  let root=document,hit
  if(selected || shortcut && current.trim()){
    if([selection?.anchorNode,selection?.focusNode,document.activeElement].some(n=>element(n)?.closest(blocked)))return false
    if(shortcut)return current.slice(0,100000)
    if(compact(selected)===compact(current)){
      selected=current
      const origin=element(selection.anchorNode)?.closest('a[href],'+cellSelector)
      if(origin?.contains(selection.focusNode))hit=origin
    }
  }
  while(!hit && root){
    // A bare :hover only matches links in quirks-mode documents.
    const hovered=[...root.querySelectorAll(':not(:root):hover')].at(-1)
    if(!hovered)break
    root=hovered.shadowRoot
    if(!root)hit=hovered
  }
  const onScreen=el=>{
    const r=el.getBoundingClientRect()
    return r.width>0 && r.height>0 && r.left<innerWidth && r.top<innerHeight && r.bottom>0 && r.right>0 && visible(el)
  }
  // Chrome supplies the destination of a clicked link even when the native menu
  // has moved the pointer. Never resolve a repeated destination to an arbitrary row.
  if(linkUrl){
    const link=hit?.closest('a[href]')
    if(link?.href===linkUrl)hit=link
    else{
      const matches=[...document.links].filter(a=>a.href===linkUrl && onScreen(a))
      if(matches.length!==1)return
      hit=matches[0]
    }
  }
  if(!hit || hit.closest(blocked) || !onScreen(hit) || hit.matches('html,body,main,nav,section,form,[role=main]'))return
  const link=hit.closest('a[href]')
  const cell=hit.closest(cellSelector)
  // macOS may select a number on secondary click. Only enrich a complete label.
  if(selected){
    const whole=compact((link||cell)?.innerText)
    if(!whole || (compact(selected)!==whole && compact(selected)!==whole.replace(/\s*[★☆]$/u,'')))return selected
  }
  const label=el=>compact(el?.getAttribute('aria-label') || el?.getAttribute('title') || el?.getAttribute('alt')).slice(0,320)
  function text(el,limit=500){
    if(!el)return ''
    let value='',count=0
    function visit(n){
      if(++count>600 || value.length>=limit)return
      if(n.nodeType===3){value+=n.data.slice(0,limit)+' ';return}
      if(n.nodeType!==1 || n.matches(blocked) || n!==el && !n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && getComputedStyle(n).display!=='contents')return
      for(const c of n.childNodes){visit(c);if(value.length>=limit || count>600)break}
    }
    visit(el)
    return compact(value).slice(0,limit)
  }
  const lines=[]
  function add(s){if(s && !lines.includes(s))lines.push(s)}
  const heading='h1,h2,h3,h4,h5,h6,[role=heading],caption,figcaption'
  const section=hit.closest('section,article,figure,[role=region]')
  const title=section?.querySelector(heading)
  if(visible(title))add(text(title,140))
  const row=cell?.closest('tr,[role=row]')
  const table=row?.closest('table,[role=table],[role=grid],[role=treegrid]')
  if(table){
    const cells=r=>[...r.querySelectorAll('td,th,[role=cell],[role=gridcell],[role=rowheader],[role=columnheader]')].filter(c=>c.closest('tr,[role=row]')===r)
    const head=table.querySelector('thead tr:last-child') || table.querySelector('tr,[role=row]')
    const columns=head && head!==row?cells(head).filter(c=>c.matches('th,[role=columnheader]')):[]
    const index=c=>c.hasAttribute('aria-colindex')?Number(c.getAttribute('aria-colindex'))-1:cells(c.closest('tr,[role=row]')).indexOf(c)
    const col=columns.find(c=>index(c)===index(cell))
    const rowHead=row.querySelector('th[scope=row],[role=rowheader]')||cells(row)[0]
    const caption=table.querySelector('caption')
    add(visible(caption)?text(caption,140):label(table))
    const value=link && cell.querySelectorAll('a[href]').length>1?link:cell
    add([rowHead!==cell && visible(rowHead) && (text(rowHead,160)||label(rowHead)),visible(col) && text(col,160),text(value,1000)||label(value)].filter(Boolean).join(' · '))
    if(link)add(label(link))
  }else{
    const primary=link || hit.closest('button,[role=button],pre,code,svg,li,dt,dd,blockquote,p,'+heading) || hit
    let group
    // A repeated grid of cards/rows often uses only divs and spans. Bind labels
    // to values by aligned column centres rather than by site-specific selectors.
    for(let node=hit,depth=0;node && depth<7 && !node.matches('main,body,section,article,nav');node=node.parentElement,depth++){
      const parent=node.parentElement
      if(!parent || parent.matches('body,main') || parent.children.length<2 || node.getBoundingClientRect().height>360)continue
      const top=parent.firstElementChild
      if(top===node || !top.matches('[role=row],header,[class*="head" i],[class*="label" i]'))continue
      const labels=[...top.querySelectorAll('*')].filter(n=>!n.childElementCount && visible(n) && text(n)).slice(0,16)
      if(!labels.length)continue
      let parts=[...node.querySelectorAll('a[href],button,[role=cell],[role=gridcell]')].filter(visible)
      if(!parts.length && node.childElementCount===labels.length)parts=[...node.children].filter(visible)
      if(!parts.length || parts.length>18)continue
      const pairs=parts.map(el=>{
        const r=el.getBoundingClientRect(),cx=(r.left+r.right)/2
        const header=labels.find(l=>{const b=l.getBoundingClientRect();return cx>=b.left-4 && cx<=b.right+4})
        return {el,key:text(header,100),value:text(el,140)||label(el)}
      })
      const active=pairs.find(p=>p.el.contains(hit) || hit.contains(p.el))
      if(!active || !pairs.some(p=>p.key))continue
      add(pairs.filter(p=>!p.key).map(p=>p.value).join(' · '))
      for(const {el,key,value} of pairs){
        if(key && (!active.key || active.el===el || el===parts[0]))add(key+' · '+value)
      }
      add(label(active.el))
      group=node
      break
    }
    if(!group){
      const block=hit.closest('pre,li,blockquote,p,figcaption,dt,dd')
      const card=hit.closest('article,figure,[role=listitem],[class~="card"]')
      const focus=block||primary
      if(focus.matches('canvas,video,iframe') && !label(focus))return
      if(!block && !link && primary===hit && (hit.childElementCount>10 || hit.querySelectorAll('a,button').length>3))return
      if(card && card!==section && visible(card.querySelector(heading)))add(text(card.querySelector(heading),140))
      if(focus.matches('pre') && !focus.querySelector(blocked))add(focus.innerText.trim().slice(0,8000))
      else add(text(focus,1500)||label(focus))
      if(primary!==focus)add(text(primary,220))
      add(label(primary))
      if(!block && card && card.getBoundingClientRect().height<500 && card.querySelectorAll('a[href]').length<=2){
        const description=card.querySelector('p')
        if(visible(description))add(text(description,450))
      }
    }
  }
  if(link){
    const url=new URL(link.href,location.href)
    if(!/^https?:$/.test(url.protocol))return
    add(url.origin+url.pathname)
  }
  if(!link && !text(hit,1) && !label(hit) && !label(hit.closest('button,svg')))return
  return lines.join('\n').slice(0,10000) || null
}
