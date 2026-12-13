/**
 * 报表的确定性渲染（Excel / Word / PPT）：与 report-render.ts（HTML）共用同一份
 * `_work/report_data.json`，由固定的 Python 脚本产出，避免依赖模型逐条写文件。
 *
 * 脚本在会话工作区里执行（cwd = workspace），输出写到工作区根目录。
 */

export interface ReportThemeColors {
  bg: string
  card: string
  border: string
  text: string
  muted: string
  accent: string
}

/** 三种格式共用的数据归一化（兼容中英文 KPI 键、prod/prov、status_cnt/status_amt）。 */
const PY_PRELUDE = `
import json, os
from collections import OrderedDict
D = json.load(open('_work/report_data.json', encoding='utf-8'))
kpi = D.get('kpi') or D.get('summary') or D
def g(*keys, default=0):
    for k in keys:
        if k in kpi and kpi[k] is not None:
            return kpi[k]
    return default
net = float(g('net_total','net_sum','net','净销售额'))
valid = int(float(g('valid_orders','valid_cnt','order_valid','orders','有效订单数')))
qty = int(float(g('qty_total','valid_qty','qty','销售件数')))
aov = float(g('aov','avg_order','客单价'))
refund = float(g('refund_total','refund_sum','refund','退款金额'))
rate = float(g('refund_rate','退款率'))
products = D.get('products') or D.get('prod') or []
provinces = D.get('provinces') or D.get('prov') or []
daily = D.get('daily') or []
_trend = D.get('trend')
if not daily and isinstance(_trend, dict) and isinstance(_trend.get('dates'), list):
    def _at(a, i):
        return a[i] if isinstance(a, list) and i < len(a) else 0
    daily = [{'date': _trend['dates'][i], 'net': _at(_trend.get('net'), i),
              'orders': _at(_trend.get('orders'), i), 'qty': _at(_trend.get('qty'), i)}
             for i in range(len(_trend['dates']))]
elif not daily and isinstance(_trend, list):
    daily = _trend
status = D.get('status') or D.get('statuses') or []
if not status and D.get('status_cnt'):
    amt = D.get('status_amt') or {}
    status = [{'name': str(k), 'value': float(v), 'net': float(amt.get(k, 0))} for k, v in D['status_cnt'].items()]
def pname(x): return str(x.get('product') or x.get('name') or '')
def pnet(x): return float(x.get('net') or 0)
def pqty(x): return float(x.get('qty') or 0)
def porders(x): return int(float(x.get('orders') or 0))
def vname(x): return str(x.get('province') or x.get('name') or '')
def dname(x): return str(x.get('date') or x.get('d') or '')
def sname(x): return str(x.get('status') or x.get('name') or '')
def sval(x): return float(x.get('net') or x.get('value') or x.get('pay') or 0)
`

/** Excel：汇总 + 每日 + 商品 + 省份 + 状态，多工作表。 */
export function excelScript(base: string, theme: ReportThemeColors): string {
  const accent = theme.accent.replace('#', '')
  const card = theme.card.replace('#', '')
  return `${PY_PRELUDE}
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.chart import BarChart, Reference

BASE = ${JSON.stringify(base)}
ACCENT = '${accent}'
CARD = '${card}'
wb = Workbook()

def style_header(ws, ncols):
    for c in range(1, ncols + 1):
        cell = ws.cell(1, c)
        cell.fill = PatternFill('solid', fgColor=ACCENT)
        cell.font = Font(color='FFFFFF', bold=True)
        cell.alignment = Alignment(horizontal='center', vertical='center')
    ws.freeze_panes = 'A2'

ws = wb.active
ws.title = '汇总'
rows = [('净销售额（元）', net), ('有效订单数', valid), ('销售件数', qty), ('客单价（元）', aov), ('退款金额（元）', refund), ('退款率（%）', rate)]
ws.append(['指标', '数值'])
for k, v in rows:
    ws.append([k, round(v, 2)])
style_header(ws, 2)
ws.column_dimensions['A'].width = 22
ws.column_dimensions['B'].width = 18

ws2 = wb.create_sheet('每日')
ws2.append(['日期', '净销售额（元）', '订单数', '销售件数'])
for x in daily:
    ws2.append([dname(x), round(float(x.get('net') or 0), 2), porders(x), int(float(x.get('qty') or 0))])
style_header(ws2, 4)
for col, w in zip('ABCD', (14, 16, 10, 10)):
    ws2.column_dimensions[col].width = w
if len(daily) > 0:
    chart = BarChart()
    chart.title = '每日净销售额'
    chart.y_axis.title = '元'
    data = Reference(ws2, min_col=2, min_row=1, max_row=len(daily) + 1)
    cats = Reference(ws2, min_col=1, min_row=2, max_row=len(daily) + 1)
    chart.add_data(data, titles_from_data=True)
    chart.set_categories(cats)
    ws2.add_chart(chart, 'F2')

ws3 = wb.create_sheet('商品')
ws3.append(['商品名称', '净销售额（元）', '销售件数', '订单数'])
for x in products:
    ws3.append([pname(x), round(pnet(x), 2), int(pqty(x)), porders(x)])
style_header(ws3, 4)
for col, w in zip('ABCD', (32, 16, 10, 10)):
    ws3.column_dimensions[col].width = w

ws4 = wb.create_sheet('省份')
ws4.append(['省份', '净销售额（元）', '订单数'])
for x in provinces:
    ws4.append([vname(x), round(float(x.get('net') or 0), 2), porders(x)])
style_header(ws4, 3)
for col, w in zip('ABC', (16, 16, 10)):
    ws4.column_dimensions[col].width = w

ws5 = wb.create_sheet('状态')
ws5.append(['订单状态', '数量', '金额'])
for x in status:
    ws5.append([sname(x), int(float(x.get('cnt') or x.get('value') or 0)), round(sval(x), 2)])
style_header(ws5, 3)
for col, w in zip('ABC', (16, 12, 16)):
    ws5.column_dimensions[col].width = w

wb.save(BASE + '_报表.xlsx')
print('excel ok')
`
}

/** Word：标题 + KPI 表 + 商品/每日表。 */
export function wordScript(base: string, theme: ReportThemeColors): string {
  const accent = theme.accent.replace('#', '')
  return `${PY_PRELUDE}
from docx import Document
from docx.shared import Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

BASE = ${JSON.stringify(base)}
ACCENT = '${accent}'
doc = Document()
title = doc.add_heading(BASE + '报表', 0)
for run in title.runs:
    run.font.color.rgb = RGBColor.from_string(ACCENT)

doc.add_heading('核心指标', level=1)
t = doc.add_table(rows=1, cols=2)
t.style = 'Light Grid Accent 1'
t.rows[0].cells[0].text = '指标'
t.rows[0].cells[1].text = '数值'
for k, v in [('净销售额（元）', net), ('有效订单数', valid), ('销售件数', qty), ('客单价（元）', aov), ('退款金额（元）', refund), ('退款率（%）', rate)]:
    row = t.add_row().cells
    row[0].text = k
    row[1].text = f'{v:,.2f}'

doc.add_heading('商品净销售额 TOP5', level=1)
t2 = doc.add_table(rows=1, cols=4)
t2.style = 'Light Grid Accent 1'
for i, h in enumerate(['商品名称', '净销售额（元）', '销售件数', '订单数']):
    t2.rows[0].cells[i].text = h
for x in products[:5]:
    row = t2.add_row().cells
    row[0].text = pname(x)
    row[1].text = f'{pnet(x):,.2f}'
    row[2].text = str(int(pqty(x)))
    row[3].text = str(porders(x))

doc.add_heading('每日销售', level=1)
t3 = doc.add_table(rows=1, cols=3)
t3.style = 'Light Grid Accent 1'
for i, h in enumerate(['日期', '净销售额（元）', '订单数']):
    t3.rows[0].cells[i].text = h
for x in daily:
    row = t3.add_row().cells
    row[0].text = dname(x)
    row[1].text = f"{float(x.get('net') or 0):,.2f}"
    row[2].text = str(porders(x))

doc.save(BASE + '_报表.docx')
print('word ok')
`
}

/** PPT：封面 + KPI + 商品 TOP5 + 每日销售。 */
export function pptxScript(base: string, theme: ReportThemeColors): string {
  const accent = theme.accent.replace('#', '')
  const card = theme.card.replace('#', '')
  const text = theme.text.replace('#', '')
  return `${PY_PRELUDE}
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor

BASE = ${JSON.stringify(base)}
ACCENT = RGBColor.from_string('${accent}')
CARD = RGBColor.from_string('${card}')
TEXT = RGBColor.from_string('${text}')
prs = Presentation()

s = prs.slides.add_slide(prs.slide_layouts[0])
s.shapes.title.text = BASE + '报表'
s.shapes.title.text_frame.paragraphs[0].font.color.rgb = ACCENT
s.placeholders[1].text = '自动生成的销售报表'

def table_slide(title, headers, rows, widths=None):
    sl = prs.slides.add_slide(prs.slide_layouts[5])
    sl.shapes.title.text = title
    sl.shapes.title.text_frame.paragraphs[0].font.color.rgb = ACCENT
    n = len(rows) + 1
    shape = sl.shapes.add_table(n, len(headers), Inches(0.5), Inches(1.5), Inches(9), Inches(0.4 * n))
    tbl = shape.table
    for i, h in enumerate(headers):
        cell = tbl.cell(0, i)
        cell.text = h
        cell.fill.solid(); cell.fill.fore_color.rgb = ACCENT
        cell.text_frame.paragraphs[0].font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        cell.text_frame.paragraphs[0].font.size = Pt(12)
    for r, row in enumerate(rows, 1):
        for c, val in enumerate(row):
            cell = tbl.cell(r, c)
            cell.text = str(val)
            cell.text_frame.paragraphs[0].font.size = Pt(11)
            if c > 0:
                cell.text_frame.paragraphs[0].alignment = 2

table_slide('核心指标', ['指标', '数值'], [
    ['净销售额（元）', f'{net:,.2f}'], ['有效订单数', f'{valid:,}'], ['销售件数', f'{qty:,}'],
    ['客单价（元）', f'{aov:,.2f}'], ['退款金额（元）', f'{refund:,.2f}'], ['退款率（%）', f'{rate:.2f}'],
])
table_slide('商品净销售额 TOP5', ['商品名称', '净销售额（元）', '销量', '订单数'],
    [[pname(x), f'{pnet(x):,.2f}', int(pqty(x)), porders(x)] for x in products[:5]])
table_slide('每日销售', ['日期', '净销售额（元）', '订单数'],
    [[dname(x), f"{float(x.get('net') or 0):,.2f}", porders(x)] for x in daily[:15]])

prs.save(BASE + '_报表.pptx')
print('pptx ok')
`
}
