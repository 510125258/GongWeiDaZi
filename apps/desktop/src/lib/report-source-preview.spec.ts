import { describe, expect, it } from 'vitest'
import { cellOf, joinShapeOf, previewColumnOf } from './report-source-preview'

describe('previewColumnOf：关联列带来源，主表的列没有', () => {
  it('带 `<右表名>·` 前缀的：表头去掉前缀，来源单独给出', () => {
    expect(previewColumnOf('客户表·城市', ['客户表'])).toEqual({
      key: '客户表·城市',
      name: '城市',
      source: '客户表',
    })
  })

  it('主表自己的列：名字原样、没有来源（`key` 才是取值那一格）', () => {
    expect(previewColumnOf('订单号', ['客户表'])).toEqual({ key: '订单号', name: '订单号' })
  })

  it('**按整段前缀比**：右表名是「客户」时不吃「客户表·城市」（前缀不是字符串包含）', () => {
    expect(previewColumnOf('客户表·城市', ['客户'])).toEqual({ key: '客户表·城市', name: '客户表·城市' })
  })

  it('不带关联（没给右表名）：一律原样', () => {
    expect(previewColumnOf('客户表·城市')).toEqual({ key: '客户表·城市', name: '客户表·城市' })
  })

  it('**只切一次**：右表名自己带 `·` 也照切，剩下的全算列名', () => {
    expect(previewColumnOf('订单·数据·金额', ['订单·数据'])).toEqual({
      key: '订单·数据·金额',
      name: '金额',
      source: '订单·数据',
    })
  })

  it('名字里带 `·` 但不是前缀的：原样印（宁可多印一段，也不猜哪一段是表名）', () => {
    expect(previewColumnOf('规格·大号', ['客户表']).name).toBe('规格·大号')
  })

  it('**链上两张右表**（§21）：谁说得出前缀就归谁——第 2 条带进来的列不会被当成主表的', () => {
    expect(previewColumnOf('区域表·区域', ['客户表', '区域表'])).toEqual({
      key: '区域表·区域',
      name: '区域',
      source: '区域表',
    })
    expect(previewColumnOf('客户表·城市', ['客户表', '区域表']).source).toBe('客户表')
    // 主表自己的列：链上两张都比过一遍，还是谁的前缀都不是 → 原样
    expect(previewColumnOf('金额', ['客户表', '区域表'])).toEqual({ key: '金额', name: '金额' })
  })
})

describe('cellOf：样例行里的一格', () => {
  it('零点的时间不印（与五个渲染面同一条）', () => {
    expect(cellOf('2026-01-01T00:00:00')).toBe('2026-01-01')
    expect(cellOf('2026-01-01T08:30:00')).toBe('2026-01-01T08:30:00')
  })

  it('数字原样（不加千分位——预览印的是库里的值，不是格式化的值）', () => {
    expect(cellOf(1234.5)).toBe('1234.5')
    expect(cellOf(0)).toBe('0')
  })

  it('空值一律空串（`null` 印成字面的 "null" 会被当成一个真值读）', () => {
    expect(cellOf(null)).toBe('')
    expect(cellOf(undefined)).toBe('')
  })

  it('对象/数组走 JSON（`[object Object]` 那一格等于什么都没说）', () => {
    expect(cellOf({ a: 1 })).toBe('{"a":1}')
    expect(cellOf([1, 2])).toBe('[1,2]')
  })
})

describe('joinShapeOf：关联后那一行的读数', () => {
  it('两个数都在才给', () => {
    expect(joinShapeOf({ ok: true, rowCount: 3281, leftRowCount: 1024 })).toEqual({ rows: 3281, leftRows: 1024 })
  })

  it('**半截数字不给**（只有关联后行数、没有主表行数时印不出那句对比）', () => {
    expect(joinShapeOf({ ok: true, rowCount: 3281 })).toBeUndefined()
    expect(joinShapeOf({ ok: false, rowCount: 3281, leftRowCount: 1024 })).toBeUndefined()
    expect(joinShapeOf(undefined)).toBeUndefined()
  })
})
