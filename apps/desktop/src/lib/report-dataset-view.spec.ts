/** 「查看 DATASET」那张表的判据。用户口径一句：「左侧树状菜单在查看JSON下方添加一个查看DATASET」，
 *  点开要的是**物化数据表**（不是那份二进制文件的原始字节，也不是结构 JSON）。
 *
 *  守的是三条**只有读者那侧看得出来**的形状：
 *  1. **行轴列印的是取值，不是下标**。cube 的行块里存的是字典下标（省地方），直接把下标印出来
 *     就是「地区 3」——屏幕上有个数、那个数不是这份数据里的。
 *  2. **只印真在行块里存着的指标**。`distinct` / `minval` / `maxval` 的那三种不带 float 列
 *     （它们的值只在分组内成立），给它们摆一列空格子，看上去像「这几项没数据」。
 *  3. **截行不截数**。印不下的行只影响印几行，末尾那个总数必须仍是 cube 自己的行数。
 */
import { describe, expect, it } from 'vitest'
import { DATASET_VIEW_ROWS, datasetViewOf } from './report-dataset-view'
import type { DecodedCube } from './report-dataset'

/** 一份手搓的 cube：两个行轴列（地区 / 月份）+ 三项指标（可加的 SUM、COUNT，与不可加的
 *  COUNT(DISTINCT)）。三行，其中一格是 null（集合里就是有空的一格）。 */
function cubeOf(over?: Partial<{ rowCount: number }>): DecodedCube {
  return {
    header: {
      v: 3,
      sheet: 'Sheet1',
      rowCount: over?.rowCount ?? 3,
      grain: [
        { name: '地区', type: 'string', dict: ['华东', '华南'] },
        { name: '月份', type: 'string', dict: ['2026-01', '2026-02'] },
      ],
      prims: [
        { id: 'p0', kind: 'sum', sql: 'SUM(销售额)', grain: null },
        { id: 'p1', kind: 'count', sql: 'COUNT(*)', grain: null },
        { id: 'p2', kind: 'distinct', sql: null, grain: 0 },
      ],
      filterGrain: {},
      components: {},
    },
    cols: {
      rowCount: 3,
      grain: [
        [0, 0, 1],
        [0, 1, 1],
      ],
      prims: { p0: [128400, 88200, null], p1: [312, 204, 55] },
    },
  }
}

describe('物化数据那张表：由 cube 直接摊开', () => {
  it('列序是行轴在前、指标在后；表头印字段名与那条聚合式', () => {
    const v = datasetViewOf(cubeOf())
    expect(v.columns.map((c) => c.title)).toEqual(['地区', '月份', 'SUM(销售额)', 'COUNT(*)'])
    expect(v.columns.map((c) => c.measure)).toEqual([false, false, true, true])
    // 行轴列那一栏悬停看全时捎上类型（cube 头部里就写着）
    expect(v.columns[0].full).toBe('地区 · string')
  })

  it('行轴列印的是**字典里那个取值**，不是行块里的下标', () => {
    const v = datasetViewOf(cubeOf())
    expect(v.rows[0][0]).toBe('华东')
    expect(v.rows[0][1]).toBe('2026-01')
    expect(v.rows[2][0]).toBe('华南')
    // 下标一个都不许漏到屏幕上
    expect(v.rows.flat()).not.toContain('0')
    expect(v.rows.flat()).not.toContain('1')
  })

  it('指标走全仓那一条数字格式（无格式 = toLocaleString）', () => {
    const v = datasetViewOf(cubeOf())
    expect(v.rows[0][2]).toBe((128400).toLocaleString())
    expect(v.rows[0][3]).toBe('312')
  })

  it('空格子印空串，不印 `null` 也不印 `NaN`', () => {
    const v = datasetViewOf(cubeOf())
    expect(v.rows[2][2]).toBe('')
    // 同一行别的格子照常
    expect(v.rows[2][3]).toBe('55')
  })

  it('没有逐行值的那几种指标不进表，收成一条读数', () => {
    const v = datasetViewOf(cubeOf())
    // `p2` 是 `COUNT(DISTINCT …)`：它没有 sql，但挂着一列行轴（`grain: 0` = 地区），
    // 照着那一列的名字拼回来——窗口里要印的是「哪一项没印出来」，不是内部 id
    expect(v.derived).toEqual(['COUNT(DISTINCT 地区)'])
    expect(v.columns.map((c) => c.key)).not.toContain('p2')
  })

  it('拼不出名字的那一项退回 id（不编一个可能不对的式子出来）', () => {
    const c = cubeOf()
    // 挂着一列不存在的行轴（存量文件里不会有，但这一层不该因此崩或瞎编）
    c.header.prims[2] = { id: 'p2', kind: 'distinct', sql: null, grain: 9 }
    expect(datasetViewOf(c).derived).toEqual(['p2'])
  })

  it('截行不截数：印前 `maxRows` 行，总数仍是 cube 自己的行数', () => {
    const v = datasetViewOf(cubeOf(), 2)
    expect(v.rows).toHaveLength(2)
    expect(v.rowCount).toBe(3)
    // 默认封顶那个数（超出它的报表只印前面那一段）
    expect(datasetViewOf(cubeOf()).rows).toHaveLength(3)
    expect(DATASET_VIEW_ROWS).toBe(200)
  })

  it('一份行都没有的 cube 印成一张空表，不塌', () => {
    const empty: DecodedCube = { ...cubeOf(), cols: { rowCount: 0, grain: [[], []], prims: { p0: [], p1: [] } } }
    const v = datasetViewOf(empty)
    expect(v.rows).toEqual([])
    expect(v.rowCount).toBe(0)
    expect(v.columns).toHaveLength(4)
  })
})
