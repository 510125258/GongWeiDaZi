import { useEffect, useRef } from 'react'
import echarts from '../lib/echarts-runtime'
import type { EChartsCoreOption, EChartsType } from 'echarts/core'

/** 账户首页看板统一色板（浅色背景，与 antd 亮色主题一致；主色对齐客户端 brand #1677ff）。
 *
 *  ⚠️ **2026-10-01 就地内联**：它原来住在 `lib/report-chart.ts`（随三族一起删了。
 *  这份色板**不是**报表的东西——用它的是账号页的积分走势图（`pages/overview/PointsChartRow`），
 *  所以照 §1.4 ④「看着像死的、其实壳在用」那条留了下来，值原样从 git 里捞回来的。 */
export const EC = {
  tick: '#8c8c8c',
  legend: '#595959',
  axisLine: '#d9d9d9',
  split: '#f0f0f0',
  palette: ['#1677ff', '#13c2c2', '#52c41a', '#faad14', '#722ed1', '#fa8c16', '#eb2f96', '#f5222d', '#a0d911', '#1d39c4'],
  green: '#52c41a',
  red: '#cf1322',
  gold: '#faad14',
  blue: '#1677ff',
  cyan: '#13c2c2',
  purple: '#722ed1',
  orange: '#fa8c16',
  magenta: '#eb2f96',
} as const

interface EChartProps {
  option: EChartsCoreOption
  height?: number
}

/** 轻量封装：init/dispose + ResizeObserver 自适应 + notMerge 全量更新 */
export function EChart({ option, height = 300 }: EChartProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<EChartsType | null>(null)

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const chart = echarts.init(box)
    chartRef.current = chart
    /** `resize()` **推出 RO 的回调之外**（下一帧），不是图快：RO 的回调里同步写布局，浏览器就会
     *  在那一轮通知投递的末尾报 `ResizeObserver loop completed with undelivered notifications`
     *  （真机日志里见过，`main.tsx` 那边把这一句拦下来了，但根子在这儿）。挪进 `rAF` 之后写入发生
     *  在投递之外，那一句就没了；顺带把同一帧里的好几次触发并成一次。
     *  `cancelAnimationFrame` 在卸载时**必须**有：RO 断开只是不再排新的，已经排上的那一帧还会跑，
     *  而那时 `chart` 已经 `dispose` 了。 */
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => chart.resize())
    })
    ro.observe(box)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(raf)
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true })
  }, [option])

  return <div ref={boxRef} style={{ width: '100%', height }} />
}
