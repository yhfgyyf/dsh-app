import { useEffect, useState } from 'react';
import type { AskStatus } from '../shared/desktop-api.ts';
import { BrowserUseSettings } from './browser-use.tsx';

export function AskSettings() {
  const [browser, setBrowser] = useState('Chrome');
  const [state, set] = useState<AskStatus>();
  const [error, warn] = useState('');
  async function update(action: 'state' | 'setup' | 'forget' = 'state') {
    try { set(await window.dshDesktop?.askStatus(action)); warn(''); }
    catch { warn('连接未就绪，请确认 Ask DSH 已启用。'); }
  }
  useEffect(() => {
    void window.dshDesktop?.getInfo().then(info => {
      if (info.platform === 'linux' && info.arch === 'loong64') setBrowser('龙芯浏览器');
    });
    void update();
    const timer = setInterval(() => { void update(); }, 2500);
    return () => clearInterval(timer);
  }, []);
  const label = !state?.active ? '未启用' : state.count ? '已授权 · ' + state.count : state.installed ? '未授权' : '未安装';
  return <div className="desktop-general-settings" data-ask-dsh="">
    <div className="desktop-settings-row">
      <div><strong>Ask DSH</strong><p>{label}</p></div>
      <button disabled={!state?.active} onClick={() => void update('setup')}>{state?.installed ? '打开扩展目录' : '安装到' + browser}</button>
    </div>
    {!!state?.count && <button onClick={() => { if (confirm('撤销所有浏览器授权？')) void update('forget'); }}>撤销授权</button>}
    {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
    <BrowserUseSettings />
  </div>;
}
