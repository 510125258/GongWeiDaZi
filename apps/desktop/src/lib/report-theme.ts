/** 报表主题（设计稿 §17 V2「主题」）。**颜色的唯一真相源** —— 一份报表有四个渲染面，
 *  屏幕、HTML 快照（分享/免登录）、PNG 长图、PDF（打印快照）
 *  都要从这一张表取色，否则同一份报表换个地方看就换了颜色。
 *
 *  【硬约束】主题**只换颜色**，绝不改字号、行高、内边距、页宽。
 *  长图高度由 `reportImageHeight()` 纯算出来（`report-chart.ts`），画布里的字号行高常量
 *  （`report-image.ts` 的 `13*1.57` / `28px` / `headH` / `rowH`）是按今天这套尺寸**量出来**的。
 *  主题一旦碰尺寸，PNG 长图高度、画布裁剪、PDF 分页会同时在几处漂。
 *
 *  主题名本身在 sidecar 那边也有个名单（`report_schema.py` 的 `THEMES`）：落盘时按它**校验**名字，
 *  颜色各面自己带 —— 一面多一个少一个都会存不进去，`report-theme.spec.ts` 的跨语言镜像钉的就是这条。
 *
 *  `business` 的每个值都**必须等于改造前那份硬编码**（`EC`、`BASE_CSS`、`report-image.ts` 的 `C`、
 *  各组件的内联样式）。默认观感零变化是这个功能的验收前提，不是巧合。
 *
 *  ---
 *
 *  **C4（2026-09-25）加的那一层：作者改过的颜色（`report.customTheme`）。**
 *  预置的那几套之外，作者可以在「设置 → 配色」里挑一套做**基础主题**、再逐格改颜色。它**不改**上面
 *  那条硬约束——`ThemeSlot` 那 16 个槽**全是颜色**，槽表里根本没有字号/行高这种格子可改。
 *
 *  两条口径写在这儿（各渲染面都按它读）：
 *
 *  - **`customTheme` 缺省时 `theme` 说了算**（今天逐字节不变）；给了 `customTheme` 时
 *    `base` 覆盖 `theme` 的作用，`theme` 仍在定义里（它是「作者上一次挑的预置」，也是下一次
 *    进自定义模式时的种子）。
 *  - **解析在读取这一层做一次**（`themeOfDoc`）：五个面拿到的永远是**已解析**的一套颜色，
 *    谁都不必知道定义里有没有 `customTheme`。这正是「五个面一律改读同一个入口」那条纪律的
 *    落点——今天那五处本来就已经走 `themeOfDoc` 了。
 */
import { metaOf, REPORT_THEMES as SHARED_THEMES, type ReportTheme as SharedReportTheme } from '@gongweidazi/shared'
import type { ThemeSlot } from './office-client'

/** 预置主题的名字。**加一个要连坐七处**——那七处列在下面 `REPORT_THEME_NAMES` 的说明里，
 *  `report-theme.spec.ts` 每一处都有判据钉着（漏 ①或② 面板上根本不出现，漏 ③ 是选得到、
 *  存不进去，漏 ⑤或⑥ 是产物工具条上印出 `fresh` 这种键名而中文界面上看不出来）。
 *
 *  名字是**落盘的值**（`report.theme`）：改名等于让老报表指着一个不存在的主题——落盘时
 *  `BAD_THEME` 硬拒。所以「换名字」这一档改的永远是**文案**（语言包里那句话），不是这里的键。
 *  `screen` 就是这么个例子：它 2026-09-27 从「大屏」改叫「夜幕」，键名一动不动。 */
export type LegacyThemeName =
  'business'
  | 'vivid'
  | 'muted'
  | 'pastel'
  | 'paper'
  | 'inkwash'
  | 'ink'
  | 'glacier'
  | 'sky'
  | 'lake'
  | 'sea'
  | 'azure'
  | 'indigo'
  | 'navy'
  | 'celadon'
  | 'billow'
  | 'mint'
  | 'fresh'
  | 'peacock'
  | 'deepgreen'
  | 'bamboo'
  | 'olive'
  | 'sage'
  | 'lime'
  | 'turmeric'
  | 'champagne'
  | 'khaki'
  | 'apricot'
  | 'warm'
  | 'oat'
  | 'camel'
  | 'latte'
  | 'cocoa'
  | 'dousha'
  | 'pomegranate'
  | 'wine'
  | 'rose'
  | 'rosegold'
  | 'coral'
  | 'peach'
  | 'magenta'
  | 'rouge'
  | 'violetblue'
  | 'violet'
  | 'grape'
  | 'lilac'
  | 'mulberry'
  | 'lotus'
  | 'forest'
  | 'abyss'
  | 'screen'
  | 'midnight'
  | 'starry'
  | 'nocturne'
  | 'ember'
  | 'ingot'
  | 'graphite'
  | 'obsidian'
  | 'dusk'

/** 落盘里能出现的主题名：**AI 画廊那 96 套（`id`）** ＋ 上面那批老名字（老报表还在用，
 *  选择器里不再铺开，但解析、存盘与产物都必须认）。 */
export type ReportThemeName = string
/** 条件格式的三种语义色（见 `report-format.ts`）。 */
export interface ReportTones {
  good: string
  warn: string
  bad: string
}

export interface ReportTheme {
  /** 深色主题（老 59 套里那 11 套，加上共享表里深底的那些）：它**不是尺寸**，只影响两处颜色开关：`baseCss` 的
   *  `color-scheme` 与产物 `<html data-theme>`——Pico 那套表单控件的浅/深底色由后者选。
   *  不带上它的话，深底产物里的 `<select>` 会按浅色壳画，字色与底色的对比当场反过来。 */
  dark?: boolean
  /** 图表（ECharts）——与 `report-chart.ts` 的 `chartOption` 一一对应 */
  ec: {
    tick: string
    legend: string
    axisLine: string
    split: string
    palette: string[]
  }
  /** 页面与卡片（屏幕 / HTML 快照 / PNG / PDF 共用） */
  page: {
    bg: string
    text: string
    /** 🔴 **标题那一档**（2026-10-16 用户：「报表的大标题颜色也要跟着主题走」）：卡片头那两行里的
     *  **大标题**读它，不再跟着**正文色**走 —— 主题因此能单独定标题的颜色（深浅主题各调各的）。 */
    title: string
    muted: string
    cardBg: string
    cardBorder: string
    rowBorder: string
    headBg: string
  }
  tone: ReportTones
  /** 色阶两端（列内最小 → 最大）。刻意都取**浅**色：深底配深字不可读，
   *  压在浅区间就不必再按底色深浅切字色，色阶因此不引入任何分支。 */
  scale: [string, string]
}

const LEGACY_REPORT_THEMES: Record<string, ReportTheme> = {
  business: {
    ec: {
      tick: '#8c8c8c',
      legend: '#595959',
      axisLine: '#d9d9d9',
      split: '#f0f0f0',
      palette: ['#1677ff', '#13c2c2', '#52c41a', '#faad14', '#722ed1', '#fa8c16', '#eb2f96', '#f5222d', '#a0d911', '#1d39c4'],
    },
    page: {
      bg: '#f5f5f5',
      text: '#262626',

      title:     '#262626',
      muted: '#8c8c8c',
      cardBg: '#ffffff',
      cardBorder: '#f0f0f0',
      rowBorder: '#f5f5f5',
      headBg: '#fafafa',
    },
    tone: { good: '#52c41a', warn: '#faad14', bad: '#cf1322' },
    scale: ['#f0f5ff', '#bae0ff'],
  },
  /** 鲜明：高饱和多彩，卡片压在白底上，配色偏紫/橙/青 */
  vivid: {
    ec: {
      tick: '#6b7280',
      legend: '#374151',
      axisLine: '#d1d5db',
      split: '#eceff5',
      palette: ['#6d28d9', '#f59e0b', '#0891b2', '#db2777', '#16a34a', '#2563eb', '#ea580c', '#7c3aed', '#0d9488', '#e11d48'],
    },
    page: {
      bg: '#eef1f8',
      text: '#17181c',

      title:     '#17181c',
      muted: '#6b7280',
      cardBg: '#ffffff',
      cardBorder: '#e6e9f2',
      rowBorder: '#f0f2f8',
      headBg: '#f6f8ff',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f5f3ff', '#ddd6fe'],
  },
  /** 素雅：低饱和灰蓝（莫兰迪），适合汇报与打印 */
  muted: {
    ec: {
      tick: '#8a8d84',
      legend: '#5f6259',
      axisLine: '#dcdcd6',
      split: '#eeeeea',
      palette: ['#6b7f8f', '#a3a89a', '#c2a68c', '#8f9aa8', '#b0a8b9', '#9db3a8', '#c9b8a0', '#7f8d99', '#aab0a4', '#95889b'],
    },
    page: {
      bg: '#f7f7f5',
      text: '#33352f',

      title:     '#33352f',
      muted: '#8a8d84',
      cardBg: '#ffffff',
      cardBorder: '#e8e8e4',
      rowBorder: '#f0f0ec',
      headBg: '#f4f4f0',
    },
    tone: { good: '#6f8f6a', warn: '#c2a35c', bad: '#a8695f' },
    scale: ['#f4f5f1', '#d9ddd3'],
  },
  /** 粉彩：一整排柔和的淡彩，浅底里最软的一套 */
  pastel: {
    ec: {
      tick: '#9a9aa8',
      legend: '#3f3f57',
      axisLine: '#e2e2ee',
      split: '#f1f1f8',
      palette: ['#7dd3fc', '#fda4af', '#fcd34d', '#86efac', '#c4b5fd', '#fdba74', '#5eead4', '#f9a8d4', '#bef264', '#a5b4fc'],
    },
    page: {
      bg:        '#fbfaf7',
      text:      '#2f3340',

      title:     '#2f3340',
      muted:     '#9a9aa8',
      cardBg:    '#ffffff',
      cardBorder:'#e8e7ef',
      rowBorder: '#f4f3f8',
      headBg:    '#f6f5fa',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f2f6fd', '#dbe6f8'],
  },
  /** 纸白：近白的纸面 + 近黑的字，老 59 套里对比最强的一套——**打印与黑白复印**用它。
   *
   *  与墨玉（石墨灰，低饱和）分工不同：那一套是「灰度化之后序列还分得开」，这一套是
   *  「白纸黑字本身最清楚」，色板因此刻意取高对比的纯色，不压饱和度。 */
  paper: {
    ec: {
      tick: '#8b9099',
      legend: '#3a3f47',
      axisLine: '#e2e5e9',
      split: '#f0f2f4',
      palette: ['#1f2937', '#2563eb', '#dc2626', '#16a34a', '#f59e0b', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c'],
    },
    page: {
      bg: '#fafbfc',
      text: '#16181d',

      title:     '#16181d',
      muted: '#8b9099',
      cardBg: '#ffffff',
      cardBorder: '#e6e8ec',
      rowBorder: '#f2f3f5',
      headBg: '#f7f8fa',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f2f4f7', '#ccd3dc'],
  },
  /** 写意：水墨浓淡 + 一点朱红，只有灰阶与一个强调色 */
  inkwash: {
    ec: {
      tick: '#8a857c',
      legend: '#33302b',
      axisLine: '#ddd9d2',
      split: '#efede9',
      palette: ['#1c1917', '#44403c', '#78716c', '#a8a29e', '#d6d3d1', '#b91c1c', '#292524', '#57534e', '#e7e5e4', '#7f1d1d'],
    },
    page: {
      bg:        '#faf8f4',
      text:      '#1c1a17',

      title:     '#1c1a17',
      muted:     '#8a857c',
      cardBg:    '#ffffff',
      cardBorder:'#e6e2db',
      rowBorder: '#f3f1ec',
      headBg:    '#f5f3ee',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f2efe9', '#d6d0c6'],
  },
  /** 墨玉：石墨灰为主，只在前几色里点两笔彩色（青 / 紫）。**给打印与黑白复印**用的
   *  ——色板前十色若都带明显色相，灰度化之后几条序列会撞成同一个灰。 */
  ink: {
    ec: {
      tick: '#8a8f96',
      legend: '#3f444b',
      axisLine: '#d8dce1',
      split: '#eef0f2',
      palette: ['#334155', '#0f766e', '#64748b', '#1e293b', '#0891b2', '#475569', '#7c3aed', '#94a3b8', '#b45309', '#be123c'],
    },
    page: {
      bg: '#f4f5f6',
      text: '#1c2024',

      title:     '#1c2024',
      muted: '#8a8f96',
      cardBg: '#ffffff',
      cardBorder: '#e3e6e9',
      rowBorder: '#eef0f2',
      headBg: '#f0f2f4',
    },
    tone: { good: '#15803d', warn: '#b45309', bad: '#b91c1c' },
    scale: ['#eef1f3', '#c8d2da'],
  },
  /** 冰蓝：淡而低饱和的天蓝，蓝族里最轻的一档 */
  glacier: {
    ec: {
      tick: '#93aec2',
      legend: '#33566b',
      axisLine: '#d8e7f1',
      split: '#eaf3f9',
      palette: ['#7fb0d4', '#5b9bc7', '#a8c8e0', '#4a8ab8', '#c2d9e8', '#0ea5e9', '#8fb8d8', '#2f6f9e', '#0f766e', '#a16207'],
    },
    page: {
      bg:        '#f2f8fc',
      text:      '#1c3040',

      title:     '#1c3040',
      muted:     '#93aec2',
      cardBg:    '#ffffff',
      cardBorder:'#dbe9f3',
      rowBorder: '#eef5fa',
      headBg:    '#ecf5fb',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#eef7fd', '#c4dff0'],
  },
  /** 天青：比蔚蓝更淡一档，青蓝为主，语义色里那两枚暖色是给预警留的 */
  sky: {
    ec: {
      tick: '#7f9aa6',
      legend: '#2b4a56',
      axisLine: '#d2e5ee',
      split: '#e8f3f9',
      palette: ['#0ea5e9', '#22d3ee', '#3b82f6', '#06b6d4', '#60a5fa', '#14b8a6', '#0d9488', '#38bdf8', '#2563eb', '#2dd4bf'],
    },
    page: {
      bg: '#f1f9fd',
      text: '#162c36',

      title:     '#162c36',
      muted: '#7f9aa6',
      cardBg: '#ffffff',
      cardBorder: '#d8e9f1',
      rowBorder: '#ecf5f9',
      headBg: '#ebf6fb',
    },
    tone: { good: '#0d9488', warn: '#ea8c00', bad: '#e11d48' },
    scale: ['#eefaff', '#bfe6f7'],
  },
  /** 湖蓝：正青蓝，比天青沉、比海蓝亮 */
  lake: {
    ec: {
      tick: '#7a9fab',
      legend: '#17414f',
      axisLine: '#d3e6ec',
      split: '#e9f3f6',
      palette: ['#0891b2', '#06b6d4', '#22d3ee', '#0e7490', '#0ea5e9', '#2dd4bf', '#155e75', '#38bdf8', '#14b8a6', '#2563eb'],
    },
    page: {
      bg:        '#f0f8fb',
      text:      '#0f2b34',

      title:     '#0f2b34',
      muted:     '#7a9fab',
      cardBg:    '#ffffff',
      cardBorder:'#d5e7ee',
      rowBorder: '#e9f4f8',
      headBg:    '#e7f4f9',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#e9faff', '#b0e2f0'],
  },
  /** 海蓝：深到发暗的海蓝，正式文件里最庄重的一档 */
  sea: {
    ec: {
      tick: '#7898ad',
      legend: '#1f4459',
      axisLine: '#d3e3ed',
      split: '#e8f2f8',
      palette: ['#075985', '#0284c7', '#0ea5e9', '#0369a1', '#0891b2', '#38bdf8', '#155e75', '#22d3ee', '#1d4ed8', '#14b8a6'],
    },
    page: {
      bg:        '#eef6fa',
      text:      '#0f2a3a',

      title:     '#0f2a3a',
      muted:     '#7898ad',
      cardBg:    '#ffffff',
      cardBorder:'#d5e6ef',
      rowBorder: '#e9f3f8',
      headBg:    '#e8f4fa',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#eaf8ff', '#b3ddf2'],
  },
  /** 蔚蓝：宝蓝压天青，冷净一路。 */
  azure: {
    ec: {
      tick: '#8095b3',
      legend: '#2c3f5e',
      axisLine: '#d5e0f2',
      split: '#e9f0fa',
      palette: ['#2563eb', '#0ea5e9', '#6366f1', '#0891b2', '#3b82f6', '#4f46e5', '#0284c7', '#38bdf8', '#7c3aed', '#14b8a6'],
    },
    page: {
      bg: '#f2f6fd',
      text: '#16233b',

      title:     '#16233b',
      muted: '#8095b3',
      cardBg: '#ffffff',
      cardBorder: '#dbe5f5',
      rowBorder: '#eef3fb',
      headBg: '#edf3fc',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#eef5ff', '#c3dcfb'],
  },
  /** 靛青：比紫藤更蓝、比蔚蓝更紫，压在白底上偏沉 */
  indigo: {
    ec: {
      tick: '#8288ab',
      legend: '#333a63',
      axisLine: '#dcdff0',
      split: '#eef0f8',
      palette: ['#4338ca', '#4f46e5', '#6366f1', '#2563eb', '#7c3aed', '#0ea5e9', '#818cf8', '#1e40af', '#8b5cf6', '#0891b2'],
    },
    page: {
      bg: '#f3f4fc',
      text: '#1b1e3a',

      title:     '#1b1e3a',
      muted: '#8288ab',
      cardBg: '#ffffff',
      cardBorder: '#dfe1f3',
      rowBorder: '#eff0f9',
      headBg: '#eeeefb',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#eef0ff', '#c6cbf7'],
  },
  /** 藏青：蓝压到最深，近墨而不失蓝 */
  navy: {
    ec: {
      tick: '#8189b0',
      legend: '#2a3266',
      axisLine: '#dbdff2',
      split: '#edeff9',
      palette: ['#1e3a8a', '#2563eb', '#3b82f6', '#4338ca', '#0ea5e9', '#4f46e5', '#1d4ed8', '#6366f1', '#0891b2', '#7c3aed'],
    },
    page: {
      bg:        '#f1f4fc',
      text:      '#141a3a',

      title:     '#141a3a',
      muted:     '#8189b0',
      cardBg:    '#ffffff',
      cardBorder:'#dce1f3',
      rowBorder: '#edf0f9',
      headBg:    '#eceffb',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#edf2ff', '#c2cff7'],
  },
  /** 青瓷：褪了彩的青瓷，压在白底上极静 */
  celadon: {
    ec: {
      tick: '#8fa8a1',
      legend: '#31504a',
      axisLine: '#d6e8e3',
      split: '#eaf4f1',
      palette: ['#6aa89a', '#8fbcb0', '#4d8578', '#a8ccc2', '#5f9e8a', '#0d9488', '#c2ddd6', '#7fb3a5', '#0f766e', '#9dc4b4'],
    },
    page: {
      bg:        '#eef8f5',
      text:      '#1b3330',

      title:     '#1b3330',
      muted:     '#8fa8a1',
      cardBg:    '#ffffff',
      cardBorder:'#d8e9e4',
      rowBorder: '#eaf5f1',
      headBg:    '#e8f4f0',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#e9f8f4', '#b4ded4'],
  },
  /** 碧波：比湖蓝更绿一档的浓青 */
  billow: {
    ec: {
      tick: '#77989f',
      legend: '#1b3d45',
      axisLine: '#d1e4e7',
      split: '#e7f2f4',
      palette: ['#0e7490', '#14b8a6', '#0891b2', '#0f766e', '#06b6d4', '#2dd4bf', '#115e59', '#22d3ee', '#0d9488', '#0284c7'],
    },
    page: {
      bg:        '#e9f5f7',
      text:      '#123039',

      title:     '#123039',
      muted:     '#77989f',
      cardBg:    '#ffffff',
      cardBorder:'#cfe3e7',
      rowBorder: '#e3f0f3',
      headBg:    '#e1eff3',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#e6f8fb', '#a8dbe6'],
  },
  /** 薄荷：翠绿，比清新更绿一档（清新走的是青）。 */
  mint: {
    ec: {
      tick: '#7fa397',
      legend: '#2b4d43',
      axisLine: '#d2e9dd',
      split: '#e8f5ee',
      palette: ['#10b981', '#34d399', '#059669', '#14b8a6', '#22c55e', '#0d9488', '#6ee7b7', '#84cc16', '#0891b2', '#4ade80'],
    },
    page: {
      bg: '#f1faf5',
      text: '#17302a',

      title:     '#17302a',
      muted: '#7fa397',
      cardBg: '#ffffff',
      cardBorder: '#d7eee2',
      rowBorder: '#ecf7f1',
      headBg: '#eaf7f0',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#edfbf4', '#c0ecd8'],
  },
  /** 清新：青绿，薄荷底，通透 */
  fresh: {
    ec: {
      tick: '#7a8b8a',
      legend: '#3f5250',
      axisLine: '#d3e0dd',
      split: '#e9f2ef',
      palette: ['#0d9488', '#22c55e', '#0891b2', '#65a30d', '#14b8a6', '#3b82f6', '#84cc16', '#06b6d4', '#10b981', '#0ea5e9'],
    },
    page: {
      bg: '#f2f8f6',
      text: '#1b2b28',

      title:     '#1b2b28',
      muted: '#7a8b8a',
      cardBg: '#ffffff',
      cardBorder: '#dfeae6',
      rowBorder: '#eef5f2',
      headBg: '#f0f7f4',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#eefaf5', '#c3ecdc'],
  },
  /** 孔雀：孔雀羽那种深绿，绿族里最重的一档 */
  peacock: {
    ec: {
      tick: '#78998c',
      legend: '#14453a',
      axisLine: '#d2e6dd',
      split: '#e9f3ef',
      palette: ['#047857', '#059669', '#10b981', '#15803d', '#0d9488', '#16a34a', '#065f46', '#14b8a6', '#22c55e', '#4d7c0f'],
    },
    page: {
      bg:        '#eff8f3',
      text:      '#0f3129',

      title:     '#0f3129',
      muted:     '#78998c',
      cardBg:    '#ffffff',
      cardBorder:'#d4e8df',
      rowBorder: '#e8f4ee',
      headBg:    '#e6f4ed',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#e9fbf2', '#b0e5ce'],
  },
  /** 墨绿：墨绿压白底，绿里最沉 */
  deepgreen: {
    ec: {
      tick: '#799486',
      legend: '#14401f',
      axisLine: '#d3e4d7',
      split: '#e9f2eb',
      palette: ['#166534', '#15803d', '#22c55e', '#4d7c0f', '#16a34a', '#065f46', '#84cc16', '#0f766e', '#047857', '#65a30d'],
    },
    page: {
      bg:        '#f0f7f1',
      text:      '#122c1a',

      title:     '#122c1a',
      muted:     '#799486',
      cardBg:    '#ffffff',
      cardBorder:'#d5e7d9',
      rowBorder: '#e9f3ec',
      headBg:    '#e7f3e9',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#ecf9ee', '#bce0c4'],
  },
  /** 竹青：黄绿偏青，明度比薄荷低、比橄榄高，夹在两套绿中间 */
  bamboo: {
    ec: {
      tick: '#8b9a70',
      legend: '#3b4a26',
      axisLine: '#dde7c6',
      split: '#eef4e0',
      palette: ['#4d7c0f', '#65a30d', '#15803d', '#84cc16', '#16a34a', '#0f766e', '#a3e635', '#22c55e', '#047857', '#d97706'],
    },
    page: {
      bg: '#f6f9ee',
      text: '#242c16',

      title:     '#242c16',
      muted: '#8b9a70',
      cardBg: '#ffffff',
      cardBorder: '#e2ebcd',
      rowBorder: '#f0f5e4',
      headBg: '#f2f7e6',
    },
    tone: { good: '#15803d', warn: '#ca8a04', bad: '#b91c1c' },
    scale: ['#f4fbe4', '#d5ecb0'],
  },
  /** 橄榄：绿里加灰，十色都是低饱和的黄绿系——三套绿里最沉的一套 */
  olive: {
    ec: {
      tick: '#93977a',
      legend: '#43472c',
      axisLine: '#e1e2c4',
      split: '#f0f1de',
      palette: ['#5f6f1f', '#8a9a2b', '#4d7c0f', '#a3a635', '#7c8a1a', '#3f6212', '#b5b83f', '#64748b', '#ca8a04', '#15803d'],
    },
    page: {
      bg: '#f8f8ee',
      text: '#262a17',

      title:     '#262a17',
      muted: '#93977a',
      cardBg: '#ffffff',
      cardBorder: '#e6e7cd',
      rowBorder: '#f2f3e2',
      headBg: '#f5f6e5',
    },
    tone: { good: '#4d7c0f', warn: '#b45309', bad: '#b91c1c' },
    scale: ['#f7f8e2', '#dde0ab'],
  },
  /** 艾绿：艾草那种灰绿，绿族里最旧的一档 */
  sage: {
    ec: {
      tick: '#9aa189',
      legend: '#454d31',
      axisLine: '#dfe3d2',
      split: '#eff2e7',
      palette: ['#8a9a5b', '#6b7f3a', '#a3b16b', '#556b2f', '#b5c47f', '#7d8f4e', '#6b7280', '#0f766e', '#ca8a04', '#4d7c0f'],
    },
    page: {
      bg:        '#f6f8f0',
      text:      '#2a3018',

      title:     '#2a3018',
      muted:     '#9aa189',
      cardBg:    '#ffffff',
      cardBorder:'#e5e8d5',
      rowBorder: '#f2f4e8',
      headBg:    '#f4f6e9',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f6f9e4', '#d7dfb4'],
  },
  /** 柠檬：黄绿，绿族里最跳的一档 */
  lime: {
    ec: {
      tick: '#9aa478',
      legend: '#414c1e',
      axisLine: '#e0e7c4',
      split: '#f0f5e0',
      palette: ['#84cc16', '#a3e635', '#65a30d', '#4d7c0f', '#bef264', '#16a34a', '#0d9488', '#facc15', '#059669', '#3f6212'],
    },
    page: {
      bg:        '#f7fbec',
      text:      '#28320f',

      title:     '#28320f',
      muted:     '#9aa478',
      cardBg:    '#ffffff',
      cardBorder:'#e6eecb',
      rowBorder: '#f3f8e1',
      headBg:    '#f5fae3',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f7fde0', '#d9f0a3'],
  },
  /** 姜黄：正黄，暖色里最亮的一档 */
  turmeric: {
    ec: {
      tick: '#a89a72',
      legend: '#544722',
      axisLine: '#eee1c0',
      split: '#f8f1de',
      palette: ['#eab308', '#facc15', '#ca8a04', '#f59e0b', '#fde047', '#d97706', '#a16207', '#ea580c', '#0f766e', '#84cc16'],
    },
    page: {
      bg:        '#fdf9e9',
      text:      '#2f2810',

      title:     '#2f2810',
      muted:     '#a89a72',
      cardBg:    '#ffffff',
      cardBorder:'#f1e5c3',
      rowBorder: '#f9f3e1',
      headBg:    '#fbf6e3',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fefadf', '#f7e79a'],
  },
  /** 香槟：哑金，比姜黄淡、比燕麦亮 */
  champagne: {
    ec: {
      tick: '#a99b7e',
      legend: '#55472c',
      axisLine: '#eee3cb',
      split: '#f8f2e6',
      palette: ['#d6b25e', '#c9a227', '#e5c884', '#b8860b', '#e8d9a8', '#a16207', '#8a6d3b', '#ca8a04', '#78716c', '#0f766e'],
    },
    page: {
      bg:        '#fbf8ef',
      text:      '#2e2718',

      title:     '#2e2718',
      muted:     '#a99b7e',
      cardBg:    '#ffffff',
      cardBorder:'#f0e7cf',
      rowBorder: '#f8f3e8',
      headBg:    '#faf6ea',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fbf6e2', '#ecdcae'],
  },
  /** 卡其：卡其偏绿，黄与绿之间那一格 */
  khaki: {
    ec: {
      tick: '#a2a08a',
      legend: '#4a4a2e',
      axisLine: '#e4e3d0',
      split: '#f2f2e5',
      palette: ['#a8a26a', '#8f8a52', '#c2bd8c', '#6b6b3a', '#d6d2a8', '#78716c', '#556b2f', '#0f766e', '#ca8a04', '#a16207'],
    },
    page: {
      bg:        '#f7f7ee',
      text:      '#2b2b1c',

      title:     '#2b2b1c',
      muted:     '#a2a08a',
      cardBg:    '#ffffff',
      cardBorder:'#e7e7d4',
      rowBorder: '#f3f3e7',
      headBg:    '#f5f5ea',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f6f7e0', '#dfe0b8'],
  },
  /** 杏黄：橙黄，比暖阳更黄更浅 */
  apricot: {
    ec: {
      tick: '#a89275',
      legend: '#584328',
      axisLine: '#eddcc3',
      split: '#f7efe0',
      palette: ['#ea8c00', '#f59e0b', '#d97706', '#fb923c', '#ca8a04', '#ea580c', '#fbbf24', '#0f766e', '#b45309', '#dc2626'],
    },
    page: {
      bg: '#fdf7ec',
      text: '#2e2415',

      title:     '#2e2415',
      muted: '#a89275',
      cardBg: '#ffffff',
      cardBorder: '#f0e2c8',
      rowBorder: '#f8f1e2',
      headBg: '#fbf3e2',
    },
    tone: { good: '#4d7c0f', warn: '#d97706', bad: '#b91c1c' },
    scale: ['#fef5e0', '#f7dda6'],
  },
  /** 暖阳：橙金，奶油底。色板里刻意留了两枚冷色（青 / 蓝），十色全暖的话
   *  相邻两条序列在图上就分不开了。 */
  warm: {
    ec: {
      tick: '#9a8b73',
      legend: '#5c4f3a',
      axisLine: '#e6dcc9',
      split: '#f4ede0',
      palette: ['#d97706', '#0f766e', '#dc2626', '#f59e0b', '#4d7c0f', '#ea580c', '#7c2d12', '#0891b2', '#ca8a04', '#be123c'],
    },
    page: {
      bg: '#fdf8ef',
      text: '#2b2418',

      title:     '#2b2418',
      muted: '#9a8b73',
      cardBg: '#ffffff',
      cardBorder: '#efe4cf',
      rowBorder: '#f7f0e3',
      headBg: '#fbf4e8',
    },
    tone: { good: '#4d7c0f', warn: '#d97706', bad: '#b91c1c' },
    scale: ['#fef6e7', '#f6dfae'],
  },
  /** 燕麦：米黄偏灰，暖色里最素的一套 */
  oat: {
    ec: {
      tick: '#a49b86',
      legend: '#4f4732',
      axisLine: '#e9e3d2',
      split: '#f5f2e8',
      palette: ['#a16207', '#ca8a04', '#78716c', '#b45309', '#0f766e', '#a8a29e', '#d97706', '#4d7c0f', '#57534e', '#0891b2'],
    },
    page: {
      bg: '#faf8f0',
      text: '#2c2818',

      title:     '#2c2818',
      muted: '#a49b86',
      cardBg: '#ffffff',
      cardBorder: '#eae5d3',
      rowBorder: '#f6f3e9',
      headBg: '#f8f5ea',
    },
    tone: { good: '#4d7c0f', warn: '#b45309', bad: '#b91c1c' },
    scale: ['#f9f5e2', '#e6dcb4'],
  },
  /** undefined */
  camel: {
    ec: {
      tick: '#a99b8c',
      legend: '#50412f',
      axisLine: '#ece2d7',
      split: '#f7f1ec',
      palette: ['#b08968', '#9c7a5c', '#c9a884', '#8a6642', '#ddc7a9', '#a16207', '#7f6047', '#78716c', '#0f766e', '#b45309'],
    },
    page: {
      bg:        '#faf6f1',
      text:      '#2c241b',

      title:     '#2c241b',
      muted:     '#a99b8c',
      cardBg:    '#ffffff',
      cardBorder:'#ece0d5',
      rowBorder: '#f7f1ec',
      headBg:    '#f9f3ec',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f8efe4', '#e3cdb2'],
  },
  /** 奶咖：棕，比燕麦深一档 */
  latte: {
    ec: {
      tick: '#a3948a',
      legend: '#4f4038',
      axisLine: '#e8ded6',
      split: '#f5efeb',
      palette: ['#92400e', '#b45309', '#a16207', '#78716c', '#ca8a04', '#78350f', '#d97706', '#0f766e', '#a8a29e', '#be123c'],
    },
    page: {
      bg: '#faf6f2',
      text: '#2c221c',

      title:     '#2c221c',
      muted: '#a3948a',
      cardBg: '#ffffff',
      cardBorder: '#eae0d8',
      rowBorder: '#f6f0eb',
      headBg: '#f8f1ea',
    },
    tone: { good: '#4d7c0f', warn: '#b45309', bad: '#b91c1c' },
    scale: ['#f8efe4', '#e6ceb2'],
  },
  /** 可可：深棕，这一族里最深的一套（仍是浅色主题：底色浅、字深） */
  cocoa: {
    ec: {
      tick: '#9b8a84',
      legend: '#463430',
      axisLine: '#e5d8d4',
      split: '#f3ebe9',
      palette: ['#78350f', '#9a3412', '#92400e', '#b45309', '#7c2d12', '#a16207', '#c2410c', '#57534e', '#0f766e', '#be123c'],
    },
    page: {
      bg: '#f9f4f2',
      text: '#2b1d19',

      title:     '#2b1d19',
      muted: '#9b8a84',
      cardBg: '#ffffff',
      cardBorder: '#e9dad5',
      rowBorder: '#f5ecea',
      headBg: '#f7ece9',
    },
    tone: { good: '#4d7c0f', warn: '#b45309', bad: '#b91c1c' },
    scale: ['#f6e9e2', '#e0c4b8'],
  },
  /** 豆沙：豆沙红，红族里最旧的一档 */
  dousha: {
    ec: {
      tick: '#a89090',
      legend: '#573a3a',
      axisLine: '#ecdcdc',
      split: '#f7eeee',
      palette: ['#a15c5c', '#b87a7a', '#8c4a4a', '#c99a9a', '#7d3f3f', '#a8626a', '#d8b4b4', '#0f766e', '#a16207', '#78716c'],
    },
    page: {
      bg:        '#f9f3f3',
      text:      '#2f2020',

      title:     '#2f2020',
      muted:     '#a89090',
      cardBg:    '#ffffff',
      cardBorder:'#ead9d9',
      rowBorder: '#f6eded',
      headBg:    '#f8efef',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f8ecec', '#e3c4c4'],
  },
  /** 石榴：正红，红族里最正的一档 */
  pomegranate: {
    ec: {
      tick: '#a88b86',
      legend: '#5a2924',
      axisLine: '#eed8d4',
      split: '#f8eae8',
      palette: ['#dc2626', '#ef4444', '#b91c1c', '#f87171', '#991b1b', '#fbbf24', '#f97316', '#0f766e', '#7f1d1d', '#a16207'],
    },
    page: {
      bg:        '#fdf4f3',
      text:      '#331b18',

      title:     '#331b18',
      muted:     '#a88b86',
      cardBg:    '#ffffff',
      cardBorder:'#f2dad6',
      rowBorder: '#f9ece9',
      headBg:    '#fbece9',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#feeceb', '#f8c4bd'],
  },
  /** 酒红：酒红压到底，红里最沉 */
  wine: {
    ec: {
      tick: '#a1888c',
      legend: '#4f2027',
      axisLine: '#e9d5d8',
      split: '#f6e9eb',
      palette: ['#7f1d1d', '#991b1b', '#b91c1c', '#9f1239', '#be123c', '#c2410c', '#6b1010', '#e11d48', '#a16207', '#0f766e'],
    },
    page: {
      bg:        '#faf3f4',
      text:      '#2f1519',

      title:     '#2f1519',
      muted:     '#a1888c',
      cardBg:    '#ffffff',
      cardBorder:'#ecd8db',
      rowBorder: '#f7ebed',
      headBg:    '#f9edef',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f9e6e8', '#e0b6bc'],
  },
  /** 绯樱：玫红 */
  rose: {
    ec: {
      tick: '#a08a94',
      legend: '#5f4450',
      axisLine: '#e8d8de',
      split: '#f5ebef',
      palette: ['#e11d48', '#a21caf', '#f43f5e', '#db2777', '#9333ea', '#fb7185', '#c026d3', '#be123c', '#7e22ce', '#f472b6'],
    },
    page: {
      bg: '#fdf5f7',
      text: '#2d1f26',

      title:     '#2d1f26',
      muted: '#a08a94',
      cardBg: '#ffffff',
      cardBorder: '#f0dfe5',
      rowBorder: '#f8eef2',
      headBg: '#fbeff3',
    },
    tone: { good: '#15803d', warn: '#c2410c', bad: '#be123c' },
    scale: ['#fdeef4', '#f6c9dc'],
  },
  /** 玫瑰：玫瑰金，粉里带一点铜 */
  rosegold: {
    ec: {
      tick: '#a8909a',
      legend: '#563a44',
      axisLine: '#ecdbe0',
      split: '#f7eef1',
      palette: ['#b76e79', '#c98d96', '#a15663', '#dbb0b6', '#8f4450', '#c084a8', '#e5c6ca', '#0f766e', '#a16207', '#78716c'],
    },
    page: {
      bg:        '#fbf4f5',
      text:      '#312227',

      title:     '#312227',
      muted:     '#a8909a',
      cardBg:    '#ffffff',
      cardBorder:'#eddce1',
      rowBorder: '#f8eff2',
      headBg:    '#faf1f3',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fbeef1', '#e9c8ce'],
  },
  /** 珊瑚：红里带橙，比绯樱更暖更亮 */
  coral: {
    ec: {
      tick: '#a88d84',
      legend: '#5d3a30',
      axisLine: '#eddad4',
      split: '#f7ebe8',
      palette: ['#f43f5e', '#fb7185', '#ea580c', '#e11d48', '#f97316', '#be123c', '#fda4af', '#0d9488', '#d97706', '#9f1239'],
    },
    page: {
      bg: '#fdf4f2',
      text: '#331d18',

      title:     '#331d18',
      muted: '#a88d84',
      cardBg: '#ffffff',
      cardBorder: '#f2dcd6',
      rowBorder: '#f9ece8',
      headBg: '#fbece8',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#feefec', '#f8ccbf'],
  },
  /** 蜜桃：粉橙，比珊瑚淡，粉与橙各占一半 */
  peach: {
    ec: {
      tick: '#ab9389',
      legend: '#5f3f31',
      axisLine: '#f0ded6',
      split: '#f9efeb',
      palette: ['#fb7185', '#fdba74', '#f97316', '#f472b6', '#f59e0b', '#e879a6', '#fca5a5', '#0ea5e9', '#ea580c', '#c026d3'],
    },
    page: {
      bg: '#fef5f1',
      text: '#34211a',

      title:     '#34211a',
      muted: '#ab9389',
      cardBg: '#ffffff',
      cardBorder: '#f5dfd6',
      rowBorder: '#fbece6',
      headBg: '#fdeee8',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fff0e8', '#fbd0b4'],
  },
  /** 梅红：洋红，红族里最艳的一档 */
  magenta: {
    ec: {
      tick: '#a68ba6',
      legend: '#572457',
      axisLine: '#ecd8ec',
      split: '#f7eaf7',
      palette: ['#db2777', '#ec4899', '#be185d', '#f472b6', '#9d174d', '#c026d3', '#f9a8d4', '#7c3aed', '#0f766e', '#f59e0b'],
    },
    page: {
      bg:        '#fdf3f8',
      text:      '#33182a',

      title:     '#33182a',
      muted:     '#a68ba6',
      cardBg:    '#ffffff',
      cardBorder:'#f2d9e8',
      rowBorder: '#f9ecf4',
      headBg:    '#fbeef5',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fdeaf5', '#f7c2dd'],
  },
  /** 胭脂：胭脂压暗，比梅红沉一档 */
  rouge: {
    ec: {
      tick: '#9c8490',
      legend: '#4a1c30',
      axisLine: '#e6d0d9',
      split: '#f5e7ec',
      palette: ['#8f2049', '#a83a5e', '#701735', '#c26a88', '#5e1229', '#b03060', '#d99cb3', '#7c3aed', '#a16207', '#0f766e'],
    },
    page: {
      bg:        '#faf1f4',
      text:      '#2c1320',

      title:     '#2c1320',
      muted:     '#9c8490',
      cardBg:    '#ffffff',
      cardBorder:'#ead3dc',
      rowBorder: '#f6e9ee',
      headBg:    '#f8ebf0',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f8e4ec', '#ddb2c2'],
  },
  /** 青莲：青莲偏蓝，紫族里最灰的一档 */
  violetblue: {
    ec: {
      tick: '#918cae',
      legend: '#3a3160',
      axisLine: '#dfdcf0',
      split: '#efedf7',
      palette: ['#7c68a8', '#8b7ab8', '#6b5a94', '#a394c7', '#5b4a80', '#7c3aed', '#c4b5fd', '#6366f1', '#0f766e', '#a16207'],
    },
    page: {
      bg:        '#f5f4fa',
      text:      '#211c38',

      title:     '#211c38',
      muted:     '#918cae',
      cardBg:    '#ffffff',
      cardBorder:'#e2dff0',
      rowBorder: '#f0eff8',
      headBg:    '#efeefa',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f0eeff', '#cfc7e8'],
  },
  /** 紫藤：紫 */
  violet: {
    ec: {
      tick: '#8f8aa8',
      legend: '#4c4668',
      axisLine: '#ddd8ec',
      split: '#efecf7',
      palette: ['#7c3aed', '#2563eb', '#a855f7', '#4f46e5', '#c026d3', '#6366f1', '#8b5cf6', '#0ea5e9', '#d946ef', '#4338ca'],
    },
    page: {
      bg: '#f7f5fd',
      text: '#221d33',

      title:     '#221d33',
      muted: '#8f8aa8',
      cardBg: '#ffffff',
      cardBorder: '#e5e0f3',
      rowBorder: '#f1eefa',
      headBg: '#f4f1fc',
    },
    tone: { good: '#15803d', warn: '#b45309', bad: '#be123c' },
    scale: ['#f2efff', '#d6cdf7'],
  },
  /** 葡萄：葡萄紫，紫里最深 */
  grape: {
    ec: {
      tick: '#9089b0',
      legend: '#372a66',
      axisLine: '#dedaf0',
      split: '#efedf8',
      palette: ['#6d28d9', '#7c3aed', '#8b5cf6', '#5b21b6', '#a78bfa', '#4c1d95', '#9333ea', '#6366f1', '#c026d3', '#2563eb'],
    },
    page: {
      bg:        '#f4f2fd',
      text:      '#1e1838',

      title:     '#1e1838',
      muted:     '#9089b0',
      cardBg:    '#ffffff',
      cardBorder:'#e0dbf3',
      rowBorder: '#efedfa',
      headBg:    '#eeebfa',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f0ebff', '#cdbdf7'],
  },
  /** 丁香：淡紫，比紫藤浅一档、粉一档 */
  lilac: {
    ec: {
      tick: '#9690b0',
      legend: '#443c68',
      axisLine: '#e0dcf0',
      split: '#f1eff8',
      palette: ['#a78bfa', '#8b5cf6', '#c084fc', '#7c3aed', '#6366f1', '#d8b4fe', '#e879f9', '#2563eb', '#9333ea', '#0ea5e9'],
    },
    page: {
      bg: '#f8f6fd',
      text: '#241e3a',

      title:     '#241e3a',
      muted: '#9690b0',
      cardBg: '#ffffff',
      cardBorder: '#e6e1f5',
      rowBorder: '#f2effa',
      headBg: '#f2eefb',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#f4efff', '#d8c8fa'],
  },
  /** 绛紫：绛紫带红，紫族里最暖的一档 */
  mulberry: {
    ec: {
      tick: '#a48bb0',
      legend: '#54236a',
      axisLine: '#ebd7f0',
      split: '#f7ebfa',
      palette: ['#a21caf', '#c026d3', '#86198f', '#d946ef', '#701a75', '#e879f9', '#9333ea', '#7c3aed', '#db2777', '#0f766e'],
    },
    page: {
      bg:        '#fbf2fd',
      text:      '#2f1836',

      title:     '#2f1836',
      muted:     '#a48bb0',
      cardBg:    '#ffffff',
      cardBorder:'#f0d8f5',
      rowBorder: '#f8ebfb',
      headBg:    '#faeefc',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fbe9ff', '#eec2f5'],
  },
  /** 藕荷：紫里透粉，紫藤（紫）与绯樱（玫红）之间那一档 */
  lotus: {
    ec: {
      tick: '#a894a0',
      legend: '#5c3f4e',
      axisLine: '#ecdde5',
      split: '#f7eef2',
      palette: ['#c084a8', '#d8b4c8', '#a855a0', '#be185d', '#e879a6', '#9333ea', '#f0abcf', '#7c3aed', '#db2777', '#0ea5e9'],
    },
    page: {
      bg: '#fcf5f8',
      text: '#2f1f28',

      title:     '#2f1f28',
      muted: '#a894a0',
      cardBg: '#ffffff',
      cardBorder: '#f0dfe8',
      rowBorder: '#f9eef4',
      headBg: '#fbeef4',
    },
    tone: { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    scale: ['#fbeaf2', '#eec8dc'],
  },
  /** 松林：深墨绿（**深色主题**）。与 `screen` 同一路数——深底配高亮，
   *  `scale` 因此和浅色那几套反过来取深色（见 `scale` 那个字段的说明）。 */
  forest: {
    dark: true,
    ec: {
      tick: '#7f9a86',
      legend: '#c6d8cb',
      axisLine: '#22392c',
      split: '#16281e',
      palette: ['#4ade80', '#a3e635', '#22d3ee', '#fbbf24', '#34d399', '#60a5fa', '#facc15', '#2dd4bf', '#86efac', '#fb923c'],
    },
    page: {
      bg: '#08150f',
      text: '#e3efe7',

      title:     '#e3efe7',
      muted: '#7f9a86',
      cardBg: '#102219',
      cardBorder: '#1c3527',
      rowBorder: '#152b20',
      headBg: '#132a20',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#1b3d2a', '#2c6b48'],
  },
  /** 深海：青绿底的深色，与松林同为绿系但走的是青，比松林亮一点 */
  abyss: {
    dark: true,
    ec: {
      tick: '#7b9aa0',
      legend: '#c0dbe0',
      axisLine: '#1e3b40',
      split: '#122b30',
      palette: ['#2dd4bf', '#22d3ee', '#4ade80', '#38bdf8', '#5eead4', '#a3e635', '#fbbf24', '#60a5fa', '#34d399', '#f472b6'],
    },
    page: {
      bg: '#04171a',
      text: '#dff2f2',

      title:     '#dff2f2',
      muted: '#7b9aa0',
      cardBg: '#0a2429',
      cardBorder: '#143840',
      rowBorder: '#0f2e34',
      headBg: '#0c2a30',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#134348', '#1f7078'],
  },
  /** 夜幕（原名「大屏」）：深藏青底 + 高亮，给投影/竖屏看的仪表盘观感。
   *
   *  它是**深色主题，不是大屏模式**：换它一点尺寸都不改，版式该分页还分页、该瀑布还瀑布。
   *  从前导出设置里另有一项叫「大屏」的**导出模式**（收工具条＋等比铺满＋自动翻页），
   *  2026-09-27 连面板行一起撤了——**主题这一档不跟着走**，它与版式正交、照旧可单独选
   *  （撤的那一项见 §21.32）。也正因为那一项已经不在了，「大屏」这两个字留在这儿只会让人
   *  以为还得去别处开个开关，所以这一轮（§21.33）把它的**文案**改成了「夜幕」。
   *  **只动文案**：`screen` 这个键是落盘的值，跟着改会让老报表当场 `BAD_THEME`。
   *
   *  `scale` 这一档与浅色那几套**反过来**取深色：色阶只上底色、不动字色（见 report-format.ts），
   *  深底主题的字是浅的，浅色阶会让「浅字压浅底」直接读不出来。 */
  screen: {
    dark: true,
    ec: {
      tick: '#8b98a9',
      legend: '#c9d4e2',
      axisLine: '#2a3850',
      split: '#1b2740',
      palette: ['#4dabf7', '#22d3ee', '#4ade80', '#fbbf24', '#a78bfa', '#fb923c', '#f472b6', '#f87171', '#a3e635', '#60a5fa'],
    },
    page: {
      bg: '#0b1220',
      text: '#e6edf3',

      title:     '#e6edf3',
      muted: '#8b98a9',
      cardBg: '#121c2e',
      cardBorder: '#1f2b40',
      rowBorder: '#1a2436',
      headBg: '#17233a',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#1d3f63', '#2a6ba5'],
  },
  /** 午夜：比夜幕更暗更蓝的藏青，底色压到近黑 */
  midnight: {
    dark: true,
    ec: {
      tick: '#7f8ba6',
      legend: '#c3cee6',
      axisLine: '#26314b',
      split: '#18213a',
      palette: ['#60a5fa', '#818cf8', '#38bdf8', '#a78bfa', '#22d3ee', '#4ade80', '#fbbf24', '#f472b6', '#c084fc', '#34d399'],
    },
    page: {
      bg: '#080d1a',
      text: '#e2e8f5',

      title:     '#e2e8f5',
      muted: '#7f8ba6',
      cardBg: '#0f1730',
      cardBorder: '#1c2745',
      rowBorder: '#16203a',
      headBg: '#131c33',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#1b2a52', '#324b86'],
  },
  /** 星空：深紫底，色板整片高亮紫粉——十一套深色里最艳的一套 */
  starry: {
    dark: true,
    ec: {
      tick: '#8b8fb5',
      legend: '#d0d3ec',
      axisLine: '#33305a',
      split: '#221f42',
      palette: ['#a78bfa', '#60a5fa', '#f472b6', '#22d3ee', '#c084fc', '#4ade80', '#fbbf24', '#818cf8', '#e879f9', '#38bdf8'],
    },
    page: {
      bg: '#0d0a1c',
      text: '#e8e6f5',

      title:     '#e8e6f5',
      muted: '#8b8fb5',
      cardBg: '#171334',
      cardBorder: '#282154',
      rowBorder: '#1f1a42',
      headBg: '#1b1740',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#2b2260', '#4a3a9e'],
  },
  /** 夜紫：紫黑底配粉紫（**深色主题**） */
  nocturne: {
    dark: true,
    ec: {
      tick: '#8f86a8',
      legend: '#d5c9e8',
      axisLine: '#392a4d',
      split: '#251a35',
      palette: ['#f472b6', '#e879f9', '#c084fc', '#fb7185', '#a78bfa', '#f9a8d4', '#d946ef', '#818cf8', '#fbbf24', '#22d3ee'],
    },
    page: {
      bg:        '#150b20',
      text:      '#ece4f5',

      title:     '#ece4f5',
      muted:     '#8f86a8',
      cardBg:    '#1f1230',
      cardBorder:'#32204a',
      rowBorder: '#291739',
      headBg:    '#251534',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#3a2358', '#5f3a8f'],
  },
  /** 余烬：炭红底，像熄了还在红的火（**深色主题**） */
  ember: {
    dark: true,
    ec: {
      tick: '#a88b86',
      legend: '#e8cfc7',
      axisLine: '#4a2a26',
      split: '#331d1a',
      palette: ['#ef4444', '#f87171', '#fb923c', '#fbbf24', '#fca5a5', '#e11d48', '#f97316', '#f472b6', '#a3e635', '#60a5fa'],
    },
    page: {
      bg:        '#1a0d0d',
      text:      '#f2e2df',

      title:     '#f2e2df',
      muted:     '#a88b86',
      cardBg:    '#261414',
      cardBorder:'#3d2220',
      rowBorder: '#301a19',
      headBg:    '#2c1817',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#452020', '#73332f'],
  },
  /** 暗金：暖黑底压金（**深色主题**） */
  ingot: {
    dark: true,
    ec: {
      tick: '#a89a78',
      legend: '#e8dcb8',
      axisLine: '#463a1e',
      split: '#2f2715',
      palette: ['#fbbf24', '#facc15', '#f59e0b', '#d97706', '#fde047', '#eab308', '#b45309', '#a3e635', '#22d3ee', '#f472b6'],
    },
    page: {
      bg:        '#17120b',
      text:      '#f0e8d5',

      title:     '#f0e8d5',
      muted:     '#a89a78',
      cardBg:    '#221b11',
      cardBorder:'#392e1c',
      rowBorder: '#2b2315',
      headBg:    '#282013',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#3f331a', '#6b5626'],
  },
  /** 石墨：深色里的中性那套（不带明显色相），与深色底同族的「灰」 */
  graphite: {
    dark: true,
    ec: {
      tick: '#8e969e',
      legend: '#cbd2d9',
      axisLine: '#333a41',
      split: '#22282e',
      palette: ['#94a3b8', '#60a5fa', '#4ade80', '#fbbf24', '#a78bfa', '#fb923c', '#f472b6', '#22d3ee', '#a3e635', '#f87171'],
    },
    page: {
      bg: '#101316',
      text: '#e6e9ec',

      title:     '#e6e9ec',
      muted: '#8e969e',
      cardBg: '#191d21',
      cardBorder: '#282e34',
      rowBorder: '#20262b',
      headBg: '#1d2328',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#2a333c', '#42566b'],
  },
  /** 玄墨：近纯黑底配霓虹，深色里对比最强的一套（**深色主题**） */
  obsidian: {
    dark: true,
    ec: {
      tick: '#8890a0',
      legend: '#d2d8e4',
      axisLine: '#2c3138',
      split: '#1c2025',
      palette: ['#22d3ee', '#a3e635', '#f472b6', '#fbbf24', '#4ade80', '#818cf8', '#f87171', '#e879f9', '#38bdf8', '#fde047'],
    },
    page: {
      bg:        '#05060a',
      text:      '#e4e8ef',

      title:     '#e4e8ef',
      muted:     '#8890a0',
      cardBg:    '#0e1116',
      cardBorder:'#1d222a',
      rowBorder: '#151920',
      headBg:    '#12161c',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#1b2430', '#33445c'],
  },
  /** 暮色：深棕底的暖色深色，深色里偏暖的三套之一（另两套是余烬与暗金） */
  dusk: {
    dark: true,
    ec: {
      tick: '#a1918c',
      legend: '#e0cfc9',
      axisLine: '#42322e',
      split: '#2f2220',
      palette: ['#fb923c', '#fbbf24', '#f472b6', '#a78bfa', '#f87171', '#4ade80', '#22d3ee', '#fca5a5', '#c084fc', '#60a5fa'],
    },
    page: {
      bg: '#181110',
      text: '#f0e4df',

      title:     '#f0e4df',
      muted: '#a1918c',
      cardBg: '#241a18',
      cardBorder: '#372926',
      rowBorder: '#2c211e',
      headBg: '#2a1e1c',
    },
    tone: { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' },
    scale: ['#4a3229', '#7a5238'],
  },
}

/* ---------------------------------------------------------------------------
 * **AI 画廊那 96 套 → 渲染用的完整 token**（2026-10-17 用户：「irt 的主题改成和主 AI 创建报表时
 * 弹出的主题一样的」）。
 *
 *  AI 那份（`@gongweidazi/shared` 的 `REPORT_THEMES`）只有画廊要看的那几样：底色 / 卡片 / 描边 /
 *  正文 / 次要色 / 主色 / 图表色。报表的四个渲染面还要 `ec.tick`、`rowBorder`、`headBg`、`tone`、
 *  `scale` 这些更细的格子——**从共享那几样派生**，不另抄一份色板：抄一份就是两份真源，改一边
 *  另一边迟早不同步。派生规则只碰颜色，不碰尺寸（那张硬约束照旧）。
 *
 *  老 59 套**整套留着**（`LEGACY_REPORT_THEMES`）：老报表的 `report.theme` 里存的是那些键名，
 *  解析与产物都得认；选择器不再铺开它们，但当前用着的那一套会单独出现在画廊顶上。
 */
function hexRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** 把 `b` 按 `k` 混进 `a`（k=0 → a，k=1 → b）。共享主题与派生格里都是 6 位 hex。 */
function mixHex(a: string, b: string, k: number): string {
  const [ar, ag, ab] = hexRgb(a)
  const [br, bg, bb] = hexRgb(b)
  const ch = (x: number, y: number) => Math.round(x * (1 - k) + y * k)
  const h = (v: number) => v.toString(16).padStart(2, '0')
  return `#${h(ch(ar, br))}${h(ch(ag, bg))}${h(ch(ab, bb))}`
}

/** 近似的相对亮度（sRGB 加权）：只用来判「这套要不要按深色画表单控件」。 */
function luminance(hex: string): number {
  const [r, g, b] = hexRgb(hex).map((v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function themeFromShared(t: SharedReportTheme): ReportTheme {
  const dark = luminance(t.bg) < 0.42
  const palette = t.chart.length ? t.chart : [t.accent]
  return {
    dark,
    ec: {
      tick: t.muted,
      legend: t.text,
      axisLine: t.border,
      split: t.border,
      palette,
    },
    page: {
      bg: t.bg,
      text: t.text,
      title: t.text,
      muted: t.muted,
      cardBg: t.card,
      cardBorder: t.border,
      rowBorder: mixHex(t.card, t.border, 0.55),
      headBg: mixHex(t.card, t.accent, dark ? 0.12 : 0.05),
    },
    // 语义色不跟着品牌走：好/坏在两套底色上都得读得出，深色那档提亮
    tone: dark
      ? { good: '#4ade80', warn: '#fbbf24', bad: '#f87171' }
      : { good: '#16a34a', warn: '#d97706', bad: '#dc2626' },
    // 色阶两端：从页面底色往主色混，浅底与深底都落在「同色系、低饱和」那一段
    scale: [mixHex(t.bg, t.accent, 0.1), mixHex(t.bg, t.accent, 0.26)],
  }
}

const SHARED_THEME_RECORD: Record<string, ReportTheme> = Object.fromEntries(
  SHARED_THEMES.map((t) => [t.id, themeFromShared(t)]),
)

/** 渲染用的整张表：**共享 96 套 + 老 59 套**。 */
export const REPORT_THEMES: Record<string, ReportTheme> = { ...LEGACY_REPORT_THEMES, ...SHARED_THEME_RECORD }

/** 选择器与产物工具条上铺的那一批：**与 AI 画廊同一份、同一顺序**（96 套）。
 *
 *  名字是共享表的 `id`（`biz-blue` 这种），不是中文名——中文名是给人看的，`id` 才是落盘的值。
 *  加一套主题只改共享那张表（`packages/shared/src/report-themes.ts`），这里自动跟着长；
 *  sidecar 的 `report_schema.THEMES` 仍要补上那个 id，否则保存时是 `BAD_THEME`。 */
export const REPORT_THEME_NAMES: string[] = SHARED_THEMES.map((t) => t.id)

/** 老的 59 套名字。**只给存量定义用**：解析、存盘、当前主题那一张卡还认它们，选择器不铺。 */
export const LEGACY_THEME_NAMES: string[] = [
  'business', 'vivid', 'muted', 'pastel', 'paper', 'inkwash', 'ink',
  'glacier', 'sky', 'lake', 'sea', 'azure', 'indigo', 'navy',
  'celadon', 'billow',
  'mint', 'fresh', 'peacock', 'deepgreen', 'bamboo', 'olive', 'sage', 'lime',
  'turmeric', 'champagne', 'khaki',
  'apricot', 'warm', 'oat', 'camel', 'latte', 'cocoa',
  'dousha', 'pomegranate', 'wine', 'rose', 'rosegold', 'coral', 'peach', 'magenta', 'rouge',
  'violetblue', 'violet', 'grape', 'lilac', 'mulberry', 'lotus',
  'forest', 'abyss', 'screen', 'midnight', 'starry', 'nocturne', 'ember', 'ingot', 'graphite', 'obsidian', 'dusk',
]

/** 新报表的起手主题（共享表第一套）。**老报表缺省仍回落 `business`**（`DEFAULT_REPORT_THEME`）：
 *  它们定义里没写主题，换成新名字会当场换颜色。 */
/** 主题**分组名是数据键**（`THEME_GROUPS` 里就是中文），界面上要按语言显示：
 *  分组名 → `report.theme.group.<key>` 的后缀。组件里 t(`report.theme.group.${…}`) 取。 */
export const THEME_GROUP_KEY: Record<string, string> = {
  商务: 'business',
  极简: 'minimal',
  科技: 'tech',
  教育: 'education',
  自然: 'nature',
  活力: 'vivid',
  暗色: 'dark',
  报刊: 'newspaper',
}

export const DEFAULT_SHARED_THEME: string = REPORT_THEME_NAMES[0]

export const DEFAULT_REPORT_THEME: ReportThemeName = 'business'

/** 这个主题名是不是 AI 画廊那 96 套之一；是的话返回共享那份（标签、分组都从它来）。 */
export function sharedThemeOf(name?: unknown): SharedReportTheme | undefined {
  return typeof name === 'string' ? SHARED_THEMES.find((t) => t.id === name) : undefined
}

// ---------------------------------------------------------------------------
// C4：作者逐格改过的颜色
// ---------------------------------------------------------------------------

/** 自定义主题在产物里的那一个**名字**（`<html data-report-theme>` 与运行时那个键）。
 *
 *  它**不是** `ReportThemeName`——预置的那几套是「主题表里的常量」，它是「这一份文档自己算出来的
 *  一份」。但在产物里两者是同一层东西：读者拨的就是这个属性，预置的块与它那一块长得一模一样。 */
export const CUSTOM_THEME_NAME = 'custom'

/** 可以改的那 16 个槽，**顺序即面板上的顺序**（分组：图表 → 页面 → 语义色 → 色阶）。
 *
 *  也是 sidecar `report_schema.THEME_SLOTS` 的那一份——两处必须逐字一致，漂了的样子是
 *  「面板上改得了、存不进去」（`report-theme.spec.ts` 的跨语言镜像钉这条）。
 *  类型 `ThemeSlot` 住在 `office-client`（协议声明处），这一份是**运行时的闭集**：
 *  少写一个 tsc 不报（数组比联合类型宽是不允许的、窄则不报），所以 spec 里另有一条
 *  「每一个槽在 `ReportTheme` 上都取得到颜色」兜住漏写。 */
export const THEME_SLOTS: readonly ThemeSlot[] = [
  'ec.tick', 'ec.legend', 'ec.axisLine', 'ec.split', 'ec.palette',
  'page.bg', 'page.text', 'page.muted', 'page.cardBg', 'page.cardBorder', 'page.rowBorder', 'page.headBg',
  'tone.good', 'tone.warn', 'tone.bad',
  'scale',
]

/** `ec.palette` 最多几色（与 `report_schema.MAX_PALETTE` 同一个值）。与 `scale` 那「恰好 2 个」
 *  一样是**取值规则**：图表色板少于 1 个没得画，多到十来个 ECharts 自己循环取也够了。 */
export const PALETTE_MAX = 12

/** 颜色值的闭集写法：`#rgb` / `#rrggbb`。与 sidecar `report_schema.COLOR_RE` 同一个口径。
 *
 *  **刻意不收 `#rrggbbaa`**（计划 §C4.1 那一条写的是收三种，落地时砍掉一种，理由如下）：
 *  这 16 个槽在**每一处消费它们的地方都被当成不透明色**——色阶要两端插值（`lerpHex`）、
 *  数据条要现算 rgba（`rgbaOf`）、产物里那个悬停色要 `tint`、PPTX 要转成 `RGBColor`，
 *  这四处的尺子都是**六位**（`parseHex` 那条正则）。收下八位而各处读不了，症状是
 *  「色阶变成一整片同色」「数据条没了透明度」——**静默错**，正是这个仓最不该出的那类。
 *  与其让八位进来再在那儿被悄悄丢掉，不如在这一层当场拒（与 C2 拒写错键同一条口径）。 */
export const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/** 归一成六位小写 `#rrggbb`：三位简写展开、大小写拉平。认不出返回 undefined。
 *
 *  **归一放在这一层做一次**（`resolveTheme` 出口），下游七处消费颜色的地方因此只需要认一种写法
 *  ——它们本来也只会认一种。 */
export function normalizeColor(v: unknown): string | undefined {
  const m = typeof v === 'string' ? COLOR_RE.exec(v.trim()) : null
  if (!m) return undefined
  const h = m[0].slice(1).toLowerCase()
  return `#${h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h}`
}

/** 认不出的名字一律回落 business：老报表没有 `theme` 键，手写的 json 也可能带个野名字。
 *  这里**不报错**——颜色认不出来最多是观感回落，为它在渲染路径上炸掉不划算
 *  （名字本身合不合法由 `report_schema.THEMES` 在落盘时把关）。
 *
 *  **判据是那张表本身**（`Object.prototype.hasOwnProperty`），不是一串手写的名字：主题一多，
 *  手写那份就是个迟早漏一个的地方——而漏了的样子是**静默回落
 *  到 business**（作者选了「松林」，产物却是商务色），不是报错。`hasOwnProperty` 还顺手挡住
 *  了 `'toString'` / `'__proto__'` 这种**原型上的键**——`REPORT_THEMES[name]` 那种下标写法
 *  会把它们取出来。 */
export function themeNameOf(name?: unknown): ReportThemeName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(REPORT_THEMES, name)
    ? (name as ReportThemeName)
    : DEFAULT_REPORT_THEME
}

export function reportTheme(name?: unknown): ReportTheme {
  return REPORT_THEMES[themeNameOf(name)]
}

/** `customThemeOf` 的出口形状：`base` 已经过 `themeNameOf`，是**认得出的那一套**
 *  （定义里那个 `ReportCustomTheme.base` 是 `string`——盘上那份是未受信任的 JSON，
 *  写个野名字进来是常有的事；到了这一层它已经被收拢过）。 */
export interface ResolvedCustomTheme {
  base: ReportThemeName
  overrides: Partial<Record<ThemeSlot, string | string[]>>
}

type Box = Record<string, unknown>
const pathOf = (slot: ThemeSlot) => slot.split('.')

/** 从一套主题里取某个槽的当前值（数组槽给副本）。 */
function slotValue(theme: ReportTheme, slot: ThemeSlot): string | string[] {
  const v = pathOf(slot).reduce<unknown>((o, k) => (o as Box | undefined)?.[k], theme)
  return Array.isArray(v) ? [...(v as string[])] : String(v)
}

/** 往一套主题里写某个槽。调用方保证槽名合法（`THEME_SLOTS` 是闭集）。 */
function setSlot(theme: ReportTheme, slot: ThemeSlot, v: string | string[]): void {
  const [a, b] = pathOf(slot)
  if (!b) (theme as unknown as Box)[a] = Array.isArray(v) ? [...v] : v
  else ((theme as unknown as Box)[a] as Box)[b] = Array.isArray(v) ? [...v] : v
}

/** 一套主题的浅拷贝（数组槽各拿一份新的）。**必须逐层抄**：`applyOverrides` 会往副本里写，
 *  抄漏一层就直接改到了 `REPORT_THEMES` 上——那一次「自定义」会**永久污染预置里的那一套**
 *  （症状是「换了张报表颜色还在」，重启才好）。 */
function cloneTheme(t: ReportTheme): ReportTheme {
  return {
    ...t,
    ec: { ...t.ec, palette: [...t.ec.palette] },
    page: { ...t.page },
    tone: { ...t.tone },
    scale: [...t.scale] as [string, string],
  }
}

/** 一个槽上的值合不合法；合法则归一，否则 undefined（= 当成没写过）。
 *
 *  **数组槽的长度是取值规则不是安全边界**：`scale` 恰好 2（色阶两端）、`ec.palette` 1..12。
 *  一条不合法**整槽丢掉**（不是丢掉那一个颜色）——半条色板比没有更难看，而 sidecar 那边
 *  落盘时会当场拒，作者拿得到的是一句明确的报错，不是一份画歪了的产物。 */
function normalizeSlot(slot: ThemeSlot, v: unknown): string | string[] | undefined {
  if (slot === 'scale' || slot === 'ec.palette') {
    if (!Array.isArray(v)) return undefined
    if (slot === 'scale' ? v.length !== 2 : v.length < 1 || v.length > PALETTE_MAX) return undefined
    const cs = v.map(normalizeColor)
    return cs.every((c): c is string => !!c) ? cs : undefined
  }
  return normalizeColor(v)
}

/** 定义里那份自定义主题，**归一过的**（未知槽丢掉、不合法整槽丢掉、颜色展成六位）。
 *  返回 undefined = 这一份定义没有自定义主题。
 *
 *  读的是**未受信任的 JSON**：一条手写的或老版本的 `customTheme` 不该让渲染炸掉，
 *  所以这里与 `formatRules` 同一条口径——认得出几格算几格，合法性由 sidecar 落盘时把关。 */
export function customThemeOf(doc?: unknown): ResolvedCustomTheme | undefined {
  const raw = metaOf(doc)?.customTheme
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as { base?: unknown; overrides?: unknown }
  const overrides: Partial<Record<ThemeSlot, string | string[]>> = {}
  const src = r.overrides
  if (src && typeof src === 'object' && !Array.isArray(src)) {
    for (const slot of THEME_SLOTS) {
      const ok = normalizeSlot(slot, (src as Box)[slot])
      if (ok !== undefined) overrides[slot] = ok
    }
  }
  return { base: themeNameOf(r.base), overrides }
}

/** 基础主题 + 逐槽覆盖，出一套**新**的颜色。**只在这一层做**，五个面拿到的永远是已解析的一套。 */
function applyOverrides(base: ReportThemeName, overrides: ResolvedCustomTheme['overrides']): ReportTheme {
  const out = cloneTheme(REPORT_THEMES[base])
  for (const slot of THEME_SLOTS) {
    const v = overrides[slot]
    if (v !== undefined) setSlot(out, slot, v)
  }
  return out
}

export function resolveTheme(doc?: unknown): ReportTheme {
  const custom = customThemeOf(doc)
  // 给了 customTheme 时 **base 覆盖 theme**：`theme` 退成「作者上一次挑的预置」（也是下一次
  // 进自定义模式时的种子），不再是生效的那一套。
  return custom ? applyOverrides(custom.base, custom.overrides) : reportTheme(metaOf(doc)?.theme)
}

/** 两个槽上的值是不是同一个。数组槽比内容，不比引用（`slotValue` 每次给的都是一份新副本）。 */
function sameSlot(a: ReportTheme, b: ReportTheme, slot: ThemeSlot): boolean {
  const x = slotValue(a, slot)
  const y = slotValue(b, slot)
  return Array.isArray(x) || Array.isArray(y) ? JSON.stringify(x) === JSON.stringify(y) : x === y
}

/** 从**一份产物定义**里取主题（五个渲染面的统一入口：它们手里都有一份 `ReportDoc`）。
 *  **它就是 C4.2 要的那个 `resolveTheme(doc)`**——名字没换，因为五个面本来就已经全走这一个
 *  入口了（`grep REPORT_THEMES[` 只剩本文件与 `themeVarsCss` 那一处），换名字只是把十几处
 *  调用点重写一遍，不多买一条纪律。
 *
 *  **参数收 `unknown`、元信息那一层由 `metaOf` 推**（§1 判据）：这一份颜色板是**三族共用**的
 *  （名字里的 report 是历史），而三族的元信息键名**就是族名**，所以这里写不出任何
 *  `if (family === …)`——文档与演示的定义直接整份传进来即可，不必先自己摘出 `doc` 那一层。
 *  报表那十几个调用点因此一个字都没动。 */
export function themeOfDoc(doc?: unknown): ReportTheme {
  return resolveTheme(doc)
}

/** 产物要**额外**带的那一份自定义主题；不必带则 undefined。
 *
 *  判据是**颜色本身**：解析出来的这一套与「定义里那个 `theme` 所指的预置」逐格相同时就不带
 *  ——作者进了自定义模式却一格没改，多带一块与某一套一模一样的变量、再让读者在工具条上多看到
 *  一个「点下去毫无变化」的选项，是凭空多出来的一个「按了没反应」。
 *
 *  **为什么不能只看「改过格子没有」**：`base` 能单独换（面板上那颗「基础主题」下拉，
 *  换它不动已改过的格）。作者把基础主题从商务换成素雅、一格不改时，解析出来的是**素雅**的颜色，
 *  而按「改没改过格子」判就会**不带**那一块——产物于是照 `theme` 那个名字（商务）取色：
 *  同一次导出，HTML 一份商务色、PNG/PDF 一份素雅色。颜色对不对这件事只能问颜色。
 *
 *  `dark` 也要比：它不在槽表里（它是「Pico 控件用浅壳还是深壳」那个开关），
 *  产物里那一块 CSS 变量的 `color-scheme` 正是它，单看颜色会漏 `screen` 那一套。 */
export function extraThemeOfDoc(doc?: unknown): ReportTheme | undefined {
  const custom = customThemeOf(doc)
  if (!custom) return undefined
  const resolved = applyOverrides(custom.base, custom.overrides)
  const named = reportTheme(metaOf(doc)?.theme)
  if (!!named.dark === !!resolved.dark && THEME_SLOTS.every((s) => sameSlot(resolved, named, s))) {
    return undefined
  }
  return resolved
}

/** **产物**里 `<html data-report-theme>` 与运行时 `THEME_NAME` 要的那个名字：
 *  要带自定义那一块就是 `'custom'`，否则是那一套预置的名字。
 *
 *  **判据必须与 `extraThemeOfDoc` 逐字相同**（就是问它）：这个名字与产物里那第五块 CSS 变量、
 *  运行时那张表的第五个键是**同一件事的三处**，任何一处松了口，读者拨到 `custom` 时那几块
 *  变量就落回 `:root` 的缺省色——整篇底色变成没主题的样子，且不报错。 */
export function artifactThemeName(doc?: unknown): string {
  return extraThemeOfDoc(doc) ? CUSTOM_THEME_NAME : themeNameOf(metaOf(doc)?.theme)
}

/** **编辑器**（工具条那颗下拉、设置里那颗分段控件）要的那个名字：只要定义里有 `customTheme`
 *  就是 `'custom'`——**与「产物带不带那一块」是两个问题**。
 *
 *  那个问「产物里该写哪一块的颜色」（判据是颜色，见上），这个问「作者现在停在哪儿」。
 *  差了会出这两种症状——用产物那个，作者刚点进自定义模式时选中态会跳回预置那格，看着像没点着；
 *  用这一个去写 `<html>`，产物里会指着一块不存在的变量（颜色静默落回 `:root` 缺省）。 */
export function editorThemeName(doc?: unknown): string {
  return customThemeOf(doc) ? CUSTOM_THEME_NAME : themeNameOf(metaOf(doc)?.theme)
}

/** 某一格现在的颜色（面板画取色器用）——从**已解析**的那一套里取，所以自定义模式下
 *  未覆盖的格显示的是基础主题的颜色，而不是空。 */
export function slotColorOf(theme: ReportTheme, slot: ThemeSlot): string | string[] {
  return slotValue(theme, slot)
}

