/**
 * **报表主题画廊** —— `confirm` 的那一个内建呈现（`preset: 'report-theme'`）。
 *
 * 为什么单独一种呈现、而不是复用那条复选框列表（用户口径 2026-10-04：
 * 「和当前流程中的弹窗原理一样，但选择块的布局可以定义成不一样的」）：
 *
 * - 主题**是拿来看着挑的**，文字列 60 行没人读得下去；每套画一条**色板**，
 *   一眼就知道「这套长什么样」——而且画的色号就是等下回给模型、用它渲染产物的那一组，
 *   所见即所得不是靠约定，是靠同一份数据。
 * - 分组分段（商务/极简/科技…）让 60 套可扫；平铺 60 张卡找不着北。
 *
 * 选中项仍然走那条老路（`picks` → `accept`）：**原理与既有弹窗一模一样**，
 * 只是把「复选框竖排」换成了「卡片网格」。
 */
import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckOutlined } from '@ant-design/icons'
import { REPORT_THEMES, THEME_AUTO_LABEL, themesByGroup, type ReportTheme } from '@gongweidazi/shared'
import { THEME_GROUP_KEY } from '../../lib/report-theme'

/** 预览区高度：主题卡与「让 AI 自己配」那张用同一个数，两张卡才是同一种形状 */
const SWATCH_H = 62
/** 选中态的圆环（两张卡同一套画法） */
const ring = (color: string, on: boolean) => (on ? `0 0 0 2px ${color}33` : 'none')

/** 右上角那个勾 */
function Picked() {
  return (
    <span
      style={{
        position: 'absolute',
        top: 6,
        right: 6,
        width: 16,
        height: 16,
        borderRadius: '50%',
        background: '#1677ff',
        color: '#fff',
        fontSize: 10,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <CheckOutlined />
    </span>
  )
}

/** 一套主题的小样：底色 + 一张卡 + 一排柱子（柱子取 `chart` 前几色，标题条用 accent）。
 *  尺寸刻意做小——画廊要一屏放下十几个，预览是「认色」用的，不是看排版细节。
 *  `height` 供设置面板那一行（当前主题）复用同一张小样，只把它压矮。 */
export function ThemeSwatch({ theme, height = SWATCH_H }: { theme: ReportTheme; height?: number }) {
  return (
    <div style={{ background: theme.bg, height, padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ height: 5, width: '46%', borderRadius: 2, background: theme.accent, alignSelf: 'center' }} />
      <div
        style={{
          flex: 1,
          background: theme.card,
          border: `1px solid ${theme.border}`,
          borderRadius: 3,
          display: 'flex',
          alignItems: 'flex-end',
          gap: 3,
          padding: 4,
        }}
      >
        {theme.chart.slice(0, 5).map((c, i) => (
          <div key={i} style={{ flex: 1, height: `${38 + ((i * 17) % 55)}%`, background: c, borderRadius: 1 }} />
        ))}
      </div>
    </div>
  )
}

/** 一套主题那张样卡。**AI 画廊与 irt 设置面板共用这一张**（2026-10-17 用户：
 *  「irt 的主题改成和主 AI 创建报表时弹出的主题一样的，样式也改一样」）。
 *  标签从共享主题的 `name` / `nameEn` 取（老主题与「自定义」由调用方拼一份同形的数据进来）。 */
export function ThemeCard({
  theme,
  selected,
  onPick,
  swatch,
}: {
  theme: ReportTheme
  selected: boolean
  onPick: () => void
  /** 换掉上面那块小样（设置面板的「自定义」用斜纹；不传就是标准色板）。 */
  swatch?: ReactNode
}) {
  const { i18n } = useTranslation()
  const zhUi = i18n.language?.startsWith('zh')
  const primary = zhUi ? theme.name : theme.nameEn
  const second = zhUi ? theme.nameEn : theme.name
  return (
    <button
      type="button"
      onClick={onPick}
      title={`${theme.name} / ${theme.nameEn}`}
      style={{
        padding: 0,
        textAlign: 'center',
        background: '#fff',
        border: `1px solid ${selected ? theme.accent : '#e5e7eb'}`,
        boxShadow: ring(theme.accent, selected),
        borderRadius: 6,
        overflow: 'hidden',
        cursor: 'pointer',
        position: 'relative',
      }}
    >
      {swatch ?? <ThemeSwatch theme={theme} />}
      {/* 色板下方那两行**居中**（用户口径 2026-10-04：「色板下方的文本要居中」） */}
      <div style={{ padding: '5px 8px 7px', borderTop: '1px solid #f0f0f0', textAlign: 'center' }}>
        <div style={{ fontSize: 13, lineHeight: 1.3, color: '#1f2329', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {primary}
        </div>
        <div style={{ fontSize: 11, color: '#86909c', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{second}</div>
      </div>
      {selected && <Picked />}
    </button>
  )
}

/** **「让 AI 自己配」**：它本身是个选项（而且默认选中），但**不跟主题卡抢版面**。
 *
 *  前后两版的教训（用户 2026-10-04 两次反馈）：
 *  · 第一版是一条虚线横条 + 一句小字——不像"可以选的东西"，也没说清"不选就是它"；
 *  · 第二版做成整宽的大卡 + 灰底星标预览——**空得像张坏掉的卡片**，「默认」和勾挂在两个角上、
 *    离文字很远，反而更不清楚。
 *
 *  现在：**紧凑的选项行**——左边一个 radio 圆点（一眼看出"单选里的一个"）、
 *  右边一条六色光谱条（提示"它会替你配颜色"，但与主题卡的柱状色板明显不同类）、
 *  「默认」做成跟标题同行的胶囊（不再扔到角落）、选中时整行描蓝 + 淡蓝底。
 *  边框圆角与主题卡一致，所以仍属同一套卡片语言。 */
function AutoCard({ selected, onPick }: { selected: boolean; onPick: () => void }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onPick}
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 12px',
        marginBottom: 12,
        textAlign: 'left',
        background: selected ? '#f0f7ff' : '#fff',
        border: `1px solid ${selected ? '#1677ff' : '#e5e7eb'}`,
        borderRadius: 6,
        cursor: 'pointer',
      }}
    >
      {/* radio 圆点：**一眼看出这是"单选里的一个"**，而不是"另一类东西" */}
      <span
        style={{
          flex: '0 0 auto',
          width: 16,
          height: 16,
          borderRadius: '50%',
          border: `2px solid ${selected ? '#1677ff' : '#d0d5dd'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#fff',
        }}
      >
        {selected && <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#1677ff' }} />}
      </span>

      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 13, color: '#1f2329' }}>{THEME_AUTO_LABEL}</span>
          <span
            style={{
              fontSize: 11,
              lineHeight: '16px',
              padding: '0 6px',
              borderRadius: 8,
              background: selected ? '#1677ff' : '#f0f0f0',
              color: selected ? '#fff' : '#86909c',
            }}
          >
            {t('agent.confirm.themeDefault', { defaultValue: '默认' })}
          </span>
        </span>
        <span style={{ display: 'block', fontSize: 12, color: '#86909c', marginTop: 2 }}>
          {t('agent.confirm.themeAuto', { defaultValue: 'AI 按数据挑一套协调的配色' })}
        </span>
      </span>

      {/* 六色光谱条：提示"它会替你配颜色"。做成小圆点、而不是主题卡那种"面板里的柱子"，
          这样不会让人误以为它也是一套具体配色。 */}
      <span style={{ flex: '0 0 auto', display: 'flex', gap: 3 }} aria-hidden>
        {['#1677ff', '#722ed1', '#eb2f96', '#fa8c16', '#52c41a', '#13c2c2'].map((c) => (
          <span key={c} style={{ width: 7, height: 7, borderRadius: '50%', background: c, opacity: selected ? 1 : 0.55 }} />
        ))}
      </span>
    </button>
  )
}
export function ThemeGallery({ value, onChange }: { value?: string; onChange: (label: string) => void }) {
  const { t } = useTranslation()
  const auto = value === THEME_AUTO_LABEL
  return (
    <div>
      <AutoCard selected={auto} onPick={() => onChange(THEME_AUTO_LABEL)} />

      {themesByGroup().map(({ group, themes }) => (
        <div key={group} style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 12, color: '#86909c', margin: '4px 0 6px' }}>
            {t(`report.theme.group.${THEME_GROUP_KEY[group] ?? 'business'}`, { defaultValue: group })}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 8 }}>
            {themes.map((theme) => (
              <ThemeCard key={theme.id} theme={theme} selected={value === theme.name} onPick={() => onChange(theme.name)} />
            ))}
          </div>
        </div>
      ))}
      <div style={{ fontSize: 12, color: '#86909c' }}>
        {t('agent.confirm.themeHint', {
          defaultValue: '共 {{n}} 套。选中的那套配色会原样用到产出里；也可以在下面补一句要求。',
          n: REPORT_THEMES.length,
        })}
      </div>
    </div>
  )
}

/** **色板小片**：回显里表示「用户挑了哪套」用（一行高、四个色块）。
 *  与画廊里的大预览同一份数据——回显看到的就是他当时看到的那一条。 */
export function ThemeChip({ theme }: { theme: ReportTheme }) {
  const { i18n } = useTranslation()
  const zhUi = i18n.language?.startsWith('zh')
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ display: 'inline-flex', border: `1px solid ${theme.border}`, borderRadius: 3, overflow: 'hidden' }}>
        {[theme.bg, theme.card, theme.accent, theme.chart[0] ?? theme.accent].map((c, i) => (
          <span key={i} style={{ width: 12, height: 14, background: c }} />
        ))}
      </span>
      <span>
        {zhUi ? theme.name : theme.nameEn}
        <span style={{ color: '#8c8c8c' }}> · {zhUi ? theme.nameEn : theme.name}</span>
      </span>
    </span>
  )
}
