import {renderAnswer} from './answer.js';

export function createConversation(sendAction) {
  let image;
  const byId = (id) => document.getElementById(id);
  const input = byId('question');
  const send = byId('send');
  const model = byId('model');
  const form = document.querySelector('form');
  const thread = byId('thread'), messages = byId('messages'), status = byId('status');
  const quote = byId('quote'), excerpt = byId('excerpt'), expand = byId('expand'), remove = byId('remove');
  const preview=byId('preview');
  preview.onclick=()=>{
    const zoom=preview.getAttribute('aria-expanded')!=='true'
    preview.setAttribute('aria-expanded',String(zoom))
    preview.setAttribute('aria-label',zoom?'缩小图片':'放大图片')
  }
  let busy = false;
  let pending;

  function refresh() {
    model.disabled = busy || !model.options.length;
    send.classList.toggle('busy', busy);
    send.title = busy ? '停止' : '发送';
    send.setAttribute('aria-label', send.title);
    input.placeholder = busy ? '' : messages.childElementCount ? '继续提问' : '向 DSH 提问';
    send.disabled = !busy && (!input.value.trim() || model.selectedIndex < 0 || !model.value);
  }
  function checkHeight() {
    expand.hidden = !excerpt.classList.contains('expanded') && excerpt.scrollHeight <= excerpt.clientHeight;
  }
  new ResizeObserver(checkHeight).observe(excerpt);
  expand.onclick = () => {
    const expanded = excerpt.classList.toggle('expanded');
    expand.setAttribute('aria-expanded', String(expanded));
    expand.textContent = expanded ? '收起' : '展开全文';
  };
  remove.onclick = () => {
    image=undefined;
    preview.firstChild.removeAttribute('src');
    quote.hidden = true;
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
    pending = {user,assistant,question,text:''};
    user.className = 'user';
    user.textContent = question;
    assistant.className = 'assistant';
    assistant.setAttribute('aria-busy', 'true');
    messages.append(user,assistant);
    status.textContent = '';
    remove.hidden = busy = true;
    input.value = '';
    input.readOnly = true;
    refresh();
    thread.scrollTop = thread.scrollHeight;
    sendAction({action:'submit', index:Number(model.value), quote:!quote.hidden, prompt:question, ...(image ? {image} : {})});
  };
  function openDraft(draft,picture) {
    image=picture;
    byId('source').textContent = draft.site || (image?'图片':'网页引用');
    if(image){
      preview.firstChild.src='data:'+image.mime+';base64,'+image.data;
      preview.hidden=false;
      excerpt.hidden=true;
    }else excerpt.textContent = draft.text;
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
  function atEnd() {
    return document.getSelection().isCollapsed && thread.scrollHeight - thread.clientHeight - thread.scrollTop < 32;
  }
  function paint() {
    const follow = atEnd();
    renderAnswer(pending.assistant, pending.text);
    pending.timer = undefined;
    if (follow) thread.scrollTop = thread.scrollHeight;
  }
  function update(value) {
    if (!pending) return;
    if ('delta' in value) {
      pending.text += value.delta;
      pending.timer ??= setTimeout(paint, 72);
      return;
    }
    clearTimeout(pending.timer);
    const follow = atEnd();
    if (value.error) {
      pending.user.remove();
      pending.assistant.remove();
      input.value = pending.question;
      status.textContent = value.error;
      remove.hidden = !!messages.childElementCount;
    } else {
      image = undefined;
      pending.text = value.text || pending.text;
      paint();
      pending.assistant.setAttribute('aria-busy', 'false');
    }
    pending = undefined;
    input.readOnly = busy = false;
    refresh();
    if (follow) thread.scrollTop = thread.scrollHeight;
    if (document.getSelection().isCollapsed) input.focus({preventScroll:true});
  }
  function fail(message) {
    quote.hidden = true;
    input.disabled = true;
    status.textContent = message;
  }
  return {openDraft,update,fail};
}
