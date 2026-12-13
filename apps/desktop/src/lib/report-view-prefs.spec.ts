/** 「上次看的是哪一页」这条本机偏好（用户口径 2026-10-16：「报表编辑态选择了页面，再次打开还是
 *  原来的，并不是上次选择的」）。
 *
 *  值得一个钉子的是那三条**边界**，不是「能存能取」：隐私窗口里 `localStorage` **会抛**（不是返回
 *  null）、存量值可能是上一版的形状、以及**记的是页 id 不是序号**（页会被删、会重排）。
 *  另外钉一条接线：设计器真的在读它、写它，宿主真的把 `fileKey` 递进去了 —— 少了这一条，
 *  上面那些纯函数全绿，而界面上照样不记事。 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lastSeenPage, readReportPageOf, rememberReportPage } from './report-view-prefs'

/** 一只最小的 `localStorage` 桩；`throwing = true` 演隐私窗口 / 站点数据被禁（**抛**，不是回 null）。 */
function fakeStorage(opts: { throwing?: boolean } = {}) {
  const m = new Map<string, string>()
  return {
    getItem(k: string) {
      if (opts.throwing) throw new Error('SecurityError')
      return m.has(k) ? m.get(k)! : null
    },
    setItem(k: string, v: string) {
      if (opts.throwing) throw new Error('SecurityError')
      m.set(k, v)
    },
    removeItem(k: string) {
      m.delete(k)
    },
    clear() {
      m.clear()
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  }
}

const g = globalThis as unknown as { localStorage?: unknown }
const put = (s: unknown) => {
  g.localStorage = s
}

beforeEach(() => put(fakeStorage()))
afterEach(() => {
  delete g.localStorage
})

const doc = { pages: [{ id: 'p_1' }, { id: 'p_2' }, { id: 'p_3' }] }

describe('报表的「上次看的是哪一页」', () => {
  it('存了取得到，而且**一份文件一个抽屉**（互不串台）', () => {
    rememberReportPage('proj:f_1', 'p_2')
    rememberReportPage('proj:f_2', 'p_3')
    expect(readReportPageOf('proj:f_1')).toBe('p_2')
    expect(readReportPageOf('proj:f_2')).toBe('p_3')
    expect(readReportPageOf('proj:f_9')).toBeNull() // 没记过的那份
  })

  it('🔴 记的是**页 id 不是序号**：删掉第 1 页之后，「上次看的那一页」不该变成别人', () => {
    rememberReportPage('proj:f_1', 'p_3')
    // 第 1 页被删了（数组顺序跟着变）—— p_3 还在，就该还是它
    expect(lastSeenPage({ pages: [{ id: 'p_2' }, { id: 'p_3' }] }, 'proj:f_1')).toBe('p_3')
    // 记的那一页**自己**被删了 ⇒ 退回第一页（唯一正确的落点）
    expect(lastSeenPage({ pages: [{ id: 'p_1' }, { id: 'p_2' }] }, 'proj:f_1')).toBe('p_1')
    // 存序号的话这里会是「p_2 那一格」＝另一页 ✗
  })

  it('没记过 / 没给 fileKey ⇒ 第一页（老行为逐位不变）', () => {
    expect(lastSeenPage(doc, 'proj:f_1')).toBe('p_1')
    expect(lastSeenPage(doc)).toBe('p_1')
    expect(lastSeenPage({ pages: [] }, 'proj:f_1')).toBe('')
    rememberReportPage('', 'p_2') // 空 key 一个字节都不写
    expect(readReportPageOf('')).toBeNull()
  })

  it('🔴 读不动就当没有：坏 JSON / 上一版的形状 / 隐私窗口（会抛）—— 一个错都不许往上抛', () => {
    put({ ...fakeStorage(), getItem: () => '{ 这不是 json' })
    expect(readReportPageOf('proj:f_1')).toBeNull()
    expect(lastSeenPage(doc, 'proj:f_1')).toBe('p_1')
    put({ ...fakeStorage(), getItem: () => JSON.stringify(['p_2']) }) // 数组：上一版的形状
    expect(readReportPageOf('proj:f_1')).toBeNull()
    put({ ...fakeStorage(), getItem: () => JSON.stringify({ 'proj:f_1': 42 }) }) // 值不是字符串
    expect(readReportPageOf('proj:f_1')).toBeNull()

    put(fakeStorage({ throwing: true }))
    expect(() => rememberReportPage('proj:f_1', 'p_2')).not.toThrow()
    expect(readReportPageOf('proj:f_1')).toBeNull()
    expect(lastSeenPage(doc, 'proj:f_1')).toBe('p_1')
  })

  it('保存成功后父组件换一份新 `source` ⇒ 再算一次还是同一页（不会来回跳）', () => {
    rememberReportPage('proj:f_1', 'p_2')
    expect(lastSeenPage(doc, 'proj:f_1')).toBe('p_2')
    expect(lastSeenPage({ ...doc }, 'proj:f_1')).toBe('p_2') // 新对象（新 source）也一样
  })
})

describe('接线：设计器真的在读它写它，宿主真的把身份递进去了', () => {
  const DESIGNER = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
  const PANEL = readFileSync(new URL('../components/FilePreviewPanel.tsx', import.meta.url), 'utf8')

  it('`pageId` 由 `lastSeenPage` 起手，换页时 `rememberReportPage` 记下来', () => {
    expect(DESIGNER).toContain('useState(() => lastSeenPage(base, fileKey))')
    expect(DESIGNER).toContain('setPageId(lastSeenPage(base, fileKey))')
    expect(DESIGNER).toContain('rememberReportPage(fileKey, pageId)')
  })

  it('宿主递的是**项目 id ＋ 文件 id**（改名之后偏好还跟着这份文件走）', () => {
    expect(PANEL).toContain('fileKey={`${projectId}:${file.id}`}')
  })
})
