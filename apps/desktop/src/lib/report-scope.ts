/** 生成期**裁份**（`docs/REPORT-CAPABILITY-GAPS-PLAN.md` §7 E1a.1）：把一份报表的一部分做成文件。
 *
 *  用途是「只发给他该看的那几页 / 那几张卡」。做法是**物理裁掉**，不是渲染时隐藏——CSS 藏起来的
 *  做法在「右键看源码」面前等于没做，而这份文件的整个意义就是「发给外面的人」。
 *
 *  切三样，**顺序不能变**：
 *  1. **文档**（`scopeReportDoc`）：页与卡两道过滤（**交集**），并把因此悬空的引用一并清掉
 *     （下钻阶梯指着的视图页、旧写法的 `members`）。清理只做**减法**：不新增步、不改链
 *     ——`steps[i].to === steps[i+1].from` 那条链的规矩靠「一步都不删」保住。链尾步没了视图是个
 *     **死格子**，而那是定义里本来就允许的一种状态（见 `DrillStepSpec`）；删掉那一步反而会把链
 *     断成两截，落盘时被判非法。
 *  2. **值**（`scopeValues`）：`__REPORT_SNAPSHOT__` 里那份 `values` 只留活下来的卡片。
 *     这个文件是给人「右键看源码」的，留着被裁卡片的数字等于没裁。
 *  3. **cube**（`scopeCubes`）：逐源切 `header.components`（一张卡一个视图——`CubeView` 就是
 *     「这张卡怎么归并」，dim 名、度量树、静态过滤全在里面）；某份源一个组件都没留下就**整份
 *     扔掉**。改过的 cube 要重算 `dataHash` 并写回**内嵌的那份文档副本**（树里那份定义一个字
 *     都不动——导出从不写定义）。
 *
 *  **没裁掉任何东西时返回的是一模一样的入参**（连引用都不换）：带 `scope` 但勾满的产物与不带
 *  `scope` 的产物**逐字节相同**。这条是判据 3′ 那一族金标（sha256 + 字节数）的立身之本。
 *
 *  边界（**故意不切**的两样）：
 *  - **报表级 `filters`**：两棵树只到「页 / 卡」。筛选器是文档级的，一张卡（哪怕是筛选器格子）
 *    被裁掉不影响 `doc.filters`——产物里那条筛选栏照旧是这份报表的筛选栏。
 *  - **`dataSources`**：即使某份源一个组件都没留下，源本身也留着。`data.source` 缺省 = **第一份
 *    源**，把首源摘掉会让剩下那些没写 `source` 的卡片当场换口径（`sourceIdOfComponent` 的规矩）。
 *    没有数据的源定义（名字、sheet、语义列）不是数据，泄漏面为零。
 */
import { base64ToBytes, bytesToBase64, cubeHash, gzip, gunzip, rewriteCubeHeader, type CubeHeader, type CubeView } from './report-dataset'
import type { ReportCubeEmbed, SnapshotValues } from './report-export'
import type { ReportComponent, ReportDoc, ReportPage } from './office-client'

/** 裁份的两个入参。都缺省 = 全部留下（= 不带 `scope`）。 */
export interface ReportScope {
  /** 留哪几页（`ReportPage.id`）。缺省 = 全部 */
  pages?: readonly string[]
  /** 留哪几个组件（`ReportComponent.id`）。缺省 = 全部。**与 pages 是交集** */
  components?: readonly string[]
}

export interface ScopedArtifact {
  doc: ReportDoc
  values: SnapshotValues
  cubes: ReportCubeEmbed[]
  /** 真的裁掉了东西。false 时上面三样与入参**同一个引用**（产物逐字节不变） */
  scoped: boolean
  /** 活下来的组件 id。调用方拿去省掉不必要的那几次取数（`collectValues` 的 `only`） */
  kept: ReadonlySet<string>
}

export interface ScopedDoc {
  doc: ReportDoc
  kept: ReadonlySet<string>
  scoped: boolean
}

/** 清掉被裁对象留下的悬空引用。**只做减法**：删 `view` / 删 `members` 里那几个 id，不删步、
 *  不改 `how`、不碰 `to`（理由见文件头那条链的规矩）。 */
function cleanRefs(comp: ReportComponent, kept: ReadonlySet<string>, pages: ReadonlySet<string>): ReportComponent {
  const steps = comp.drill?.steps
  if (!steps?.length) return comp
  let touched = false
  const next = steps.map((step) => {
    let out = step
    // 视图页被裁掉 → 这一步指的那份视图不在文件里了。留着这个键就是一条**指不到的引用**。
    if (step.view !== undefined && !pages.has(step.view)) {
      out = { ...out }
      delete out.view
      touched = true
    }
    // 旧写法的 `members`（画布上挑几张卡）：只留还活着的，一个都不剩就把键删掉
    if (step.members?.length) {
      const left = step.members.filter((id) => kept.has(id))
      if (left.length !== step.members.length) {
        if (out === step) out = { ...step }
        if (left.length) out.members = left
        else delete out.members
        touched = true
      }
    }
    return out
  })
  return touched ? { ...comp, drill: { ...comp.drill, steps: next } } : comp
}

/** 切文档：页 / 卡两道过滤（交集）+ 引用清理。**纯函数**，不改入参。
 *
 *  `pages` 里写了不存在的页 id、`components` 里写了不存在的卡 id 都**不报错**：那是「他勾的东西
 *  已经不在了」（另一个人刚删掉那页），按「没勾」处理，结果只会更少，不会更多。
 *
 *  页留下了、卡被裁光 = 留下一张**空页**。那是勾选的真实结果（他留了这一页），不替他去消页。 */
export function scopeReportDoc(doc: ReportDoc, scope?: ReportScope): ScopedDoc {
  const wantPages = scope?.pages
  const wantComps = scope?.components
  const allPages = doc.pages ?? []
  const allIds = allPages.flatMap((p) => (p.components ?? []).map((c) => c.id))
  if (!wantPages && !wantComps) return { doc, kept: new Set(allIds), scoped: false }

  const pageOk = (id: string) => !wantPages || wantPages.includes(id)
  const compOk = (id: string) => !wantComps || wantComps.includes(id)

  // 第一趟：谁活下来了。引用清理要的是**完整**的名单（卡片 A 的阶梯可能指着同一页里的卡片 B），
  // 所以名单必须在建页之前就算完——一边建一边清的话，后面才轮到的卡片看不见前面那些的取舍。
  const kept = new Set<string>()
  const keptPages = new Set<string>()
  let removed = 0
  for (const p of allPages) {
    if (!pageOk(p.id)) {
      removed += 1 + (p.components ?? []).length
      continue
    }
    keptPages.add(p.id)
    for (const c of p.components ?? []) {
      if (compOk(c.id)) kept.add(c.id)
      else removed += 1
    }
  }
  if (!removed) return { doc, kept, scoped: false }

  // 第二趟：建页。一个字都没动过的页**保持原引用**（copy-on-write，与 `applyReportPatches`
  // 同一条纪律：没碰过的对象一个字节都不重写）。
  const pages: ReportPage[] = []
  for (const p of allPages) {
    if (!keptPages.has(p.id)) continue
    const comps = p.components ?? []
    const next = comps.filter((c) => kept.has(c.id)).map((c) => cleanRefs(c, kept, keptPages))
    pages.push(next.length === comps.length && next.every((c, i) => c === comps[i]) ? p : { ...p, components: next })
  }
  return { doc: { ...doc, pages }, kept, scoped: true }
}

/** 值只留活下来的卡片。键就是组件 id（`SnapshotValues`），所以这一趟是一次按名单取键。 */
export function scopeValues(values: SnapshotValues, kept: ReadonlySet<string>): SnapshotValues {
  const out: SnapshotValues = {}
  for (const [id, v] of Object.entries(values)) if (kept.has(id)) out[id] = v
  return out
}

function viewsOf(c: ReportCubeEmbed): Record<string, CubeView> {
  return c.header.components ?? {}
}

function pickViews<T>(all: Record<string, T>, keep: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {}
  for (const id of keep) out[id] = all[id]
  return out
}

/** 切 cube：逐源摘掉被裁卡片的视图；一份源一个都没留下就整份扔掉。
 *
 *  `hashes` 只装**改过的**那几份（没改的那份哈希照旧，写回去也只是把同一个值再写一遍）；
 *  `dropped` 是整份扔掉的那几份——它们的 `dataHash` 要从内嵌文档里摘掉，否则文件里会留着一个
 *  「指着并不存在的那份 cube」的哈希。
 *
 *  一份都没改时返回的数组与入参**逐项同一个引用**。 */
async function scopeCubes(
  cubes: readonly ReportCubeEmbed[],
  kept: ReadonlySet<string>,
): Promise<{ cubes: ReportCubeEmbed[]; hashes: Map<string, string>; dropped: Set<string> }> {
  const out: ReportCubeEmbed[] = []
  const hashes = new Map<string, string>()
  const dropped = new Set<string>()
  for (const c of cubes) {
    const all = viewsOf(c)
    const ids = Object.keys(all)
    const keep = ids.filter((id) => kept.has(id))
    if (!keep.length) {
      dropped.add(c.sourceId)
      continue
    }
    if (keep.length === ids.length) {
      out.push(c)
      continue
    }
    const header: CubeHeader = { ...c.header, components: pickViews(all, keep) }
    const payload = rewriteCubeHeader(await gunzip(base64ToBytes(c.data)), header)
    hashes.set(c.sourceId, await cubeHash(payload))
    out.push({ sourceId: c.sourceId, data: bytesToBase64(await gzip(payload)), header })
  }
  return { cubes: out, hashes, dropped }
}

/** 把重算出来的哈希写回**内嵌的那份文档副本**：逐源写 `dataSources[].dataHash`，单源时顶层
 *  `dataHash` 跟着写（与 `agent-runner` 落盘那一关同一条规矩，见 `hashOfSource`）。
 *
 *  **只在那份源被动过时才碰它的哈希**：没裁到的那份源哈希照旧，一个字都不重写。
 *  整份被扔掉的源则**摘掉哈希**——文件里没有它的 cube 了，留一个哈希就是留一句对不上号的话。 */
function stampHashes(doc: ReportDoc, hashes: ReadonlyMap<string, string>, dropped: ReadonlySet<string>): ReportDoc {
  if (!hashes.size && !dropped.size) return doc
  const sources = (doc.dataSources ?? []).map((s) => {
    if (dropped.has(s.id)) {
      if (s.dataHash === undefined) return s
      const { dataHash: _cut, ...rest } = s
      return rest
    }
    const h = hashes.get(s.id)
    return h && h !== s.dataHash ? { ...s, dataHash: h } : s
  })
  const next: ReportDoc = { ...doc, dataSources: sources }
  const bound = sources.filter((s) => s.datasetId)
  if (bound.length === 1) {
    const id = bound[0].id
    if (dropped.has(id)) delete next.dataHash
    else if (hashes.has(id)) next.dataHash = hashes.get(id)
  }
  return next
}

/** 裁份的总入口：文档 → 值 → cube 一次切完。
 *
 *  三步之间**有依赖**（切 cube 要的是「谁活下来了」，写哈希要的是「哪几份 cube 改过 / 扔了」），
 *  所以它只有一个调用点、一个顺序——分散到调用方去做的话，改一处顺序就是「哈希与实际内容对不上」
 *  这种没人看得见的错。
 *
 *  `scope` 没给、或给了但一件都没裁掉 → 返回**入参本身**（逐字节不变的保证落在这一句上）。 */
export async function scopeArtifact(
  input: { doc: ReportDoc; values: SnapshotValues; cubes: readonly ReportCubeEmbed[] },
  scope?: ReportScope,
): Promise<ScopedArtifact> {
  const cut = scopeReportDoc(input.doc, scope)
  if (!cut.scoped) return { doc: input.doc, values: input.values, cubes: [...input.cubes], scoped: false, kept: cut.kept }
  const { cubes, hashes, dropped } = await scopeCubes(input.cubes, cut.kept)
  return {
    doc: stampHashes(cut.doc, hashes, dropped),
    values: scopeValues(input.values, cut.kept),
    cubes,
    scoped: true,
    kept: cut.kept,
  }
}
