/**
 * **预览前的体量预检**：文档太"重"就别送去渲染引擎了。
 *
 * 为什么要有它（用户 2026-10-04：预览一份自动生成的成绩分析报告"打开就卡死"）：
 * `@silurus/ooxml` 给"取段落"配的缓存**每个对象只留 2 条**，未命中全局计数、超过 25000 就抛
 * `NON_CONVERGENCE`。段落极多的文档上，它在抛错**之前**会先把「部分排版」不停地推回主线程——
 * 实测（无头 Edge，同一份 11985 段的文档）：约 **15 秒**里主线程被堵住，然后才报错。
 * 报错文案现在已经是人话了（见 `preview-error.ts`），但那十几秒的卡顿还在。
 * 所以在**送去渲染之前**先量一下体量：**当场**说"这份太大预览不了"，不用等它跑完。
 *
 * 标定（本机实测）：正常文档 **210 段**；出问题那份 **11985 段**。差 57 倍，
 * 阈值取 **3000** —— 离两头都留足余量（`DOCX_PARAGRAPH_LIMIT` 一个常量，不合手直接调）。
 *
 * ⚠️ **一律 fail open**：解压/解析出任何意外都返回 `null`（＝"量不出来，照常预览"）。
 *    预检只是省一次卡顿，绝不能因为它自己出问题就把本来能预览的文档挡在门外。
 */

/** 段落数上限（超过就不送渲染引擎）。按上面那组实测标定，不合手直接调这一个数。 */
export const DOCX_PARAGRAPH_LIMIT = 3000

/** **截取预览**时保留的段落数。**按"大约几页"倒推的**：
 *  实测 1660 段 ≈ 7 页（约 237 段/页），10 页 ≈ **2400 段**（用户口径 2026-10-04：「改成10页」）。
 *  截完还会多一段提示；Rust 那边"加进来会超就不加"，所以落库的段落数不会超这个值。
 *  想改页数就改这一个数（大 → 看得多但慢，小 → 快但少）。 */
export const PREVIEW_SLICE_PARAGRAPHS = 2400

/** **行数**上限（xlsx 那条路）。为什么 xlsx 也要拦（实测，不是照搬 docx）：
 *  10000 行 × 12 列的工作簿喂给同一个引擎，**80 秒没有任何反应**（也没报错）——
 *  它从引擎的资源策略底下溜过去了，然后开始磨；而 30000 行那份反而 2.3 秒就被干净拒绝。
 *  能卡住的就得拦。阈值取 3000（**偏保守**：宁可把本来能渲染的大表截一段，
 *  也不要让它有机会卡住用户）。 */
export const XLSX_ROW_LIMIT = 3000

/** xlsx 截取后保留多少行：**直接等于门槛**。
 *
 *  用户口径（2026-10-04）：「大于 3000，只显示前 3000 行吧」——对，这就是自洽的：
 *  门槛的**含义**本来就是"引擎吃 3000 行以内没问题"，那留下来的当然也应该是 3000 行。
 *  我原来多切一刀到 1000，是白丢两千行（没有任何依据）。
 *  派生自 `XLSX_ROW_LIMIT` 而不是再写一个数，省得两个数以后各走各的。 */
export const PREVIEW_SLICE_ROWS = XLSX_ROW_LIMIT

/** 只在 `word/document.xml` 里数段落。
 *
 *  ⚠️ 不能简单数 `<w:p`——`<w:pPr>` / `<w:pStyle>` 也都以它开头，会把数字**翻一倍**
 *  （实测那份 11985 段会被数成 23997）。只认 `<w:p>` 与 `<w:p `（带属性）两种收尾。 */
export function countDocxParagraphs(xml: string): number {
  let n = 0
  let i = 0
  for (;;) {
    const at = xml.indexOf('<w:p', i)
    if (at < 0) return n
    const next = xml[at + 4]
    if (next === '>' || next === ' ' || next === '\t' || next === '\n' || next === '\r') n += 1
    i = at + 4
  }
}

/** zip 里 `word/document.xml` 那条的**本地头**位置与压缩数据起点。
 *  找到 `PK\x03\x04` 之后跟着的文件名；名字在本地头里是**明文**，所以直接扫名字即可。 */
function findEntry(bytes: Uint8Array, name: string): { method: number; dataStart: number } | null {
  const target = new TextEncoder().encode(name)
  const sig = [0x50, 0x4b, 0x03, 0x04]
  outer: for (let i = 0; i + 30 + target.length < bytes.length; i++) {
    // 先对齐到本地头签名
    if (bytes[i] !== sig[0] || bytes[i + 1] !== sig[1] || bytes[i + 2] !== sig[2] || bytes[i + 3] !== sig[3]) continue
    const nameLen = bytes[i + 26] | (bytes[i + 27] << 8)
    if (nameLen !== target.length) continue
    for (let k = 0; k < target.length; k++) if (bytes[i + 30 + k] !== target[k]) continue outer
    const method = bytes[i + 8] | (bytes[i + 9] << 8)
    return { method, dataStart: i + 30 + nameLen + (bytes[i + 28] | (bytes[i + 29] << 8)) }
  }
  return null
}

/** 通用：把 `entryName` 那条解出来、边解边用 `count` 数，**够了就停**。
 *  量不出来返回 `null`（调用方 fail open）。docx 与 xlsx 两条路共用它。 */
async function countInEntry(
  bytes: ArrayBuffer,
  entryName: string,
  count: (text: string) => number,
  limit: number,
): Promise<number | null> {
  try {
    const u8 = new Uint8Array(bytes)
    const entry = findEntry(u8, entryName)
    if (!entry) return null
    if (entry.method === 0) {
      const end = Math.min(u8.length, entry.dataStart + 8 * 1024 * 1024)
      return count(new TextDecoder().decode(u8.subarray(entry.dataStart, end)))
    }
    if (entry.method !== 8) return null // 不认识的压缩方式（bzip2 等）→ 量不出来
    if (typeof DecompressionStream === 'undefined') return null
    const stream = new Blob([u8.subarray(entry.dataStart)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    const reader = stream.getReader()
    const dec = new TextDecoder()
    let text = ''
    let seen = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += dec.decode(value, { stream: true })
      seen = count(text)
      if (seen > limit) {
        // ⚠️ **别 await 这个 cancel**：它在 WebView2 上会抛（`Compressed input was truncated`，
        // 因为流没读完就掐），抛出去会被外层 catch 吞成 `null` —— 于是预检在**真机上静默失效**。
        // 它只是收尾，失败了也不该丢掉已经数出来的结论。
        void reader.cancel().catch(() => {})
        return seen
      }
    }
    return seen
  } catch {
    return null // fail open：预检自己出错绝不能把本来能预览的文档挡在门外
  }
}

/** 这份 docx 有多少段落；量不出来返回 `null`。 */
export function docxParagraphCount(bytes: ArrayBuffer): Promise<number | null> {
  return countInEntry(bytes, 'word/document.xml', countDocxParagraphs, DOCX_PARAGRAPH_LIMIT)
}

/** 第一个工作表有多少行（**够用**：各表通常同量级，而量不出来时一律 fail open）。 */
export function xlsxRowCount(bytes: ArrayBuffer): Promise<number | null> {
  return countInEntry(bytes, 'xl/worksheets/sheet1.xml', countSheetRows, XLSX_ROW_LIMIT)
}

/** 数一个 sheet XML 里有多少 `<row>` / `<row …>`（**不能连 `<rows>` 一起数**，同 docx 那条教训）。 */
export function countSheetRows(xml: string): number {
  let n = 0
  let i = 0
  for (;;) {
    const at = xml.indexOf('<row', i)
    if (at < 0) return n
    const next = xml[at + 4]
    if (next === '>' || next === ' ' || next === '\t' || next === '\n' || next === '\r') n += 1
    i = at + 4
  }
}

// ───────────────────────── 超限时：截取前面一段，末尾补提示 ─────────────────────────
//
// 用户口径（2026-10-04）：「如果超了就截取前面部分预览，最后一页提示使用 WPS/OFFICE 查看完整，
// 这样就无缝连接，而且不破坏预览场景」——直接拒绝虽然快，但把"预览"这个场景弄断了。
//
// 切与拼都在 Rust 侧做（`docx_preview_slice`：按**顶层块**截 + 重打 zip，原文件一个字节不动）；
// **这里只定策略**：什么时候截、留多少段、提示怎么说。**只在超限时才过一次 IPC** ✓
// 正常文件连往返都没有。

import { invoke } from '@tauri-apps/api/core'
import { i18n } from '../i18n'

function bufToB64(buf: ArrayBuffer): string {
  const u8 = new Uint8Array(buf)
  let s = ''
  // 分块拼接：`String.fromCharCode(...u8)` 在几十万字节上会爆栈
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000))
  return btoa(s)
}

function b64ToBuf(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
  return u8.buffer
}

/** 需要的话把 docx 截成"够预览的一段"；不需要就原样返回。
 *  **一律 fail open**：截失败就用原文（最多是回到"引擎自己报错"那条老路，不会更糟）。 */
export async function maybeSliceForPreview(buf: ArrayBuffer, name: string): Promise<{ bytes: ArrayBuffer; sliced: boolean }> {
  const isDocx = /\.(docx|docm)$/i.test(name)
  const isXlsx = /\.(xlsx|xlsm)$/i.test(name)
  if (!isDocx && !isXlsx) return { bytes: buf, sliced: false }

  // 前端先数一遍**只为省一次 IPC**：明显不超限就不必往返。
  // ⚠️ **量不出来（null）也要照样去截**——Rust 那边会自己数，它才是权威。
  //    上一版是 `paras === null` 就早退，于是"数得出来就正常、数不出来就退回原样去卡"，
  //    表现正是用户说的「偶尔能预览，偶尔一直卡着」（2026-10-04 真机实测：
  //    同一份文件同一次会话里，这个函数会返回 null，紧接着又返回 3141）。
  const n = isDocx ? await docxParagraphCount(buf) : await xlsxRowCount(buf)
  const limit = isDocx ? DOCX_PARAGRAPH_LIMIT : XLSX_ROW_LIMIT
  if (n !== null && n <= limit) return { bytes: buf, sliced: false }

  // 提示的措辞**按格式分**：Word 少几页没人误会，Excel 少几行很容易被当成"数据就这些"，
  // 所以 xlsx 那句要点明"后面还有行、这不是全部"。
  // 前缀一个 `⚠` 是有意的：那条提示在表里是**普通单元格**，只有当表头本身带样式时才能借到
  // （实测 openpyxl 写的表头没有任何样式 ✗ 借不到），加个记号就不用依赖样式也能一眼看见。
  const fallback = isDocx
    ? '⚠ 预览到此为止：这份文档较长，只显示了前面一部分。用 WPS / Office 打开可看完整内容。'
    : '⚠ 预览到此为止：这张表还有更多行没有显示，上面不是全部数据。用 WPS / Office 打开可看完整内容。'
  const notice = i18n.t(isDocx ? 'preview.slicedNotice' : 'preview.slicedNoticeSheet', { defaultValue: fallback })
  try {
    const out = await invoke<string | null>(isDocx ? 'docx_preview_slice' : 'xlsx_preview_slice', {
      dataB64: bufToB64(buf),
      ...(isDocx ? { maxParagraphs: PREVIEW_SLICE_PARAGRAPHS } : { maxRows: PREVIEW_SLICE_ROWS }),
      notice: typeof notice === 'string' && notice ? notice : fallback,
    })
    if (!out) return { bytes: buf, sliced: false }
    return { bytes: b64ToBuf(out), sliced: true }
  } catch {
    return { bytes: buf, sliced: false }
  }
}
