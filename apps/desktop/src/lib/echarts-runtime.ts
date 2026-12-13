/** 按需注册的 echarts 运行时（EChart 组件与离屏出图共用）。
 *
 *  抽出来是因为两个消费方都要**同一份**注册表：`EChart.tsx` 画屏幕上的图，
 *  `report-image.ts` 离屏画 PNG 长图。漏注册的表现是图一片空白且不报错，
 *  共用一份才不会两边慢慢长歪。
 *
 *  **HTML 快照那条路不经过这里**：它内联的是整包 `echarts.min.js`，所以新图型在分享页上
 *  一直是对的，只有屏幕 / PNG / PDF / PPTX 这四面要靠这份名单。名单与
 *  `report-chart-types.ts` 的 `CHART_TYPES` 必须对得上——`report-parity.spec.ts`
 *  会**逐种画一遍**，漏注册的在那里是一片空白。
 */
import * as echarts from 'echarts/core'
import {
  BarChart,
  BoxplotChart,
  CandlestickChart,
  ChordChart,
  EffectScatterChart,
  FunnelChart,
  GaugeChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  ParallelChart,
  PictorialBarChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  SunburstChart,
  ThemeRiverChart,
  TreemapChart,
  TreeChart,
} from 'echarts/charts'
import {
  AxisPointerComponent,
  CalendarComponent,
  DataZoomComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MatrixComponent,
  ParallelComponent,
  PolarComponent,
  RadarComponent,
  SingleAxisComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

// 坐标轴由 GridComponent 一并提供；图例的 scroll 那支由 LegendComponent 一并装上
// （`component/legend/install` 里 plain 与 scroll 是一起 use 的），不必再引 LegendScrollComponent
echarts.use([
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  EffectScatterChart,
  PictorialBarChart,
  RadarChart,
  GaugeChart,
  FunnelChart,
  TreemapChart,
  SunburstChart,
  TreeChart,
  SankeyChart,
  GraphChart,
  ChordChart,
  HeatmapChart,
  CandlestickChart,
  BoxplotChart,
  ThemeRiverChart,
  ParallelChart,
  GridComponent,
  PolarComponent,
  RadarComponent,
  ParallelComponent,
  // 主题河流只有一根轴，走的是 singleAxis 而不是 grid
  SingleAxisComponent,
  // 日历与矩阵都是**坐标系**（不是图型）：格子仍由 HeatmapChart 画。
  // 与 MarkLineComponent 同理，漏注册是静默的 —— 只画得出一片空白
  CalendarComponent,
  MatrixComponent,
  VisualMapComponent,
  AxisPointerComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
  DataZoomComponent,
  // 参考线（`chart.style.refLine`）。**漏了它不会报错、也不会画** —— 未注册的组件被静默忽略，
  // 所以这一行只有 `report-parity.spec.ts` 那轮真渲染（比较图元数）才拦得住
  MarkLineComponent,
  // 竖向图的左右轴名现在走 ECharts 原生 `name`（`report-chart` 的 `yNameOption`，贴绘图区两缘）。
  // `GraphicComponent` 仍保留注册：外部/旧 option 里带 `graphic` 时未注册会被静默忽略，
  // 而那种「配了不画、也不报错」最难查。
  GraphicComponent,
  CanvasRenderer,
])

export default echarts
