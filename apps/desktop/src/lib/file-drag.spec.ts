/**
 * **从资源管理器拖进目录树**那条落点解析。
 *
 * 这个模块里真正值得钉的是**目录展开**：`readEntries` 一次只给一批（Chromium 每批 100 条），
 * 只读一次的实现会**静默少传**（拖一个大文件夹进去，后半的文件没了，界面上不报任何错）。
 * 同一类隐性错误还有两处：认不出目录项时忘了退回 `dataTransfer.files`、以及目录成环时无限递归。
 * 三条都在这里用假条目跑，不需要真浏览器。
 */
import { describe, expect, it } from 'vitest'
import { filesFromSystemDrop, isSystemFileDrop } from './file-drag'

/** 假文件条目 */
function fileEntry(name: string) {
  return { isFile: true, isDirectory: false, file: (ok: (f: unknown) => void) => ok({ name }) }
}

/** 假目录条目：`batches` 模拟 `readEntries` **分批**返回（每批一个数组，空数组表示读完） */
function dirEntry(batches: unknown[][]) {
  return {
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let i = 0
      return { readEntries: (ok: (es: unknown[]) => void) => ok(i < batches.length ? batches[i++] : []) }
    },
  }
}

/** 造一个只带 `items`（目录项）的 dataTransfer 假身 */
const withEntries = (entries: unknown[]) => ({
  files: [] as unknown[],
  items: entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => e })),
})

const names = (fs: { name: string }[]) => fs.map((f) => f.name)

describe('filesFromSystemDrop：文件夹要**整个**展开', () => {
  it('递归进子目录', async () => {
    const root = dirEntry([[fileEntry('a.pdf'), dirEntry([[fileEntry('深层.docx')]])]])
    expect(names(await filesFromSystemDrop(withEntries([root]) as never))).toEqual(['a.pdf', '深层.docx'])
  })

  it('`readEntries` 要**反复读到空**为止（只读一次会漏掉后面的批）', async () => {
    const root = dirEntry([[fileEntry('第一批.pdf')], [fileEntry('第二批.xlsx')], [fileEntry('第三批.csv')]])
    expect(names(await filesFromSystemDrop(withEntries([root]) as never))).toEqual([
      '第一批.pdf',
      '第二批.xlsx',
      '第三批.csv',
    ])
  })

  it('多个落点一起展平；空目录不产生任何文件', async () => {
    const dt = withEntries([
      dirEntry([[fileEntry('x.txt'), dirEntry([[]])]]),
      fileEntry('散装.txt'),
    ])
    expect(names(await filesFromSystemDrop(dt as never))).toEqual(['x.txt', '散装.txt'])
  })

  it('只有空目录 → 空数组（调用方据此提示"没有可以添加的文件"）', async () => {
    expect(await filesFromSystemDrop(withEntries([dirEntry([[]])]) as never)).toEqual([])
  })

  it('目录成环也必须**停下来**（靠深度上限，不能挂死）', async () => {
    const cyclic: Record<string, unknown> = {}
    Object.assign(cyclic, {
      isFile: false,
      isDirectory: true,
      createReader: () => ({ readEntries: (ok: (es: unknown[]) => void) => ok([cyclic]) }),
    })
    const got = await filesFromSystemDrop(withEntries([cyclic]) as never)
    expect(got).toEqual([]) // 环里没有文件；关键只是"返回了"而不是转不出来
  })
})

describe('fail open：认不出目录项就退回 dataTransfer.files', () => {
  it('没有 webkitGetAsEntry（或它返回 null）时走 files', async () => {
    const plain = [{ name: '普通文件.txt' }]
    expect(names(await filesFromSystemDrop({ files: plain, items: [{ kind: 'file' }] } as never))).toEqual([
      '普通文件.txt',
    ])
  })

  it('展平结果为空时也退回 files（宁可多给点，也别把用户的东西吞了）', async () => {
    const plain = [{ name: '兜底.txt' }]
    const dt = { files: plain, items: [{ kind: 'file', webkitGetAsEntry: () => null }] }
    expect(names(await filesFromSystemDrop(dt as never))).toEqual(['兜底.txt'])
  })

  it('传 null / 什么都没有 → 空数组，绝不抛', async () => {
    expect(await filesFromSystemDrop(null)).toEqual([])
    expect(await filesFromSystemDrop({} as never)).toEqual([])
  })
})

describe('isSystemFileDrop：只有带 Files 的才算"从资源管理器拖进来的"', () => {
  it('认 Files', () => {
    expect(isSystemFileDrop({ types: ['Files'] } as never)).toBe(true)
  })

  it('目录树内部拖文件（只有自定义 MIME / text）**不算**，否则拖一行文件树会整片高亮', () => {
    expect(isSystemFileDrop({ types: ['application/x-gongweidazi-file-ids', 'text/plain'] } as never)).toBe(false)
  })

  it('空 types / null 都不算', () => {
    expect(isSystemFileDrop({ types: [] } as never)).toBe(false)
    expect(isSystemFileDrop(null)).toBe(false)
  })
})
