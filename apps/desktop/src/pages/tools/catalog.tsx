/**
 * 工具箱在**客户端**的这一半：图标 + 参数拼装（页面在 `pages/tools/` 下：列表页 + 工具页）。
 *
 * 工具箱本身：**纯本地、不调模型、免费**的文件操作。与 AI 面板那条路的分工——
 * 面板要「理解并改写内容」，这里只做「别理解它，直接动它」：合并/拆分/转图/压缩这些活
 * 不该烧 token，也不该把文件内容送进模型。
 *
 * ⚠️ **数据层在 `@gongweidazi/shared` 的 `tools.ts`**（2026-10-04 搬走）：227 支工具的
 * 元数据、分组顺序、**每支用哪个图标**都在那儿——官网要用同一份生成 227 个 SEO 落地页，
 * 并且**卡片样式要与客户端一致**（用户口径）。所以这里只剩两样客户端独有的：
 *   - **名字 → 组件**这张 18 行的表（图标组件只有两端各自能实例化）；
 *   - **`defOf` / `buildArgs`**（依赖客户端 i18n 与侧车参数约定）。
 *
 * 加一支工具：改 `packages/shared/src/tools.ts`（元数据 + `TOOL_ICON` 各一行）+
 * 补两个 i18n 键。**这里不用动**——除非它用了一个上面没列过的新图标。
 *
 * 三条设计口径（引擎那侧照旧）：
 *  1. **文件从磁盘选、产出落在源文件旁边**：不耦合项目模型（工具箱的定位是「任何文件都能用」）
 *  2. **按路径传**：入参与产出都是绝对路径，字节不进 JSON；`root` 传所选文件所在目录，
 *     服务端据此把可动范围收在这一个目录里
 *  3. **不覆盖原件**：侧车那层已保证（撞名产物自己让开成 `_out1`），界面不再加二次确认
 */
import type { ReactNode } from 'react'
import { i18n } from '../../i18n'
import {
  AppstoreOutlined,
  BlockOutlined,
  CompressOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileSearchOutlined,
  FileWordOutlined,
  FontSizeOutlined,
  GroupOutlined,
  MergeCellsOutlined,
  PictureOutlined,
  ReloadOutlined,
  ScissorOutlined,
  SplitCellsOutlined,
  TableOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import {
  GROUP_IDS,
  TOOL_ICON,
  TOOLS as TOOL_META,
  type OptSpec,
  type ToolGroup,
  type ToolMeta,
} from '@gongweidazi/shared'

// 类型从 shared 透出去：原来从这里 import 的调用方（ToolPage 等）不用改
export type { ArgMode, OptSpec, ToolGroup, ToolMeta } from '@gongweidazi/shared'

/** 客户端的一支工具 = 数据层那些字段 + 一个图标 */
export interface ToolDef extends ToolMeta {
  icon: ReactNode
}

/** **名字 → 组件**（只有这一张表；哪支工具用哪个名字在 shared 的 `TOOL_ICON`）。
 *  漏了某个名字会落到兜底图标——不崩，但两端会长得不一样，所以加新图标时别忘补这里。 */
const ICON_OF: Record<string, ReactNode> = {
  AppstoreOutlined: <AppstoreOutlined />,
  BlockOutlined: <BlockOutlined />,
  CompressOutlined: <CompressOutlined />,
  FileExcelOutlined: <FileExcelOutlined />,
  FileImageOutlined: <FileImageOutlined />,
  FilePdfOutlined: <FilePdfOutlined />,
  FilePptOutlined: <FilePptOutlined />,
  FileSearchOutlined: <FileSearchOutlined />,
  FileWordOutlined: <FileWordOutlined />,
  FontSizeOutlined: <FontSizeOutlined />,
  GroupOutlined: <GroupOutlined />,
  MergeCellsOutlined: <MergeCellsOutlined />,
  PictureOutlined: <PictureOutlined />,
  ReloadOutlined: <ReloadOutlined />,
  ScissorOutlined: <ScissorOutlined />,
  SplitCellsOutlined: <SplitCellsOutlined />,
  TableOutlined: <TableOutlined />,
  ThunderboltOutlined: <ThunderboltOutlined />,
}

export const TOOLS: ToolDef[] = TOOL_META.map((m) => ({
  ...m,
  icon: ICON_OF[TOOL_ICON[m.id]] ?? <AppstoreOutlined />,
}))

/** 六个分类的**显示顺序**（用户口径 2026-10-04）：先按文件族（PDF / 表格 / Word / PPT），
 *  再「图片」，最后「生成」。顺序的真源在 shared 的 `GROUP_IDS`——官网的分组也从它走，
 *  别在这里另排一遍。 */
const GROUP_ICONS: Record<ToolGroup, ReactNode> = {
  pdf: <FilePdfOutlined />,
  sheet: <TableOutlined />,
  word: <FileWordOutlined />,
  ppt: <ThunderboltOutlined />,
  image: <PictureOutlined />,
  gen: <ThunderboltOutlined />,
}

export const GROUPS: { id: ToolGroup; icon: ReactNode }[] = GROUP_IDS.map((id) => ({ id, icon: GROUP_ICONS[id] }))

export function dirOf(p: string): string {
  const m = /^(.*)[\\/][^\\/]*$/.exec(p)
  return m ? m[1] : p
}

export function nameOf(p: string): string {
  const m = /[\\/]([^\\/]*)$/.exec(p)
  return m ? m[1] : p
}

/** 把界面上的选项收成侧车的参数：几个「模式 + 一个值」的写法在这里翻译成真正的键。 */
/** 选项默认值：挂了 `defKey` 的走语言包（缺键回落 `def`），否则就是 `def` 本身。
 *  UI（ToolPage 的 `valOf`）与引擎（`buildArgs` 的回落）都必须走这里——两处不同源的话，
 *  屏上显示「内部资料」而引擎收到另一个词，用户会以为工具没生效。 */
export function defOf(spec: OptSpec): string | number | boolean {
  return spec.defKey
    ? i18n.t(spec.defKey, { defaultValue: String(spec.def) })
    : spec.def
}

export function buildArgs(tool: ToolDef, values: Record<string, string | number | boolean>, picked: string[],
                   outDir?: string): Record<string, unknown> {
  // 生成类没有输入文件——别发一个 `path: undefined` 下去（发下去侧车那边会当成给了空路径）
  const args: Record<string, unknown> = tool.noInput
    ? (outDir ? { out_dir: outDir } : {})
    : tool.args === 'paths'
      ? { paths: picked }
      : { [tool.pathKey ?? 'path']: picked[0] }
  // ⚠️ **必须回落到 spec.def**：`values` 里只有「用户碰过的」那些控件。直接取值的话，
  //    没碰过的选项会读出 undefined → `String(undefined)` 变成一个字面参数名 `"undefined"`
  //    （真机报过：`pdf_split() got an unexpected keyword argument 'undefined'`）。
  //    渲染那条路（`valOf`）有这个回落，参数这条路也得有——两处同源。
  const defaults: Record<string, string | number | boolean> = {}
  for (const spec of tool.opts ?? []) defaults[spec.key] = defOf(spec)
  const v = (k: string) => values[`${tool.id}.${k}`] ?? defaults[k]
  const num = (k: string) => Number(v(k))
  switch (tool.id) {
    case 'pdf-split': {
      const mode = String(v('mode'))
      const raw = String(v('value') ?? '')
      if (mode === 'max_mb') args.max_mb = num('value')
      else if (mode === 'every') args.every = num('value')
      else if (mode === 'parts') {
        // ⚠️ 引擎要的是**列表**（各份的页数，合计等于总页数）。给字符串会被当成
        //    可迭代对象逐字符解析（真机报过「parts 里每一项都要 ≥1」/「ranges 写法看不懂：-」）。
        args.parts = raw.split(',').map((x) => Number(x.trim())).filter((x) => x > 0)
      } else {
        // 一段写 `1-3`，多段用逗号隔开 —— 同样得先切成列表
        args.ranges = raw.split(',').map((x) => x.trim()).filter(Boolean)
      }
      break
    }
    case 'pdf-encrypt':
      if (!String(v('user_password') || '')) throw new Error(i18n.t('tools.err.needPassword', { defaultValue: '要给一个打开口令' }))
      args.user_password = String(v('user_password'))
      break
    case 'pdf-decrypt':
      args.password = String(v('password') || '')
      break
    case 'image-resize':
      args[String(v('by'))] = num('value')
      break
    case 'image-compress': {
      args.quality = num('quality')
      if (num('max_side') > 0) args.max_side = num('max_side')
      break
    }
    case 'image-grid':
      if (num('cols') > 0) args.cols = num('cols')
      args.gap = num('gap')
      break
    case 'image-slice': {
      const mode = String(v('mode'))
      if (mode === 'parts') args.parts = num('value')
      else args.every_px = num('value')
      break
    }
    case 'image-crop': {
      const mode = String(v('mode'))
      const raw = String(v('value') || '')
      if (mode === 'aspect') args.aspect = raw
      else args.size = raw.split(/[,x×]/).map((x) => Number(x.trim())).filter((x) => x > 0)
      break
    }
    case 'split-sheet':
      args.by = String(v('by'))
      if (String(v('by')) === 'column') {
        if (!String(v('column') || '').trim()) throw new Error(i18n.t('tools.err.needColumn', { defaultValue: '按列拆要给列名' }))
        args.column = String(v('column')).trim()
      } else {
        args.every = num('every')
      }
      if (v('sheets')) args.sheets = true
      break
    case 'pdf-transform': {
      // 引擎按 删 → 排 → 转 的次序落；三项都空着等于什么都没改，直接挡在界面上
      const del = String(v('delete') || '').trim()
      const reo = String(v('reorder') || '').trim()
      const rotPages = String(v('rotate_pages') || '').trim()
      if (!del && !reo && !rotPages) throw new Error(i18n.t('tools.err.needTransform', { defaultValue: '三样至少要给一样：删页 / 重排 / 旋转' }))
      if (del) args.delete = del
      // ⚠️ 引擎要的是**列表**（页号数组），字符串会被逐字符解析——同 pdf-split 那个坑
      if (reo) args.reorder = reo.split(',').map((x) => Number(x.trim())).filter((x) => x > 0)
      // rotate 要的是 `{pages, angle}` 这个字典
      if (rotPages) args.rotate = { pages: rotPages, angle: Number(v('rotate_angle')) }
      break
    }
    case 'pdf-overlay': {
      // 两份各是一个形参（template/stamp 那一类），不是 paths 数组
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoOverlay', { defaultValue: '要选两份：先选**正文**那份，再选盖上去的那份' }))
      delete args.paths
      args.path = picked[0]
      args.stamp = picked[1]
      if (v('under')) args.under = true
      break
    }
    case 'docx-split-by-heading': {
      // `levels` 引擎要的是**数字列表**（[1] / [1,2]）；界面上写「1,2」
      const lv = String(v('levels') || '1').split(',').map((x) => Number(x.trim())).filter((x) => x >= 1 && x <= 9)
      if (!lv.length) throw new Error(i18n.t('tools.err.needHeadingLevel', { defaultValue: '标题级别要给 1–9（例如 1，或 1,2）' }))
      args.levels = lv
      break
    }
    case 'docx-set-format': {
      // ⚠️ 这几个「0 / 空 = 不改」：照默认那套发下去会真去设成 0 号字、0 行距
      const nz = (k: string) => Number(v(k)) || 0
      for (const k of ['size', 'line_spacing', 'first_indent']) if (nz(k)) args[k] = nz(k)
      const fface = String(v('font') || '').trim()
      if (fface) args.font = fface
      const al = String(v('align') || '').trim()
      if (al) args.align = al
      if (Object.keys(args).length <= 1) throw new Error(i18n.t('tools.err.needFormat', { defaultValue: '至少要给一样要改的（字体 / 字号 / 行距 / 首行缩进 / 对齐）' }))
      break
    }
    case 'xlsx-insert-image': {
      // 两份：先选**工作表**，再选**图片**
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoSheetImage', { defaultValue: '要选两份：先选**工作表**，再选**图片**' }))
      delete args.paths
      args.path = picked[0]
      args.image = picked[1]
      break
    }
    case 'image-watermark-logo': {
      // 两份：先选要盖的图，再选 logo
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoImageLogo', { defaultValue: '要选两张：先选**被盖的图**，再选**logo**' }))
      delete args.paths
      args.path = picked[0]
      args.image = picked[1]
      break
    }
    case 'docx-swap-images':
    case 'docx-add-image': {
      // 两份各是一个形参：文档 + 图片
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoDocImage', { defaultValue: '要选两份：先选**文档**，再选**图片**' }))
      delete args.paths
      args.path = picked[0]
      args.image = picked[1]
      if (tool.id === 'docx-add-image') {
        args.width_cm = num('width_cm') || 4
        args.at = String(v('at') || 'end')
      }
      break
    }
    case 'xlsx-diff':
    case 'pdf-compare':
    case 'docx-compare': {
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoLeftRight', { defaultValue: '要选两份：先选左（前）那份，再选右（后）那份' }))
      delete args.paths
      args.left = picked[0]
      args.right = picked[1]
      if (tool.id === 'xlsx-diff') {
        const key = String(v('key') || '').trim()
        if (key) args.key = key
      }
      break
    }
    case 'file-compare': {
      // ⚠️ 与 merge-lookup 同一类坑：引擎是 `file_compare(left, right, …)`——两份各是一个形参。
      //    照 `multi: true` 那条路发 `paths=[…]` 会报 unexpected keyword（全量走查抓到的）。
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoFiles', { defaultValue: '要选两份文件：先选左（前）那份，再选右（后）那份' }))
      delete args.paths
      args.left = picked[0]
      args.right = picked[1]
      args.mode = String(v('mode') ?? 'auto')
      break
    }
    case 'merge-lookup': {
      // ⚠️ 引擎签名是 `merge_lookup(left, right, …)`——**两份表各是一个形参**，不是 `paths` 数组。
      //    照多选那条路发 `paths=[…]` 会直接报 unexpected keyword（真机走查踩过）。
      if (picked.length < 2) throw new Error(i18n.t('tools.err.pickTwoTables', { defaultValue: '要选两份表：先选左表（主表），再选右表（查的那份）' }))
      delete args.paths
      args.left = picked[0]
      args.right = picked[1]
      const on = String(v('on') || '').trim()
      if (on) args.on = on.includes(',') ? on.split(',').map((x) => x.trim()) : on
      break
    }
    case 'file-metadata': {
      // 只有写入（用户口径）；`data` 由 `run()` 逐份按类型塞进去（表单发布在 `file-metadata.perfile`）
      args.action = 'write'
      break
    }
    case 'docx-mailmerge': {
      const lines = String(v('data') || '').trim().split(/\r?\n/).filter((x) => x.trim())
      if (lines.length < 2) throw new Error(i18n.t('tools.err.needTwoRows', { defaultValue: '要两行以上：第一行是字段名，后面每行一条数据' }))
      const keys = lines[0].split(',').map((x) => x.trim())
      args.rows = lines.slice(1).map((line) => {
        const cells = line.split(',')
        const row: Record<string, string> = {}
        keys.forEach((k, i) => { row[k] = (cells[i] ?? '').trim() })
        return row
      })
      break
    }
    case 'pptx-split': {
      const mode = String(v('mode'))
      if (mode === 'every') args.every = num('value')
      else if (mode === 'parts') args.parts = String(v('value')).split(',').map((x) => Number(x.trim()))
      else args.pages = String(v('value'))
      break
    }
    default:
      for (const spec of tool.opts ?? []) {
        const val = v(spec.key)
        if (spec.kind === 'number' || spec.numeric) args[spec.key] = Number(val)
        else if (spec.kind === 'switch') { if (val) args[spec.key] = true }
        else args[spec.key] = String(val ?? '')
      }
  }
  return args
}
