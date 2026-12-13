/**
 * **贴底跟随**：有新内容就滚到底部，但**用户自己往上翻时不许把他拉回来**。
 *
 * 为什么不是"无条件滚到底"（用户 2026-10-04 拍板取"贴底跟随"）：
 * 翻历史看上面几段时，下面每吐一个字就把人拽回底部——那是没法读的。
 * 规则就一句：**只要此刻贴着底，就跟着走；一旦你翻上去了，就停住**。
 * 你手动滚回底部后自动恢复跟随（不需要额外操作）。
 *
 * 为什么用 MutationObserver 而不是盯某个 state：这一块的内容来源太多——
 * 流式文字（characterData 变）、新步骤卡（childList 变）、工具输出（子节点文本变），
 * 挨个列成 effect 依赖既容易漏，也会因为"内容没变但 state 换了新对象"而空滚。
 * 直接盯 DOM 才是"有新内容"这件事本身的判据。
 *
 * ResizeObserver 那一路是补 MutationObserver 的盲区：**节点没变但变高了**
 * （图片加载完、图表渲染完、字体回流）也要跟到底，否则会停在半空。
 */
import { useCallback, useRef } from 'react'

/** 判定"贴底"的容差：滚动位置离底部这么近就算贴着（几像素的取整误差不该算翻页） */
const NEAR_BOTTOM_PX = 80

export interface StickToBottom {
  /** 挂到滚动容器上（用回调 ref，容器**后挂载也能接上**——用 useRef 的话
   *  effect 跑的时候可能还没有这个元素，之后挂了就再也不会被观察）。 */
  setBox: (box: HTMLElement | null) => void
  /** 立刻滚到底并恢复跟随。**用户自己发消息、切换会话时调它**——
   *  那两种情况下"滚到底"是用户明确的意图，不该被"他刚才翻上去了"挡住。 */
  stickNow: () => void
}

export function useStickToBottom(threshold = NEAR_BOTTOM_PX): StickToBottom {
  const boxRef = useRef<HTMLElement | null>(null)
  const stuckRef = useRef(true)
  const rafRef = useRef(0)
  const teardownRef = useRef<(() => void) | null>(null)

  const stickNow = useCallback(() => {
    const box = boxRef.current
    if (!box) return
    stuckRef.current = true
    cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      if (boxRef.current === box) box.scrollTop = box.scrollHeight
    })
  }, [])

  const setBox = useCallback(
    (box: HTMLElement | null) => {
      teardownRef.current?.()
      teardownRef.current = null
      boxRef.current = box
      if (!box) return

      const nearBottom = () => box.scrollHeight - box.scrollTop - box.clientHeight <= threshold

      /** 内容长高了一点点 → 若此刻贴底，就跟着下去（rAF 合帧，流式时一秒几十次也只滚一次） */
      const follow = () => {
        if (!stuckRef.current) return
        cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(() => {
          if (stuckRef.current && boxRef.current === box) box.scrollTop = box.scrollHeight
        })
      }

      // 用户滚动是唯一的"停跟/恢复跟"信号：滚上去 → 停；滚回底 → 恢复
      const onScroll = () => {
        stuckRef.current = nearBottom()
      }

      const mo = new MutationObserver(follow)
      mo.observe(box, { subtree: true, childList: true, characterData: true })

      // 观察范围 = 当前这批子元素；结构变了重新同步一次（子元素会被整批换掉）
      const ro = new ResizeObserver(follow)
      const syncTargets = () => {
        ro.disconnect()
        for (const el of Array.from(box.children)) ro.observe(el)
      }
      const syncMo = new MutationObserver(() => {
        syncTargets()
        follow()
      })
      syncMo.observe(box, { childList: true })

      box.addEventListener('scroll', onScroll, { passive: true })
      syncTargets()
      // 首次进入就在底部（打开历史会话时不该停在顶部）
      stuckRef.current = true
      box.scrollTop = box.scrollHeight

      teardownRef.current = () => {
        mo.disconnect()
        syncMo.disconnect()
        ro.disconnect()
        box.removeEventListener('scroll', onScroll)
        cancelAnimationFrame(rafRef.current)
      }
    },
    [threshold],
  )

  // ⚠️ **不要**在这里加 `useEffect(() => () => teardown(), [])`。React 严格模式（dev）会把
  //    挂载期的 effect 跑两遍：cleanup 一跑就把观察器全拆了，而 `setBox` 是**回调 ref**、
  //    只在元素本身变化时才被调用——不会因为 effect 重跑而再挂一次。结果就是"看着挂上了，
  //    其实一个观察器都没有"（2026-10-04 踩到：容器在、内容在长，就是不动）。
  //    卸载时 React 会拿 `null` 调一次回调 ref，`setBox` 里那句 `teardownRef.current?.()` 已经收干净了。

  return { setBox, stickNow }
}
