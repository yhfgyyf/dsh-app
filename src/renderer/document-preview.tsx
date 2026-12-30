import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path';
import type { BrowserContext } from './sidebar-browser.tsx';
import { decodePreviewText, documentExtension, MEDIA_TYPES, TEXT_ENCODINGS, TEXT_EXTENSIONS } from '../shared/document-preview.ts';
import type { TextEncoding } from '../shared/document-preview.ts';
import { OFFICE_FILE_LIMIT } from '../shared/office-preview.ts';
import { SPREADSHEET_LIMITS } from '../shared/spreadsheet-preview.ts';
import { WordDocument, SlidesDocument } from './office-preview.tsx';
import { SpreadsheetDocument } from './spreadsheet-preview.tsx';

export interface DocumentContext extends BrowserContext {
  documentPreviews: { register(definition: { id: string; extensions: string[]; title(): string; priority: 'builtin' | 'extension'; loading: 'bytes-complete'; wrap: boolean }): () => void };
}
export interface DocumentProps {
  resourceAddress: string;
  content: { kind: 'bytes'; data: Uint8Array<ArrayBuffer> } | { kind: 'text'; text: string };
  wrap: boolean;
  useTabInfo?(): { tab: { visible: boolean; signal: AbortSignal; navigation: { revision: number; params?: { line?: unknown } } } };
  scrollportRef?(node: HTMLElement | null, navigation?: TextNavigation): void;
  renderFactorySlot?(name: 'code.viewer', props: {
    code: string; path?: string; wrap: boolean; partial: boolean;
    scrollportRef: DocumentProps['scrollportRef']; onLoadFailure(): void;
  }, options: { fallback: ReactNode }): ReactNode;
}
interface TextNavigation { revealLine(line: number): void; restoreScroll(top: number): void }

// Tab signals survive viewer remounts and reloads; completed navigation must too.
const textNavigationRevisions = new WeakMap<AbortSignal, number>();

function TextDocument({ content, wrap, useTabInfo, resourceAddress, renderFactorySlot, scrollportRef, windows }: DocumentProps & { windows?: boolean }) {
  const tab = useTabInfo?.().tab;
  const requested = tab?.navigation.params?.line;
  const line = typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
  const target = useRef<HTMLSpanElement>(null);
  const [encoding, setEncoding] = useState<TextEncoding>('auto');
  const [failed, setFailed] = useState(false);
  const port = useRef<HTMLElement | null>(null);
  const [navigation, setNavigation] = useState<TextNavigation>();
  const bindScrollport = useMemo(() => (node: HTMLElement | null, owned?: TextNavigation) => {
    port.current = node;
    scrollportRef?.(node, owned);
    setNavigation(owned);
  }, [scrollportRef]);
  const decoded = useMemo<{ text?: string; encoding?: string; error?: string }>(() => {
    try { return content.kind === 'bytes' ? decodePreviewText(content.data, encoding) : { text: content.text, encoding: 'utf-8' }; }
    catch (error) { return { error: (error as Error).message }; }
  }, [content, encoding]);
  const parts = useMemo(() => {
    const text = decoded.text;
    if (!text || line === undefined) return;
    let start = 0;
    for (let number = 1; number < line; number++) {
      const newline = text.indexOf('\n', start);
      if (newline < 0 || newline === text.length - 1) return;
      start = newline + 1;
    }
    const newline = text.indexOf('\n', start), end = newline < 0 ? text.length : newline + 1;
    // Keep large logs as text nodes, with only the requested line in an element.
    return { before: text.slice(0, start), target: text.slice(start, end), after: text.slice(end) };
  }, [decoded.text, line]);
  useEffect(() => {
    if (!tab || !tab.visible || tab.signal.aborted || decoded.text === undefined) return;
    const { signal, navigation: { revision } } = tab;
    if (textNavigationRevisions.get(signal) === revision) return;
    if (!line || !parts) { textNavigationRevisions.set(signal, revision); return; }
    // The owner handles native line requests for paged text only. Our decoded
    // files arrive as complete bytes, so forward the request after lazy mount.
    if (!navigation && !target.current) return;
    // Run after the owner restores its saved scroll position on mount/reload.
    let frame = requestAnimationFrame(() => {
      if (signal.aborted) return;
      if (navigation) {
        navigation.revealLine(line);
        textNavigationRevisions.set(signal, revision);
        // On Windows, the first virtual viewport can still use estimated font
        // metrics. Check the measured row and retry once if it never mounted.
        const scroller = port.current;
        if (windows && scroller) {
          let retried = false;
          const verify = () => {
            if (signal.aborted || port.current !== scroller || !scroller.isConnected || !scroller.clientHeight) return;
            const row = scroller.querySelector(`[data-code-viewer-mark="${line}"]`);
            if (!row) {
              if (retried) return;
              retried = true;
              navigation.revealLine(line);
              frame = requestAnimationFrame(verify);
              return;
            }
            const bounds = row.getBoundingClientRect(), view = scroller.getBoundingClientRect();
            if (bounds.top < view.top || bounds.bottom > view.top + scroller.clientHeight) {
              scroller.scrollTop += bounds.top - view.top;
            }
          };
          frame = requestAnimationFrame(() => { frame = requestAnimationFrame(verify); });
        }
        return;
      }
      const element = target.current, scrollport = element?.closest<HTMLElement>('[data-textpreview-body]');
      if (!element || !scrollport) return;
      scrollport.scrollTop = Math.max(0, scrollport.scrollTop + element.getBoundingClientRect().top - scrollport.getBoundingClientRect().top);
      textNavigationRevisions.set(signal, revision);
    });
    return () => cancelAnimationFrame(frame);
  }, [tab?.signal, tab?.visible, tab?.navigation.revision, decoded.text, parts, line, navigation, failed, windows]);
  const fallback = <pre style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }}>{parts ? <>{parts.before}<span ref={target} data-textpreview-line={line} data-textpreview-target={line} style={{ background: 'var(--dsw-alias-interactive-bg-hover)' }}>{parts.target}</span>{parts.after}</> : decoded.text || '（空文件）'}</pre>;
  const viewer = decoded.text && !failed && renderFactorySlot?.('code.viewer', {
    code: decoded.text, path: parseFileAddress(resourceAddress)?.path, wrap, partial: false,
    scrollportRef: bindScrollport, onLoadFailure: () => setFailed(true),
  }, { fallback });
  return <section className="desktop-document" data-document-preview="text" style={viewer ? { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, padding: '12px 0 0' } : undefined}>
    <label className="desktop-document-options" style={viewer ? { paddingInline: 20, marginBottom: 0 } : undefined}>文本编码 <select aria-label="文本编码" value={encoding} onChange={event => setEncoding(event.target.value as TextEncoding)}>
      {TEXT_ENCODINGS.map(value => <option key={value} value={value}>{value === 'auto' ? '自动检测' : value.toUpperCase()}</option>)}
    </select><span>{decoded.encoding?.toUpperCase()}</span></label>
    {decoded.error ? <p role="alert">{decoded.error}</p> : viewer || fallback}
  </section>;
}

type IncomingDocumentProps = Omit<DocumentProps, 'content'> & {
  content: DocumentProps['content'] | { kind: 'bytes'; data: Blob };
};

// Harness 0.4.1 supplies Blobs. Only byte-oriented viewers need a materialized copy.
function withDocumentBytes(Viewer: ComponentType<DocumentProps>, limit = Infinity) {
  return function ByteDocument(props: IncomingDocumentProps) {
    const { content } = props;
    const blob = content.kind === 'bytes' && content.data instanceof Blob ? content.data : undefined;
    const [read, setRead] = useState<{ source: Blob; content?: DocumentProps['content'] }>();
    useEffect(() => {
      if (!blob || blob.size > limit) return;
      let active = true;
      void blob.arrayBuffer().then(
        buffer => { if (active) setRead({ source: blob, content: { kind: 'bytes', data: new Uint8Array(buffer) } }); },
        () => { if (active) setRead({ source: blob }); },
      );
      return () => { active = false; };
    }, [blob]);
    if (content.kind === 'text') return <Viewer {...props} content={content} />;
    if (content.data instanceof Uint8Array) return <Viewer {...props} content={{ kind: 'bytes', data: content.data }} />;
    if (content.data.size > limit) return <p role="alert">文件超过 {limit / 1024 / 1024} MiB 的预览限制。</p>;
    if (read?.source !== content.data) return null;
    if (!read.content) return <p role="alert">无法读取文件。</p>;
    return <Viewer {...props} content={read.content} />;
  };
}

function MediaDocument({ resourceAddress, content }: IncomingDocumentProps) {
  const type = MEDIA_TYPES[documentExtension(resourceAddress)];
  const data = content.kind === 'bytes' ? content.data : undefined;
  const [source, setSource] = useState<{ data: typeof data; url: string }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    setError(false);
    if (!data || !type) return;
    const url = URL.createObjectURL(new Blob([data], { type }));
    setSource({ data, url });
    return () => URL.revokeObjectURL(url);
  }, [data, type]);
  const url = source?.data === data ? source?.url : undefined;
  return <section className="desktop-document desktop-document-media" data-document-preview="media">
    {url && (type.startsWith('image/') ? <img src={url} alt="图片预览" onError={() => setError(true)} /> : type.startsWith('audio/') ? <audio key={url} src={url} controls preload="metadata" onError={() => setError(true)} /> : <video key={url} src={url} controls preload="metadata" onError={() => setError(true)} />)}
    {error && <p role="alert">当前系统不支持此文件的编码，或文件已损坏。可通过文件菜单在本地应用中打开。</p>}
  </section>;
}

export function installDocumentPreviews(ctx: DocumentContext, preferLocalOffice = false, windows = false): void {
  const text = windows ? (props: DocumentProps) => <TextDocument {...props} windows /> : TextDocument;
  for (const [id, title, extensions, wrap, component] of [
    ['desktop-text', '文本（编码兼容）', TEXT_EXTENSIONS, true, withDocumentBytes(text)],
    ['desktop-media', '图片 / 音视频', Object.keys(MEDIA_TYPES), false, MediaDocument],
    ['desktop-word', 'Word 文档', ['docx', 'docm', 'dotx', 'dotm'], false, withDocumentBytes(WordDocument, OFFICE_FILE_LIMIT)],
    ['desktop-slides', 'PowerPoint 演示', ['pptx', 'pptm', 'ppsx', 'ppsm', 'potx'], false, withDocumentBytes(SlidesDocument, OFFICE_FILE_LIMIT)],
    ['desktop-spreadsheet', '电子表格', ['xlsx', 'xls', 'xlsm', 'xlsb', 'xltx', 'xltm', 'ods', 'csv', 'tsv'], true, withDocumentBytes(SpreadsheetDocument, SPREADSHEET_LIMITS.bytes)],
  ] as const) {
    // LoongArch has no bundled native Office converter; use the existing local
    // Word/Slides renderers there. Other platforms keep the official default.
    const priority = !preferLocalOffice && (id === 'desktop-word' || id === 'desktop-slides') ? 'builtin' : 'extension';
    ctx.effect(() => ctx.documentPreviews.register({ id, title: () => title, extensions: [...extensions], priority, loading: 'bytes-complete', wrap }), `${id}: metadata`);
    ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({ name: 'sidebar.right.tab.document', key: id }, component)), `${id}: body`);
  }
}
