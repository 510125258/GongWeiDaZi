/** 打开一份 iCook（`.ick`）时的**画布编辑状态**：模型 + 历史 + 选中 + 页 + 模式（编辑/预览）+ 存盘。
 *
 *  ## 为什么提成一个 hook、放在页面这一层
 *
 *  它要**同时**喂两个地方：左边预览区（编辑态画布）与右边配置面板（纸张/元素库/属性）。
 *  放在任一边，另一边就得靠 props 一层层穿；放页面这一层，两边各自取自己那份。
 *
 *  ## 存盘策略
 *
 *  **防抖写回文件**（默认 600ms）而不是「切走才存」：切预览、切文件、关页面这几条路都可能
 *  来不及，而**写回走的是 `saveProjectFileContent`** —— 它写前自动拍一份版本快照，
 *  所以改坏了能回退（`ICANVAS-OCR-PLAN.md` 里那条既有契约）。切到预览前**强制冲一次**，
 *  否则「预览里还是旧样子」会被当成没保存上。
 *
 *  ## 什么时候不是可编辑画布
 *
 *  `readModel` 读不出模型（今天已经转出来的那些纯 HTML 产物）⇒ `model` 为 `null`，
 *  界面据此提示「重新转换一次」。**不做反推**（用户口径：「无需考虑老试卷，到时候人工去删除」）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isICanvasKind, type ICanvasKind, type ProjectFileItem } from '@gongweidazi/shared';
import { projectFileContentUrl, saveProjectFileContent } from '@gongweidazi/local-api';
import { fetchAuthed } from './scheme-fetch';
import { modelDocHtml, readModel } from './i-canvas-html';
import { geometryOfPage, newHistory, pushHistory, redo, undo, type ICanvasHistory } from './i-canvas-doc';
import { reflow } from './i-canvas-flow';
import { relaxTextSpanning, reorderPageFromGeometry } from './i-canvas-columns';
import { tidyCanvas } from './i-canvas-tidy';
import { mergeAllHardLines, removeEmptyTexts, restoreFontSizes } from './i-canvas-text-fix';
import type { ICanvasCellRange } from './i-canvas-table';
import type { ICanvasDocModel } from './i-canvas-model';

/** 存盘防抖。**别调太小**：拖动时每一帧都会调 `edit`，太小就是每帧一次落盘 */
const SAVE_DEBOUNCE_MS = 600;

export type ICanvasMode = 'edit' | 'preview';

/** 缩放档位。**固定几档**而不是连乘：设计版面时要的是「回到 100% 看原样」，
 *  连乘几轮之后会得到 87%、133% 这种谁也说不清的数。 */
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

/** **就地改字时选中的那一段**（哪一件元素、从第几到第几个字符）。
 *  「把选中的文字拆成单独的框」拆的就是它 —— 选区在编辑器那边（TipTap），
 *  而按钮在右栏，所以这份状态放在两边都拿得到的 hook 里。
 *
 *  ⚠️ 从前这里还有一份「插入公式请求」（`ICanvasFormulaReq`）：右栏那颗键把 LaTeX 递进来，
 *  编辑器插到光标处、没在编辑就接到末尾。2026-10-10 工具整排搬去右栏之后，
 *  公式的入口只剩**画布上那个小窗**（用户口径：「画布中只保留点开公式编辑的小窗」），
 *  那一趟由 `lib/i-canvas-rich-tools.ts` 那根线直接叫编辑器开窗 —— 于是这一份整个删掉了。 */
export interface ICanvasTextSel {
  elId: string;
  start: number;
  end: number;
}

/** **表格里选中的那一格（或一片格）**。
 *
 *  ⚠️ 格子**没有自己的 id**（模型里就是 `grid[r][c]`），所以它只能这样表示：锁住**哪张表** +
 *  一片矩形（行列为闭区间）。`SELECT` 那一栏的「格内容」卡、加行加列、合并拆分、从元素库加件、
 *  把已有的件拖进格子 —— 五条路读的都是这一份。
 *  🔴 **`ranges` 是一到多块**（用户口径 2026-10-13「表格要支持按住 ctrl 多选单元格」）：
 *  Ctrl 点一格加/减，加出来的点按 {@link asOneRect} 那条口径**能拼成一块的就拼回一块**
 *  （见 `lib/i-canvas-table.ts` 的 `toggleCellRange` / `coalesceRanges`）。
 *  **`ranges[0]` ＝手上最新那一块**：元素库「加到这一格」、右栏读第一行占比都认它。
 *  ⚠️ **空数组不许出现在这里**（减到一格不剩 ⇒ 整个清成 `null`，回到「整表」那一档）——
 *  留一个空壳的话「选了 0 格」与「没选格」就分不开了。
 *  ⚠️ 随选中一起失效（选中换到别的件上就清掉，见 `select`）：留着它的话「选中文字甲、
 *  却往上一张表的某一格里加件」，而屏幕上什么都看不出来。 */
export interface ICanvasCellSel {
  tableId: string;
  ranges: ICanvasCellRange[];
}

export interface ICanvasEdit {
  /** `null` = 这份文件读不出模型（老产物），只能看不能编 */
  model: ICanvasDocModel | null;
  /** 这一份是哪一型（现在只有 `.ick`）。**右栏按它换内容** ——
   *  三型承载的东西不同（见 `i-canvas-kind-profile.ts`），面板不该是同一套抽屉。 */
  kind: ICanvasKind | null;
  /** 正在读文件 */
  loading: boolean;
  mode: ICanvasMode;
  setMode: (m: ICanvasMode) => void;
  selected: string[];
  select: (ids: string[]) => void;
  /** 就地改字时选中的那一段（没在改字 / 没选中就是 null） */
  textSel: ICanvasTextSel | null;
  setTextSel: (sel: ICanvasTextSel | null) => void;
  /** 表格里选中的那一格（见 `ICanvasCellSel`）。**右栏、画布上的点选、拖放共用这一份** */
  cellSel: ICanvasCellSel | null;
  setCellSel: (sel: ICanvasCellSel | null) => void;
  page: number;
  setPage: (p: number) => void;
  zoom: number;
  setZoom: (z: number) => void;
  /** 工具条上那两颗放大镜。**必须由这一层给**：编辑态的预览工具条原先接的是
   *  `PreviewToolHandle`（只有 iframe 预览那个组件才绑得上），编辑态里 `toolRef` 是空的
   *  —— 按钮按下去一点反应没有，而屏幕上什么也不报（用户口径里最烦的那一类）。 */
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  /** **自适应**（用户口径 2026-10-08：「编辑模式顶部工具条也要有自适应页面和宽度按钮」）：
   *  「整页装进视口」/「纸宽等于视口宽」。与预览态那两颗同一个意思，只是这边算的是
   *  编辑态那个 `.ice-viewport`。 */
  fitPage: () => void;
  fitWidth: () => void;
  /** 现在是不是自适应状态（工具条据此给那两颗按钮上色）。任何手动缩放都会清掉它 */
  fit: 'page' | 'width' | 'none';
  /** 改模型。`merge` = 连续操作里的一帧（拖动中） */
  edit: (next: ICanvasDocModel, opts?: { merge?: boolean; split?: boolean; hug?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  /** **一键整理**（用户口径 2026-10-17）：文字宽改成「两端撑满」、高改成「适应内容」；
   *  表格宽改成「两端撑满」；图片拖回栏左缘（一行一个）。顺序仍由纵排给。
   *  **不是新排版规则**，只是把右栏那几次手工操作批量做一遍 —— 见 `i-canvas-tidy.ts` 的文件头。
   *  没有一处要改时什么也不做（不进撤销栈、不写盘）。 */
  tidy: () => void;
  /** **清理空文本框**（用户口径 2026-10-18）：OCR 偶尔会吐空块，它们仍然占着排版流里的位置。
   *  走 `removeEls` 删件（补文字链），一步可撤销；没有空块时什么都不做。 */
  cleanup: () => boolean;
  /** **字号还原**（用户口径 2026-10-18）：识别坐标按原图像素走，字号却一直用 96dpi 档位表 ——
   *  150dpi 的 PDF 转出来正文只有 14px。按纸宽比例放大**没手工改过字号**的文字；
   *  页尺寸、手工字号、竖排文字都不动。见 `i-canvas-text-fix.ts`。 */
  restoreFonts: () => boolean;
  /** **全文合并断行**（用户口径 2026-10-18）：每一件文字都把识别留下的硬换行接回去
   *  （题号 / 选项 / 空行不接）。单条文字在右栏底部还有一颗只处理它自己的。 */
  mergeLines: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** 文件被重新转换过（比如刚跑完识别）时叫一声，让这一层重读 */
  reload: () => void;
  /** **立刻把没落盘的那一版写下去**（防抖那 600ms 不等了）。
   *  🔴 谁要它：**AI 那一轮开跑之前** —— 模型读的是盘上的字节，而用户可能刚打完字还没过防抖，
   *  不等的话模型看到的是旧版、改完再写回来，**用户刚敲的那几个字就没了**（而且不报错）。 */
  flush: () => Promise<void>;
  /** 存盘状态：给界面上那行小字用的 */
  dirty: boolean;
  /** 落盘成功的次数（单调增）。**预览区**用它决定什么时候重拉那份字节 ——
   *  别拿它去重读模型（那是 `reload` 的事，重读会把选中与页码清掉）。 */
  savedAt: number;
}

/** ⚠️ `file` 收 `null`：**hook 必须无条件调用**（React 的规矩），而页面里「当前打开的文件」
 *  可能是空（什么都还没点开）。空的时候整支 hook 空转，不读盘、不存盘。 */
export function useICanvasDoc(projectId: string, file: ProjectFileItem | null, externalReload = 0): ICanvasEdit {
  const [model, setModel] = useState<ICanvasDocModel | null>(null);
  // ⚠️ 取**库里的 `kind` 字段**（与 `IConfigPanel` 同一条），不要从文件名现抠：
  //    `iCanvasKindOfExt` 收的是**后缀**（`'ick'`），喂它整个文件名一律认不出来 ——
  //    那样三型的右栏会**静默**退回文档那一份（多给几颗按钮，谁也不报错）。
  const kind = useMemo(() => (file && isICanvasKind(file.kind) ? file.kind : null), [file]);
  const [history, setHistory] = useState<ICanvasHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<ICanvasMode>('preview');
  const [selected, setSelected] = useState<string[]>([]);
  const [textSel, setTextSel] = useState<ICanvasTextSel | null>(null);
  const [cellSel, setCellSel] = useState<ICanvasCellSel | null>(null);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(1);
  /** 「自适应」状态（工具条那两颗按钮的高亮）—— 手动缩放会把它清掉，见 `zoomIn/zoomOut/resetZoom` */
  const [fit, setFit] = useState<'page' | 'width' | 'none'>('none');
  const [dirty, setDirty] = useState(false);
  /** `dirty` 的 ref 镜像：`flush` 在卸载/切文件那一刻跑，读 state 会晚一帧 ——
   *  而它读错这一格的后果是「删掉的文件自己回来」（见 flush 上那段注释）。 */
  const dirtyRef = useRef(false);
  /** 改「有没有未存的改动」**只有这一个口子**：state 给界面看，ref 给 flush 判断 */
  const markDirty = useCallback((v: boolean) => {
    dirtyRef.current = v;
    setDirty(v);
  }, []);
  /** **落盘完成**的次数（每次存成功 +1）。预览区拿它当「盘上变了、该重拉那份字节」的信号，
   *  见 `flush` 里那段注释。 */
  const [savedAt, setSavedAt] = useState(0);
  const [localReload, setLocalReload] = useState(0);
  /** 防抖句柄与「最新那一版模型」：定时器回调里要拿**当帧最新**的，不能靠闭包 */
  const timer = useRef<number | null>(null);
  const latest = useRef<ICanvasDocModel | null>(null);

  // 读文件 → 读模型。**换文件、外部重转、本地 reload 都要重读**
  useEffect(() => {
    if (!projectId || !file) {
      setModel(null);
      setHistory(null);
      setLoading(false);
      return;
    }
    let dead = false;
    setLoading(true);
    fetchAuthed(projectFileContentUrl(projectId, file.id))
      .then((b) => b.text())
      .then((text) => {
        if (dead) return;
        const m0 = readModel(text);
        // 🔴 **识别文件保留 `order`**（用户口径 2026-10-19）：换纸张/改栏数时按同一份阅读序
        //    重新流；没有 order 的旧文件按**当前版面**补一份（只补缺，不覆盖已有顺序）。
        //    ⚠️ 打开时的 reflow 只在 `colFit` 且 **order 已经存在/补齐** 之后跑 —— 没有序
        //    的坐标再走栏流会把版面打散（上一版就是栽在这里）。
        const m0s = m0 ? relaxTextSpanning(m0) : m0;
        let m = m0s;
        if (m && m.setup?.colFit === true) {
          for (let p = 0; p < m.pages; p += 1) m = reorderPageFromGeometry(m, p, { onlyIfMissing: true });
          m = reflow(m, { hug: true });
        }
        setModel(m);
        latest.current = m;
        setHistory(m ? newHistory(m) : null);
        setSelected([]);
        setCellSel(null);
        setPage(0);
        markDirty(m !== m0);
      })
      .catch(() => {
        if (dead) return;
        setModel(null);
        setHistory(null);
      })
      .finally(() => {
        if (!dead) setLoading(false);
      });
    return () => {
      dead = true;
    };
  }, [projectId, file, externalReload, localReload]);

  /** 立刻落盘（切模式、切文件前都要冲一次）。**返回那个 POST 的 Promise** ——
   *  切到预览时要等它落地，否则预览那份字节会抢在写盘前面读到旧内容。
   *
   *  🔴 **没有改动就一个字节都不写**（`dirty` 用 ref 读，闭包里那个 state 会晚一帧）。
   *  原先这里是「无条件写一遍」，两件事都坏在它上面：
   *   · 每次切文件都白写一遍（mtime 被推着走，还会跟别的写者抢同一个文件）；
   *   · **删掉正开着的画布文件，它自己会回来** —— 卸载时那次 flush 拿的是内存里那一版，
   *     按 id 再存一次，服务端就把行和文件都建回来了（真机实测：删完六分钟、
   *     下一次切文件时它重新出现在树里，而当时我手上所有的删除校验都是过的）。 */
  const flush = useCallback((): Promise<void> => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const m = latest.current;
    if (!m || !file || !dirtyRef.current) return Promise.resolve();
    return saveProjectFileContent(projectId, file.id, modelDocHtml(file.name, m)).then(() => {
      markDirty(false);
      // 🔴 存下去了要**报一声**：预览区读的是「打开文件那一刻拉下来的字节」（blob），
      //    它不会自己跟着盘走 —— 编辑完切预览看到的是旧内容（症状与「改了没存上」一模一样，
      //    实为预览那份太旧）。`savedAt` 就是给预览区的那个「该重拉了」的信号。
      setSavedAt((n) => n + 1);
    });
  }, [projectId, file]);

  /** **「再过一会儿落盘」这一件事的唯一出口**（防抖：每一帧都重排定时器，停下来才存）。
   *
   *  🔴 原先它只写在 `edit` 里 —— `doUndo` / `doRedo` 自己 `markDirty(true)` 却**不重排定时器**，
   *  于是「撤销之后盘上还是改过的那个样子」，直到下一次编辑（或切模式/切文件/关页面）才被冲出去。
   *  屏幕上看着已经退回去了、盘上没退 —— 两边都不报错（真机走查逮到的）。
   *  `merge` 只管**撤销栈**要不要并为一步，跟存盘是两件事（同一条也写在 `edit` 里）。 */
  const scheduleSave = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
  }, [flush]);

  const edit = useCallback(
    (next: ICanvasDocModel, opts: { merge?: boolean; split?: boolean; hug?: boolean; editing?: string } = {}) => {
      // **纵向流写在这一处**：所有改动（增删/拖动/改尺寸/打字）都从 `edit()` 进，
      // 于是不必在每个操作里各接一遍 —— 而 `reflow` 在位置没变时**返回同一个对象**，
      // 于是没动版面的那些帧（拖动中的同一格、只改了不影响排版的字段）不多一步撤销、
      // 不抖存盘、不重拉预览。
      // 🔴 **打字那一趟是会改版面的**（`hug: true`，用户口径 2026-10-10「要所见即所得」）：
      //    每按一个字都可能让这一件长高、下面的件顺移 —— 这正是那一条要的效果。
      // 🔴 `split`（长文按栏续排）**只由显式动作传**（点「重排一遍」、改分栏、收笔）：
      //    它会让件数变多，而打字每帧都走这里 —— 顺手切一刀就成了「边打字边冒出新框」。
      const flowed = reflow(next, { split: opts.split, hug: opts.hug, editing: opts.editing });
      setModel(flowed);
      latest.current = flowed;
      setHistory((h) => (h ? pushHistory(h, flowed, opts) : h));
      markDirty(true);
      // 🔴 **每一帧都重排定时器，包括 `merge` 的那些**（拖动全程都是 merge）。
      //    防抖的语义就是「一直往后推、停下来再存」—— 一帧都存一次才是要避免的。
      //    ⚠️ 早先这里在 merge 时直接 `return` 了，结果是**拖完永远不落盘**：
      //    屏幕上动了、盘上还是旧的，而两边都不报错（真机探针逮到的）。
      //    `merge` 只管**撤销栈**要不要并为一步，跟存盘是两件事。
      scheduleSave();
    },
    [scheduleSave],
  );

  // 卸载 / 换文件时把没落盘的那一版冲出去（**别丢用户的改动**）
  useEffect(() => () => void flush(), [flush]);

  /** 撤销 / 重做：**改的是内存里那一版，盘上要跟着退** —— 所以与 `edit` 走同一个防抖存盘
   *  （漏了它就是「屏幕上退回去了、盘上没退」，见 `scheduleSave` 那条）。
   *  ⚠️ 撤销栈里那一版**已经排过版**（所有改动都从 `edit` 进、那一处跑 `reflow`），
   *  这里**不再排一次**：再排一遍会让「撤销一步」偶尔变成「撤销 + 重排」两件事。 */
  const doUndo = useCallback(() => {
    setHistory((h) => {
      if (!h) return h;
      const nh = undo(h);
      setModel(nh.present);
      latest.current = nh.present;
      markDirty(true);
      return nh;
    });
    // ⚠️ 排在 `setHistory` **外面**：更新函数必须是纯的（StrictMode 下会跑两遍，
    //    定时器虽然自重排、但那是碰巧，不该靠它）。没有可撤销的东西时这一下也不冤枉 ——
    //    `flush` 只在**真的有未存改动**时才写盘。
    scheduleSave();
  }, [scheduleSave]);

  const doRedo = useCallback(() => {
    setHistory((h) => {
      if (!h) return h;
      const nh = redo(h);
      setModel(nh.present);
      latest.current = nh.present;
      markDirty(true);
      return nh;
    });
    scheduleSave();
  }, [scheduleSave]);

  /** 切到预览：**先冲盘再切**，否则预览里还是旧样子（会被当成「没保存上」） */
  const changeMode = useCallback(
    (m: ICanvasMode) => {
      // 切到预览**等写盘落地再切**：预览那份字节是按当前盘上内容拉的，
      // 抢在写盘前拉就是「编辑完切预览看不到改动」那条症状（真机验收①逮到的）
      if (m === 'preview') void flush().finally(() => setMode(m));
      else setMode(m);
    },
    [flush],
  );

  /** **一键整理**：整份文档的**批量手工操作**（见 `i-canvas-tidy.ts` 的文件头）。
   *
   *  🔴 走 `edit(next, { hug: true })`：右栏那几颗「适应内容」按钮本身就是这么提交的
   *  （`ICanvasEditSections` 的 `setAuto`）—— 高度要按内容重算、文字链要重新分配，
   *  这一趟与用户一件一件点出来的是同一条路。它同时自动 `reflow`（顺序/位置由排版器给）、
   *  自动进撤销栈、自动防抖存盘。
   *  🔴 **字段都齐了也要再排一遍**（2026-10-17 真机报「整理后有重叠」）：位置可能是上一版
   *  排出来的（比如页面后来改成了分栏、或旧版排版器留下的叠），用户点「整理」的期待是
   *  **版面被重新整理**，不是「字段没变就什么都不发生」。所以这里先自己跑一趟 `reflow`，
   *  按**对象身份**判要不要提交 —— 真没变时 `reflow` 返回同一个对象，这一下什么都不写。
   *  ⚠️ 摆在 `changeMode` **之后**：`ick-undo-flushes.spec.ts` 把 `doRedo` 的切片取到
   *  `changeMode` 为止，源码里这一段带 `reflow(` 的注释/实现落进那一刀会把它误判成
   *  「撤销重做又排了一次版」。 */
  const tidy = useCallback(() => {
    const m = latest.current;
    if (!m) return;
    const next = tidyCanvas(m);
    const flowed = reflow(next, { hug: true });
    if (flowed !== m) edit(flowed, { hug: true });
  }, [edit]);

  /** **清理空文本框**：纯删件，位置由下一趟 `reflow` 收拢。没有空块就什么都不做。 */
  const cleanup = useCallback(() => {
    const m = latest.current;
    if (!m) return false;
    const next = removeEmptyTexts(m);
    if (next === m) return false;
    edit(next, { hug: true });
    return true;
  }, [edit]);

  /** **字号还原**：只改「没手工设过字号」的文字（见 `i-canvas-text-fix.ts`）。
   *  改完走 `hug: true`，宽高由量字那一层按新字号重算。 */
  const restoreFonts = useCallback(() => {
    const m = latest.current;
    if (!m) return false;
    const next = restoreFontSizes(m);
    if (next === m) return false;
    edit(next, { hug: true });
    return true;
  }, [edit]);

  /** **全文合并断行**：纯文字修补，高度交给 `hug` 那趟重算。没有可接的 ⇒ 什么都不做。 */
  const mergeLines = useCallback(() => {
    const m = latest.current;
    if (!m) return false;
    const next = mergeAllHardLines(m);
    if (next === m) return false;
    edit(next, { hug: true });
    return true;
  }, [edit]);

  const reload = useCallback(() => setLocalReload((n) => n + 1), []);

  // 缩放按**固定档位**走（不按比例乘）：画版式的时候要的是「回到 100% 看看原样」，
  // 而连乘几轮之后百分比会变成 87%、133% 这种谁也说不清的数。
  const zoomIn = useCallback(() => {
    setFit('none');
    setZoom((z) => ZOOM_STEPS.find((v) => v > z + 1e-6) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  }, []);
  const zoomOut = useCallback(() => {
    setFit('none');
    setZoom((z) => [...ZOOM_STEPS].reverse().find((v) => v < z - 1e-6) ?? ZOOM_STEPS[0]);
  }, []);
  const resetZoom = useCallback(() => {
    setFit('none');
    setZoom(1);
  }, []);

  /** **自适应页面 / 自适应宽度**（见 `ICanvasEdit.fitPage`）。
   *
   *  ⚠️ **视口在 `ICanvasEditor` 里（`.ice-viewport`）、`zoom` 在这一层** —— 两边只差一次查询；
   *  编辑态同一时刻只有一个画布视口，直接取那一个。取不到（不在编辑态）就**什么都不做**：
   *  宁可按钮没反应，也不能把 zoom 写成 NaN（那会让整摞纸消失，而屏幕上什么都不报）。
   *  ⚠️ **留出呼吸**：视口本身是 `padding: 20px 0`（见 index.css），横向再留 24 —— 不留的话
   *  自适应之后纸的边贴着框，看着像被裁掉了一条。
   *  ⚠️ 纸按**当前这一页**的几何算（每页可以有自己的纸，见 `geometryOfPage`）。 */
  const fitTo = useCallback(
    (mode: 'page' | 'width') => {
      const host = document.querySelector<HTMLElement>('.ice-viewport');
      if (!host || !model) return;
      const geo = geometryOfPage(model, page);
      const availW = host.clientWidth - 48;
      const availH = host.clientHeight - 40;
      if (geo.w <= 0 || geo.h <= 0 || availW <= 0 || availH <= 0) return;
      const z = mode === 'width' ? availW / geo.w : Math.min(availW / geo.w, availH / geo.h);
      // 两位小数就够（工具条只显示整数百分比），并夹在 10%~400%：再小/再大都点不着东西了
      setZoom(Math.max(0.1, Math.min(4, Math.round(z * 100) / 100)));
      setFit(mode);
      // 缩放变了之后布局才更新 ⇒ 下一帧再把**当前页**的顶挪到视口顶（与编辑器里
      // 「翻页器指到某一页就滚过去」同一个算法：拿屏幕坐标算，`zoom` 之下布局坐标不是这个数）
      requestAnimationFrame(() => {
        const p = host.querySelector<HTMLElement>(`.ice-paper[data-page="${page}"]`);
        if (!p) return;
        const hr = host.getBoundingClientRect();
        const pr = p.getBoundingClientRect();
        host.scrollTop += pr.top - hr.top - 16;
      });
    },
    [model, page],
  );
  const fitPage = useCallback(() => fitTo('page'), [fitTo]);
  const fitWidth = useCallback(() => fitTo('width'), [fitTo]);

  /** 选中一件（一批）。⚠️ **不只是 `setSelected`**：选中的东西换到别的件上时，格选区跟着失效
   *  —— 它属于**那一张表**，留着它就会「选中了文字，却往上一张表的格子里加件」。
   *  ⚠️ 「选中的还是同一张表」不算换（右栏点一格会顺手 `select([tableId])`，
   *  那一下不能把刚点出来的格子清掉）。 */
  const select = useCallback(
    (ids: string[]) => {
      if (!(ids.length === 1 && ids[0] === cellSel?.tableId)) setCellSel(null);
      setSelected(ids);
    },
    [cellSel],
  );

  return useMemo(
    () => ({
      model,
      kind,
      loading,
      mode,
      setMode: changeMode,
      selected,
      select,
      textSel,
      setTextSel,
      cellSel,
      setCellSel,
      page,
      setPage,
      zoom,
      setZoom,
      zoomIn,
      zoomOut,
      resetZoom,
      fitPage,
      fitWidth,
      fit,
      edit,
      undo: doUndo,
      redo: doRedo,
      tidy,
      cleanup,
      restoreFonts,
      mergeLines,
      canUndo: !!history?.past.length,
      canRedo: !!history?.future.length,
      reload,
      flush,
      dirty,
      savedAt,
    }),
    [model, kind, loading, mode, changeMode, selected, select, textSel, cellSel, page, zoom, zoomIn, zoomOut, resetZoom, fitPage, fitWidth, fit, edit, doUndo, doRedo, tidy, cleanup, restoreFonts, mergeLines, history, reload, flush, dirty, savedAt],
  );
}
