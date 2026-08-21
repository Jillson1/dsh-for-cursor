// src/panel/editor.ts — DSH 编辑器区面板（editor group）
// 用途：Cursor 里右侧辅助侧边栏被 Cursor 自身占用，无法像 VS Code 那样把 DSH 面板
// 放进右侧侧边栏。此模块用 vscode.window.createWebviewPanel 把 DSH 页面作为独立
// 编辑器标签打开，可定位到右侧 editor group（ViewColumn.Beside），从而在 Cursor
// 中获得"右侧面板"的体验。复用 html.ts 的占位页模板与 bridge/host.ts 的消息处理。
import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { ServiceManager } from '../service/manager';
import { handleBridgeMessage } from '../bridge/host';
import { t } from '../i18n';
import {
  loadingPage,
  errorPage,
  disconnectedPage,
  stoppedPage,
  readyPage,
  type PanelMessage,
  type PageCtx,
} from './html';

/** 编辑器面板依赖（与 DshPanelProvider 构造参数对齐，便于共用） */
export interface EditorPanelDeps {
  manager: ServiceManager;
  onFirstOpen?: () => void;
  onBridgeAck?: (ok: boolean) => void;
  workspaceRoot?: () => string | undefined;
  bridgeEnabled?: () => boolean;
}

/** 打开一个 DSH 编辑器面板（右侧 editor group）。返回可注入 composer 的句柄。 */
export function openEditorPanel(deps: EditorPanelDeps): {
  panel: vscode.WebviewPanel;
  injectComposer: (text: string) => boolean;
} {
  const panel = vscode.window.createWebviewPanel(
    'dsh.editorPanel', // viewType（与侧边栏视图区分）
    'DSH', // 标题
    vscode.ViewColumn.Beside, // 右侧编辑区
    {
      enableScripts: true,
      // 隐藏/切走时保留 iframe 会话（与侧边栏 retainContextWhenHidden 语义一致）
      retainContextWhenHidden: true,
    },
  );

  const manager = deps.manager;
  const bridgeToken = randomUUID();
  const bridgeEnabled = deps.bridgeEnabled ?? (() => true);
  const workspaceRoot = deps.workspaceRoot ?? (() => undefined);
  let wasConnected = false;
  let openedOnce = false;

  /** 构造消息处理依赖（与 provider.ts 完全一致，复用 handleBridgeMessage） */
  function bridgeDeps() {
    return {
      openExternal: (u: string) => vscode.env.openExternal(vscode.Uri.parse(u)),
      openTextDocument: async (p: string) => {
        await vscode.window.showTextDocument(vscode.Uri.file(p), { preview: false });
      },
      readFileText: async (p: string) => {
        const { promises: fs } = await import('node:fs');
        return fs.readFile(p, 'utf8');
      },
      revealLine: async (p: string, line: number) => {
        const editor = await vscode.window.showTextDocument(vscode.Uri.file(p), { preview: false });
        const doc = editor.document;
        const start = new vscode.Position(line - 1, 0);
        const end = doc.lineAt(Math.min(line - 1, doc.lineCount - 1)).range.end;
        const range = doc.validateRange(new vscode.Range(start, end));
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        editor.selection = new vscode.Selection(range.start, range.end);
      },
      showWarning: (m: string) => void vscode.window.showWarningMessage(m),
      workspaceRoot: workspaceRoot(),
    };
  }

  /** 处理面板内按钮消息（与 provider.ts 的 onMessage 对齐） */
  function onMessage(msg: PanelMessage): void {
    switch (msg.type) {
      case 'retry':
      case 'reconnect':
        void manager.ensureRunning();
        break;
      case 'restart':
        void manager.restart();
        break;
      case 'stop':
        wasConnected = false;
        void manager.stop();
        break;
      case 'openExternal':
        void vscode.commands.executeCommand('dsh.openExternal');
        break;
      case 'copyUrl':
        void vscode.commands.executeCommand('dsh.copyUrl');
        break;
      case 'showLogs':
        void vscode.commands.executeCommand('dsh.showLogs');
        break;
      case 'bridgeCopyText':
        void copyTextToClipboard(msg);
        break;
      case 'bridgeReadText':
        void readTextFromClipboard(msg);
        break;
      case 'bridgeOpenExternal':
      case 'bridgeOpenFile':
        void handleBridgeMessage(msg, bridgeDeps());
        break;
      case 'bridgeAck':
        deps.onBridgeAck?.(msg.ok);
        break;
    }
  }

  /** 剪贴板写（与 provider.ts 一致） */
  async function copyTextToClipboard(msg: Extract<PanelMessage, { type: 'bridgeCopyText' }>): Promise<void> {
    let ok = false;
    try {
      await vscode.env.clipboard.writeText(msg.text);
      ok = true;
    } catch {
      // 写失败回执 ok=false
    }
    try {
      await panel.webview.postMessage({ type: 'bridgeCopyTextAck', requestId: msg.requestId, ok });
    } catch {
      // 面板已销毁
    }
  }

  /** 剪贴板读（与 provider.ts 一致） */
  async function readTextFromClipboard(msg: Extract<PanelMessage, { type: 'bridgeReadText' }>): Promise<void> {
    let ok = false;
    let text: string | undefined;
    try {
      text = await vscode.env.clipboard.readText();
      ok = typeof text === 'string' && text !== '';
    } catch {
      // 读失败回执 ok=false
    }
    try {
      await panel.webview.postMessage({ type: 'bridgeReadTextAck', requestId: msg.requestId, ok, text });
    } catch {
      // 面板已销毁
    }
  }

  /** 渲染当前状态对应的页面（与 provider.ts 的 render 对齐） */
  function render(): void {
    const nonce = Math.random().toString(36).slice(2);
    const { host, port } = manager.getTarget();
    const ctx: PageCtx = { nonce, cspSource: panel.webview.cspSource, frameHosts: [`http://${host}:${port}`] };
    const s = manager.getSnapshot();
    let html: string;
    switch (s.state) {
      case 'ready':
        wasConnected = true;
        html = readyPage(s.url ?? `http://${host}:${port}/`, ctx, {
          token: bridgeToken,
          enabled: bridgeEnabled(),
        });
        break;
      case 'failed':
        html = errorPage(t, ctx, s.error ? t(s.error, s.errorVars) : t('err.loadFailed'));
        break;
      case 'idle':
        html = wasConnected ? disconnectedPage(t, ctx) : stoppedPage(t, ctx);
        break;
      default:
        html = loadingPage(t, ctx);
    }
    panel.webview.html = html;
  }

  // —— 装配：webview 消息 + 状态订阅 + 生命周期 ——
  panel.webview.onDidReceiveMessage((msg: PanelMessage) => onMessage(msg));
  // 状态变化时重绘（manager 与侧边栏共享）
  const unsub = manager.onChange(() => render());
  panel.onDidDispose(() => unsub());
  // 面板可见性无需额外监听，injectComposer 直接读 panel.active
  const vis = panel.onDidChangeViewState(() => {
    // no-op
  });
  panel.onDidDispose(() => vis.dispose());

  if (!openedOnce) {
    openedOnce = true;
    deps.onFirstOpen?.();
  }
  render();
  // 打开即确保服务运行
  void manager.ensureRunning();

  return {
    panel,
    /** 注入 composer：仅当面板可见（active）时投递 */
    injectComposer: (text: string): boolean => {
      if (panel.active !== true) return false;
      void panel.webview.postMessage({ type: 'bridgeInjectComposer', text });
      return true;
    },
  };
}
