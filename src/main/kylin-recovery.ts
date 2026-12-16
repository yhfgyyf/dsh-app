import { lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type WindowTarget = { isDestroyed(): boolean; loadURL(url: string): Promise<void> };
type Event = 'start' | 'quit' | 'startup-failed' | 'main-exception' | 'renderer-exit' | 'gpu-exit' | 'core-exit' | 'setup-failed';

export function kylinRecovery(home: string) {
  const log = join(home, 'kylin-process.jsonl');
  const loading = new WeakMap<WindowTarget, Promise<void>>();

  // Keep only local lifecycle metadata. Never write exception text, URLs or conversation data.
  function record(event: Event, code?: number | null, reason?: string | null) {
    try {
      const info = lstatSync(log, { throwIfNoEntry: false });
      if (info && !info.isFile()) return;
      const detail = reason && /^(?:SIG[A-Z]+|clean-exit|abnormal-exit|killed|crashed|oom|launch-failed|integrity-failure)$/.test(reason) ? reason : undefined;
      const line = JSON.stringify({ time: new Date().toISOString(), pid: process.pid, event, code, reason: detail });
      writeFileSync(log, line + '\n', { mode: 0o600, flag: info && info.size > 65536 ? 'w' : 'a' });
    } catch { /* A full or read-only home must not prevent recovery. */ }
  }

  // Core exit, renderer loss and the connect() catch can all navigate at once.
  // A second loadURL cancels the first and could reject the entire startup chain.
  function load(window: WindowTarget, url: string) {
    const pending = loading.get(window);
    if (pending) return pending;
    const request = Promise.resolve().then(async () => {
      for (let attempt = 0; attempt < 2 && !window.isDestroyed(); attempt++) {
        try { await window.loadURL(url); return; }
        catch (error) {
          const failure = error as { code?: string; errno?: number };
          if (window.isDestroyed() || failure?.code === 'ERR_ABORTED') return;
          if (attempt) record('setup-failed', failure?.errno);
        }
      }
    }).finally(() => loading.delete(window));
    loading.set(window, request);
    return request;
  }
  return { load, record };
}
