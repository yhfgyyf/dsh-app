export type AskMaterial = { id: string; op: 'text' | 'reserve' | 'image'; text?: string; site?: string; data?: string; mime?: string };
type Input = {
  state: { getSnapshot(): { draftRev: number; phase: string } };
  insertQuote(text: string, summary?: {label: string; title: string; body: string}): boolean;
  addAttachments(ids: string[]): boolean;
  focus(): void;
};
type Target = { owner: string; input: Input; revision: number; until: number };
export type AskContext = {
  sidebarRight: { mounted: { getSnapshot(): string | undefined } };
  sessions: { scope(id: string): unknown };
  conversation: {
    input: { for(scope: unknown): Input };
    createDrafts(owner: string, files: File[], upload: boolean): { id: string }[];
    releaseDraftAttachments(items: { id: string }[]): void;
  };
};

export function receiver(ctx: AskContext) {
  const pending = new Map<string, Target>();
  const done = new Map<string, number>();
  return (request: AskMaterial) => {
    const { id, op, text, site, mime, data } = request;
    const now = Date.now();
    for (const [key, value] of pending) if (value.until <= now) pending.delete(key);
    for (const [key, until] of done) if (until <= now) done.delete(key);
    if (done.has(id)) return { ok: true };
    const owner = ctx.sidebarRight.mounted.getSnapshot();
    const scope = owner && ctx.sessions.scope(owner);
    if (!owner || !scope) return { ok: false, error: '请在 DSH 打开主会话或新对话，再重试。' };
    const input = ctx.conversation.input.for(scope);
    const { draftRev, phase } = input.state.getSnapshot();
    const busy = { ok: false, error: '草稿正在编辑或提交，请稍后重试。' };
    if (phase !== 'plain') return busy;
    if (op === 'reserve') {
      if (!pending.has(id)) pending.set(id, {owner, input, revision: draftRev, until: now + 60000});
      return { ok: true };
    }
    if (op === 'text' && text?.trim()) {
      if (!input.insertQuote(text, site ? { label: site, title: site, body: text } : undefined)) return busy;
    } else if (op === 'image' && mime && data) {
      const target = pending.get(id);
      pending.delete(id);
      if (!target || target.owner !== owner || input !== target.input || draftRev !== target.revision)
        return { ok: false, error: '主会话或草稿已变化，请核对后重新加入图片。' };
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      const file = new File([bytes], 'Ask DSH.' + mime.slice(6), { type: mime });
      const items = ctx.conversation.createDrafts(owner, [file], false);
      let added = false;
      try {
        added = input.addAttachments(items.map(item => item.id));
        if (!added) return busy;
      } finally {
        if (!added) ctx.conversation.releaseDraftAttachments(items);
      }
    } else return { ok: false, error: '不支持的材料。' };
    done.set(id, now + 120000);
    try { input.focus(); } catch { /* The draft has already accepted this request. */ }
    return { ok: true };
  };
}
