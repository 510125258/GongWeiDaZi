/** 报表预览：跑的就是 `snapshotHtml` 的产物。
 *
 *  预览、导出的 .html、免登录分享页吃的是**同一份产物**（同一份定义的同一个函数），所以
 *  「预览 = 导出」不靠对齐维持，是同一件事。Pico 也因此被关在 iframe 里——它全局吃裸标签，
 *  进应用主文档会和 antd 打架（这也正是「统一渲染器」能成立的前提）。
 *
 *  首帧建一次 srcdoc，之后改数据走 postMessage 推 `{body, charts}`，**iframe 不重建**：
 *  1.07MB 的 ECharts 只解析一次，改一次筛选就重建一次的话会闪。
 *  iframe 与分享页同规格（`sandbox="allow-scripts"`，opaque origin，postMessage 只能 targetOrigin:'*'）。
 *
 *  页签与浏览形态归产物自己的工具条管（`view` / `tab` 只是首帧的初值）：推送载荷里不带它们，
 *  所以宿主推几次正文都不会把用户选的那一页、那个形态顶掉。
 *
 *  产物切了形态**不往上报**：预览是「看一眼导出长什么样」，设计画布是「在哪儿改」，两处各有各的
 *  形态控件（画布那颗在页签栏右端）。一边切了另一边跟着动，等于替用户改了他没碰的那个视图。 */
import { useEffect, useRef, useState } from 'react'
import { Spin } from 'antd'
import {
  loadReportRuntime,
  docBodyOpts,
  reportBodyHtml,
  reportCharts,
  snapshotHtml,
  type ReportCubeEmbed,
  type ReportFilterLabels,
  type ReportRuntime,
  type ReportToolbarLabels,
  type SnapshotValues,
} from '../lib/report-export'
import { useArtifactFullscreen } from './useArtifactFullscreen'
import type { ReportDoc } from '../lib/office-client'

/** 产物 iframe 是 opaque origin，里面的 Esc 到不了宿主；预览这一份补一个**只发消息**的监听。
 *  宿主收到后把「全屏的是它」这件事收掉（见 `useArtifactFullscreen`）。导出的 .html 与分享页
 *  不加：它们要么自己走原生全屏（Esc 由浏览器收），要么根本没有宿主可通知。 */
const HOST_ESC_SCRIPT =
  `<script>document.addEventListener('keydown',function(e){if(e.key==='Escape'){try{window.parent.postMessage({type:'sp:report-fullscreen-esc'},'*')}catch(_){}}},true)</script>`

function withHostEsc(html: string): string {
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at < 0 ? html + HOST_ESC_SCRIPT : html.slice(0, at) + HOST_ESC_SCRIPT + html.slice(at)
}

interface ReportPreviewFrameProps {
  report: ReportDoc
  values: SnapshotValues
  /** 首帧的浏览形态：`paged` 一次一页（页签栏），`flow` 全篇连排。此后由产物工具条自己切。 */
  view?: 'paged' | 'flow'
  /** 首帧停在哪一页（设计器给的是「正在改的那一页」） */
  tab?: string
  /** 工具条上那四个词（产物不发 i18n，生成时注进去） */
  ui: ReportToolbarLabels
  /** 要内嵌的 cube，**按源各一份**（`ReportLayoutSource.embeds`）。
   *
   *  **没有它这里就没有筛选器**：那条栏是「读者拨得动」的那一条，而拨得动的根据就是这些 cube
   *  ——`snapshotHtml` 只在内嵌了 cube 时才建栏，runtime 也要 `data` 才归并得动。从前这一格
   *  没传，于是预览里筛选器整格不见，而导出件里好好的：两处用的明明是同一个渲染器，差的只是
   *  喂进去的东西。空数组 = 这份报表没有物化数据，那时**产物那边也一样不出**（同一条口径）。 */
  cubes: readonly ReportCubeEmbed[]
  /** 产物里那条筛选栏上的几个词，同 `ui`：产物不发 i18n，生成时注进去 */
  filters: ReportFilterLabels
  /** 没能物化的那几份源：它们的卡片挂一句「不随筛选变化」的角标 */
  frozen?: { label: string; reasons: Readonly<Record<string, string>> }
  /** **主题身份的签名**（预置名 + 自定义那套的内容）。变一次，首帧就重建一次。
   *
   *  主题是**生成时烘进产物**的：`<html data-report-theme>` 那个属性、`themeVarsCss` 那几块
   *  变量、运行时那张 `THEMES` 表都是一次性写死的。而下面那条增量推送（`sp:report-update`）
   *  **只换正文与图表 option，一个主题字节都不带**——于是作者在预览态里换主题（预置也好、
   *  逐格改颜色也好），产物那一栏看着毫无反应，而画布那一栏当场就变了（它读的是 `themeOfDoc`）。
   *  这是 C4 顺手修掉的一个老毛病：换预置主题从前也这样。
   *
   *  传字符串而不是传主题对象：`useEffect` 比的是引用，而每渲染一次都可能拿到新对象
   *  （解析一次就是一份拷贝），依赖它等于**每渲染都重建**。 */
  themeKey?: string
  /** iframe 无效高时（父容器高度是 auto）兜底，免得预览塌成一条 */
  minHeight?: number
}

/** iframe 当前**显示**的是哪一份（定义、值）。首帧与每次推送后都记一笔，
 *  用来判断「这次渲染到底要不要推」——比在依赖里比 JSON 串便宜得多。 */
interface Shown {
  report: ReportDoc
  values: SnapshotValues
}

export function ReportPreviewFrame({
  report,
  values,
  view,
  tab,
  ui,
  cubes,
  filters,
  frozen,
  themeKey = '',
  minHeight = 480,
}: ReportPreviewFrameProps) {
  const [runtime, setRuntime] = useState<ReportRuntime | null>(null)
  const [srcdoc, setSrcdoc] = useState('')
  const [ready, setReady] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const shownRef = useRef<Shown | null>(null)

  useArtifactFullscreen(iframeRef)

  // 四块运行时懒加载（各自成 chunk，不进主包）；没到齐就没有文档可建
  useEffect(() => {
    let alive = true
    void loadReportRuntime().then((r) => {
      if (alive) setRuntime(r)
    })
    return () => {
      alive = false
    }
  }, [])

  // 首帧：整份文档建一次。**依赖只有 runtime 与主题签名** —— 这份 effect 的语义就是
  // 「建一次」，之后 report/values 再怎么变都走下面的增量推送，不重建 srcdoc（重建 = 重新解析
  // ECharts）。`themeKey` 是唯一的例外，理由见那个 prop 的注释：主题烘在文档里，推不动。
  useEffect(() => {
    if (!runtime) return
    shownRef.current = { report, values }
    setSrcdoc(withHostEsc(snapshotHtml(report, values, runtime, { view, tab, ui, cubes, filters, frozen, lang: filters.locale })))
    setReady(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, themeKey])

  // 就绪信号。iframe 是 opaque origin，按类型认即可——来源在这一层没有甄别价值
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === 'sp:report-ready') setReady(true)
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  // 增量更新：正文与图表 option 都由 TS 侧算好推过去，iframe 里那段脚本只管画。
  // 三处渲染面共用这一份正文生成器，所以预览里不会有「只在导出里才对」的排版。
  //
  // **`filterBar` 必须跟着推**：`reportBodyParts` 是靠它才出那条栏的（以及筛选器格子里的控件），
  // 漏了它，下一次推送就把栏整段抹掉——而那次推送的由头可能只是改了张卡片的属性。
  useEffect(() => {
    if (!ready) return
    const shown = shownRef.current
    if (shown && shown.report === report && shown.values === values) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sp:report-update',
        payload: {
          body: reportBodyHtml(report, values, {
            ui,
            filterBar: cubes.length ? { cubes, labels: filters } : undefined,
            frozen,
            // **工具条上读者能拨的那两颗、以及页名那两项，都得跟着走**：正文每次增量推送都会把
            // 工具条一起重画（页签栏就在里面），少给哪一项，重画出来的那份就退回默认值——首帧
            // 那份是 `snapshotHtml` 产的、带着它们，推一次就没了。读者看到的是「用着用着那颗
            // 按钮不见了」或「关掉的分页名称又回来了」，而**进全屏恰好会触发一次重推**，
            // 所以症状看着像是全屏弄掉的（reader 与 showPageNames 各栽过一次）。
            // 这一份与 `snapshotHtml` 共用一个出处，别再各写一遍。
            ...docBodyOpts(report),
          }),
          // 语言与首帧那份 `snapshotHtml` 同一个出处：增量推送会把图表 option 整份换掉，
          // 少给这一项，拨一下别的属性就会把日历的星期名推回另一种语言
          charts: reportCharts(report, values, filters.locale),
        },
      },
      '*',
    )
    shownRef.current = { report, values }
  }, [ready, report, values, ui, cubes, filters, frozen])

  if (!srcdoc) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
        <Spin />
      </div>
    )
  }

  return (
    <iframe
      ref={iframeRef}
      title={report.report?.name || 'report'}
      srcDoc={srcdoc}
      // 不开 allow-same-origin：产物跑在 opaque origin 里，读不到宿主的 cookie/localStorage/DOM。
      // 开 allow-scripts 只是为了让页签、排序、图表这些能在产物内部跑起来。
      // 也不给 allow="fullscreen"：产物里那颗全屏按钮把请求推给宿主（见 useArtifactFullscreen），
      // 由宿主把这个 iframe 全屏——与工具条那颗全屏预览区的是两个独立的目标
      sandbox="allow-scripts"
      style={{ display: 'block', width: '100%', height: '100%', minHeight, border: 'none', background: '#fff' }}
    />
  )
}
