import {createConversation} from './conversation.js'
import {native,submitQuestion,localChat} from './api.js'

const ticket=location.hash.slice(1)
const binding=(await chrome.storage.session.get(ticket))[ticket]
await chrome.storage.session.remove(ticket)
const link=binding?.link
let current,chat
const {openDraft,update,fail}=createConversation(sendAction)
async function sendAction({action:op,...data}) {
  const id=crypto.randomUUID()
  if(op==='submit')current=id
  try{
    const body={ticket,...data}
    const result=chat?await chat.request(op,data):!link && op==='submit'
      ? await submitQuestion(body,update)
      : await native(op,body,id,link)
    if(op==='submit')update(result)
  }catch(e){
    if(op==='submit')update({error:e.message})
    else document.getElementById('status').textContent=e.message
  }
}
chrome.runtime.onMessage.addListener((msg,sender)=>{
  if(msg?.kind==='ask-dsh-stream' && sender.id===chrome.runtime.id && sender.tab?.id===link?.tabId &&
     msg.ticket===ticket && msg.id===current)update({delta:msg.delta})
})
window.addEventListener('pagehide',()=>{
  if(chat)return chat.close()
  if(binding && !binding.background)chrome.runtime.sendMessage({kind:'ask-dsh-close',ticket,link}).catch(()=>{})
})

try{
  if(!binding || (!link && link!==null) || binding.expires<Date.now())throw Error('临时提问已过期，请重新打开。')
  let image
  if(binding.picture || binding.background){
    image=await chrome.runtime.sendMessage({kind:'ask-dsh-preview',ticket}).catch(()=>null)
    if(!image)throw Error('内容已过期，请重新选择。')
  }
  if(binding.background){
    chat=await localChat(link,update)
    openDraft(await chat.request('local-open',image.material),image.image)
  }else openDraft(await native('open',{ticket},undefined,link),image)
}catch(e){
  fail(e.message)
}
