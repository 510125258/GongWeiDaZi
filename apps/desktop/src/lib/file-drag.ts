/**
 * **把项目文件从目录树拖进 AI 面板的文件列表**——拖拽载荷的读写，只此一处。
 *
 * 为什么单独一个文件：写入端（目录树）和读出端（面板）**必须认识同一个 MIME**，
 * 各写一个字面量迟早打错一个字符、而且错了是**静默**的（拖过去没反应，控制台也不报）。
 *
 * 顺带把 `text/plain` 也写上：一是别的落点（比如系统的文本框）能拿到可读内容，
 * 二是万一自定义 MIME 被某层剥掉，读出端还能退回纯文本那条路。
 */
export const TREE_DRAG_MIME = 'application/x-gongweidazi-file-ids'

/** 拖起时写载荷（目录树用）。`ids` 是项目文件 id。 */
export function writeFileDragPayload(dt: DataTransfer | null | undefined, ids: string[]): void {
  if (!dt || ids.length === 0) return
  try {
    dt.setData(TREE_DRAG_MIME, JSON.stringify(ids))
  } catch {
    /* 某些环境自定义 MIME 会被拒；下面那条纯文本是兜底 */
  }
  try {
    dt.setData('text/plain', ids.join('\n'))
  } catch {
    /* 同上 */
  }
  dt.effectAllowed = 'copy'
}

/** 落下时读载荷（AI 面板用）。认不出来就返回空数组——**绝不抛**，拖拽出错不该炸掉面板。 */
export function fileIdsFromDrop(dt: DataTransfer | null | undefined): string[] {
  if (!dt) return []
  const raw = (() => {
    try {
      return dt.getData(TREE_DRAG_MIME) || dt.getData('text/plain')
    } catch {
      return ''
    }
  })()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string' && !!x)
  } catch {
    /* 不是 JSON：按纯文本一行一个（兜底路径） */
  }
  return raw.split('\n').map((x) => x.trim()).filter(Boolean)
}

// ───────────────── 反方向：从**资源管理器**拖文件进目录树 ─────────────────
//
// 和上面那套完全是两回事：那个搬的是"项目里已有的文件"（载荷是我们自己写的 id），
// 这个送进来的是"本机的新文件"（载荷是浏览器给的 `File` 对象），落点是上传。
//
// 为什么要专门处理**文件夹**：直接把 `dataTransfer.files` 交出去的话，从资源管理器拖一个
// 文件夹进来会得到一条 `size` 为 0、`type` 为空的"文件"，然后被当成真文件传上去 ——
// 用户树里就多一个打不开的空壳，**而且不报错**。目录要用 `webkitGetAsEntry()` 递归展开，
// 这与"目录树里拖文件夹＝带走它下面所有子级文件"是同一条口径。

/** 浏览器目录项（非标准 API，Chromium/WebView2 有；类型自己写一份，免得引 DOM 之外的声明） */
interface FsEntry {
  isFile: boolean
  isDirectory: boolean
  file?: (ok: (f: File) => void, err?: (e: unknown) => void) => void
  createReader?: () => { readEntries: (ok: (es: FsEntry[]) => void, err?: (e: unknown) => void) => void }
}

/** 递归深度上限：符号链接成环时 `readEntries` 会一直给东西，**不能无条件递归到底**。 */
const MAX_DIR_DEPTH = 8

function readEntryFile(entry: FsEntry): Promise<File | null> {
  return new Promise((resolve) => {
    try {
      entry.file?.((f) => resolve(f), () => resolve(null))
    } catch {
      resolve(null)
    }
  })
}

function readDir(entry: FsEntry): Promise<FsEntry[]> {
  return new Promise((resolve) => {
    try {
      const reader = entry.createReader?.()
      if (!reader) return resolve([])
      const all: FsEntry[] = []
      // ⚠️ `readEntries` **一次只给一批**（Chromium 每批 100 条），要反复读到空数组为止。
      //    只读一次是这里最经典的漏文件方式：大文件夹会静默少传。
      const step = () => {
        reader.readEntries(
          (batch) => {
            if (batch.length === 0) return resolve(all)
            all.push(...batch)
            step()
          },
          () => resolve(all),
        )
      }
      step()
    } catch {
      resolve([])
    }
  })
}

async function walkEntry(entry: FsEntry, out: File[], depth: number): Promise<void> {
  if (depth > MAX_DIR_DEPTH) return
  if (entry.isFile) {
    const f = await readEntryFile(entry)
    if (f) out.push(f)
    return
  }
  if (entry.isDirectory) {
    for (const child of await readDir(entry)) await walkEntry(child, out, depth + 1)
  }
}

/**
 * 系统拖入的落点内容 → `File[]`（**文件夹会被展开成它下面所有文件**）。
 *
 * ⚠️ **必须在 drop 事件里同步调用**：`webkitGetAsEntry()` 与 `dataTransfer.files` 只在
 * 事件派发期间可用，一 `await` 就空了。所以"抓取"这段是本函数体里第一件事，
 * 后面的递归才是异步的——调用方直接 `void filesFromSystemDrop(e.dataTransfer)` 即可。
 *
 * 一律 fail open：认不出目录项就退回 `dataTransfer.files`（至少普通文件还能进）。
 */
export function filesFromSystemDrop(dt: DataTransfer | null | undefined): Promise<File[]> {
  if (!dt) return Promise.resolve([])
  // ↓↓↓ 同步抓取：这一行之后才能 await
  const plain = Array.from(dt.files ?? [])
  const entries: FsEntry[] = []
  try {
    for (const item of Array.from(dt.items ?? [])) {
      if (item.kind !== 'file') continue
      const e = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.()
      if (e) entries.push(e)
    }
  } catch {
    /* 认不出目录项：走下面那条兜底 */
  }
  if (entries.length === 0) return Promise.resolve(plain)
  // ↑↑↑ 之后都是异步的，条目本身还能继续读

  const out: File[] = []
  return (async () => {
    for (const e of entries) await walkEntry(e, out, 0)
    return out.length > 0 ? out : plain
  })()
}

/** 这次拖拽带的是不是**本机文件**（而不是目录树内部搬文件）。
 *  判据只看 `types` 里有没有 `Files`——树内部那套载荷里没有它。 */
export function isSystemFileDrop(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false
  try {
    return Array.from(dt.types ?? []).includes('Files')
  } catch {
    return false
  }
}
