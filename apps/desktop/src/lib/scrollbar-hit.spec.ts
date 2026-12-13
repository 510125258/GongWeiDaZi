/** `onScrollbar`：画布上「按在空白处」的手势让开滚动条那一条窄带。
 *
 *  守的是一个**静默失败**：滚动条画在宿主盒子里面，命中的却是宿主元素本身——判据一旦退回
 *  「拿鼠标坐标和 rect 比」，抓一次滚动条就会顺手把活干了（iCook 那边是空格平移被抢，报表那边
 *  是松手把选中清掉），两边都不报错。所以这里钉住三件事：
 *
 *  ① **贴边那一条**算滚动条（右缘 `barW` 宽、下缘 `barH` 高）；
 *  ② **没滚动条的那一侧恒 false**（悬浮滚动条 `barW = 0` 时右缘那一整列仍是画布）；
 *  ③ 判据取**它此刻真占的像素**，不是写死的十几像素。 */
import { describe, expect, it } from 'vitest'
import { onScrollbar } from './scrollbar-hit'

/** 假的宿主盒子：`rect` 只用到 `right` / `bottom`，滚动条宽高按 `offset - client` 给。 */
const host = (o: { right?: number; bottom?: number; barW?: number; barH?: number }) =>
  ({
    getBoundingClientRect: () => ({ right: o.right ?? 1000, bottom: o.bottom ?? 800 }),
    offsetWidth: 1000,
    clientWidth: 1000 - (o.barW ?? 0),
    offsetHeight: 800,
    clientHeight: 800 - (o.barH ?? 0),
  }) as unknown as HTMLElement

describe('onScrollbar', () => {
  it('贴右缘那一条（barW 宽）算滚动条，边界那一像素也算', () => {
    const h = host({ barW: 15 })
    expect(onScrollbar(h, 985, 400)).toBe(true) // right - barW = 985，含端点
    expect(onScrollbar(h, 999, 400)).toBe(true)
    expect(onScrollbar(h, 984, 400)).toBe(false) // 再往里一格就是画布了
  })

  it('贴下缘那一条（barH 高）同理', () => {
    const h = host({ barH: 15 })
    expect(onScrollbar(h, 500, 785)).toBe(true)
    expect(onScrollbar(h, 500, 784)).toBe(false)
  })

  it('那一侧没有滚动条时恒 false —— 右缘那一整列仍是画布', () => {
    // 悬浮滚动条：占 0 像素（本仓把系统的常驻滚动条打开了，这一支是「万一」那一边）
    expect(onScrollbar(host({}), 999, 400)).toBe(false)
    expect(onScrollbar(host({}), 500, 799)).toBe(false)
    // 只有竖向滚动条时，下缘不该被当成滚动条
    expect(onScrollbar(host({ barW: 15 }), 500, 799)).toBe(false)
    // 只有横向滚动条时，右缘不该被当成滚动条
    expect(onScrollbar(host({ barH: 15 }), 999, 400)).toBe(false)
  })

  it('宽度取的是此刻真占的像素，不是写死的数', () => {
    expect(onScrollbar(host({ barW: 8 }), 992, 400)).toBe(true)
    expect(onScrollbar(host({ barW: 8 }), 991, 400)).toBe(false)
  })
})
