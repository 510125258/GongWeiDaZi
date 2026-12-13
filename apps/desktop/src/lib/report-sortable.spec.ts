/** 右栏那几列行的拖拽（`components/SortableList.tsx`）与面板那张卡片（`ReportPanelKit.tsx`）里
 *  **只有读者那侧才看得出来**的几个形状。
 *
 *  本仓没有组件测试基建（只测 lib，见 CONTAINER-PLAN §8），所以同 `report-sources.spec.ts` 里
 *  「数据源那一列」那几条：读源码守最要紧的形状。
 *
 *  守的是 2026-09-26「由于关联列高度不一样，拖拽的时候有问题」那一次的**三处根因**。三处都有
 *  同一个性质：**行高一致时完全看不出来**——缩放恒等于 1、被压住的那几行本来就是同一行、被拎起来
 *  的那一枚只挪几十像素走不出卡片。而数据源那一列里带关联的那一行有两百多像素（实测 252，其余
 *  几行 30），三处同时显形：那一行被压成一条纸片、上半截被卡片裁掉、还被压在一层半透明底下。
 *  任何一处被后人「优化」回去，症状都只在这一列上复现——那正是最难想起来的一处。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sl = readFileSync(new URL('../components/SortableList.tsx', import.meta.url), 'utf8')
const kit = readFileSync(new URL('../components/ReportPanelKit.tsx', import.meta.url), 'utf8')

/** 从一个 `const X... = { ... }` 的字面量里取出那段源码（对象体里没有嵌套大括号，够用）。 */
function literal(src: string, marker: string): string {
  const i = src.indexOf(marker)
  expect(i, `源码里找不到 ${marker}`).toBeGreaterThan(-1)
  return src.slice(i, src.indexOf('}', i) + 1)
}

describe('拖起来的那一枚：只平移，不缩放', () => {
  it('位移走 `CSS.Translate`，不走 `CSS.Transform`', () => {
    expect(sl).toContain('CSS.Translate.toString(transform)')
    // `CSS.Transform.toString` 是 `[Translate.toString(t), Scale.toString(t)].join(' ')`，而
    // `Scale.toString` **不做有无判断**（`"scaleX(" + scaleX + ")"`）。dnd-kit 的 `useDraggable`
    // 会把 `over.rect.height / activeNodeRect.height` 塞进 `transform.scaleY`——带关联那一行
    // 悬停在 30 高的行上时是 0.119（实测），那一行连同里面的关联子卡片当场被压成一条纸片。
    // 换掉这条调用就等于把缩放放回来。
    expect(sl).not.toContain('CSS.Transform.toString(transform)')
  })
})

describe('拖起来的那一枚：浮在上层、不透明', () => {
  it('DRAG_LIFT 有白底与投影', () => {
    const lift = literal(sl, 'export const DRAG_LIFT')
    expect(lift).toContain("background: '#fff'")
    expect(lift).toContain('boxShadow')
  })

  it('DRAG_LIFT **没有**透明度', () => {
    // 半透明是用来「让读者看见底下还在」的，而这里要说的恰恰是「它现在浮在上面」。行高一致时
    // 被压住的就是相邻那一行、透过去的字也还是它自己的；252 高的那一行一拿起来横跨好几行，
    // 屏幕上同时读得到两三层字——用户看到的「拖坏了」有一半是它。
    expect(literal(sl, 'export const DRAG_LIFT')).not.toContain('opacity')
  })

  it('被拖的那一枚比邻居高一层', () => {
    // 调用方那些行本身就带 `position: relative`，层级同为 1 时谁在上按 DOM 次序算——**往**上拖的
    // 那一枚会被下面几行盖掉半截。
    expect(sl).toContain('zIndex: isDragging ? 2 : undefined')
  })
})

describe('卡片不再把块身裁掉', () => {
  it('BLOCK_BOX 上没有 `overflow: hidden`', () => {
    // 它从前是为了让标题栏那点淡蓝底跟着圆角收进去，代价是把块身里探出去的东西一并裁掉——而
    // 块身里正好有一样东西会探出去：拖拽被拎起来的那一行（`SortableList.DRAG_LIFT`）。
    expect(literal(kit, 'const BLOCK_BOX')).not.toContain('overflow')
  })

  it('那两个上角改由标题栏自己收（只给 `Block` 用）', () => {
    expect(kit).toContain("const BLOCK_HEAD_CORNERS: CSSProperties = { borderRadius: '7px 7px 0 0' }")
    expect(kit).toContain('style={BLOCK_HEAD_CORNERS}')
    // 那一层还被面板头（`ReportDesigner` 的 `RAIL_HEAD`）用着，那边整块是方的——所以圆角只挂在
    // `Block` 传下去的那一条 `style` 上，不能写进 `BLOCK_HEAD` 自己。
    const head = literal(kit, 'const BLOCK_HEAD: CSSProperties')
    expect(head).not.toContain('borderRadius')
  })
})
