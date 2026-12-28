export interface AskDraft {
  text: string;
  site: string;
  models: Array<{provider: string; model: string}>;
  index: number;
}
export type AskAction = {action:'submit'; prompt:string; quote:boolean; index:number} | {action:'stop'};
export type AskUpdate = {delta:string} | {done:true; text?:string; error?:string};
export interface AskApi {
  onOpen(callback: (value:AskDraft) => void): void;
  onUpdate(callback: (value:AskUpdate) => void): void;
  send(value: AskAction): void;
}
