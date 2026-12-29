declare module '*/dsh-ask-dsh/extension/conversation.js' {
  type Api = import('../../shared/ask-window.ts').AskApi;
  export function createConversation(send: Api['send']): {
    openDraft: Parameters<Api['onOpen']>[0];
    update: Parameters<Api['onUpdate']>[0];
  };
}
