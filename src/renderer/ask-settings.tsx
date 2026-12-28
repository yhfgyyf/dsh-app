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
  const label = !state?.active ? '请先启用插件' : state.count ? '已配对 ' + state.count + ' 个浏览器资料' : state.installed ? '等待首次配对' : '尚未安装浏览器扩展';
  return <div className="desktop-general-settings" data-ask-dsh="">
    <div className="desktop-settings-row">
      <div><strong>Ask DSH</strong><p>{label}{state?.lastContact ? ' · 最近连接 ' + new Date(state.lastContact).toLocaleTimeString() : ''}</p></div>
      <button disabled={!state?.active} onClick={() => void update('setup')}>{state?.installed ? '打开扩展目录' : '安装到' + browser}</button>
    </div>
    <p>在{browser}的扩展程序管理页开启开发者模式，选择「加载已解压的扩展程序」，选取打开的 extension 目录。点击工具栏的 Ask DSH，核对配对码。</p>
    <p>划词会打开无工作目录的临时窗口，图片提问只添加附件。可在浏览器扩展的设置中选择模型。提取和翻译需单独同意使用识图模型。浏览器操作另行授权。</p>
    {!!state?.count && <button onClick={() => { if (confirm('解除所有浏览器资料的配对？已加入的草稿不会改变。')) void update('forget'); }}>解除配对</button>}
    {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
    <BrowserUseSettings />
  </div>;
}
