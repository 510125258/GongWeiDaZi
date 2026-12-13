/**
 * **工具落地页的内容模型**：给定一支工具与一个 `t`，产出一页要说的全部文字与链接。
 *
 * 为什么要有这一层（2026-10-04）：官网的**静态页**（构建期预渲染给爬虫看）与**真页**
 * （React 渲染给人看）是两个渲染器。两边各写一遍文案装配，迟早会漂移——而"静态页与真页
 * 内容不一致"正是搜索引擎判作弊的典型。把**文字与链接的生成**收在这里、两端只负责
 * 把模型序列化成各自的 HTML，漂移就只剩"序列化"这一层，不可能再各说各话。
 *
 * 三条约束：
 *  1. **不许引 i18n**：`t` 由调用方注入（客户端/官网各自的语言包体系不一样）；
 *  2. **不许有 JSX**：预渲染那边是纯 Node，跑不了 TSX；
 *  3. **不许读 window/网络**：纯函数，给定输入永远同样输出。
 */
import { TOOL_LIMIT_KEY, TOOLS, type ToolMeta } from './tools.js'

/** 取词函数：与 i18next 的 `t(key, { defaultValue })` 同形，缺键回落第二个参数 */
export type Translate = (key: string, fallback?: string) => string

export interface ToolPageModel {
  /** 不含站点名（标题后缀由各端自己拼） */
  title: string
  description: string
  h1: string
  crumbs: { label: string; href?: string }[]
  lead: string
  note: string
  optionsHeading: string
  /** **每支工具独有的一段**：它的选项逐条说人话（防"薄内容页"的主力） */
  options: { label: string; value: string }[]
  howHeading: string
  steps: string[]
  limit?: { heading: string; text: string }
  relatedHeading: string
  related: { label: string; href: string }[]
  faqHeading: string
  faq: { q: string; a: string }[]
  cta: { downloadLabel: string; downloadHref: string; openLabel: string; openHref: string }
  /** 页脚那行「PDF · 基本 · 看这一类的全部工具」 */
  groupLabel: string
  seeGroupLabel: string
  seeGroupHref: string
}

/** 这支工具能吃哪些后缀（生成类没有输入文件） */
export function extsText(tool: ToolMeta, t: Translate): string {
  if (tool.noInput) return t('webTools.exts.none', '不需要输入文件')
  if (!tool.exts?.length || tool.exts.includes('*')) return t('webTools.exts.any', '任意文件')
  return tool.exts.map((e) => `.${e}`).join(' / ')
}

/** 一支工具的选项，逐条说人话 */
export function optionLines(tool: ToolMeta, t: Translate): { label: string; value: string }[] {
  return (tool.opts ?? []).map((spec) => {
    const label = t(`tools.optkey.${spec.key}`, spec.key)
    let value: string
    if (spec.kind === 'select' && spec.options?.length) {
      value = spec.options.map((o) => t(`tools.optv.${spec.key}.${o}`, o)).join(' / ')
    } else if (spec.kind === 'switch') {
      value = t('webTools.opt.onoff', '可开可关')
    } else if (spec.kind === 'number') {
      const range = spec.min != null || spec.max != null ? `（${spec.min ?? ''}–${spec.max ?? ''}）` : ''
      value = t('webTools.opt.range', '可填数字') + range
    } else {
      value = t('webTools.opt.free', '自己填')
    }
    return { label, value }
  })
}

/** 同组同子组的「相关工具」（排除自己），最多 6 支 */
export function relatedTools(tool: ToolMeta, all: readonly ToolMeta[] = TOOLS): ToolMeta[] {
  return all.filter((x) => x.id !== tool.id && x.group === tool.group && x.sub === tool.sub).slice(0, 6)
}

const nameOf = (tool: ToolMeta, t: Translate) => t(`tools.tool.${tool.id}.name`, tool.id)

/** 一支工具的落地页要说的全部内容。**React 页与预渲染脚本调的是同一个它。** */
export function toolPageModel(tool: ToolMeta, t: Translate): ToolPageModel {
  const name = nameOf(tool, t)
  const desc = t(`tools.tool.${tool.id}.desc`, '')
  const groupName = t(`tools.group.${tool.group}`, tool.group)
  const subName = tool.sub ? t(`tools.sub.${tool.sub}`, tool.sub) : ''
  const limitKey = TOOL_LIMIT_KEY[tool.id]

  const related = relatedTools(tool).map((r) => ({ label: nameOf(r, t), href: `/tools/${r.id}` }))

  const faq = [
    { q: t('webTools.faq.formats.q', '支持哪些文件？'), a: extsText(tool, t) },
    { q: t('webTools.faq.overwrite.q', '会不会覆盖我的原文件？'), a: t('webTools.faq.overwrite.a', '不会。产出落在源文件旁边，撞名会自动让开成 _out1。') },
    { q: t('webTools.faq.offline.q', '需要联网或消耗 AI 额度吗？'), a: t('webTools.faq.offline.a', '不需要。这一支在你自己的电脑上跑：文件不上传、不调用模型、不消耗积分。') },
  ]

  const model: ToolPageModel = {
    title: name,
    description: desc || t('tools.subtitle', ''),
    h1: name,
    crumbs: [
      { label: t('nav.home', '首页'), href: '/' },
      { label: t('webTools.title', '免费工具箱'), href: '/tools' },
      { label: name },
    ],
    lead: desc,
    note: t('tools.subtitle', '纯本地处理，文件不上传、不消耗积分。'),
    optionsHeading: t('webTools.opts.title', '有什么可以调'),
    options: optionLines(tool, t),
    howHeading: t('webTools.how.title', '怎么用'),
    steps: ['download', 'pick', 'run'].map((s) => t(`webTools.how.${s}`, s)),
    relatedHeading: t('webTools.related', '相关工具'),
    related,
    faqHeading: t('webTools.faq.title', '常见问题'),
    faq,
    cta: {
      downloadLabel: t('webTools.cta.download', '下载客户端'),
      downloadHref: '/#download',
      openLabel: t('webTools.cta.open', '在桌面端打开'),
      // 深链：客户端的 `parseDeepLink` 收 `tools/<卡片 id>`（**卡片 id，不是引擎命令名**）
      openHref: `gongweidazi://tools/${tool.id}`,
    },
    groupLabel: subName ? `${groupName} · ${subName}` : groupName,
    seeGroupLabel: t('webTools.seeGroup', '看这一类的全部工具'),
    seeGroupHref: `/tools#${tool.group}`,
  }
  if (limitKey) {
    const text = t(limitKey, '')
    if (text) model.limit = { heading: t('webTools.limit.title', '要知道的边界'), text }
  }
  return model
}

/** 面包屑的 schema.org 结构（两端共用，免得 JSON-LD 也各写一遍） */
export function breadcrumbLd(items: { label: string; href?: string }[], origin: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.label,
      ...(c.href ? { item: `${origin}${c.href}` } : {}),
    })),
  }
}

/** 工具页的结构化数据（SoftwareApplication + 面包屑 + FAQ） */
export function toolPageJsonLd(model: ToolPageModel, origin: string): Record<string, unknown>[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: `${model.h1} · GongWeiDaZi`,
      description: model.description,
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'Windows',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
    },
    breadcrumbLd(model.crumbs, origin),
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: model.faq.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    },
  ]
}
