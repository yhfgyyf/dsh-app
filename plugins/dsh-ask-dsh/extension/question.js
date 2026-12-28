import {webRequest} from './web.js'

const ticket=location.hash.slice(1)
const binding=(await chrome.storage.session.get(ticket))[ticket]
await chrome.storage.session.remove(ticket)
const link=binding?.link
let current
async function sendAction({action:op,...data}) {
  const id=crypto.randomUUID()
  if(op==='submit')current=id
  try{
    const result=await webRequest(link,{op,ticket,id,...data})
    if(op==='submit')update(result)
  }catch(e){
    if(op==='submit')update({error:e.message})
    else status.textContent=e.message
  }
}
chrome.runtime.onMessage.addListener((msg,sender)=>{
  if(msg?.kind==='ask-dsh-stream' && sender.id===chrome.runtime.id && sender.tab?.id===link?.tabId &&
     msg.ticket===ticket && msg.id===current)update({delta:msg.delta})
})
window.addEventListener('pagehide',()=>{
  if(link)chrome.runtime.sendMessage({kind:'ask-dsh-close',ticket,link}).catch(()=>{})
})

const byId = (id) => document.getElementById(id);
const input = byId('question');
const send = byId('send');
const model = byId('model');
const form = document.querySelector('form');
const thread = byId('thread'), messages = byId('messages'), status = byId('status');
const quote = byId('quote'), excerpt = byId('excerpt'), expand = byId('expand'), remove = byId('remove');
let busy = false;
let pending;

function refresh() {
  model.disabled = busy || !model.options.length;
  send.textContent = busy ? '停止' : '发送';
  send.disabled = !busy && (!input.value.trim() || model.selectedIndex < 0 || !model.value);
}
function checkHeight() {
  expand.hidden = !excerpt.classList.contains('expanded') && excerpt.scrollHeight <= excerpt.clientHeight;
}
new ResizeObserver(checkHeight).observe(excerpt);
expand.onclick = () => {
  expand.textContent = excerpt.classList.toggle('expanded') ? '收起' : '展开全文';
};
remove.onclick = () => {
  quote.hidden = true;
  input.placeholder = '向 DSH 提问';
  input.focus();
};
input.oninput = refresh;
model.onchange = () => { status.textContent = ''; refresh(); };
input.onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!busy && !send.disabled) form.requestSubmit();
};
form.onsubmit = event => {
  event.preventDefault();
  if (busy) { sendAction({action:'stop'}); return; }
  if (send.disabled) return;
  const question = input.value.trim();
  const user = document.createElement('div'), assistant = document.createElement('div');
  pending = {user,assistant,question};
  user.className = 'user';
  user.textContent = question;
  assistant.className = 'assistant';
  messages.append(user,assistant);
  status.textContent = '';
  remove.hidden = busy = true;
  input.value = '';
  input.readOnly = true;
  refresh();
  thread.scrollTop = thread.scrollHeight;
  sendAction({action:'submit', index:Number(model.value), quote:!quote.hidden, prompt:question});
};
function openDraft(draft) {
  byId('source').textContent = draft.site || '网页引用';
  excerpt.textContent = draft.text;
  for (const [index,m] of draft.models.entries()) model.add(new Option(m.model+' · '+m.provider,String(index)));
  if (draft.index >= 0) model.value = String(draft.index);
  else {
    const title = draft.models.length ? '选择提问模型' : '请先在 DSH 配置模型';
    model.add(new Option(title,'',true,true),0);
  }
  refresh();
  checkHeight();
  input.focus();
}
function update(value) {
  if (!pending) return;
  const follow = thread.scrollHeight-thread.clientHeight-thread.scrollTop < 60;
  if ('delta' in value) pending.assistant.append(value.delta);
  else {
    if (value.error) {
      pending.user.remove();
      pending.assistant.remove();
      input.value = pending.question;
      status.textContent = value.error;
      remove.hidden = !!messages.childElementCount;
    } else {
      pending.assistant.textContent = value.text || '';
      input.placeholder = '继续提问';
    }
    pending = undefined;
    input.readOnly = busy = false;
    refresh();
    input.focus();
  }
  if (follow) thread.scrollTop = thread.scrollHeight;
}

try{
  if(!link || binding.expires<Date.now())throw Error('临时提问已过期，请重新选择文字。')
  openDraft(await webRequest(link,{op:'open',ticket}))
}catch(e){
  quote.hidden=true
  input.disabled=true
  status.textContent=e.message
}
