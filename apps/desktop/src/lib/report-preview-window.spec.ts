/** 数据预览弹窗的**高度与形状**（用户口径两轮：
 *
 *  - 第一轮「窗口高度用固定占比、默认 50 行、分布那一格不许把行撑高、表高随窗口自适应」；
 *  - 第二轮「不要分行列了，直接一张表印前 100 行；关联表同理，只是带有来源；窗口设最大值、
 *    不要固定高度，最大值也是占比」；
 *  - 第三轮「前 5 行共 16 列 移到 上一行中；这份数据要留意的只做一个提示，不需要详情」，
 *    接着「警告在右侧添加一个图标用来 hover，不要整体行」「tips加宽」；
 *  - 第四轮「预览中把关联键也独立出来」——**这一句是往大里改**（那三条在收，这条在拆），
 *    所以下面守的是「两块各自成框」而不是「更矮」；
 *  - 第五轮「把关联移到卡片底部，也就是关闭同行靠左」——那两块从表上面搬进 `footer` 那一行。
 *    两轮合起来：**关联自己一块，但不占表上面的地方**（表上面只剩标题行）。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同「数据源那一列排序接上了」
 *  那条的写法：读源码守几件**只有读者那侧看得出来**的形状。
 *
 *  1. **高度是一个上限，不是一个定高**。第一轮写的是 `height`（定高），三行的表也占一屏；
 *     现在把占比落在**自己的 div** 上作 `maxHeight`，短内容自己缩。上限必须落在自己那层
 *     ——落在 antd 的 `styles.body` 上，body 那圈内边距就进了减法，量的数与算的数不同源。
 *  2. **表高是量出来的，不是算式**。更早一版是 `calc(100vh - 470px)`，那个 470 按「两张卡片
 *     都在」量死；少一张卡片就白留一截、多一行字就切掉末行。改成量「表上面那几段当下多高」
 *     之后，上面有几张卡片都不影响。
 *  3. **就一张表**。第一轮是左右两栏（列清单 / 前 N 行），作者看数据时眼睛只在右栏，左栏那五列
 *     读数是给挑字段用的——而那件事有专门的字段下拉。
 *  4. **样例 100 行、喂给模型的 5 行**。行数由调用方点名（`sampleRows` 请求字段），因为它由
 *     sidecar 画像里存的那一份封顶（`MAX_SAMPLE_ROWS`）；画像格式换代要把老缓存作废
 *     （`PROFILE_VERSION`）。
 *  5. **表上面那几段越少越好**（第三轮）：表题并进标题行、「要留意」只留一行提示——它们各自占的
 *     那一行都是从表那儿借来的（表高 = 上限 − 量到的这一层）。**关联那两块不在表上面**：第四轮
 *     把它们拆成两个框（「哪两张表怎么连」与「靠哪几列对上」是两件事），第五轮整个搬到 `footer`
 *     里与「关闭」同一行靠左——拆是用户要的，但拆出来的东西也不许占表上面那一截。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const modal = readFileSync(new URL('../components/ReportSourcePreviewModal.tsx', import.meta.url), 'utf8')
const py = readFileSync(
  new URL('../../src-tauri/resources/office-service/office_service/datasets.py', import.meta.url),
  'utf8',
)

describe('预览弹窗：高度是占比上限，表高量出来', () => {
  it('上限是视口的一个比例（不是一个定高）', () => {
    expect(modal).toContain('const CAP_RATIO = 0.78')
    expect(modal).toContain('const CAP_MAX = 820')
    expect(modal).toContain('Math.min(CAP_MAX, Math.round(window.innerHeight * CAP_RATIO))')
    // 上限落在**自己那层 div** 上；落到 `styles.body` 上，body 那圈内边距就进了减法
    expect(modal).toContain('maxHeight: cap,')
    expect(modal).not.toContain('styles={{ body: { height')
    expect(modal).not.toContain('BODY_H')
    // 窗口一变跟着重量（转屏 / 拖窗口）
    expect(modal).toContain("window.addEventListener('resize'")
    // 短内容不贴屏幕上沿（antd 不定高时靠 `top: 100px` 排）
    expect(modal).toContain('centered')
  })

  it('表高由量出来的「上面那几段」算，不按视口做减法', () => {
    expect(modal).toContain('new ResizeObserver(')
    expect(modal).toContain('const chrome = useMeasuredHeight(chromeRef, open)')
    expect(modal).toContain('scroll={{ x: \'max-content\', y: bodyH }}')
    // 量的是 `chromeRef` 那一层（标题行 + 两张卡片），**表本身不在里面**——表高是拿这个
    // 数算出来的，表再进这个框就成了「自己决定自己多高」的回环
    expect(modal).toContain('ref={chromeRef}')
    const chromeBlock = modal.slice(modal.indexOf('ref={chromeRef}'), modal.indexOf('<Table'))
    expect(chromeBlock).not.toContain('<Table')
  })

  it('表题并进了标题行，**表上面只剩标题行这一段**', () => {
    // 「前 N 行　共 M 列」那一条独立的表题没了（少了它表就自己长一截，不用再动算式）
    expect(modal).not.toContain('previewColCount')
    expect(modal).not.toContain('previewSampleBare')
    // 两半拼成一串读数（`前 N 行` · `R 行 · C 列`），摆在标题行右端——就是文件名那一行的末尾
    expect(modal).toContain('const shapeText =')
    expect(modal).toContain('previewSampleShape')
    expect(modal).toContain('previewSampleColsOnly')
    // 被量的那一层（`chromeRef` → `<Table` 之间）**就是标题行那一段**：第五轮之后关联那两块搬到
    // 了 footer，这里不再有第二、第三个孩子
    const chrome = modal.slice(modal.indexOf('ref={chromeRef}'), modal.indexOf('<Table'))
    expect(chrome).toContain('{shapeText}')
    expect(chrome).toContain('title={source?.fileName')
    expect(chrome).not.toContain('style={JOIN_CARD}')
    expect(chrome).not.toContain('style={KEY_CARD}')
  })

  it('关联键从关联那块里独立出来（两个框，不再是一张卡的两行）', () => {
    // 关联那一块：两张表 + 连接方式 + 行数读数——**不含**关联键
    const joinCard = modal.slice(modal.indexOf('style={JOIN_CARD}'), modal.indexOf('style={KEY_CARD}'))
    expect(joinCard).toContain('joinRows')
    expect(joinCard).not.toContain('joinKeysLabel')
    // 关联键那一块：自己的框（`KEY_CARD` 与它同色，但是横着排的一行）
    const keyCard = modal.slice(modal.indexOf('style={KEY_CARD}'), modal.indexOf('</Modal>'))
    expect(keyCard).toContain('joinKeysLabel')
    expect(keyCard).toContain('joinKeyTip')
    expect(keyCard).toContain('{p.left} = {p.right}')
    expect(modal.slice(modal.indexOf('const KEY_CARD'), modal.indexOf('const NOTE_TIP'))).toContain(
      "flexDirection: 'row'",
    )
  })

  it('关联那两块挪到卡片底部，与「关闭」同一行靠左', () => {
    // 第五轮（用户：「把关联移到卡片底部，也就是关闭同行靠左」）：两块都住在 `footer` 那一行里，
    // 与那颗「关闭」同一个 flex 容器
    const foot = modal.slice(modal.indexOf('footer={'), modal.indexOf('ref={chromeRef}'))
    expect(foot).toContain('style={JOIN_CARD}')
    expect(foot).toContain('style={KEY_CARD}')
    expect(foot).toContain("ai.common.close")
    // 「靠左」= 左端一组、按钮顶到右沿（`marginLeft: 'auto'`；**不是** `space-between`——窄窗换行后
    // 的最后一行只有一个孩子，那个会把按钮按到左边去）；一行装不下时两组各自换行
    expect(foot).toContain("style={{ flex: 'none', marginLeft: 'auto' }}")
    expect(foot).not.toContain("justifyContent: 'space-between'")
    expect(foot).toContain("flexWrap: 'wrap'")
    // 反过来：footer 之前（也就是表上面那一段）不许再有它们
    const before = modal.slice(0, modal.indexOf('footer={'))
    expect(before).not.toContain('style={JOIN_CARD}')
  })

  it('「要留意」是标题行右端的一颗图标，不是一行', () => {
    // 那张琥珀色卡片（`NOTE_CARD`）彻底没了：它从前逐条印，四条的源能长到 353 高
    expect(modal).not.toContain('NOTE_CARD')
    // 切片：被量的那一层 = 标题行那一段
    const headRow = modal.slice(modal.indexOf('ref={chromeRef}'), modal.indexOf('<Table'))
    expect(headRow).toContain('ExclamationCircleOutlined')
    expect(headRow).toContain('NOTE_ICON')
    expect(headRow).toContain('{notes.length ?')
    // 悬停的目标就是这一颗（`cursor: 'help'`），不是整行
    const icon = modal.slice(modal.indexOf('const NOTE_ICON'), modal.indexOf('const NOTE_TIP'))
    expect(icon).toContain("cursor: 'help'")
    expect(icon).toContain('flex: \'none\'')
    // 详情仍一条不少地挂在它的 Tooltip 上（一行一个 `span`），且第一行仍是那句话
    expect(headRow).toContain('<span key={i}>{s}</span>')
    expect(headRow).toContain('previewNotes')
    // 那一摞的宽（用户：「tips加宽」）：宽窄只有那一个常量说了算
    expect(modal).toContain('const NOTE_TIP_W = 640')
    // 详情那一摞只出现在标题行的那一颗上，不单独占一段
    expect(headRow.split('style={NOTE_TIP}').length - 1).toBe(1)
  })

  it('**就一张表**：两栏与列清单那五列读数都退役了', () => {
    // 两栏那套（`Pane` + `children: (area) => …`）没了
    expect(modal).not.toContain('function Pane(')
    expect(modal).not.toContain('{(h) =>')
    expect(modal).not.toContain('PANE_MIN')
    // 列清单那五列读数（类型 / 空值 / 唯一值 / 取值分布）没了
    expect(modal).not.toContain('colColumns')
    expect(modal).not.toContain('statOf')
    // 只剩一张表，且它的数据就是样例行
    expect(modal.split('<Table').length - 1).toBe(1)
    expect(modal).toContain('dataSource={samples.map((r, i) => ({ ...r, __i: i }))}')
  })

  it('数据源换成 `dataset-inspect`（关联源才有「关联之后」的样例行）', () => {
    expect(modal).toContain('inspectDatasetById(')
    expect(modal).toContain('{ sampleRows: PREVIEW_ROWS }')
    // 画像那条路只画主表：关联列与关联后的样例行它都给不出，所以不再是预览的输入
    expect(modal).not.toContain('profileDataset')
    expect(modal).not.toContain('DatasetProfileResult')
    // 关联列的来源摘到表头那枚小标签上（`客户表·城市` → 列名「城市」+ 来源「客户表」）。
    // 第二个实参是**链上每一张右表的表名**（§21）：一条链上有两张右表时，谁说得出前缀就归谁
    // ——传一张表名的话，第 2 条带进来的列会被当成主表自己的（前缀没人认）。
    expect(modal).toContain('previewColumnOf(c.name, rightSheets)')
    expect(modal).toContain('const rightSheets = joins.map((j) => j.with.sheet)')
  })

  it('每一格**一行封顶**（省略号 + 原生 title 看全）', () => {
    // 一格长文本（备注、地址）能把那一行顶到十来行高，一百行的表就只剩两三行可见
    const table = modal.slice(modal.indexOf('const columns = cols.map('), modal.indexOf('<Table'))
    expect(table).toContain('ellipsis: true')
    // 每一栏都得带上（`cols.map` 里一份就够，这里守的是它真落在栏定义上、不是一个空数组）
    expect(modal.split('ellipsis: true').length - 1).toBeGreaterThanOrEqual(2)
    expect(modal).toContain('columns={columns}')
  })
})

describe('样例行的两条路：给人看的 100 行、给模型的 5 行', () => {
  it('sidecar 里是两个常量，不是一个', () => {
    expect(py).toContain('MAX_SAMPLE_ROWS = 100')
    expect(py).toContain('PROMPT_SAMPLE_ROWS = 5')
  })

  it('行数由调用方点名（`sampleRows` 请求字段），取不出来一律回默认档', () => {
    expect(py).toContain('def _sample_rows(sheet: dict, want=None)')
    expect(py).toContain('req.get("sampleRows")')
    // 单表 / 带关联两条路各一次，都从请求字段拿
    expect(py.split('_sample_rows(prof_sheet, want_rows)').length - 1).toBe(1)
    expect(py.split('_sample_rows(prof_sheet, req.get("sampleRows"))').length - 1).toBe(1)
    // 喂模型那条路（不给 `sampleRows`）走 `PROMPT_SAMPLE_ROWS`
    expect(py.split('rows[:PROMPT_SAMPLE_ROWS]').length - 1).toBe(2)
    // 上限钉在画像里存的那一份
    expect(py).toContain('min(n, MAX_SAMPLE_ROWS)')
  })

  it('画像的缓存戳跟着换代（100 行要作废掉 50 行的老缓存）', () => {
    expect(py).toContain('PROFILE_VERSION = 3')
    // 号写进 profile.json、`ensure_profile` 只认号对得上的——mtime 判定看不出「格式换代」
    expect(py).toContain('"profileVersion": PROFILE_VERSION')
    expect(py).toContain('cached.get("profileVersion") == PROFILE_VERSION')
  })
})
