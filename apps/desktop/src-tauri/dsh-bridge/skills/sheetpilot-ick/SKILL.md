---
name: sheetpilot-ick
description: 改 `.ick`（iCook 文档 / 试卷 / 卷子 / 答题卡）时照这套：它是「自包含 HTML + 一段 JSON 岛」，**岛是编辑器读的唯一真相**、正文那段 HTML 是预览/分享/导出的那一份，两边必须一起改。工作区里有 .ick，或用户提到 iCook 文档、试卷、卷头、分栏、页眉页脚，先读它再动手。
---

# .ick（iCook 文档 / 试卷）

## 一、它是什么：一份 HTML，两个读者

`.ick` 就是**一份自包含 HTML**（不许外链 —— 图片与底图一律 data URL，引磁盘路径分享出去就是裂图）。
里面住着两个读者，**各读各的那半份**：

| 读者 | 读哪一段 | 谁在读 |
|---|---|---|
| **模型岛** | `<script type="application/json" id="sheetpilot-canvas-model">{…}</script>` | **编辑器**：打开、点选、拖动、改属性、重排，全靠它 |
| **正文** | `<body>` 里那几段 `<div class="page" style="width:…px;height:…px">` | 预览、分享页、版本快照、**导出**（PDF / Word / HTML / PNG） |

🔴 **两边必须一致，而且岛是真相、正文是它的影子**：

- **只改正文不改岛** ⇒ 用户下一次在画布上动一下并存盘，编辑器会**按岛把正文重画一遍** —— 你改的全没，且一句错都不报；
- **只改岛不改正文** ⇒ 画布上是对的，用户一切到预览 / 一导出，看到的是**改之前的样子**；
- 所以：**改就两边一起改**（正文那段照现有同类元素的写法改）。
- 🔴 另外：**收工时客户端会按岛把整份文档重画一遍**（正文与样式都是它生成的）—— 也就是说
  **只改正文 = 白改**。岛才是你负责的那一份，正文那段是为了「预览当场就对」而顺手同步的。

## 二、岛：骨架与硬门槛

```html
<script type="application/json" id="sheetpilot-canvas-model">
{"version":2,
 "setup":{"paper":"A4","orientation":"portrait","margin":56,"flow":true,"cols":1},
 "pageSetups":[null,{"cols":1}],
 "pages":2,
 "elements":[{"id":"e1","kind":"text","page":0,"x":124,"y":96,"w":400,"h":21,"text":"…","tier":"body"}]}
</script>
```

**读得回来是硬门槛**（缺一条，整份文件在编辑器里就是「没有可编辑的模型」，只给一句提示）：

- 顶层：`version`（数字，当前 **2**）、`elements`（数组）、`pages`（**≥1**）；
- **每个元素**：`id`（字符串、**文件内唯一**）、`kind`、`page` / `x` / `y` / `w` / `h`（**都是有限数字**）；
- 岛里的 JSON 中 **`<` 一律写成 \u003c**（反斜杠 u 0 0 3 c；我们写盘就是这么写的）—— 内容里出现 `</script>` 会把整份文档从中间切开；
- 老文件里可能带着今天已经删掉的字段（例如页脚里的 `from`）：**别删、也别管**，读的时候直接忽略。
- 🔴 **`version` 1 → 2（2026-10-10）**：老文件里那两种老形状由客户端**自动搬**
  （`migrateCanvasModel`），**你不用手写** —— ① `kind:"block"`（容器）整棵搬成一张 **1×1 表格**；
  ② `kind:"table"` 的老 `html`（一段 `<table>` 源码）拆成结构化的 `grid`。
  ⚠️ 反过来：**别拿这两种老形状去写新文件**（写了也能读 —— 会被当成老版本搬一遍，但你写的字段就白写了）。

## 三、页几何：纸、版心、坐标

- 单位一律 **px @96dpi**：`px = mm ÷ 25.4 × 96`。A4（210×297mm）⇒ **794×1123**。
- **坐标原点在纸面左上角**，不是版心左上角。版心 = 纸面减四边边距（缺省 **56**）⇒ A4 版心 **682×1011**。
- `setup.paper`：`A4` / `A3` / `8开` / `B4` / `16开` / `A5` / `B5` / `Letter`（**不写就 A4 竖**）；`setup.orientation`：`portrait`（缺省）/ `landscape`。
- `setup.margin`：数字（四边同数）或 `{top,right,bottom,left}`；非数 / 负数当没给，上限 200。
- 🔴 **扫描件识别进来的是 `setup.custom:{w,h}`**（原图尺寸，实测 1819×1287 这种）—— **别改成 A4**，那等于把整页重排。优先级：**写了 `paper` 就按 `paper`**，没写才用 `custom`。
- `pages` ≥ 1；元素的 `page` **从 0 起**，**一件只属于一页**（不跨页，跨页要在分页时切开）。
- `pageSetups[p]`：**第 p 页的差量**（只写这一页与前页不同的那几格，`null` / 缺项 = 跟上一页）。**第 1 页永远不写** —— 它就是 `setup` 本身。

## 四、这一型给哪些元素

`text` · `fill` · `table` · `image` · `choice` · `bubbles` · `rule` · `grid` · `binding` · `shape` · `pagenum` · `watermark`

⚠️ **没有 `formula`** —— 公式已经是**文字的一部分**：写在 `text` 里用 `$…$`（行内）/ `$$…$$`（行间），**别新增 formula 元素**。

每个元素**公共**的字段（都有）：`id` `kind` `page` `x` `y` `w` `h`，外加可选的
`z`（叠放次序，大的在上）/ `pinned`（不跟着纵排流走）/ `spanning`（**跨栏**，落下后另起一段）/ `order`（纵排里的次序，不写按 `y`、`x` 推）。

| kind | 自己的字段 |
|---|---|
| `text` | `text`（正文，可含 `$公式$`、换行）、`tier`（`title`21 / `subhead`17 / `body`14 / `note`12 px）、`align`（`left`/`center`/`right`）、`valign`（`start`/`center`/`end`，**框里那段字整体**落上/中/下）、`outline`（**描红**：空心字，幼儿园/小学写字练习）、`lh?`/`ls?`（行距 / 字距）<br>⚠️ `contOf` 是**机器管的续排链**，别手写 |
| `fill` | `span`（横线长度 px，**不跟框宽走**）、`style`（`underline`/`paren`/`blank`）、`weight`（线粗） |
| `table` | **结构化的格子**（不是 HTML）：`cols`（列数）、`grid`（`grid[r][c]`，每格 `{children:[…], cs?, rs?, valign?, …排布字段}`；**被合并盖住的格子写 `null`**）、`colW?`（每列宽**比例**）、`rowH?`（每行高**比例**）<br>⚠️ 每格＝**一个小容器**（能放任意多件，件坐标**相对这一格**）；`cs`/`rs` 是跨列/跨行<br>🔴 **它仍然是布局**（2026-10-10 口径照旧）：线是**按绝对定位画出来的框**，渲染里**没有 `<table>` 骨架** —— 导出件里格内件各自绝对定位到纸面。 |
| `image` | `src`：**data URL** |
| `choice` | `items:[{key,text}]`（标号由 `key` 画）、`layout`（`row`/`column`）、`bracket`（`paren`/`square`） |
| `bubbles` | **涂卡区**（答题卡）：`variant`（`letters` 选择题涂点 / `digits` 考号涂点）、`from`/`to`（题号区间 / 考号位数）、`count`（每题几个涂点，字母 A…；考号恒 10）、`perColumn`（每列几题）、`shape`（`box` 方块 / `circle` 圆圈）、`showNumbers`（画不画题号）<br>⚠️ 排法两边一致：`letters` 按每列几题折列；`digits` **一位一列**、0-9 竖排 |
| `rule` | `weight`、`dashed`、`color`；**横竖由 `w/h` 谁大决定**，没有单独的字段 |
| `grid` | **格线**（幼儿园到高中都在用）：`variant` 六选一 —— `tian` 田字格 / `mi` 米字格 / `square` 方格 / `fourline` 四线三格（英语拼音）/ `ruled` 横线（作答区）/ `axis` 坐标格；`cols`（列数）、`rows`（行数）、`color`、`weight`<br>⚠️ **格子边长不存**：由框与行列数推（`w/cols`、`h/rows`），方形那四种恒取正方形 —— 要改格子大小就改 `w/h` |
| `binding` | `text`（竖排那行字）、`dashed`（密封线）、`scissors`（两端 ✂，不依赖 `dashed`） |
| `shape` | **像 Word 那样的基础形状**（2026-10-13 起 24 种，五小类）：`variant` —— 线条 `line`/`lineArrow`/`lineDouble`/`elbow` · 基本 `rect`/`round`/`ellipse`/`triangle`/`rtTriangle`/`diamond`/`parallelogram`/`trapezoid`/`hexagon`/`star` · 箭头 `rightArrow`/`leftArrow`/`upArrow`/`downArrow`/`leftRightArrow` · 标注 `wedgeRectCallout`/`wedgeEllipseCallout` · 流程 `flowChartProcess`/`flowChartDecision`/`flowChartData`；`text?`（框里那句话）、`fill?`（底色，**不填 = 无填充**）、`color?`（描边色）、`weight?`（描边粗 px）、`lineStyle?`（`solid`/`dash`/`dot`/`double`/`none`，老写法 `dashed:true` 仍认）、`radius?`（圆角矩形的半径，占**短边**的百分比 0–50）、`points?`（星形角数 4/5/6/8）、`tail?`/`tailLen?`（标注尾巴指向 `tl`/`t`/`tr`/`l`/`r`/`bl`/`b`/`br` 与大小百分比）、`head?`/`tailEnd?`/`arrowSize?`（线条族两端箭头与大小）、`textSize?`/`textColor?`/`textAlign?`（框里那行字）、`opacity?`（0–1，**只作用在图形上、不掉框里的字**）、`angle?`（转过多少度，绕自身中心）<br>⚠️ 线条族（`line*`/`elbow`）**不摆框内文字、也没有填充**那一格 |
| `pagenum` | `format`（`n` / `n-of-m` / `dash`）、`align?` —— 🔴 **数字不存进模型**，由渲染那一刻填（存了就页一动全错） |
| `watermark` | `text`、`angle?`（缺省 -30）、`opacity?`（0.12）、`size?`（48） |

### 表格的框线 / 底纹 / 斜线 / 内边距（2026-10-11 起，用户口径「做到类似 word 的功能」）

**一条线**（三个字段都可以不填，缺省 `solid` / 1px / `#333333`）：

```json
{ "style": "solid" | "dashed" | "dotted" | "double" | "none", "weight": 1, "color": "#333333" }
```

`style:"none"`（或 `weight` ≤ 0）= **这条边不画**。写在哪：

| 字段 | 写在哪 | 意思 |
|---|---|---|
| `border` | 表上 | `{"outer": <线>, "inner": <线>}` —— 外沿那四条走 `outer`，格与格之间走 `inner`。**两个都可以只写一个** |
| `border` | 格上 | 整格四条边一套 ⇒ 直接写**一条线**；要逐边不同 ⇒ `{"top": <线>, "right": …, "bottom": …, "left": …}` |
| `fill` | 格上 | 底纹色 `#rrggbb`。不填 = 透明 |
| `diag` | 格上 | 斜线表头：`tlbr`（左上→右下）· `trbl`（右上→左下）· `both`。线的颜色跟这一格上/左那条框线走 |
| `padT` `padR` `padB` `padL` | 格上 | 逐边内边距 px，**盖过**整格那个 `pad`。不填 = 跟随 `pad`；填 `0` = 这一边贴边 |
| `headRows` | 表上 | 前几行是表头，跨页时每页顶上重画一遍。不填 = 0（没有表头） |

🔴 **不写 `border` 就是一条线都不画**（存量的老表格全是这一档，外观一个像素不变）。
**手写的表格不会自动有框线** —— 面板上「网格」那个预设只有从元素库新插的表才有，所以
你要一张有线的表，就**自己把 `border` 写出来**：

```json
{ "kind": "table", "cols": 2, "border": { "outer": { "weight": 2 }, "inner": {} }, "grid": [ … ] }
```

（`inner: {}` = 内线用缺省那套：1px 实线 `#333333`。）只要**有一条边**有线，两个导出出口
就逐格逐边以你写的为准：**没线的那条边要写 `{"style":"none"}` 明说不画**，不写是「跟随表级」。

🔴 **一条边到底画什么只有一个判据**（`i-canvas-table.ts` 的 `edgeLineOf`）：① 这一格这条边
自己写了 → 用它；② 没写就看**对面那一格**；③ 都没有才轮到表级（外沿 `outer` / 内线 `inner`）。
**别在相邻两格上各写一条不一样的线** —— 那条共用边只会画一条，你写的那条会被对面盖掉。

## 五、只有文档/试卷才有的四件

1. **分栏**（`setup.cols` > 1）：`colGap`（栏间距，缺省 24）、`colFlow`（`vertical` 先竖后横（缺省）/ `horizontal` 从左流向右）。它是**页面级**的（像 Word 的 `w:cols`），长文段能从第 1 栏底接到第 2 栏、再接下一页。
2. **页眉 / 页脚**（`setup.header` / `setup.footer`）：`slots` **按栏分槽**（1 个槽 = 整幅居中；N 个槽 = 每栏一个），`span:true` = **通栏**（只有第 1 槽生效，多栏卷的卷头用它）；块级缺省 `tier`（`note`）/ `offset`（距版心 14px）/ `background`，每个槽可各自盖 `align`/`size`/`font`/`color`/`offset`。
   - 占位符：`{page}` `{pages}`（**数的是「栏页」**：两栏卷一张纸上有两个页码，各数各的）、`{sheet}` `{sheets}`（物理页）、`{col}` `{cols}`、`{title}`；**认不出的占位符会原样留在纸上**（写错一个花括号，用户只会看到「什么都没显示」）。
   - 页码**自动从第一个填了页码的槽起算**，没有「从第几页起」这一项。
3. **自动纵排**（`setup.flow:true`，缺省就是 true）：位置**仍然写在模型里**，只是由流算出来再写回 —— 所以你照常写 `x/y`，别为它另想办法；`setup.gap` 是段间距。
4. **卷头**：没有专门的元素，就是几个 `text` / `rule` / `image` 摆上去（客户端面板里那颗「试卷卷头」插的就是这组合）。

## 六、正文那段 HTML 怎么写

一页一段 `<div class="page" style="width:794px;height:1123px">…这一页的件…</div>`，件都在里面绝对定位：

```html
<div class="cel blk txt" data-el-id="e1" tabindex="0" spellcheck="false"
     style="position:absolute;left:124px;top:96px;width:400px;height:21px;font-size:14px;">正文</div>
```

- `class="cel blk …"`：文字与选项组多一个 `txt`，其余（含表格）没有后缀；
- `data-el-id` **必须与岛里的 `id` 一致**（编辑器靠它对上）；
- ⚠️ **表格在正文里是「一格一层件」＋（有线/底纹时才多）一层画出来的格子**：
  `<div class="cel blk" data-el-id="表那一件的 id">` 里面装的是**格里那些件**（各自绝对定位，
  坐标就是**表内坐标**），**一个 `<table>` / `<td>` 都不写** —— 纸面位置靠层叠定位
  （内层找的是最近的定位祖先，也就是表那个框）。设了框线 / 底纹 / 斜线时，格里那些件**之前**
  还会多一层**绝对定位的 `<div>`**（有东西可画的格子一个，四条边各画一条 `border-<side>`）；
  ⚠️ **共用的那条边只由靠上/靠左的那一格画**（最右列 / 最下一行才补自己的 `right`/`bottom`），
  所以别指望「每个格子四个 `border-*` 都齐」。
  **一条线都没有、也没底纹斜线的表，这一层一个字节都不吐** —— 别按「一定有那一层」写解析。
- 🔴 **文字件里不写 `<table>`**：文字那一串字只走行内（`<b>`/`<i>`/`<u>`/`<s>`/颜色 / `<br>` / `$公式$`）。
  要「一张表格」就用上面 `kind:"table"` 那一件（布局网格）。
- `left/top/width/height` **就是岛里的 `x/y/w/h`**（四舍五入成整数 px）；有 `z` 时才会多一个 `z-index`；
- 文字的 `font-size` 由 `tier` 决定（21/17/14/12）；设了 `align` 才写 `text-align`；
- ⚠️ **画不出东西的件在正文里整段不出现**（空文字的 `text`、没 `src` 的 `image`、没有 `items` 的 `choice`）—— 所以**正文里的件是岛里的一个子集**，别按"件数必须相等"去核对。

## 七、会静默出事的几处

- **别动 `<style>` 与文末那段小脚本**：它们是客户端生成的，用户在画布上存一次盘就会被重写成原样 —— 你改的样式白改（而且改坏了预览当场歪）。
- **别靠改文件名来"另存一份"**：同名 = 覆盖回项目里那一份（改原件，写前客户端自动拍版本快照，可回退）；换了名字就是在项目里多出一份新文件，用户看到的往往是"我那卷子没变，旁边多了个怪东西"。
- **别重建文件**：工作区里那份 `.ick` 就是要在它上面改。它不在工作区时，请用户把它加进来，别凭记忆重写一份（同名重建会覆盖原件）。
- 规模上限：**一件 2000 个元素 / 200 页**，别一口气铺几千件。
- 坐标别写小数与 NaN（`x/y/w/h` 必须是有限数字）；`pages` 不能是 0。

## 八、干完怎么交

1. 把**改好的整份文件**写回**工作区根**（`未命名-6.ick` 就还叫这个名字）；
2. ⚠️ **别放在 `work/`、`inputs/`、`templates/`、以点开头的目录里** —— 收工时这几个目录整个跳过，放那儿等于产出丢了；`.py`/`.js`/`.ps1` 那类**脚本也不会被收**（那是手段，不是交付物）；
3. 用 `present` 把这份文件声明成交付物，收工时它才会落回项目里那一份。

## 九、自检（改完跑一遍，这类错页面上看不太出来）

```python
import json, re
s = open('未命名-6.ick', encoding='utf-8').read()
mod = json.loads(re.search(r'id="sheetpilot-canvas-model"[^>]*>([\s\S]*?)</script>', s).group(1).replace('\\u003c', '<'))
ids = {e['id'] for e in mod['elements']}
assert mod['pages'] >= 1 and len(re.findall(r'class="page"', s)) == mod['pages'], '页数对不上'
assert all(isinstance(e.get('id'), str) and e['id'] for e in mod['elements']), '元素 id 丢了'
assert all(isinstance(e.get(k), (int, float)) for e in mod['elements'] for k in ('page', 'x', 'y', 'w', 'h')), '坐标缺了'
assert set(re.findall(r'data-el-id="([^"]+)"', s)) <= ids, '正文里有岛里没有的件'
print('ok', len(mod['elements']), '件 /', mod['pages'], '页')
```
