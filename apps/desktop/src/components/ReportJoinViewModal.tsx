/** 「查看关联」：右栏那张关联小卡上**点一条关联**弹出来的只读窗口（2026-09-26 用户：
 *  「右侧卡片中关联关系的标题不需要展示，点击下方关联列表添加查看窗口」）。
 *
 *  那一行标题（`订单 ⇄ 客户〔左连接〕`）从卡上撤掉之后，「这两张表是谁、怎么连的」只剩这里看得见
 *  （卡片上留下的是**读数与动作**：连出来多少行、按哪几列对上、改 / 摘 / 再接一条）。所以这一格
 *  要把那一行真正承载的四件事说全：
 *
 *  1. **哪两张表**——块身顶上那一串表名（`JoinChainLine`）。链上第 k 条的左边**不是主表本身**，
 *     而是前 k−1 条之后那张视图（§21.1），所以链上要把前面那几段也摆出来（`joinChainTables`）：
 *     只写最后两张等于说它是一次两表关联。
 *  2. **按什么方式连**——`左连接` / `内连接`，在**那几组 `=` 键的同一行**里、缀在它们后面
 *     （见下面第二次重排）。
 *  3. **靠哪几列对上**——逐组 `左 = 右` 的胶囊，与卡片上、预览弹窗里同一副。
 *  4. **连出来多少**——`主表 N 行 → 关联后 M 行`。链上那是**整条链之后**的读数（右栏那一行读的
 *     就是它），所以链上再缀一句「整条链」。放大到 `JOIN_ROW_WARN_RATIO` 倍以上时上色——与右栏
 *     那一行同一条线（`JOIN_ROW_WARN_RATIO` 只是上色，真闸在 sidecar 的 `MAX_JOIN_ROWS`）。
 *
 *  **2026-09-26 深夜用户又改了一次摆法**（「标题固定为关联关系，把真实关联关系放到内容区，内容区要
 *  重新布局，要求清晰 / 对称 / 平衡 / 不冗余」）——撤掉的是这一版的**冗余**，不是那四件事：
 *
 *  - 标题从前是 `查看关联：订单 ⇄ 客户`，而块身第一二行又写 `左表 订单` / `右表 客户`：**同一串
 *    表名说了两遍**，说的还是同一件事（§21.16 那句「表名与连法是一件事」在这里同样成立，只是当时
 *    合并的是右栏那一行）。现在标题恒是 `关联关系`（`joinView`，**不再吃参数**），表名只在块身
 *    出现一次。
 *  - 块身也不再是「标注 + 值」的四行（左表 / 右表 / 关联方式 / 关联键）。那是**属性表**的形体：
 *    左对齐的两列，读者要一行一行对；而这里要说的是一个**关系**——一条从左到右的链。所以块身改成
 *    **居中**的横带，自上而下由重到轻：链（表名 600 字重）→ 一条通栏细线 → 关联键 → 行数读数。
 *  - **链上那句解释整句删掉**（「左边已经是前 N 条关联之后那张视图了…」，编辑弹窗里那一句）：
 *    那是**编辑窗**里的解释——它要回答「左边那列里为什么能选到 `客户·区域`」，而这里一个控件都
 *    没有，读者不会问。留着它等于在这里多一坨四行的灰字，对称与平衡当场没有。链上有前面那几段
 *    与它们之间的 `⇄`，够说清「这一条接在哪张视图上」了。（**散文里不许写那个键名**：判据是按
 *    文本扫的，写一句「某某不用了」照样匹配——见 `report-join-chain.spec.ts` 那段说明。）
 *
 *  **连法当天深夜挪了两次**，两次都只动它一个位置。第一次（用户：「把连接方式移到关联键下方的关系
 *  中」）：从**链上当前那一环的接缝**拿下来（上一版的原话是「连法是每一条自己的事，就挂在它自己
 *  那一环上」），落到下面那一段里。第二次（用户：「连接方式放到有=号那一行中」）：再往上一格，进
 *  **键那一行本身**、缀在那几枚 `=` 胶囊后面——`订单编号 = 工号 ｜ 左连接` 读成一句话。
 *
 *  挪完这一格的样子与**编辑窗**对齐了：那边「关联键」与「关联方式」本来就同属一段（「按什么连」，
 *  §21.16 定的「一件事的两半」），链上一枚连法胶囊都没有。所以现在**两窗的链一模一样**
 *  （`<JoinChainLine names={...} />`，没有接缝上的东西）。键是「按哪几列对上」、连法是「对上之后
 *  留哪些行」——**同一行里挨着**才读得通；分两行时中间隔着 4px 行距，看着像两段各说一件事。
 *
 *  **只读**，一个控件都没有。改仍是那颗铅笔（`ReportJoinModal` 的「改」那条路）——把编辑窗整只
 *  禁用一遍当成查看窗是**另一个东西**：那五步（主表 / 文件 / 表 / 键 / 方式）禁用之后剩下的形状
 *  与这里的几条横带不是一回事。两者共用的只有两样：链的**分段念法**（`report-sources.joinChainTables`
 *  ）与那一段在版面上的**摆法**（`JoinChainLine`——第二天编辑窗也要摆同一条，见 §21.20）。
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Modal } from 'antd'
import { JOIN_ROW_WARN_RATIO, joinChainTables } from '../lib/report-sources'
import { overlayContainer } from '../lib/overlay-container'
import { GAP, TEXT } from './ReportPanelKit'
import { JoinChainLine } from './JoinChainLine'
import type { ReportSourceJoin } from '../lib/office-client'

/** 要看的那一条关联。**只带这里真读的四样**——设计器那一行手上本来就有它们（`joinsOf` 的结果、
 *  主表的名字、整链的行数读数）。
 *
 *  `rows` 是**整条链之后**的读数（右栏那一行读的同一份），不是这一条单独的：链上每一步各自的
 *  放大面板上根本看不见（也没有第二处取数路能给），所以链上那一行要缀「整条链」——见组件头。 */
export interface JoinViewTarget {
  /** 主表那一侧的名字（这份源自己的表；链头的左表就是它） */
  left: string
  /** 这一条**之前**那几条（链上）；链头给空数组 */
  prior: ReportSourceJoin[]
  /** 要看的那一条 */
  join: ReportSourceJoin
  /** 整条链几条：`> 1` 时那些读数都要按「链」说 */
  chain: number
  /** 整条链之后的行数读数；还没算出来时不给（半截数字比没有数字更糟） */
  rows?: { rows: number; leftRows: number }
}

/** 一条横带：**居中**，宽度吃满（要居中就得先有整宽可居）。 */
const BAND: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: GAP.label,
  minWidth: 0,
}

/** 键与连接方式那两枚胶囊：**此窗专属**（链那一行本身的摆法在 `JoinChainLine` 里，两窗共用）。
 *  胶囊这身皮与卡片上、预览弹窗里同一副：白底淡边。 */
const PILL: CSSProperties = {
  flex: 'none',
  padding: '0 8px',
  borderRadius: 999,
  background: '#fff',
  border: '1px solid #e8eef7',
  ...TEXT.label,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
  maxWidth: '100%',
}

export function ReportJoinViewModal({
  open,
  target,
  onClose,
}: {
  open: boolean
  target: JoinViewTarget | null
  onClose: () => void
}) {
  const { i18n, t } = useTranslation()
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')

  if (!target) return null
  const { left, prior, join, chain, rows } = target
  /** 链上那串表名：链头是主表，然后是每一条的右表（段数 = 前面几条 + 2）。 */
  const tables = joinChainTables(left, prior, join)
  const blown = !!rows && rows.leftRows > 0 && rows.rows / rows.leftRows > JOIN_ROW_WARN_RATIO
  const typeWord =
    join.type === 'inner'
      ? t('ai.report.source.joinInner', { defaultValue: zh ? '内连接' : 'inner join' })
      : t('ai.report.source.joinLeft', { defaultValue: zh ? '左连接' : 'left join' })

  return (
    <Modal
      /** 标题**恒是「关联关系」**：这一格要说的东西在块身里（见组件头），标题只报「这是哪一种窗口」
       *  ——与「改关联：<两张表>」那种拿标题当内容用的窗口刚好相反。 */
      title={t('ai.report.source.joinView', { defaultValue: zh ? '关联关系' : 'Join relation' })}
      open={open}
      onCancel={onClose}
      getContainer={overlayContainer}
      width={440}
      footer={
        <Button size="small" onClick={onClose}>
          {t('ai.common.close', { defaultValue: zh ? '关闭' : 'Close' })}
        </Button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field, minWidth: 0 }}>
        {/* ① 这条关联本身：**只有一串表名**——链头在左、这一条的右表在最后一环，左右由位置说，
            所以「左表 / 右表」那两行不必再写。连法也**不在这条链上**（2026-09-26 深夜用户：
            「把连接方式移到关联键下方的关系中」），它在下面贴着那几组键——见 ②。 */}
        <JoinChainLine names={tables} />
        {/* 通栏一条细线：上面是「这条关联是什么」，下面是它的明细。 */}
        <div style={{ height: 1, background: '#e8eef7' }} />
        {/* ② 靠哪几列对上，**以及按什么方式连**：键是「按哪几列对上」、连法是「对上之后留哪些行」，
            两句挨着才读得通（编辑窗那一段「按什么连」也是同一件事的两半）。连法从前挂在链上当前
            那一环的接缝里，挪下来之后**这只窗的链与编辑窗一模一样**。 */}
        <div style={BAND}>
          <span style={{ ...TEXT.hint, color: '#8c94a8' }}>
            {t('ai.report.source.joinKeysLabel', { defaultValue: zh ? '关联键' : 'Keys' })}
          </span>
          {/* 键与连法**同一行**：左边那几枚是「按哪几列对上」（`=` 号那一行），连法紧跟其后，
              与它们同一枚胶囊皮。`. . . = . . . 左连接` 读起来就是一句话——「按这几列对上，
              按左连接留行」。单独占一行时（上一版的摆法）两件事被拉开一行 4px 的间距，看着像
              两段读数；这一行本来就 `flexWrap` + 居中，多一枚放不下也只是折行。 */}
          <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: GAP.label, minWidth: 0 }}>
            {join.on.length ? (
              join.on.map((p, k) => (
                <span key={k} style={PILL}>
                  {p.left} = {p.right}
                </span>
              ))
            ) : (
              // 落盘前的那一版可以一组键都没有（草稿），照实说一句——**不印一个空行**
              <span style={{ ...TEXT.hint, color: '#8c94a8' }}>
                {t('ai.report.source.joinViewNoKeys', { defaultValue: zh ? '（这一条还没有配关联键）' : '(no key yet)' })}
              </span>
            )}
            {/* 连法：它自报家门（`左连接` / `内连接` 是这一格里唯一说得出口的连法），所以不多一行标注 */}
            <span style={PILL}>{typeWord}</span>
          </span>
        </div>
        {/* ③ 行数：**算不出来时整条不出**（与右栏那一行同一条：半截数字比没有数字更糟）。 */}
        {rows ? (
          <div style={{ ...TEXT.hint, color: blown ? '#d48806' : '#8c94a8', textAlign: 'center' }}>
            {t('ai.report.source.joinRows', {
              left: rows.leftRows.toLocaleString(),
              rows: rows.rows.toLocaleString(),
              defaultValue: zh
                ? `主表 ${rows.leftRows.toLocaleString()} 行 → 关联后 ${rows.rows.toLocaleString()} 行`
                : `${rows.leftRows.toLocaleString()} rows → ${rows.rows.toLocaleString()} rows after the join`,
            })}
            {/* 链上这一句读的是**整条链之后**（右栏那一行也是它），不缀这一句就等于说它是这一步的 */}
            {chain > 1
              ? t('ai.report.source.joinViewChain', { defaultValue: zh ? '（整条链之后）' : '(whole chain)' })
              : ''}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
