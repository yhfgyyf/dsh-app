window.__ModuleLoader__.load({id:'dsh-ask-dsh',factory(){
  function apply(ctx){
    if(window.top!==window)return
    if(window.dshDesktop){
      // Desktop 0.1.70 embeds the old pairing instructions in its renderer.
      const style=document.createElement('style')
      style.textContent='[data-ask-dsh]>p:not([role]),[data-ask-dsh] .desktop-browser-use-settings p:not([role]){display:none}'
      document.head.append(style)
      ctx.effect(()=>()=>style.remove())
      return
    }
    const marker=document.createElement('meta')
    marker.name='ask-dsh-web'
    marker.content='1'
    document.head.append(marker)
    ctx.effect(()=>()=>marker.remove())
  }
  return {apply}
}})
