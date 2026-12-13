import { useEffect, useState, type Key } from 'react'
import { Button, Input, Modal, Tree, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type { ReportExportOptions } from '../lib/report-actions'
import { readReportDoc } from '../lib/report-migrate'
import type { ReportComponent, ReportDoc } from '../lib/office-client'
import { overlayContainer } from '../lib/overlay-container'
import type { ArtifactExportKind } from './artifact-export'

/** 一张卡在勾选树里叫什么：图型/组件类型名 + 一个能认出来的字段（与 `report-patch` 的
 *  `cardName` 同一个用意——那边是给模型看的，这边是给作者看的，所以不印 id）。
 *  `measures`/`dimensions` 里可能是对象（`{expr,…}`）而不是字符串，只认字符串那一种。 */
function cardTitle(c: ReportComponent, t: (k: string, o?: { defaultValue: string }) => string): string {
  const name =
    c.type === 'chart'
      ? t(`ai.report.design.chart.${c.chart?.type ?? ''}`, { defaultValue: c.type })
      : t(`ai.report.design.palette.${c.type}`, { defaultValue: c.type })
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const q = c.data?.query as { dimensions?: unknown; measures?: unknown } | undefined
  const bits = [...strs(q?.measures).slice(0, 2), ...strs(q?.dimensions).slice(0, 1)]
  return bits.length ? `${name} · ${bits.join('/')}` : name
}

/**
 * 导出前的几个**一次性**选择（导出范围 / 口令 / 水印），从报表设计器的「导出 ⌄」打开。
 *
 * **页面相关的设置不在这里**（2026-10-18 用户：「导出的页面相关设置直接来自页面 tab」）：
 * 分页/瀑布取定义里的 `report.view`，页名恒出。面板因此不再问版式 / 页名，也不再按导出类型
 * 记「上次那套」——那套存取随面板行一起撤了。
 *
 * 口令只在 HTML 这一面出现（E1b）：它是**内容加密**，产物本身还是一份自包含的单文件，
 * 只是打开它要先给口令。水印反过来四个面都出（E1c）——「这份是给谁的」与格式无关。
 *
 * **裁份（§7 E1a.1/E1a.2）不记**：那是针对某个人的一次性动作，记下来会让下一次导出静默地少几页
 * ——所以每次打开都重置成「全勾」，与从不带 `scope` 那条路（整份导出）是同一条口径。
 * 口令（E1b）与水印（E1c）同一条理由，而且水印留着更糟：那份文件上盖的会是**上一个收件人**的名字。
 * 这一段的文档另外读一次定义（`reportPath`），读不出来就整段不出：
 * 那种情况下 `runReportExport` 会拿 `editNoBase` 报出来，面板不必抢着说同一句话。
 *
 * `kind` 为 null 时不渲染内容（父组件用它表示「面板没开」）。
 *
 * **口令那一行同样只在 HTML 时出现**（E1b）：它是**内容加密**，产物本身还是一份自包含的单文件
 * ——只是打开它要先给口令。留空 = 不加密，所以没有「清除」那颗按钮；提示语里写了它的边界
 * （弱口令挡不住暴力破解，也挡不住本来就有口令的人），别把它当权限用。
 *
 * **水印那一行（E1c）反过来四个面都出**：加密与裁份在 PDF/PNG/PPTX 上没有对应物（那三面是给作者
 * 自己看的），而「这份是给谁的」与产物是什么格式无关——恰恰是发出去的那几面最需要它。留空 = 不加，
 * 同样没有「清除」那颗按钮。编号不进这一行：它每份现取（`buildWatermark`），作者填了就成了
 * **裁份那一段 2026-09-27 换成一棵树了**（用户：「导出内容选择器换种方式，当前体验不好」）。
 * 从前是**并排两棵树**——页一棵、卡片一棵，取交集。这个语义没错，但界面上看不出来：用户勾了
 * 一页、又去右边勾几张卡，得到的是「那一页里那几张卡」，而没勾的页上勾着的卡会**静默消失**；
 * 想避开这一点，提示语里就得写一句「两棵树取交集」，还得让人读懂它。现在只有一棵（页 → 卡片），
 * 勾一页顺着把它下面的卡一起勾上，页那一级出半选态——**交集这件事由树本身表达，不用再解释**。
 * 语义与产物完全等价（`keepPages`/`keepComps` 仍是那两个集合，`scopeReportDoc` 一个字没改）：
 * 只是从前要用户自己在脑子里做的那次求交，现在由勾选联动替他做了。
 *
 * **口令与水印两行 2026-09-27 也改了排布**（同一句里的「密码和口令布局也要改」）：从前是
 * 「标签在左、框在右、提示居中另起一行」，与上面那两条开关行同一个样式；现在改成**贴左的表单字段**
 * ——标签一行、输入框整宽、提示紧贴在该行下面左对齐。理由是这两行是**要填字**的，不是开关：
 * 220 宽的框配居中排的提示，字一长就散成两截，窄窗口下标签还会先被挤掉。这一改**只动这两行**，
 * 上面那两条开关行是单选，标签与选项并排本来就对，不动。
 */
export function ArtifactExportModal({
  open,
  kind,
  layout = 'paged',
  reportPath,
  onClose,
  onConfirm,
}: {
  open: boolean
  /** 当前「页面」tab 里选的形态：**只用于 PNG「会导成多张」那条提示**；导出主体由
   *  `runReportExport` 从定义里取同一个值。 */
  layout?: 'paged' | 'flow'
  /** 这一次要导出哪种。只用来决定哪几行该出（裁份、口令按它分流）。
   *  收的是**三族词表的并集**（见 `artifact-export.ArtifactExportKind`）——各族重名的那几样
   *  （html / png / pdf）在这儿是同一件事，各写一个面板才是真正的重复。 */
  kind: ArtifactExportKind | null
  /** 这一次要导出的那份定义（树里 `.json` 的路径）。**只有 HTML 这一面会读它**——裁份那一段
   *  要先知道有哪些页与卡片。不给（或读不出来）= 不出裁份那一段，照旧整份导出。 */
  reportPath?: string
  onClose: () => void
  onConfirm: (options: ReportExportOptions) => void
}) {
  const { t } = useTranslation()
  /** 裁份那一段的定义与勾选树（**只在这一面**）。空数组 = 还没读 / 读不出来。
   *  一棵树管两件事：勾了哪些页（`keepPages`）与勾了哪些卡（`keepComps`）——半选态由
   *  antd 自己算，不留状态（那是「页的勾选状态」的函数，存一份反而会两边打架）。 */
  const [doc, setDoc] = useState<ReportDoc | undefined>(undefined)
  const [keepPages, setKeepPages] = useState<readonly string[]>([])
  const [keepComps, setKeepComps] = useState<readonly string[]>([])
  /** 打开口令（§7 E1b.3）。**每次打开都清空**，也**绝不落任何存储**（见文件头）。 */
  const [pass, setPass] = useState('')
  /** 水印上那个词（§7 E1c.1/E1c.3）：本件为谁而发。同一条纪律——每次打开都清空、不落存储。 */
  const [wm, setWm] = useState('')

  useEffect(() => {
    if (!open || !kind) return
    // 版式与页名自 2026-10-18 起直接取「页面」tab 上的定义，面板不再存也不再问。
    // 裁份每次都从「全勾」起手（不记，见文件头）
    setDoc(undefined)
    setKeepPages([])
    setKeepComps([])
    // 口令同理：每次打开都是空的。**它不是「上次那套」的一部分**——留着上一次的口令，
    // 下一次导出会静默地加上一层加密，而作者以为自己在导一份普通的文件。
    setPass('')
    // 水印同理：上一次是给谁的，与这一次要发给谁无关。留着更糟——那份文件上盖的是别人的名字。
    setWm('')
    if (kind !== 'html' || !reportPath) return
    // 读定义是异步的，面板可能在这之间被关掉/换了类型：`alive` 挡住那一次迟到的 setState
    let alive = true
    void readReportDoc(reportPath)
      .then((loaded) => {
        if (!alive) return
        const pages = loaded.pages ?? []
        setDoc(loaded)
        setKeepPages(pages.map((p) => p.id))
        setKeepComps(pages.flatMap((p) => (p.components ?? []).map((c) => c.id)))
      })
      .catch(() => {
        // 读不出来 = 不出这一段（导出那一步会说清为什么，见文件头）
      })
    return () => {
      alive = false
    }
  }, [open, kind, reportPath])

  const pages = doc?.pages ?? []
  const allPages = pages.map((p) => p.id)
  const allComps = pages.flatMap((p) => (p.components ?? []).map((c) => c.id))
  /** 某一页上有哪些卡（勾选联动要按页问，所以先摊平一次）。 */
  const kidsOf = (pid: string) => (pages.find((p) => p.id === pid)?.components ?? []).map((c) => c.id)

  /** 树被勾了一下。**只存「哪些卡留下了」+「哪些页留下了」这两个集合**，半选态交给 antd 现算
   *  （它本来就是这两个集合的函数，存一份只会两边打架）。
   *
   *  页的取舍是从卡推出来的，不读 `checkedKeys` 里那一半：`scopeReportDoc` 取的是**交集**
   *  （页 ∩ 卡），所以「页留下」的判据是**它下面至少有一张卡留下**，而不是「它的卡一张没少」。
   *  少一张卡时 antd 把这一页标成半选、**不会**把页 id 放进 `checkedKeys`；照抄那边就会拼出
   *  「卡留下了、页却被裁掉」——交集一算，那几张卡连它所在的页一起没了，而屏幕上它们明明勾着。
   *  一张卡都没有的页（树上就是个叶子）反过来：没有卡替它说话，只能看它自己被没被勾。 */
  const onCheck = (keys: Key[] | { checked: Key[]; halfChecked: Key[] }) => {
    const arr = (Array.isArray(keys) ? keys : keys.checked).map(String)
    const comps = arr.filter((k) => allComps.includes(k))
    const kept = new Set(comps)
    const marked = new Set(arr)
    setKeepComps(comps)
    setKeepPages(
      allPages.filter((pid) => {
        const kids = kidsOf(pid)
        return kids.length ? kids.some((cid) => kept.has(cid)) : marked.has(pid)
      }),
    )
  }
  /** 反过来：喂回 `checkedKeys` 的只能是**整片勾满的**那些（页 + 它的卡）。
   *  半选的页**不能**塞进去——`checkStrictly` 关着时 antd 会顺着它把下面的卡**全部**勾上，
   *  刚被取消的那张卡会当场被勾回来。有卡的页由 antd 从子节点自己推，所以这里只发卡；
   *  没卡的页没人替它推，得自己发。 */
  const checkedKeys = [...keepComps, ...allPages.filter((pid) => kidsOf(pid).length === 0 && keepPages.includes(pid))]
  /** 全选：两份名单都填满（勾满 = 不发 `scope`，与「整份导出」逐字节相同）。
   *  清空：两份都空——那就是一份空文件，所以「确定」会置灰并写明为什么，**不静默地导一份空的**。 */
  const selectAll = () => {
    setKeepPages(allPages)
    setKeepComps(allComps)
  }
  const selectNone = () => {
    setKeepPages([])
    setKeepComps([])
  }
  const treeData = pages.map((p) => ({
    key: p.id,
    // 视图页在正文里不出现（只在抽屉/弹窗里），勾选树里却必须看得见——它就是某条阶梯
    // 指着的那个落点。沿用设计器那枚角标，不新造一句话。
    title: p.drillView ? `${p.title || p.id}（${t('ai.report.design.page.viewBadge')}）` : p.title || p.id,
    children: (p.components ?? []).map((c) => ({ key: c.id, title: cardTitle(c, t) })),
  }))
  /** 勾满 = 与不带 `scope` 逐字节相同，所以那一种情况**不发** `scope`（发一个「全是」的名单
   *  也多一次无谓的切分；`scopeReportDoc` 那边本来也会把它认成「没裁」，两处同一个结论）。 */
  const cutScope =
    allPages.length > 0 && keepPages.length === allPages.length && keepComps.length === allComps.length
      ? undefined
      : { pages: [...keepPages], components: [...keepComps] }
  /** 一页都没留下 = 裁出来是一份空文件。不发（确定的按钮置灰，并写明为什么）。
   *  判据只看页：上面那条「页留下 ⇔ 它至少有一张卡留下」保证了「有页留下」时卡也非空，
   *  所以这一个式子就够了（从前两棵树并排，两个都得判）。 */
  const scopeEmpty = !!doc && keepPages.length === 0

  const confirm = () => {
    if (!kind || scopeEmpty) return
    // 面板只发三样一次性的东西；版式与页名由 `runReportExport` 从定义里取。
    // 口令**留空 = 不加密**，空串转成 `undefined` 是为了让下游只有「有/没有」两态
    // （否则 `''` 会被 `if (opts.passphrase)` 挡掉、两处各判一次同一件事）。
    onConfirm({
      scope: cutScope,
      passphrase: pass.trim() || undefined,
      // 水印同理**不记**，留空 = 不加。四个面都认它，所以这一行不按 `kind` 分流
      // （与上面那几行不同：PDF/PNG/PPTX 是给作者自己看的，加密与裁份在那儿没有对应物，
      //  而「这份是给谁的」与产物是什么格式无关）。
      watermark: wm.trim() || undefined,
    })
  }

  return (
    <Modal
      title={t('ai.report.exportOptions')}
      open={open}
      onCancel={onClose}
      onOk={confirm}
      width={doc ? 560 : 420}
      centered
      okButtonProps={{ disabled: scopeEmpty }}
      // 全屏预览时挂进全屏元素：默认 portal 到 body，body 不在 top layer 内（见 lib/overlay-container.ts）
      getContainer={overlayContainer}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* 版式与页名自 2026-10-18 起**不在这里问**：它们直接来自「页面」tab（`report.view`；
            页名恒出）。面板只剩裁份 / 口令 / 水印三样一次性的选择。 */}
        {/* 裁份（§7 E1a.2）：**只在 HTML 这一面**——PDF/PNG/PPTX 是给作者自己用的，裁份在那儿
            没有意义。**一棵树**：页 → 卡片，勾一页连带勾上
            它下面的卡、少勾一张卡则那一页转半选（交集那件事由树自己表达，见文件头）。
            只在定义读出来时出：读不出来就没有可勾的东西，导出那一步会拿 `editNoBase` 报出来。 */}
        {kind === 'html' && doc && (
          <div style={{ borderTop: '1px solid rgba(0,0,0,0.06)', paddingTop: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 6 }}>
              <Typography.Text strong style={{ fontSize: 13 }}>
                {t('ai.report.exportScope')}
              </Typography.Text>
              <Button type="link" size="small" style={{ padding: '0 4px', height: 'auto' }} onClick={selectAll}>
                {t('ai.report.exportScopeAll')}
              </Button>
              <Button type="link" size="small" style={{ padding: '0 4px', height: 'auto' }} onClick={selectNone}>
                {t('ai.report.exportScopeNone')}
              </Button>
            </div>
            {/* 树窗的高度**跟着窗口让一步**：定死一个数的话，窗一矮（Tauri 的最小窗高是 700）
                整扇面板就比视口高，`.ant-modal-wrap` 会滚动，`确定` 那颗当场被顶出屏幕下沿
                ——那不是「少看一行」，是「找不到怎么确定」。22vh 在默认的 900 高窗口里就是
                200px（≈8 行），到最小窗高退成 154px，面板正好回到 700 以内。 */}
            <div style={{ maxHeight: 'min(200px, 22vh)', overflow: 'auto' }}>
              <Tree
                checkable
                selectable={false}
                defaultExpandAll
                checkedKeys={checkedKeys}
                onCheck={onCheck}
                treeData={treeData}
              />
            </div>
            <div style={{ marginTop: 6 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('ai.report.exportScopeHint')}
              </Typography.Text>
            </div>
            {scopeEmpty && (
              <div style={{ marginTop: 4 }}>
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {t('ai.report.exportScopeEmpty')}
                </Typography.Text>
              </div>
            )}
          </div>
        )}
        {/* 打开口令（§7 E1b.2/E1b.3）：**只在这一面**——PDF/PNG/PPTX 都是拿到就能看的形态，
            加密在那儿没有对应物（与裁份同一条纪律）。
            **留空 = 不加密**，没有「清除口令」那颗按钮（memory `no-dedicated-clear-button`）。
            下面那句提示是这一段的重点：加密不等于权限，弱口令拦不住暴力破解，
            **它也拦不住本来就有口令的人**——不说清，用户会拿它当访问控制用。
            排布是**贴左的表单字段**（标签 / 整宽输入框 / 左对齐提示），不是开关行的「标签+选项并排」
            ——这两行要填字，居中排的话提示一长就散成两截、窄窗口下标签先被挤掉（见文件头）。 */}
        {kind === 'html' && (
          <div style={{ borderTop: '1px solid rgba(0,0,0,0.06)', paddingTop: 10 }}>
            <Typography.Text>{t('ai.report.exportPassphrase')}</Typography.Text>
            <Input.Password
              style={{ width: '100%', marginTop: 4 }}
              value={pass}
              autoComplete="new-password"
              placeholder={t('ai.report.exportPassphrasePlaceholder')}
              onChange={(e) => setPass(e.target.value)}
            />
            <div style={{ marginTop: 4 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('ai.report.exportPassphraseHint')}
              </Typography.Text>
            </div>
          </div>
        )}
        {/* 水印（§7 E1c.1/E1c.3）：**四个面都认它**，所以这一行不按 `kind` 分流——「这份是给谁的」
            与产物是什么格式无关（画布上不认，那是作者排版的地方，见 `ReportExportOptions.watermark`）。
            留空 = 不加，同样没有「清除水印」那颗按钮（memory `no-dedicated-clear-button`）。
            编号不进这个框：它每份现取，作者填不了也不该填（填了就成了「大家都用同一个号」）。
            排布与上面那一行同一套（要填字的行，见文件头）。 */}
        <div style={{ borderTop: '1px solid rgba(0,0,0,0.06)', paddingTop: 10 }}>
          <Typography.Text>{t('ai.report.exportWatermark')}</Typography.Text>
          <Input
            style={{ width: '100%', marginTop: 4 }}
            value={wm}
            maxLength={40}
            placeholder={t('ai.report.exportWatermarkPlaceholder')}
            onChange={(e) => setWm(e.target.value)}
          />
          <div style={{ marginTop: 4 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('ai.report.exportWatermarkHint')}
            </Typography.Text>
          </div>
        </div>
      </div>
      {/* 分页 PNG 是**多张图**、而且走的是目录选择而不是保存框：不先说清，用户会按
          保存框的习惯去找那一个文件，然后以为导出失败了 */}
      {kind === 'png' && layout === 'paged' && (
        <div style={{ textAlign: 'center', marginTop: 12 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('ai.report.exportPagedPngHint')}
          </Typography.Text>
        </div>
      )}
      {/* ⚠️ 2026-10-09：这里原来还有两块——`kind === 'pptx'` 与 `kind === 'docx'` 各一句提示
          （演示那一档讲「元件是原生对象」、文档那一档讲「绝对定位 → 流式段落」这条真实损失）。
          doc/deck 两族已删（用户口径「只要报表编辑器」），导出词表现在只剩 html/png/pdf 三样，
          那两块连同 `ai.deck.exportPptxHint` / `ai.doc.exportDocxHint` 一起去了。
          哪天要恢复那两族，从 `8e1028a^` 捞回来；**别照着旧文档把 PPTX 接到报表上**。 */}
    </Modal>
  )
}
