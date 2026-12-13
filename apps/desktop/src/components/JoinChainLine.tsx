/** 一条关联在版面上**怎么念**：一串表名从左到右，**段与段之间一枚 `⇄`**。
 *
 *  两处住着它：只读的「查看关联」窗口（`ReportJoinViewModal`，块身顶上那一条）与「编辑关联」
 *  弹窗（`ReportJoinModal`，内容区顶上那一条）。**同一件事在两处的摆法必须由一处给**——各写一遍
 *  的话，改字重、改接缝、改折行规则时只改得动一半，屏幕上就出现「同一个念法两个长相」。
 *  （2026-09-26 深夜先从查看窗里长出来，第二天编辑窗也要「把后面的关联关系移到内容区居中」，
 *  于是抽成这一个组件：见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §21.19 / §21.20。）
 *
 *  摆法两条硬规则，都是踩出来的：
 *
 *  1. **接缝与它后面那张表名同住一枚 `HERO_ITEM`**（`inline-flex`）：折行以整段为单位。分开摆的
 *     话，一条正好摆不下时会出现**一行以一枚孤零零的符号收尾**——那枚 `⇄` 说的是下一行开头那张表。
 *  2. 表名比正文重一档（`TEXT.title` 的 600）：这一条横带里它是主体，`⇄` 只是关系符号。
 *
 *  **这条链上不带任何别的东西**（没有连接方式胶囊，也没有标注）：连法上一版挂在「当前那一环的
 *  接缝」上，2026-09-26 深夜用户让把它挪到**关联键那一条的下方**（「把连接方式移到关联键下方的
 *  关系中」）——挪完两窗的链**长得一模一样**，连法在下面贴着那几组键。所以这里连「接缝上挂点
 *  什么」这个口子都不留（留一个没人调的空槽位，下一个人就会往里塞东西）。
 *
 *  **本文件一个 `t()` 都不调**，所以它不在 `report-join-chain.spec.ts` 那份具名文件名单里
 *  （判据里有一条就这么钉着）。哪天这里要读文案，**必须把本文件加进那份名单**：那份双向判据是
 *  逐个文件扫的，漏一个文件，「用了没播种」与「播种了没人用」两头都看不见。
 */
import type { CSSProperties } from 'react'
import { GAP, TEXT } from './ReportPanelKit'

/** 链那一行：一条从左到右的读数，居中，放不下就从**整段**（表名连同它前面那枚符号）那里折行。 */
const HERO: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: GAP.label,
  minWidth: 0,
}
/** 一枚表名连同**它前面那道接缝**：两件是一件事，折行时不许拆开（见文件头第 1 条）。 */
const HERO_ITEM: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: GAP.label, minWidth: 0 }
/** 表名：比正文重一档。长表名要能断，否则那一行会被它撑破。 */
const NAME: CSSProperties = { ...TEXT.title, minWidth: 0, wordBreak: 'break-word' }
/** 接缝：**只有方向**（连法不在链上，见文件头）。`flex: none` 让它自己不被压扁。 */
const ARROW: CSSProperties = { ...TEXT.hint, flex: 'none', color: '#b9c2d4' }

export function JoinChainLine({ names }: { names: string[] }) {
  return (
    <div style={HERO}>
      {names.map((name, i) => (
        <span key={`${name}-${i}`} style={HERO_ITEM}>
          {i > 0 ? <span style={ARROW}>⇄</span> : null}
          <span style={NAME}>{name}</span>
        </span>
      ))}
    </div>
  )
}
