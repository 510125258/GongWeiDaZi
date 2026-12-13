/**
 * 报表 HTML 的**确定性渲染**（兜底）：模型在自由发挥时经常把 JS 写坏、或反复分析直到步数上限，
 * 这里用固定模板把 `report_data.json` 渲染成单文件 HTML——ECharts 内联、数据内嵌、无外链。
 */
import { themeByName } from '@gongweidazi/shared'

export interface ReportData {
  kpi?: Record<string, number>
  summary?: Record<string, number>
  daily?: { date?: string; d?: string; net?: number; orders?: number; qty?: number }[]
  /** 另一种趋势形状：按列存的数组 */
  trend?:
    | { dates?: string[]; net?: number[]; orders?: number[]; qty?: number[] }
    | { date?: string; d?: string; net?: number; orders?: number; qty?: number }[]
  products?: { product?: string; name?: string; net?: number; qty?: number; orders?: number }[]
  prod?: { product?: string; name?: string; net?: number; qty?: number; orders?: number }[]
  provinces?: { province?: string; name?: string; net?: number; orders?: number }[]
  prov?: { province?: string; name?: string; net?: number; orders?: number }[]
  status?: { status?: string; name?: string; cnt?: number; value?: number; net?: number; pay?: number; refund?: number }[]
  statuses?: { status?: string; name?: string; cnt?: number; value?: number; net?: number; pay?: number; refund?: number }[]
  status_cnt?: Record<string, number>
  status_amt?: Record<string, number>
}

const DEFAULT_THEME = {
  bg: '#06131C',
  card: '#0C1E2B',
  border: '#16303F',
  text: '#D5EAF5',
  muted: '#7EA3B5',
  accent: '#0091EA',
  chart: ['#0091EA', '#00BCD4', '#3D5AFE', '#18FFFF', '#FFAB00', '#64DD17'],
}

function fmtNum(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export function renderHtmlReport(opts: {
  data: ReportData
  title: string
  themeName?: string
  echartsJs: string
}): string {
  const th = (opts.themeName ? themeByName(opts.themeName) : undefined) ?? DEFAULT_THEME
  const theme = {
    bg: th.bg,
    card: th.card,
    border: th.border,
    text: th.text,
    muted: th.muted,
    accent: th.accent,
    chart: th.chart,
  }
  const status: { status?: string; name?: string; cnt?: number; value?: number; net?: number; pay?: number; refund?: number }[] =
    opts.data.status?.length
    ? opts.data.status
    : opts.data.statuses?.length
      ? opts.data.statuses
      : Object.entries(opts.data.status_cnt ?? {}).map(([name, cnt]) => ({
          status: name,
          cnt,
          net: opts.data.status_amt?.[name] ?? 0,
        }))
  // 模型给的中文/简写 KPI 键 → 模板使用的英文键
  const kpiSrc = { ...(opts.data.kpi ?? opts.data.summary ?? (opts.data as unknown as Record<string, unknown>)) } as Record<string, unknown>
  const kpiAliases: Record<string, string[]> = {
    order_total: ['订单总数'],
    valid_orders: ['有效订单数', 'orders'],
    qty_total: ['销售件数', 'qty'],
    net_total: ['净销售额', 'net'],
    paid_total: ['实付金额', 'pay', 'paid'],
    refund_total: ['退款金额', 'refund'],
    aov: ['客单价', 'aov', 'avg_order'],
    refund_rate: ['退款率', 'refund_rate'],
  }
  for (const [en, keys] of Object.entries(kpiAliases)) {
    if (kpiSrc[en] !== undefined) continue
    for (const k of keys) {
      if (kpiSrc[k] !== undefined) {
        kpiSrc[en] = Number(kpiSrc[k])
        break
      }
    }
  }
  // 趋势两种形状：daily 数组，或 trend={dates,[net],[orders],[qty]}
  let dailySource: { date?: string; d?: string; net?: number; orders?: number; qty?: number }[] = opts.data.daily ?? []
  if (!dailySource.length && opts.data.trend) {
    const t = opts.data.trend as {
      dates?: string[]
      net?: number[]
      orders?: number[]
      qty?: number[]
    }
    if (Array.isArray(t.dates)) {
      const at = (a: number[] | undefined, i: number) => (Array.isArray(a) && i < a.length ? a[i] : 0)
      dailySource = t.dates.map((d, i) => ({ date: d, net: at(t.net, i), orders: at(t.orders, i), qty: at(t.qty, i) }))
    } else if (Array.isArray(opts.data.trend)) {
      dailySource = opts.data.trend as typeof dailySource
    }
  }
  const data = {
    // 兼容三种数据形状：`{kpi:{...}}`、`{summary:{...}}`、顶层散字段
    kpi: kpiSrc as Record<string, number>,
    daily: dailySource.map((x) => ({
      date: String(x.date ?? x.d ?? ''),
      net: fmtNum(x.net),
      orders: fmtNum(x.orders),
      qty: fmtNum(x.qty),
    })),
    products: (opts.data.products ?? opts.data.prod ?? []).map((x) => ({
      product: String(x.product ?? x.name ?? ''),
      net: fmtNum(x.net),
      qty: fmtNum(x.qty),
      orders: fmtNum(x.orders),
    })),
    provinces: (opts.data.provinces ?? opts.data.prov ?? []).map((x) => ({
      province: String(x.province ?? x.name ?? ''),
      net: fmtNum(x.net),
      orders: fmtNum(x.orders),
    })),
    status: status.map((x) => ({
      status: String(x.status ?? x.name ?? ''),
      cnt: fmtNum(x.cnt ?? x.value),
      net: fmtNum(x.net ?? x.value ?? x.pay),
      refund: fmtNum(x.refund),
    })),
    theme,
  }
  const title = opts.title.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] ?? c)
  const script = `
var DATA = ${JSON.stringify(data)};
var T = DATA.theme, C = T.chart;
function fmt(n){return Number(n).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});}
function fmtInt(n){return Number(n).toLocaleString('zh-CN');}
var k = DATA.kpi;
var kpiList = [
  {label:'净销售额（元）', value: fmt(k.net_total ?? k.net_sum ?? k.net ?? 0)},
  {label:'有效订单数', value: fmtInt(k.valid_orders ?? k.valid_cnt ?? k.order_valid ?? k.orders ?? 0)},
  {label:'销售件数', value: fmtInt(k.qty_total ?? k.valid_qty ?? k.qty ?? 0)},
  {label:'客单价（元）', value: fmt(k.aov ?? k.avg_order ?? 0)},
  {label:'退款金额（元）', value: fmt(k.refund_total ?? k.refund_sum ?? k.refund ?? 0)},
  {label:'退款率', value: Number(k.refund_rate ?? 0).toFixed(2) + '<small>%</small>'}
];
document.getElementById('kpis').innerHTML = kpiList.map(function(x){return '<div class="kpi"><div class="label">'+x.label+'</div><div class="value">'+x.value+'</div></div>';}).join('');
var baseText = {color:T.muted, fontSize:12}, axisLine = {lineStyle:{color:T.border}}, splitLine = {lineStyle:{color:T.border,type:'dashed'}};
var c1 = echarts.init(document.getElementById('chartDaily'));
c1.setOption({
  backgroundColor:'transparent', color:[C[0],C[4]],
  tooltip:{trigger:'axis', backgroundColor:T.card, borderColor:T.border, textStyle:{color:T.text}},
  legend:{data:['净销售额','订单量'], textStyle:{color:T.muted}, top:0},
  grid:{left:10,right:10,top:40,bottom:10,containLabel:true},
  xAxis:{type:'category', data:DATA.daily.map(function(x){return String(x.date).length>5?String(x.date).slice(5):String(x.date);}), axisLabel:baseText, axisLine:axisLine, axisTick:{show:false}},
  yAxis:[{type:'value', name:'元', nameTextStyle:baseText, axisLabel:baseText, axisLine:{show:false}, splitLine:splitLine},
         {type:'value', name:'单', nameTextStyle:baseText, axisLabel:baseText, axisLine:{show:false}, splitLine:{show:false}}],
  series:[{name:'净销售额', type:'bar', data:DATA.daily.map(function(x){return x.net;}), barMaxWidth:18, itemStyle:{borderRadius:[3,3,0,0]}},
          {name:'订单量', type:'line', yAxisIndex:1, smooth:true, symbolSize:5, data:DATA.daily.map(function(x){return x.orders;})}]
});
var prods = DATA.products.slice(0,5).slice().reverse();
var c2 = echarts.init(document.getElementById('chartProduct'));
c2.setOption({
  backgroundColor:'transparent', color:[C[1]],
  tooltip:{trigger:'axis', axisPointer:{type:'shadow'}, backgroundColor:T.card, borderColor:T.border, textStyle:{color:T.text}},
  grid:{left:10,right:40,top:20,bottom:10,containLabel:true},
  xAxis:{type:'value', axisLabel:baseText, axisLine:{show:false}, splitLine:splitLine},
  yAxis:{type:'category', data:prods.map(function(x){return x.product;}), axisLabel:baseText, axisLine:axisLine, axisTick:{show:false}},
  series:[{type:'bar', data:prods.map(function(x){return x.net;}), barMaxWidth:20, itemStyle:{borderRadius:[0,4,4,0]}, label:{show:true, position:'right', color:T.muted, formatter:function(p){return fmt(p.value);}}}]
});
var c3 = echarts.init(document.getElementById('chartStatus'));
c3.setOption({
  backgroundColor:'transparent', color:C,
  tooltip:{trigger:'item', backgroundColor:T.card, borderColor:T.border, textStyle:{color:T.text}},
  legend:{bottom:0, textStyle:{color:T.muted}, itemWidth:12, itemHeight:12},
  series:[{type:'pie', radius:['42%','66%'], center:['50%','44%'], avoidLabelOverlap:true,
    label:{color:T.text, formatter:'{b}\\n{d}%'}, labelLine:{lineStyle:{color:T.border}},
    data:DATA.status.map(function(x){return {name:x.status, value:x.net};})}]
});
var provs = DATA.provinces.slice(0,10);
var c4 = echarts.init(document.getElementById('chartProvince'));
c4.setOption({
  backgroundColor:'transparent', color:[C[2]],
  tooltip:{trigger:'axis', axisPointer:{type:'shadow'}, backgroundColor:T.card, borderColor:T.border, textStyle:{color:T.text}},
  grid:{left:10,right:10,top:20,bottom:10,containLabel:true},
  xAxis:{type:'category', data:provs.map(function(x){return x.province;}), axisLabel:baseText, axisLine:axisLine, axisTick:{show:false}},
  yAxis:{type:'value', axisLabel:baseText, axisLine:{show:false}, splitLine:splitLine},
  series:[{type:'bar', data:provs.map(function(x){return x.net;}), barMaxWidth:26, itemStyle:{borderRadius:[4,4,0,0]}}]
});
function buildTable(el, head, rows){
  var h = '<thead><tr>' + head.map(function(x){return '<th>'+x+'</th>';}).join('') + '</tr></thead><tbody>';
  rows.forEach(function(r){
    h += '<tr>' + r.map(function(cell, i){ return '<td' + (i>0 && typeof cell === 'number' ? ' class="num"' : '') + '>' + cell + '</td>'; }).join('') + '</tr>';
  });
  el.innerHTML = h + '</tbody>';
}
buildTable(document.getElementById('tblProduct'), ['商品名称','净销售额（元）','销售件数','订单数'],
  DATA.products.map(function(x){return [x.product, fmt(x.net), fmtInt(x.qty), fmtInt(x.orders)];}));
buildTable(document.getElementById('tblDaily'), ['日期','净销售额（元）','订单数','销售件数'],
  DATA.daily.map(function(x){return [x.date, fmt(x.net), fmtInt(x.orders), fmtInt(x.qty)];}));
window.addEventListener('resize', function(){c1.resize();c2.resize();c3.resize();c4.resize();});
`
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;background:${theme.bg};color:${theme.text};font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;line-height:1.6}
.wrap{width:100%;padding:28px 32px 48px}
header{display:flex;flex-wrap:wrap;align-items:baseline;gap:14px;border-bottom:2px solid ${theme.accent};padding-bottom:16px;margin-bottom:24px}
header h1{font-size:26px;font-weight:700;color:${theme.text}}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin-bottom:28px}
.kpi{background:${theme.card};border:1px solid ${theme.border};border-radius:10px;padding:18px 20px}
.kpi .label{font-size:13px;color:${theme.muted};margin-bottom:8px}
.kpi .value{font-size:26px;font-weight:700;color:${theme.accent};word-break:break-all}
.kpi .value small{font-size:14px;font-weight:400;color:${theme.muted};margin-left:4px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:20px;margin-bottom:24px}
.panel{background:${theme.card};border:1px solid ${theme.border};border-radius:10px;padding:18px 20px;min-width:0}
.panel h2{font-size:16px;font-weight:600;color:${theme.text};margin-bottom:14px;padding-left:10px;border-left:4px solid ${theme.accent}}
.chart{width:100%;height:340px}
.chart-sm{width:100%;height:300px}
.table-scroll{width:100%;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:7px 10px;border-bottom:1px solid ${theme.border};text-align:left;white-space:nowrap}
th{color:${theme.muted};font-weight:600;background:${theme.card}}
td.num{text-align:right;font-variant-numeric:tabular-nums}
@media (max-width:700px){.wrap{padding:18px 14px 32px}.grid2{grid-template-columns:1fr}.chart,.chart-sm{height:260px}}
</style>
</head>
<body>
<div class="wrap">
<header><h1>${title}</h1></header>
<div class="kpis" id="kpis"></div>
<div class="grid2">
  <section class="panel"><h2>每日净销售额与订单量</h2><div class="chart" id="chartDaily"></div></section>
  <section class="panel"><h2>商品净销售额 TOP5</h2><div class="chart-sm" id="chartProduct"></div></section>
</div>
<div class="grid2">
  <section class="panel"><h2>订单状态分布</h2><div class="chart-sm" id="chartStatus"></div></section>
  <section class="panel"><h2>收货省份净销售额 TOP10</h2><div class="chart-sm" id="chartProvince"></div></section>
</div>
<section class="panel" style="margin-bottom:20px"><h2>商品明细</h2><div class="table-scroll"><table id="tblProduct"></table></div></section>
<section class="panel"><h2>每日明细</h2><div class="table-scroll"><table id="tblDaily"></table></div></section>
</div>
<script>${opts.echartsJs}</script>
<script>${script}</script>
</body>
</html>`
}
