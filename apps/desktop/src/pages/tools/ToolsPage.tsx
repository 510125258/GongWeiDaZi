/**
 * 工具箱**列表页**：只做分类与筛选。
 *
 * 布局（用户口径 2026-10-03）：**搜索单独一行、居中**；**分类与细化摆在它下面那条筛选带里**，
 * 照淘宝筛商品那套——一行一个维度、行首一个灰标签、选项顺着排（选中那项亮成主色）、
 * 行与行之间一条细线；下面整幅留给卡片网格。原来是左边一列分类栏，把网格挤窄了；现在网格吃满宽度。
 *
 * ⚠️ **搜索一律跨全部分类，与筛选无关**（用户口径）。所以搜索时那条筛选带**整条收起来**——
 * 留着高亮着某个分类，会让人以为结果被那个分类筛过；清空搜索即回。
 *
 * 每张卡点进去是该工具自己的整页（`/tools/<id>`）——文件在那边选，这一页不碰文件。
 *
 * 卡片宽度用 `repeat(auto-fill, minmax(200px, 1fr))` 保证**每一张一样宽**（最后一行不满也同宽），
 * 高度给下限、说明截两行，所以整片网格是齐的。
 */
import { useMemo, useState } from 'react'
import { Empty, Input } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { GROUPS, TOOLS, type ToolDef, type ToolGroup } from './catalog'
import { GROUP_COLOR, GROUP_TINT } from '@gongweidazi/shared'
import { commonToolIds } from '../../lib/tool-usage'
import { ToolCard } from './ToolCard'

/** 列表里的一段（一块标题 + 一批卡片）。**外观在数据里**：组段取族色，
 *  「常用」段取上面那对——渲染那边不再回头查组表。 */
interface Section {
  key: string
  label: string
  color: string
  tint: string
  icon: React.ReactNode
  tools: ToolDef[]
}

/** 每组的**色系**（图标、卡片左沿、组标题都用它）——**真源在 shared**：官网的工具卡片
 *  用的是同一批色值，两端「长得一样」靠的就是它（见 `packages/shared/src/tools.ts`）。 */

/** 组内二级分组：**顺序按它在 `TOOLS` 里第一次出现的次序**（catalog 那边的约定，没有单独注册表） */
export function subsOf(group: ToolGroup | 'all'): string[] {
  const seen: string[] = []
  for (const x of TOOLS) {
    if (group !== 'all' && x.group !== group) continue
    if (x.sub && !seen.includes(x.sub)) seen.push(x.sub)
  }
  return seen
}

export function toolsOf(group: ToolGroup | 'all'): typeof TOOLS {
  return group === 'all' ? TOOLS : TOOLS.filter((x) => x.group === group)
}

/** 筛选带里行首那个灰标签（「分类」「细化」）的固定宽度：两行的选项因此**左边缘对齐** ✓ */
const ROW_LABEL: React.CSSProperties = {
  flex: '0 0 44px',
  fontSize: 13,
  color: 'rgba(0,0,0,.45)',
  lineHeight: '26px',
}
/** 一行选项：顺着排、排不下就换行（不缩、不收进下拉——筛选带纵向长一点无所谓） */
const ROW_OPTS: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: 32,
  rowGap: 6,
}

export function ToolsPage() {
  const { t } = useTranslation()
  const [group, setGroup] = useState<ToolGroup | 'all'>('all')
  const [sub, setSub] = useState('all')
  const [q, setQ] = useState('')

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const base = needle ? TOOLS : toolsOf(group)
    const bySub = needle || sub === 'all' ? base : base.filter((x) => x.sub === sub)
    if (!needle) return bySub
    // 搜索时跨组找，标题与说明都算
    return bySub.filter((x) => {
      const name = String(t(`tools.tool.${x.id}.name`, { defaultValue: x.id }))
      const desc = String(t(`tools.tool.${x.id}.desc`, { defaultValue: '' }))
      return `${name} ${desc} ${x.id}`.toLowerCase().includes(needle)
    })
  }, [group, sub, q, t])

  const subs = subsOf(group)
  /** 「细化」那一行什么时候出现。
   *  ⚠️ **「全部」下也要摆**（用户口径 2026-10-04：还是要有之前那排筛选 tab）——
   *  那时它列的是六组合起来的分组（十几个），排不下就换行，正是淘宝「全部类目 + 全部属性」的样子。
   *  只在**搜索时**收起来：结果本来就跨组，再按分组细分没意义（老的 Tabs 那版同样藏）。 */
  const showSub = !q && subs.length > 1

  /** 一个筛选项：**文字**不是胶囊（淘宝那套），选中亮主色加粗；支数跟在后面小一号、更淡。 */
  const opt = (key: string, label: string, on: boolean, onClick: () => void, count?: number) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      style={{
        border: 'none',
        background: 'none',
        padding: 0,
        font: 'inherit',
        fontSize: 14,
        lineHeight: '26px',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'baseline',
        gap: 5,
        color: on ? '#1677ff' : 'rgba(0,0,0,.65)',
        fontWeight: on ? 600 : 400,
      }}
    >
      {label}
      {count != null && (
        <span style={{ fontSize: 12, color: on ? '#1677ff' : 'rgba(0,0,0,.32)' }}>{count}</span>
      )}
    </button>
  )

  /** 「全部」时把结果**按组切段**（用户口径：全部的时候不同块之间加一行标题）。
   *  选了具体组就只有一段，标题行不再摆（顶上已经亮着组名了）。 */
  const sections = useMemo<Section[]>(() => {
    const groupSecs = (ids: ToolGroup[]): Section[] =>
      ids
        .map((g) => ({
          key: g,
          label: String(t(`tools.group.${g}`, { defaultValue: g })),
          color: GROUP_COLOR[g],
          tint: GROUP_TINT[g],
          icon: GROUPS.find((x) => x.id === g)?.icon,
          tools: shown.filter((x) => x.group === g),
        }))
        .filter((s) => s.tools.length > 0)
    if (group !== 'all') return groupSecs([group as ToolGroup])
    return groupSecs(GROUPS.map((g) => g.id))
  }, [group, shown, t])

  /**
   * **常用**（用户口径 2026-10-04：按使用次数自动排、显示 5 支，见 `lib/tool-usage`）。
   *
   * ⚠️ 它**不住在列表里**，而是搜索框下方一条居中的快捷带（用户口径：「放到搜索下方居中」）——
   * 于是它不随分类/细化/搜索变化（那是列表的事），只在搜索时让位（那一刻整页是搜索结果视图）。
   */
  const commonTools = useMemo(() => {
    const byId = new Map(TOOLS.map((x) => [x.id, x]))
    return commonToolIds(TOOLS.map((x) => x.id))
      .map((id) => byId.get(id))
      .filter((x): x is ToolDef => !!x)
  }, [])

  // ⚠️ 根上那条 `overflow: hidden` + 网格那格的 `minHeight: 0` 是必需的：flex 子项默认不肯缩到内容
  //    以下，少了这两条整页会比窗口高出一截（外头多一条滚动条，看着就不像「撑满」）。
  // ⚠️ 底部内边距**不能是 0**（用户口径 2026-10-04「列表底部也要有间距」）：原来写的是
  //    `22px 24px 0`，于是滚动容器（连同它的滚动条）一直画到窗口最下沿，跟顶部那个问题同一类。
  //    补成与顶部对称的 22px。
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden', padding: '22px 24px 22px', boxSizing: 'border-box' }}>
      {/* ── 页头：标题 + 一句说明（居中） ─────────────────────────────────
          一上来就是筛选带和网格，看着像半成品；给个「起手式」才像一页。
          键用箱子里本来就有的 `tools.title` / `tools.subtitle`（旧工具箱页留下的，一直没人用）。 */}
      <div style={{ flex: '0 0 auto', textAlign: 'center', paddingBottom: 20 }}>
        <div style={{ fontSize: 22, fontWeight: 600, color: 'rgba(0,0,0,.88)', letterSpacing: '.5px' }}>
          {t('tools.title', { defaultValue: '工具箱' })}
        </div>
        <div style={{ fontSize: 13, color: 'rgba(0,0,0,.45)', marginTop: 7 }}>
          {t('tools.subtitle', { defaultValue: '纯本地处理，文件不上传、不消耗积分。' })}
        </div>
      </div>

      {/* ── 搜索：单独一行、居中 ─────────────────────────────────────────
          它是这一页的**另一个入口**，不属于任何一条筛选维度（用户口径：搜索始终搜全部）。 */}
      <div style={{ flex: '0 0 auto', display: 'flex', justifyContent: 'center', padding: '0 0 20px' }}>
        <Input
          allowClear
          size="large"
          className="tools-search"
          style={{ width: 560, borderRadius: 999, paddingLeft: 18, paddingRight: 18, boxShadow: '0 2px 10px rgba(15,26,60,.06)' }}
          prefix={<SearchOutlined style={{ color: 'rgba(0,0,0,.3)', fontSize: 16 }} />}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('tools.search', { defaultValue: '搜索工具' })}
        />
      </div>

      {/* ── 常用：搜索框正下方、整条居中（用户口径 2026-10-04「常用的放到搜索下方居中」）──
          它**不属于列表**：所以不随分类/细化走（那是列表的事），只在搜索时让位
          ——那一刻整页是"搜索结果"视图，再压一条快捷带只会挤。

          ⚠️ **不挂标题、卡片也不带说明**（同日口径「不需要显示常用文案，卡片也不需要说明」）：
          它是"快捷入口"，五张一行、点一下就进去；标题与两行说明只会把这条子撑高一倍。
          卡片本身用 `ToolCard` 的 `compact` 窄版（图标 + 名称，一行）。

          ⚠️ **宽度跟着内容走**（同日口径「卡片宽度自适应」）：名字长短不一（「压缩图片」比
          「Excel 转 CSV」窄），定宽会让短的留白、长的挤。名称那格是 `nowrap`，所以每张卡
          正好裹住自己的字；整行仍然居中（`justifyContent: center`）。

          ⚠️ **左边跟一个「常用」文字标签、不带图标**（同日口径「左侧添加常文案，不要添加图标」）：
          它挨着那一排卡站在**行内最左**（不是另起一行压在头上），整行（标签 + 五张卡）
          一起居中。字形与上面筛选带那行「分类 / 细化」的灰标签同一档，看着是一条体系里的。 */}
      {!q && commonTools.length > 0 && (
        <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center', gap: 12, padding: '0 0 20px' }}>
          <span style={{ fontSize: 13, color: 'rgba(0,0,0,.45)', lineHeight: '20px' }}>
            {t('tools.group.common', { defaultValue: '常用' })}
          </span>
          {commonTools.map((x) => (
            <ToolCard key={x.id} tool={x} compact />
          ))}
        </div>
      )}

      {/* 搜索时不留筛选带，只留一句「搜的是什么、命中多少」 */}
      {q ? (
        <div style={{ flex: '0 0 auto', textAlign: 'center', fontSize: 12, color: 'rgba(0,0,0,.45)', paddingBottom: 14 }}>
          {t('tools.searchAll', { defaultValue: '跨全部分类搜索 · 共 %d 支' }).replace('%d', String(shown.length))}
        </div>
      ) : (
      /* ── 筛选带（照淘宝筛商品那套：一行一个维度） ─────────────────────── */
      <div style={{ flex: '0 0 auto', background: '#fff', border: '1px solid #f0f0f0', borderRadius: 14 }}>
        {/* 第一行：分类；右端只留计数（搜索已经单独住了上面一行） */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 12,
            padding: '14px 20px',
            borderBottom: showSub ? '1px solid #f5f5f5' : 'none',
          }}
        >
          <span style={ROW_LABEL}>{t('tools.categories', { defaultValue: '分类' })}</span>
          <div style={ROW_OPTS}>
            {opt(
              'all',
              t('tools.group.all', { defaultValue: '全部' }),
              group === 'all',
              () => { setGroup('all'); setSub('all') },
              TOOLS.length,
            )}
            {GROUPS.map((g) =>
              opt(
                g.id,
                String(t(`tools.group.${g.id}`, { defaultValue: g.id })),
                group === g.id,
                () => { setGroup(g.id); setSub('all') },
                toolsOf(g.id).length,
              ),
            )}
          </div>
        </div>

        {/* 第二行：细化（组内二级分组）。⚠️ 原来这一层是 antd `Tabs` 当选择器、排不下收进「更多」；
            现在按用户口径做成筛选行——排不下就换行，一眼看得全。 */}
        {showSub && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '13px 20px' }}>
            <span style={ROW_LABEL}>{t('tools.refine', { defaultValue: '细化' })}</span>
            <div style={ROW_OPTS}>
              {opt('all', t('tools.sub.all', { defaultValue: '全部' }), sub === 'all', () => setSub('all'))}
              {subs.map((s) =>
                opt(s, String(t(`tools.sub.${s}`, { defaultValue: s })), sub === s, () => setSub(s)),
              )}
            </div>
          </div>
        )}
      </div>
      )}

      {/* ── 卡片网格（吃满整幅宽度） ─────────────────────────────────────── */}
      {shown.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('tools.noMatch', { defaultValue: '没有匹配的工具' })}
          style={{ marginTop: 48 }}
        />
      ) : (
        // ⚠️ 这一格是**滚动容器**，卡片会一直铺到滚动条边上（真机上看着就是「右边没留缝」）。
        //    内边距补在右侧：卡片与滚动条之间留出和卡片间距同量级的空。
        // ⚠️ `marginTop` 是**给滚动条留的**（用户口径 2026-10-04「列表窗口与上方的筛选器要有间距」）：
        //    容器顶原来贴着筛选带底（实测间距 0），滚动条就从筛选带边缘开始，看着像粘在一起。
        // ⚠️ **整份列表是一张卡**（用户口径 2026-10-04「列表使用卡片包裹」）：白底 + 圆角 + 描边，
        //    与上面那条筛选带同一套取值（`border-radius: 14` / `#f0f0f0`），两块看着才是一家的。
        //    这一层同时是滚动容器（滚动条落在描边内侧的内边距里）——与工程页的 `.project-list` 同款。
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            marginTop: 14,
            background: '#fff',
            border: '1px solid #f0f0f0',
            borderRadius: 14,
            padding: '16px 16px 18px',
          }}
        >
          {sections.map((sec) => {
            const color = sec.color
            return (
              <div key={sec.key} style={{ marginBottom: 22 }}>
                {/* 段落标题：只在「全部」里出现（选了具体组时顶上已经亮着组名）。
                    ⚠️ 色系/图标**从 sec 上取**，别再回头查组表——「常用」那一段不属于任何族。 */}
                {group === 'all' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '6px 0 14px' }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        width: 26,
                        height: 26,
                        borderRadius: 8,
                        background: sec.tint,
                        color,
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 15,
                      }}
                    >
                      {sec.icon}
                    </span>
                    <span style={{ fontSize: 15, fontWeight: 600, color, letterSpacing: '.2px' }}>{sec.label}</span>
                    <span style={{ fontSize: 12, color: 'rgba(0,0,0,.4)', background: 'rgba(0,0,0,.04)', borderRadius: 8, padding: '0 7px', lineHeight: '18px' }}>
                      {sec.tools.length}
                    </span>
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 14 }}>
                  {sec.tools.map((x) => (
                    <ToolCard key={x.id} tool={x} />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
