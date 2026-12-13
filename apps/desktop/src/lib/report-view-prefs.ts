/** **编辑态里那几位「这台机器上的看法」** —— 住 `localStorage`，**不进文档**。
 *
 *  今天只有一位：**上次看的是哪一页**（用户口径 2026-10-16：「报表编辑态选择了页面，再次打开还是
 *  原来的，并不是上次选择的」）。同一条口径的先例是那枚「编辑视角」（`report-edit-view.ts`，
 *  已随「只走分页」撤掉）：**看法**是这台机器上的事，报表是**交付物** —— 把「我上次翻到第几页」
 *  写进报表定义，别人拿到这份定义打开会从一个他没选过的页开始，而产物、导出、分享那几面
 *  还会跟着多出一个没人认领的字段（`report_schema.py` 那一侧要为此放行，得不偿失）。
 *
 *  ## 三条规矩
 *
 *  · **一份文件一个抽屉**：`fileKey` 由调用方给（项目 id ＋ 文件 id）。同一份文件重开 ⇒ 回到上次
 *    那一页；换一份文件 ⇒ 各记各的（不互相串）。
 *  · **读不出就用不了，一个错都不往上抛**：`localStorage` 在隐私窗口 / 站点数据被禁时**会抛**
 *    （不是返回 null），JSON 也可能是上一版留下的形状 ⇒ 一律当「没有这份偏好」。
 *  · **存的是页 id，不是序号**：页会被删、会被重排（`addPage`/`removePage` 都在改数组顺序）
 *    —— 存序号的话，删掉第 1 页之后「上次看的是第 3 页」会悄悄变成另一页 ✗。id 对不上
 *    （那一页被删了）⇒ 调用方退回第一页，那是「这一页没了」唯一正确的落点。 */
const KEY = 'gongweidazi.report.view.v1'

type Drawer = Record<string, string>

/** 整只抽屉。读不动（抛 / 不是对象 / 值不是字符串）一律回空表 —— 见文件头第 2 条。 */
function readDrawer(): Drawer {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Drawer = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

function writeDrawer(d: Drawer): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(d))
  } catch {
    /* 写不进去（配额 / 被禁）⇒ 这一次「记住」不成立，界面上不该因此报错 */
  }
}

/** **这一份文件上次看的是哪一页**（没记过 / 记的那一页已经不在文档里 ⇒ `null`，由调用方定夺）。 */
export function readReportPageOf(fileKey: string): string | null {
  if (!fileKey) return null
  return readDrawer()[fileKey] ?? null
}

/** 记住这一份文件停在那一页上。 */
export function rememberReportPage(fileKey: string, pageId: string): void {
  if (!fileKey || !pageId) return
  const d = readDrawer()
  if (d[fileKey] === pageId) return // 没变就别写（省一次序列化，也少一次 storage 事件）
  d[fileKey] = pageId
  writeDrawer(d)
}

/** **重开这份报表该停在哪一页**：上次记的那一页**还在文档里** ⇒ 就是它；
 *  没记过、或者那一页已经被删（id 对不上）⇒ **第一页**（见文件头第 3 条：那是唯一正确的落点）。
 *  ⚠️ 文档形状只取 `pages[].id`：这一处不该把整个 `ReportDoc` 拖进来，单测也好造。 */
export function lastSeenPage(doc: { pages?: readonly { id: string }[] }, fileKey?: string): string {
  const pages = doc.pages ?? []
  const rest = fileKey ? readReportPageOf(fileKey) : null
  return (rest && pages.some((p) => p.id === rest) ? rest : pages[0]?.id) ?? ''
}
