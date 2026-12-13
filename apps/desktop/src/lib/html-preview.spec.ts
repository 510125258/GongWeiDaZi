import { describe, expect, it } from 'vitest'
import { htmlForPreview, stripArtifactPrintButton, withPreviewStorageShim } from './html-preview'

describe('HTML 预览的 localStorage shim', () => {
  it('插在 <head> 开头：在页面自己的脚本之前', () => {
    const src = '<!doctype html><html><head lang="zh"><script>window.BOOK=1</script></head><body></body></html>'
    const out = withPreviewStorageShim(src)
    expect(out.indexOf('localStorage')).toBeGreaterThan(out.indexOf('<head lang="zh">'))
    expect(out.indexOf('localStorage')).toBeLessThan(out.indexOf('window.BOOK=1'))
    // 只插一次、其余逐字保留
    expect(out.match(/defineProperty\(window,'localStorage'/g)).toHaveLength(1)
    expect(out.endsWith('</body></html>')).toBe(true)
  })

  it('没有 head：退到 <html> 之后；连 html 都没有：放最前面', () => {
    const noHead = '<html><body><script>window.X=1</script></body></html>'
    expect(withPreviewStorageShim(noHead).indexOf('<script>')).toBeGreaterThan(noHead.indexOf('<html>'))
    const fragment = '<div>片段</div>'
    expect(withPreviewStorageShim(fragment).startsWith('<script>')).toBe(true)
  })

  it('不改入参（返回新串）', () => {
    const src = '<html><head></head></html>'
    const out = withPreviewStorageShim(src)
    expect(src).toBe('<html><head></head></html>')
    expect(out).not.toBe(src)
  })
})

describe('旧产物里的「打印」键（预览 / 分享渲染前摘掉）', () => {
  it('只删带 data-print 的那颗 button，别的按钮与正文一个字节不动', () => {
    const src =
      '<div class="bar-right">' +
      '<button type="button" class="fs" data-print aria-label="打印" title="打印"><svg></svg><span>打印</span></button>' +
      '<button type="button" class="fs" data-fullscreen><span>全屏</span></button>' +
      '</div><p>正文里出现这个词也不算按钮</p>'
    const out = stripArtifactPrintButton(src)
    expect(out).not.toContain('data-print')
    expect(out).toContain('data-fullscreen')
    expect(out).toContain('全屏')
    expect(out).toContain('正文里出现这个词也不算按钮')
    // 不改入参
    expect(src).toContain('data-print')
  })

  it('没有这颗键的 HTML 逐字不变（用户自己的页面不被误伤）', () => {
    const src = '<html><body><button data-print-report="1">自己的按钮</button></body></html>'
    expect(stripArtifactPrintButton(src)).toBe(src)
  })

  it('`htmlForPreview` 两条都做：补 shim ＋ 摘打印键', async () => {
    const src = '<!doctype html><html><head></head><body><button data-print>打印</button></body></html>'
    const out = await (await htmlForPreview(new Blob([src], { type: 'text/html' }))).text()
    expect(out).toContain("defineProperty(window,'localStorage'")
    expect(out).not.toContain('data-print')
  })
})
