import type { AskApi } from '../../shared/ask-window.ts';
import { createConversation } from '../../../plugins/dsh-ask-dsh/extension/conversation.js';

declare global { interface Window { askDsh: AskApi } }
const api = window.askDsh;
const view = createConversation(api.send);
api.onOpen(view.openDraft);
api.onUpdate(view.update);
