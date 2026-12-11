import { createElement, type ComponentType } from 'react';
import type { SlotCore } from '@deepseek-ai/dsh-client-ui-slots';

type RuntimeRegistration = {
  name: string;
  registrant?: string;
  id?: string;
  select?: (props: Record<string, unknown>) => unknown;
  [key: string]: unknown;
};

/** Adapt npm Univer 0.3.2's former chain contribution to the current list slot. */
export function adaptUniverSlotCore(Base: typeof SlotCore) {
  return class DesktopSlotCore extends Base {
  override register: SlotCore['register'] = ((options: RuntimeRegistration, component: ComponentType<any>) => {
    if (options.registrant !== 'dsh-univer-office' || options.name !== 'conversation.chat.turnTail'
      || options.id !== undefined || typeof options.select !== 'function') {
      return super.register(options as never, component as never);
    }
    const { select, ...registration } = options;
    function LegacyUniverTurnTail(props: Record<string, unknown>) {
      const matched = select(props);
      // Preserve the selector's null contract and React's child hook boundary.
      return matched === null ? null : createElement(component, { ...props, matched });
    }
    return super.register({ ...registration, id: 'univer-turn-preview' } as never, LegacyUniverTurnTail as never);
  }) as SlotCore['register'];
  };
}
