---
name: sheetpilot-irt
description: 工作区里出现 `.irt`（报表产物快照）时照这套：**它和同名的 `.json` 定义、`.dataset` 物化数据是一份报表的三件，而 `.irt` 与 `.dataset` 都是生成物、手写不得**。用户提到报表、报表产物、快照、数据源、`.irt`、`.dataset` 时先读它再动手。
---

# .irt（报表产物快照）

## 一、一份报表在盘上是三个文件

| 件 | 后缀 | 谁写的 | 是什么 |
|---|---|---|---|
| **定义** | `.json` | 编辑器 / 保存链 | **唯一真相**：页面、卡片、数据源、`data.query`、主题全在里面 |
| **快照** | `.irt` | **应用重出** | 自包含 HTML（断网双击可开），读者打开看到的就是它 |
| **物化数据** | `.dataset` | 侧车（DuckDB） | 取数结果；定义里 `dataSources[].dataHash` 与它绑定 |

三件**同名同组**（`卷子.json` / `卷子.irt` / `卷子.dataset`），改名与删除一起走。
项目目录树里**只显示 `.irt` 那一行**——另两件收在它下面，所以「工作区里只有一份 `.irt`」
就是「这儿有一份报表」的全部线索。

## 二、判别位：看后缀

定义文件顶层那个 `kind` 就是**快照的后缀**，今天只有一个取值 `"irt"`：

```json
{"version": "1.0", "kind": "irt", "report": {"name": "卷子"}, "dataSources": [], "pages": []}
```

它是**写点盖上去的**、不是读点猜的：认一份文件属哪一族一律看后缀（`familyOfKind` /
`familyOfDoc`），**别自己写 `?? 'report'` 那种缺省**——缺省散开一处写错，就是「编辑器里是一份、
导出件里是另一份」那种两边都说得通的坏法。存量定义可能没有这个键，那是 2026-09-29 之前写的，
**读进来仍按报表算**，不要因为缺键就当它坏了。

## 三、快照里嵌着整份定义（读它的正道）

`.irt` 是一份**自包含 HTML**，正文之外有一行脚本藏着当时那份定义原文与算出来的值：

```html
<script>window.__REPORT_SNAPSHOT__ = {"report":{…整份定义…},"values":{组件id: 取数结果}}</script>
```

要**读**这份报表的设计（有哪些页、哪些卡片、每张卡取自哪张表的哪几列），读这一段即可，
不必猜正文里那些 div 是怎么摆的。取法：

```python
import json, re
s = open('卷子.irt', encoding='utf-8').read()
m = re.search(r'window\.__REPORT_SNAPSHOT__\s*=\s*(\{.*?\})</script>', s, re.S)
doc = json.loads(m.group(1))['report']          # 整份定义
print(doc['report']['name'], len(doc['pages']), '页')
```

## 四、🔴 手写 `.irt` / `.dataset` 会发生什么

两件都是**算出来的**：快照按定义 + 值重画，数据集按定义里的 `data.query` 跑一遍 DuckDB。
你手改其中任何一个，当场就是「两处永久分家」：

- **只改 `.irt`** ⇒ 编辑器读的是 `.json`，它**看不到**你的改动（打开还是老样子）；
  而预览、分享、导出走的是 `.irt`，它们看到的是你那份。**同一份报表在屏幕上对不上**。
- 而且它不是静止的：用户下一次在编辑器里保存，快照会被**按定义重画**，你的改动**一个字都不剩**。
- **只改 `.json` 不重出** ⇒ 反过来：编辑器是新的，预览/分享还是老的。

所以：**这两个文件只读**。别拿「改个名字」当另存——同名就是覆盖项目里那一份。

## 五、那用户让你改报表，怎么办

**今天没有「让 AI 改这份报表」的那条路**（旧底座的 `update_report` / `finishReport`
没跟着这一版恢复）：你手上只有 `.irt`，写回去任何东西都进不了定义。**别硬凑**——
按下面两种说清楚：

| 用户想要 | 怎么办 |
|---|---|
| **改这份报表**（换图型、加卡片、改绑定的字段、换主题） | 告诉他在**右栏**「**设置 / 组件 / 数据**」里改：那是编辑器，改的就是定义本身，存一次三件一起重出。要你先看一眼再给建议也行——照 §三 读出定义，把**要改哪几处、改成什么**说清楚（字段名、页、卡片 id），他照着点。 |
| **要一份新的、一次性的报表**（不落进项目的报表族，发出去就完事） | 走 `sheetpilot-report` 技能：产**单文件零依赖**的 HTML，自带 ECharts。 |

⚠️ **不要**用「自己写一份 `.irt`」来交差：它会覆盖项目里那份快照（见 §四），
用户看到的是「预览变了、编辑器里没变」这种最难查的坏法。

## 六、定义长什么样（读得懂就够，别照着凭空造）

```json
{"version":"1.0","kind":"irt",
 "report":{"name":"…","view":"paged","theme":"…"},
 "dataSources":[{"id":"s1","datasetId":"…","sheet":"Sheet1","dataHash":"…"}],
 "pages":[{"id":"p1","name":"正文页",
           "components":[{"id":"c1","type":"chart","layout":{…},
                          "head":{"title":"…","subtitle":"…","align":"center"},
                          "data":{"source":"s1","query":{…}}}]}]}
```

- **组件 `type`**：`kpi`（指标卡）/ `table`（明细表）/ `chart`（图型）/ `compare`（对比卡）/
  `text` / `image` / `filter`（筛选器）/ `panel`（窗口，容器）/
  `divider`（分隔线）/ `heading`（标题条）/ `spacer`（空白占位）/
  `progress`（进度）/ `rank`（排行）/ `metric_group`（指标组）/ `chart_table`（图 + 明细表）。
  **带取数的是这八种**：`kpi` / `table` / `chart` / `compare` / `progress` / `rank` /
  `metric_group` / `chart_table`；其余七种身上没有 `data.query`。
- **每个组件都能带一个卡片头 `head`**（2026-10-14 起）：`{"title":"大标题","subtitle":"小标题",
  "align":"left|center|right"}`。`align` 不写 = 跟随这份报表的默认（`report.headAlign`）。
  版式件那几种（`divider` / `heading` / `spacer`）与 `filter` / `panel` **不挂**它。
  ⚠️ 指标卡上另有一格 `kpiStyle.title`，那是**印在数旁边**的指标名，**不是**卡片头 —— 两个一起
  出现是对的（卡片顶上写大标题、数旁边写这一格的指标名），别把其中一个当成另一个。
- **`data.query` 那几个键**：`sheet`（打在哪张表上）、`mode`（只认 `'detail'` = 不聚合的明细）、
  `dimensions`、`measures`、`filters`、`sort`、`limit`。
- 🔴 **`dimensions` / `measures` 里的字段名必须逐字等于数据源表头**（画像里的 `columns[]`）。
  **不要自己起名、不要加「合计 / 平均 / 月 / 年 / 季 / 日」这类后缀**——`销售金额合计`、
  `订单日期月` 都是推导出来的旧名字，数据里并不存在；新定义里一律写 `销售金额`、`订单日期`。
  写错了保存那一步会一条一条报 `UNKNOWN_FIELD` / `UNKNOWN_MEASURE`。
- 🔴 **维度与指标互斥**：同一列在**同一张卡**上只能出现在一处。既进 `dimensions` 又进
  `measures` 会产生两条同名输出列，保存报「输出列名重复」。
- **粒度与聚合写成对象形态**，`column` 里仍是表头：
  `{"column":"订单日期","transform":"month"}`（按月）、
  `{"agg":"sum","column":"销售金额"}`（求和）。不要为了粒度去引用 `订单日期月`。
- **输出别名（`alias`）可以自己起**：那是**显示名**，不是字段名；字段名那一格永远照抄表头。
- **表格高度**（`components[].table.height`）：`"fixed"`（缺省，按 `layout.h`）或 `"content"`
  （预览/产物里按当前取数结果自动撑高、表格不出现滚动条，下面的卡片跟着下移）。
  `chart_table` 也认这一格：图那半保持设计高度，表那半按行数撑。
- 定义里**不存算出来的数**：值是 sidecar 现场算的（这也是为什么 `.dataset` 是缓存而不是真相）。

## 七、干完怎么交

1. 要交的东西写回**工作区根**（`卷子.xlsx` 就还叫这个名字）；
2. ⚠️ **别放在 `work/`、`inputs/`、`templates/`、以点开头的目录里**——收工时那几个目录整个跳过；
3. 用 `present` 声明成交付物，收工时才会落回项目里。
4. 报表这一族**没有**「你写一份它自动重出」这回事（见 §五）——真要动那份报表，指的是
   **让用户在编辑器里改**，不是你在工作区里造一份。

## 八、自检（写完定义跑一遍；这类错页面上看不出来）

```python
import json
doc = json.load(open('卷子.json', encoding='utf-8'))
assert doc.get('kind') in (None, 'irt'), '判别位不对：' + str(doc.get('kind'))
assert (doc.get('report') or {}).get('name'), '报表没名字'
TYPES = {'kpi', 'table', 'chart', 'compare', 'text', 'image', 'filter', 'panel',
         'divider', 'heading', 'spacer', 'progress', 'rank', 'metric_group', 'chart_table'}
DATA = {'kpi', 'table', 'chart', 'compare', 'progress', 'rank', 'metric_group', 'chart_table'}
seen = set()
for p in doc.get('pages') or []:
    for c in p.get('components') or []:
        assert c.get('id'), '组件没有 id'
        assert c['id'] not in seen, '组件 id 撞了：' + c['id']
        seen.add(c['id'])
        assert c.get('type') in TYPES, '不认识的组件类型：' + str(c.get('type'))
        if c['type'] in DATA:
            assert (c.get('data') or {}).get('query'), c['id'] + ' 是取数组件却没有 query'
        else:
            assert not (c.get('data') or {}).get('query'), c['id'] + ' 不该有 query'
print('ok', len(doc.get('pages') or []), '页 /', len(seen), '件')
```
