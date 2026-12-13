/** 「查看 DATASET」：目录树里那份报表产物的 `.dataset`（物化数据）解开来给人看。
 *
 *  目录树里那个文件**没有自己的行**（`pairReportTreeArtifacts` 把它与定义一起收进 html 那一行），
 *  所以「看看这份产物里包着什么数据」只有两条路：定义走「查看 JSON」，物化数据走这一扇窗。
 *  两件事、两扇窗，菜单上挨着排。
 *
 *  **读的是落盘那份字节，不是 DuckDB**：物化数据是这份产物**自带**的那份数据，问库问出来的是
 *  「现在库里是什么」，两者在新旧上可以差很远（定义里有 `dataHash`，正是为了分辨这件事）。
 *  所以这一扇窗一个字都不查库：解开 `.dataset`、按源摊成表，看到的与产物里内嵌的是同一份字节。
 *
 *  **看到的是 cube 的行，不是源表的行**——cube 是预聚合的产物（按分组列压过），所以「行数」
 *  是分组组合数而不是原始行数。这句话在窗口里由**表头那几个字段名**自己说清（它们就是分组列），
 *  不另立一行解释；想看来数据源那边有「数据源预览」那一扇窗（问库、印前 100 行原始数据）。
 *
 *  尺寸口径（上限是视口比例、表高量出来、一格一行封顶）与「数据源预览」共用同一批常量与那两个
 *  hook——同一族的两个窗口，长相与算法都不该分家（见 `ReportSourcePreviewModal` 顶上的导出）。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Modal, Segmented, Spin, Table, Tooltip } from 'antd'
import { readFileB64 } from '../lib/ipc-fs'
import { base64ToBytes, canUngzip, openDataset } from '../lib/report-dataset'
import { datasetViewOf, type DatasetViewTable } from '../lib/report-dataset-view'
import { overlayContainer } from '../lib/overlay-container'
import { GAP, TEXT } from './ReportPanelKit'
import {
  COL_W,
  ELLIPSIS,
  MIN_TABLE_H,
  MODAL_W,
  PILL,
  TABLE_HEAD_H,
  useMeasuredHeight,
  useViewportCap,
} from './ReportSourcePreviewModal'

/** 要打开的那一份 `.dataset`。**只带这里真读的两样**：路径给读盘、名字给标题行印。 */
export interface DatasetViewTarget {
  path: string
  name: string
}

/** 装帧里的一份源解开之后的样子。**`sourceId` 可以是空串**（单份的老格式里没有这一格，
 *  见 `readDataset` 的嗅探）——那时窗口里一份源都不标名字（只有一份，标给谁看）。 */
interface DatasetFrame {
  sourceId: string
  sheet: string
  table: DatasetViewTable
}

/** 那条读数里最多点几个名字。十几项指标时全点出来会把这一行撑成一整段散文，
 *  而它要说的事只是「有几项没印出来」，具体哪几项在表头那一栏里本来就对得上。 */
const DERIVED_NAMES = 3

export function ReportDatasetModal({
  open,
  target,
  onCancel,
}: {
  open: boolean
  /** 要解开的那份 `.dataset`（`null` = 关着，什么都不读） */
  target: DatasetViewTarget | null
  onCancel: () => void
}) {
  const { t, i18n } = useTranslation()
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')

  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [frames, setFrames] = useState<DatasetFrame[]>([])
  /** 多份源时的当前那一份（单份恒是 0）。切源不重新读盘——一次读已经把 N 份全解开了。 */
  const [active, setActive] = useState(0)

  const cap = useViewportCap(open)
  /** 表上面那一段（标题行，多份源时还有一行选源的）。**要量的就是它**，表本身不在里面：
   *  表高是拿这个数算出来的，表再进这个框就成了自己决定自己多高的回环。 */
  const chromeRef = useRef<HTMLDivElement>(null)
  const chrome = useMeasuredHeight(chromeRef, open)

  /** 表**下面**那一句（「有几项没印出来」）。它也在上限之内，所以也得量、也得扣。
   *  量的对象**恒在 DOM 里**（没有那句话时是 `display: none`，量到 0 且不占 flex 的间距）——
   *  若改成条件渲染，不印的那一份会留住上一次那句的高度，减出来反而少扣一句。 */
  const hintRef = useRef<HTMLDivElement>(null)
  const hint = useMeasuredHeight(hintRef, open)

  /** 读哪一份看的是这一条路径（不是 `target` 那个对象本身）：调用方每次渲染现造一个对象时，
   *  按引用比会把每一次重渲染都变成一次重读盘。 */
  const path = target?.path ?? ''
  useEffect(() => {
    if (!open || !path) {
      setFrames([])
      setErr('')
      setBusy(false)
      return
    }
    let alive = true
    setBusy(true)
    setErr('')
    setFrames([])
    setActive(0)
    void (async () => {
      // 内嵌浏览器缺 `DecompressionStream` 时（老 WKWebView）这里解不开——那几句话得说出来，
      // 不能让它落进 catch 里变成一句 `TypeError`（同 `canUngzip` 那段说明）
      if (!canUngzip()) {
        throw new Error(
          t('ai.report.dataset.noUngzip', {
            defaultValue: zh ? '当前环境解不开 gzip，这份物化数据读不出来' : 'This environment cannot gunzip; the dataset cannot be read',
          }),
        )
      }
      const bytes = base64ToBytes(await readFileB64(path))
      // 单份的老格式没有 id 这一格（`readDataset` 按头四字节嗅探），给空串——只有一份时不标名字
      return openDataset(bytes, '')
    })()
      .then((parts) => {
        if (!alive) return
        setFrames(
          parts.map((p) => ({ sourceId: p.sourceId, sheet: p.header.sheet, table: datasetViewOf(p) })),
        )
        setBusy(false)
      })
      .catch((e: Error) => {
        if (!alive) return
        setBusy(false)
        setErr(e.message)
      })
    return () => {
      alive = false
    }
    // `t` / `zh` 每次渲染都是新引用，进依赖等于每次重渲染都重读一遍盘（白读，且会把刚切到的源弹回去）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, path])

  const multi = frames.length > 1
  const cur = frames.length ? frames[Math.min(active, frames.length - 1)] : undefined

  const colCount = cur?.table.columns.length ?? 0
  /** 这份源印了几行 / 一共几行。**只在截断时才提「前 N 行」**：全印出来时那一句是废话，
   *  而它占的是标题行右端那一段（行数、列数是这一行要说的全部）。 */
  const shapeText = !cur
    ? ''
    : cur.table.rows.length < cur.table.rowCount
      ? t('ai.report.dataset.shapeSample', {
          n: cur.table.rows.length.toLocaleString(),
          rows: cur.table.rowCount.toLocaleString(),
          cols: colCount.toLocaleString(),
          defaultValue: zh
            ? `前 ${cur.table.rows.length.toLocaleString()} 行 · 共 ${cur.table.rowCount.toLocaleString()} 行 · ${colCount.toLocaleString()} 列`
            : `${cur.table.rows.length.toLocaleString()} of ${cur.table.rowCount.toLocaleString()} rows · ${colCount.toLocaleString()} columns`,
        })
      : t('ai.report.dataset.shape', {
          rows: cur.table.rowCount.toLocaleString(),
          cols: colCount.toLocaleString(),
          defaultValue: zh
            ? `${cur.table.rowCount.toLocaleString()} 行 · ${colCount.toLocaleString()} 列`
            : `${cur.table.rowCount.toLocaleString()} rows · ${colCount.toLocaleString()} columns`,
        })

  /** 没有逐行值的那几项指标。**照实说出来**：它们在表里没有对应的列，而「少了一列」与
   *  「这份数据里没有它」在屏幕上是同一个样子。 */
  const derived = cur?.table.derived ?? []
  const derivedNames = derived.slice(0, DERIVED_NAMES).join(zh ? '、' : ', ') + (derived.length > DERIVED_NAMES ? '…' : '')
  const derivedText = derived.length
    ? t('ai.report.dataset.derived', {
        n: derived.length,
        names: derivedNames,
        defaultValue: zh
          ? '另有 {{n}} 项指标只在分组内成立（{{names}}），没有逐行的值'
          : '{{n}} more measure(s) hold only within a group ({{names}}) and have no per-row value',
      })
    : ''

  /** 表头那几栏。**`dataIndex` 不用**（与数据源预览同一个理由：列键里将来可能带上别的字符，
   *  antd 会把字符串键当路径去取）：取值一律走 `render` 自己按完整键拿。 */
  const columns = (cur?.table.columns ?? []).map((c) => ({
    key: c.key,
    width: COL_W,
    ellipsis: true,
    // 量右对齐：一列数左对齐时个位对不上，扫一眼读不出大小
    align: (c.measure ? 'right' : 'left') as 'right' | 'left',
    title: (
      <span style={ELLIPSIS} title={c.full}>
        {c.title}
      </span>
    ),
    render: (_: unknown, row: Record<string, string>) => row[c.key],
  }))
  const data = (cur?.table.rows ?? []).map((cells) =>
    Object.fromEntries((cur?.table.columns ?? []).map((c, i) => [c.key, cells[i]])),
  )

  /** 表体最多能有多高 = 上限 − 上面那几段 − 两者之间的间距 − 表头 − 下面那一句（若在）。托底见 `MIN_TABLE_H`。
   *
   *  **末项不是可有可无的**：它是这扇窗唯一一处「上限算漏了一行」的地方，而漏掉的样子就是
   *  **窗口自己冒出一条滚动条**——表按上限长满了，底下那句没地方站，只能把整扇窗顶出去（实测
   *  1032 高的窗口里多出 27px，正好是那句 18.84 加上它上面那 8 的间距）。所以这句话必须进减法，
   *  不能指望外面那条兜底。 */
  const bodyH = Math.max(
    MIN_TABLE_H,
    cap - chrome - GAP.field - TABLE_HEAD_H - (derived.length ? GAP.field + hint : 0),
  )

  /** 单份源时标题行右端那串读数就是规模读数；多份源时**标题行说有几份、下面一行说这一份多大**
   *  ——两个数说的是两件事，挤在同一行上会读成一个。 */
  const sourcesText = t('ai.report.dataset.sources', {
    n: frames.length,
    defaultValue: zh ? `${frames.length} 份数据源` : `${frames.length} data sources`,
  })

  return (
    <Modal
      title={t('ai.report.dataset.title', { defaultValue: zh ? '查看 DATASET' : 'View DATASET' })}
      open={open}
      onCancel={onCancel}
      getContainer={overlayContainer}
      width={MODAL_W}
      // 主体**只有上限**（`cap`），高度随内容——与数据源预览同一个理由：三行的表不该占一屏，
      // 而 `centered` 是给不定高那一种兜底的（antd 不定高时靠 `top: 100px` 往下排）
      centered
      styles={{ body: { paddingTop: GAP.block, paddingBottom: GAP.block } }}
      footer={
        <Button onClick={onCancel} style={{ flex: 'none', marginLeft: 'auto' }}>
          {t('ai.common.close', { defaultValue: zh ? '关闭' : 'Close' })}
        </Button>
      }
    >
      {/* 上限落在**这一层**（自己的 div，不是 `styles.body`）：body 那圈内边距就进不了减法，
          下面量到的 `chrome` 与它同处一个坐标系。`overflow: hidden` 是**兜底**——只有窗口矮到连
          `MIN_TABLE_H` 都放不下时（视口约 270px 以下，那时 antd 的 wrap 本来也在滚）才会切到东西。
          **这一层不该有自己的滚动条**：表高是拿上限减出来的，减对了它就不溢出；溢出了说明算式
          漏了一项（就是下面那句），该修的是算式，不是在这儿加一条 `auto` 把它盖住。 */}
      <div
        style={{
          maxHeight: cap,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          gap: GAP.field,
        }}
      >
        <div
          ref={chromeRef}
          style={{ display: 'flex', flexDirection: 'column', gap: GAP.field, flex: 'none', minWidth: 0 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: GAP.field, minWidth: 0 }}>
            <span style={{ ...TEXT.title, ...ELLIPSIS }} title={target?.name}>
              {target?.name ?? ''}
            </span>
            {!multi && cur?.sheet ? <span style={PILL}>{cur.sheet}</span> : null}
            <span style={{ flex: 1 }} />
            <span style={{ ...TEXT.hint, color: '#8c94a8', flex: 'none', whiteSpace: 'nowrap' }}>
              {multi ? sourcesText : shapeText}
            </span>
          </div>
          {/* 多份源（一份报表挂了几份数据源）时才有的第二行：选看哪一份。单份时**一行都不多占**
              ——那才是绝大多数报表的样子，而多出来的那一行是从表那儿借的（表高是量出来的）。 */}
          {multi ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: GAP.field, minWidth: 0 }}>
              <Segmented
                size="small"
                value={Math.min(active, frames.length - 1)}
                onChange={(v) => setActive(Number(v))}
                options={frames.map((f, i) => ({
                  value: i,
                  // 源名是「文件主名·表名」，长起来能顶掉半行——截断 + 悬停看全
                  label: (
                    <Tooltip title={f.sourceId || f.sheet}>
                      <span style={{ ...ELLIPSIS, display: 'inline-block', maxWidth: 200 }}>
                        {f.sourceId || f.sheet}
                      </span>
                    </Tooltip>
                  ),
                }))}
              />
              {cur?.sheet ? <span style={PILL}>{cur.sheet}</span> : null}
              <span style={{ flex: 1 }} />
              <span style={{ ...TEXT.hint, color: '#8c94a8', flex: 'none', whiteSpace: 'nowrap' }}>
                {shapeText}
              </span>
            </div>
          ) : null}
        </div>

        {busy ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin size="small" />
          </div>
        ) : err ? (
          <div style={{ ...TEXT.hint, color: '#cf1322' }}>{err}</div>
        ) : !cur ? (
          <div style={{ ...TEXT.hint, color: '#8c94a8' }}>
            {t('ai.report.dataset.empty', {
              defaultValue: zh ? '这份物化数据里一份 cube 都没有' : 'This dataset holds no cube',
            })}
          </div>
        ) : !colCount ? (
          <div style={{ ...TEXT.hint, color: '#8c94a8' }}>
            {t('ai.report.dataset.noColumns', {
              defaultValue: zh ? '这份物化数据里没有可读的列' : 'This dataset has no readable columns',
            })}
          </div>
        ) : (
          <Table
            size="small"
            rowKey={(_, i) => String(i)}
            columns={columns}
            dataSource={data}
            pagination={false}
            scroll={{ x: 'max-content', y: bodyH }}
            locale={{
              emptyText: t('ai.report.dataset.noRows', {
                defaultValue: zh ? '这份物化数据一行都没有' : 'This dataset has no rows',
              }),
            }}
          />
        )}

        {/* 「有几项指标没印出来」那一句。**印在表下面**而不是表上面：表上面那一段是被量的
            （`chrome`），多一行就是从表那儿借一行；而它说的是「这张表里少了什么」，紧跟着表才对得上。
            **空着也留着这一格**（`display: none`，不占那条 flex 间距）：`hintRef` 要有个恒在的对象
            可量，表高才减得准——见 `bodyH` 那段。 */}
        <div
          ref={hintRef}
          style={derivedText ? { ...TEXT.hint, color: '#8c94a8' } : { display: 'none' }}
        >
          {derivedText}
        </div>
      </div>
    </Modal>
  )
}
