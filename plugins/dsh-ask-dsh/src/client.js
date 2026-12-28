window.__ModuleLoader__.load({id:'dsh-ask-dsh',factory(){
  // Use the WebUI's draft API. A menu action reserves one revision of one
  // conversation, so a slow image cannot land in a different draft.
  function apply(ctx){
    if(window.dshDesktop || window.top!==window)return
    const marker=document.createElement('meta')
    marker.name='ask-dsh-web'
    marker.content='1'
    const pending=new Map()
    const receive=({op,id,mime,data})=>{
      const now=Date.now()
      for(const [key,item] of pending)if(item.until<=now)pending.delete(key)
      const owner=ctx.sidebarRight.mounted.getSnapshot()
      const scope=owner && ctx.sessions.scope(owner)
      if(!scope)return {ok:false,error:'请在 WebUI 中打开一个主会话或新对话。'}
      const input=ctx.conversation.input.for(scope)
      const {draftRev,phase}=input.state.getSnapshot()
      const busy={ok:false,error:'草稿正在编辑或提交，请稍后重试。'}
      if(phase!=='plain')return busy
      if(op==='reserve'){
        if(!pending.has(id))pending.set(id,{owner,input,draftRev,until:now+60000})
        return {ok:true}
      }
      const target=pending.get(id)
      pending.delete(id)
      if(!target || target.owner!==owner || input!==target.input || draftRev!==target.draftRev)
        return {ok:false,error:'WebUI 主会话或草稿已变化，请核对后重新加入图片。'}
      if(op!=='image' || !['image/jpeg','image/png'].includes(mime) || !data || data.length>8388608)
        return {ok:false,error:'图片无效或过大。'}
      const raw=atob(data),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const file=new File([bytes],'Ask DSH.'+mime.slice(6),{type:mime})
      const items=ctx.conversation.createDrafts(owner,[file],false)
      let added=false
      try{added=input.addAttachments(items.map(item=>item.id))}
      finally{if(!added)ctx.conversation.releaseDraftAttachments(items)}
      if(!added)return busy
      try{input.focus()}catch{ /* Already attached. */ }
      return {ok:true}
    }
    const handle=e=>{
      if(typeof e.detail!=='string')return
      let result
      try{
        const request=JSON.parse(e.detail)
        if(!['reserve','image'].includes(request?.op) || !/^[a-f0-9-]{36}$/.test(request.id))return
        result=receive(request)
      }catch{result={ok:false,error:'未能加入图片，请确认 WebUI 主会话可编辑。'}}
      marker.dispatchEvent(new CustomEvent('ask-dsh-reply',{detail:JSON.stringify(result)}))
    }
    document.head.append(marker)
    marker.addEventListener('ask-dsh-material',handle)
    ctx.effect(()=>()=>{marker.removeEventListener('ask-dsh-material',handle);marker.remove();pending.clear()})
  }
  return {inject:['sessions','conversation','sidebarRight'],apply}
}})
