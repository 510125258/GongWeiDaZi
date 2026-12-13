/** 保存被拒的错误怎么贴回界面：**两个前缀各有一个剥法**，而两种拿错都不报错——
 *  一个是「谁也不标」，一个是「标到错的行上」。
 *
 *  这一份钉的是「往哪贴」（`sourceIssuesOf` 的下标归属）与「一句话怎么念」
 *  （`issueGroups` 的归并口径）。判据都写在**边界**上：
 *    - `dataSources` 整数组那条 vs `dataSources[0]`——差一个下标，前者没有行可标；
 *    - 下标越界 / 不是这个前缀的（`pages[0].components[1]` 那种卡片错）——**一条都不能漏进来**
 *      也不能被吞掉：漏进来会标错源，吞掉会让它连卡片一起消失（那时界面上一个字都没有）。
 */
import { describe, expect, it } from 'vitest'
import type { ReportSaveIssue } from './office-client'
import { issueGroups, sourceIssuesOf } from './report-issues'

const issue = (path: string, message = `错在 ${path}`): ReportSaveIssue => ({
  path,
  code: 'X',
  message,
})

describe('sourceIssuesOf：落在数据源这一层的错误归到哪一份源', () => {
  const sources = [{ id: '销售表·订单' }, { id: '客户表·客户' }, { id: '员工表·在职' }]

  it('`dataSources[i]` 与它底下任意深度的都归第 i 份，`path` 剥成相对路径', () => {
    const by = sourceIssuesOf(
      [
        issue('dataSources[1].sheet', '这个数据集里没有 sheet「客户」'),
        issue('dataSources[1].join[0].with.sheet', '右表不在了'),
        issue('dataSources[1]', '每一份数据源要是对象'),
      ],
      sources,
    )
    expect([...by.keys()]).toEqual(['客户表·客户'])
    // 顺序原样（侧车的报错顺序就是用户该读的顺序），相对路径直接来自指针
    expect(by.get('客户表·客户')?.map((i) => i.path)).toEqual(['sheet', 'join[0].with.sheet', ''])
  })

  it('**`dataSources` 整数组那条不算**：那时一份源都画不出来，没有行可标', () => {
    expect(sourceIssuesOf([issue('dataSources', 'dataSources 要写 [{"id": "订单"}]')], sources).size).toBe(0)
  })

  it('下标越界丢掉（文档已经变了）——标错一行比什么都不标难查', () => {
    expect(sourceIssuesOf([issue('dataSources[9].join')], sources).size).toBe(0)
  })

  it('**卡片那些错一条都不许漏进来**：前缀只认 `dataSources`，别的前缀整条跳过', () => {
    const by = sourceIssuesOf(
      [
        issue('pages[0].components[1].query.measures[0]', '字段不存在'),
        issue('filters[0].field', '筛选器指了一个不存在的字段'),
        issue('dataSourcesx', '以 dataSources 开头的另一个键'),
        issue('pageDataSources[0]'),
        issue('', '整份文档的错误'),
        issue('dataSources[0].id', 'id 要写'),
      ],
      sources,
    )
    expect([...by.keys()]).toEqual(['销售表·订单'])
    expect(by.get('销售表·订单')).toHaveLength(1)
  })

  it('一份源底下几条原样留着**不归并**（归并是 `issueGroups` 的活），原始那条也不被就地改', () => {
    const a = issue('dataSources[0].sheet', '一')
    const b = issue('dataSources[0].join', '二')
    const by = sourceIssuesOf([a, b], sources)
    expect(by.get('销售表·订单')?.map((i) => i.message)).toEqual(['一', '二'])
    // 剥前缀是**拷一份**改，不是就地改：`issues` 那份 state 还要给卡片那半接着用
    expect(a.path).toBe('dataSources[0].sheet')
  })
})

describe('issueGroups：同一个字段的几条念成一句话', () => {
  it('按最后一段归并，数组下标去掉（`dimensions[0]` 与 `dimensions[1]` 是同一处设置）', () => {
    expect(
      issueGroups([
        issue('query.dimensions[0]', 'A'),
        issue('query.dimensions[1]', 'B'),
        issue('format[0].col', 'C'),
      ]),
    ).toEqual([
      ['dimensions', ['A', 'B']],
      ['col', ['C']],
    ])
  })

  it('剥到空路径那条归到 `\'\'`：错落在这个东西**本身**上，不是它底下某一格', () => {
    expect(issueGroups([issue('', '这一份源不成形状'), issue('join', '关联建不出来')])).toEqual([
      ['', ['这一份源不成形状']],
      ['join', ['关联建不出来']],
    ])
  })

  it('中间那几段不参与归并（`join[1].with.sheet` 归到 `sheet`，链上第几步由消息自己说）', () => {
    expect(issueGroups([issue('join[1].with.sheet', '右表不在了')])).toEqual([['sheet', ['右表不在了']]])
  })
})
