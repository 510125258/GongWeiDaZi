/** 右栏的**换岗与交还**：设计器开着 ⇒ 右栏换内容（AI 主面板 → 这份报表的配置面板），
 *  设计器关了 ⇒ 换回来。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `report-panel-tips.spec.ts`
 *  那条的写法：读源码守几件**屏幕上看得出来、坏掉时却不报任何错**的形状。
 *
 *  换岗这条链跨两个组件、靠一个布尔值牵着：
 *  `FilePreviewPanel`（读到源 = 人在设计器里）→ `onDesigningChange` → `ProjectPage` 的
 *  `reportDesigning` → 右栏那一支「挂点 / AI 面板」。**它坏起来全是静默的**：
 *
 *  ① **交还漏了一半**（用户口径 2026-10-09：「关闭预览要恢复右侧AI主面板」）：读源那条 effect
 *     只在**活着**的时候说话，而**卸载不重跑 effect** —— 关掉预览（×、或收起预览区那一档开关）
 *     时这一栏直接卸载，宿主那面旗子就一直举着：右栏照样停在「挂点」那一支，而挂点里空空的
 *     （设计器随这一支一起没了），**整片空白**，AI 面板也回不来。这条 2026-10-09 真机逮到过。
 *  ② **交还报早/报晚**：报早了（还没读到源就说「关了」）右栏会在进设计器的一瞬间闪一下 AI 面板；
 *     报晚了就是 ①。
 *  ③ **依赖挂错**：把 `onDesigningChange` 挂进卸载那条的依赖，等于「每渲染交还一次」——
 *     宿主哪天递进来一只内联箭头就复发，而且症状是**闪**，比 ① 更难认。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const preview = readFileSync(new URL('../components/FilePreviewPanel.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')
const page = readFileSync(new URL('../pages/ProjectPage.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

/** 端点**一律取语法结构**（`export function …(`、`const notifyDesigningRef =`），不取注释里的词
 *  ——注释是散文、随时会改，`indexOf` 一落空就回 −1、切片成空串，下面每条 `not.toContain`
 *  会一起变绿（本仓踩过两次的老坑）。 */
const atRef = preview.indexOf('const notifyDesigningRef = useRef(onDesigningChange)')
const atIntents = preview.indexOf('// 报表设计器的**编辑态**在上面')
/** 那一小段：ref 的声明 + 两条 effect（报状态 / 卸载交还）。 */
const bridge = preview.slice(atRef, atIntents)

describe('右栏换岗：设计器开着才换，关了就换回来', () => {
  it('切片切得出来、而且只有这一处声明（端点没落空——落空了下面全是假绿）', () => {
    expect(atRef).toBeGreaterThan(0)
    expect(atIntents).toBeGreaterThan(atRef)
    expect(preview.match(/const notifyDesigningRef = useRef\(/g)).toHaveLength(1)
  })

  it('报状态那条：真源是 `layoutSource`（读到源 = 在设计器里），**不跟函数引用跑**', () => {
    expect(bridge).toContain('notifyDesigningRef.current?.(!!layoutSource)')
    expect(bridge).toContain('}, [layoutSource])')
  })

  it('🔴 卸载那条：这一栏没了要把旗子收回去，而且**依赖只有 `[]`**', () => {
    expect(bridge).toContain('useEffect(() => () => notifyDesigningRef.current?.(false), [])')
    // 反面：直接把宿主那个函数挂进依赖（每渲染交还一次 ⇒ 右栏闪）
    expect(bridge, '卸载那条又挂上 onDesigningChange 了').not.toMatch(
      /useEffect\(\(\) => \(\) => onDesigningChange/,
    )
  })

  it('宿主那一支：旗子为真时渲染的是**挂点**，为假时才是 AI 那一列（children）', () => {
    expect(page).toContain('{reportDesigning ? (')
    expect(page).toContain('<div ref={setReportPanelEl} style={{ flex: 1, minWidth: 0, minHeight: 0, display: \'flex\' }} />')
    // 挂点在 `reportDesigning` 变真之后才渲染 ⇒ 只能回调 ref（对象 ref 拿不到「后来才出现」的那个 DOM）
    expect(page).toContain('const [reportPanelEl, setReportPanelEl] = useState<HTMLDivElement | null>(null)')
    expect(page).toContain('onDesigningChange={onDesigningChange}')
  })

  it('宿主给下来的是 `setState` 本身（引用恒定——这是上面那条 `[]` 依赖成立的前提）', () => {
    expect(page).toContain('onDesigningChange={setReportDesigning}')
  })
})
