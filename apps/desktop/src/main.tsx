import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import { initI18n } from './i18n'
import { installSchemeFetch } from './lib/scheme-fetch';
import { WindowControls } from './components/WindowControls';
import './index.css';

// 桌面端本地资源桥：FilePreviewPanel/fileDownload 等组件用原生 fetch 拉 sp-file/sp-run URL，
// 必须在渲染前安装（本地文件/预览/下载都走它）。
installSchemeFetch();

/** 数据目录惰性解析（写崩溃日志用；失败置空 = 放弃落盘，不影响页面错误展示） */
let dataDirP: Promise<string> | undefined;
function resolveDataDir(): Promise<string> {
  if (!dataDirP) {
    dataDirP = invoke<{ data_dir: string }>('paths')
      .then((p) => p.data_dir)
      .catch(() => '');
  }
  return dataDirP;
}

/** 页面级异常持久化：写 data_dir/logs/page-error-<ts>.log（经 IPC，进程 CWD 不可控，不再用相对路径） */
async function persistPageError(msg: string) {
  try {
    const dir = await resolveDataDir();
    if (!dir) return;
    const dirs = `${dir}\\logs`;
    await invoke('fs_mkdir', { path: dirs }).catch(() => undefined);
    await invoke('fs_write_text', {
      path: `${dirs}\\page-error-${Date.now()}.log`,
      content: JSON.stringify({ status: 'page-error', ts: new Date().toISOString(), error: String(msg) }),
    });
  } catch {
    /* 落盘失败不阻断错误展示 */
  }
}

/** 全局错误显示：任何 JS 异常都写到页面（白屏排查用），并异步经 IPC 落盘到数据目录 */
function showError(msg: string) {
  const el = document.getElementById('root');
  if (el) {
    el.innerHTML = `<pre style="padding:16px;font:12px monospace;color:#c00;white-space:pre-wrap">${String(msg)}</pre>`;
  }
  void persistPageError(msg);
}

/** 浏览器把「ResizeObserver 这一轮的通知没送完」也报成 `error` 事件，可它**不是脚本异常**：
 *  某一帧里 RO 的回调改了布局，浏览器发现还有变更没送出去，于是中断这一轮、把剩下的留到下一帧
 *  （消息原文就是「completed with undelivered notifications」）。页面没有任何东西坏掉，只是那一帧
 *  多绕了一圈；规范与各家实现都建议忽略它，Chrome 另有一条同义的 "limit exceeded"。
 *
 *  **放过它 ≠ 它没用**：它一出现就说明某个 RO 的回调在同步写布局（本项目里画布上每张图都是
 *  `EChart`，它的 RO 回调从前直接 `chart.resize()`；左栏搜索框又每敲一个字就改一次整张网格的宽）。
 *  真出问题要去修那两处，别在这儿捂着——这里放过的唯一理由是**不能因为一句浏览器提示就把整页
 *  清成红字**（`showError` 会把 `#root` 换掉，用户看到的就是「报错」+ 界面全没了，日志里还跟着
 *  一串 React 删不掉孩子的 `removeChild` 二次异常）。 */
const BENIGN_ERROR = /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)\.?$/;

/** **我们自己的业务错误不该把整页换掉**。
 *
 *  带机器码的错误（`FILE.NOT_FOUND` / `QUOTA.*` …）是"**这一次操作没成**"，
 *  不是脚本坏了：用户该看到一句提示、界面还在，而不是连界面都没了。
 *
 *  这类错误照旧**落盘 + 打 console**（排查不受影响），只是不再上屏替换 root。 */
function isBusinessError(reason: unknown): boolean {
  const code = (reason as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*\.[A-Z0-9_]+$/.test(code);
}

/** 两句监听共用的出口：**良性提示在这里挡下**，业务错误只落盘不上屏，其余照旧上屏 + 落盘 */
function reportError(msg: string, reason?: unknown) {
  if (BENIGN_ERROR.test(String(msg))) return;
  if (isBusinessError(reason)) {
    console.error('[business-error]', msg);
    void persistPageError(msg);
    return;
  }
  showError(msg);
}

window.addEventListener('error', (e) => reportError(e.error?.stack ?? e.message, e.error));
// 拒绝原因可能是任意值：Error 要取 stack —— String(reason) 只剩一行 message，栈一丢就没法定位
window.addEventListener('unhandledrejection', (e) => reportError(e.reason?.stack ?? String(e.reason), e.reason));

const root = ReactDOM.createRoot(document.getElementById('root')!);

// 立即渲染品牌加载屏（logo 居中 + 周围旋转动画环），避免语言包未加载导致的白屏；
// 顶栏内置窗口控制（decorations:false 无原生标题栏）：加载期间窗口即可拖动/最小化/最大化/关闭。
root.render(
  <div className="app-splash">
    <div className="app-splash-bar" data-tauri-drag-region>
      <div className="app-splash-bar-brand">
        <img src="/logo.png" alt="工位搭子" className="app-splash-bar-logo" />
        <span>工位搭子</span>
      </div>
      <WindowControls />
    </div>
    <div className="logo-loading-ring">
      <img src="/logo.png" alt="工位搭子" className="logo-loading-logo" />
    </div>
  </div>,
);

initI18n()
  .then(() => {
    if (!location.hash || location.hash === '#') location.replace('#/');
    root.render(
      <React.StrictMode>
        <HashRouter>
          <App />
        </HashRouter>
      </React.StrictMode>,
    );
  })
  .catch((e) => showError(`i18n 初始化失败: ${e?.message ?? e}`));
