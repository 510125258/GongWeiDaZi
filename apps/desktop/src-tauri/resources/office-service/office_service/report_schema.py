"""报表协议：Report JSON 的校验（设计稿 §11 / §13.2）。

LLM 只声明「要哪些维度/度量、用什么图」，从不写 SQL、也从不算数——数字由 DuckDB 算（§14）。
本模块只做确定性的事：结构校验 + 语义校验（**复用 query_dsl 的校验器，不另起一套**，
否则两套实现必然漂移），以及把 LLM 猜不到的内部 datasetId 盖进去。

绑定的真相源只有一个：`data.query`，用的就是第二阶段的 Query DSL，不新造查询语言。
`data.values` 是 §13.2 硬要求「第一版就要有」的快照态（事后再加等于破坏性变更），
本阶段保留字段但只读不写——写它属第四阶段的快照导出。

顶层 `filters` 是**筛选栏**（报表级，作用于整张报表），与组件里 `data.query.filters`（那一条查询的
条件）不是一回事。筛选器默认建在维度上（理由见 `_validate_filter_field`）；`control` 写成 `number`
的那一档（§22.5）是个例外——它的 `field` 写**指标名**，比的也**不是行**而是**聚合之后的数**
（编译成 `having`，不编译成 `WHERE`）。

错误一次报全（每条带 JSON 指针），好让 LLM 一轮改完（§15.3①：轮数就是成本）。
"""
import copy
import math
import re

try:
    import duckdb
except ImportError:  # pragma: no cover - 与 query_dsl / datasets 同一个兜底
    duckdb = None

from office_service import semantic
from office_service.datasets import _dataset_lock, _existing_dataset, _err, ensure_model
from office_service.query_dsl import MAX_FILTERS, for_source, resolve_sheet
from office_service.query_dsl import plan as plan_query
# 关联那条路的三个上限**只有一处定义**（`report_join`）：schema 判形状、`apply_join` 判跑不跑得动，
# 但「只能 left/inner」「一份源最多几条」「链上同一张表只许出现一次」这三条是同一件事，
# 各写一份必然漂（前两条各判自己那一半，「是不是同一条链」那一条直接调 `chain_error`）。
from office_service.report_join import JOIN_TYPES, apply_join, chain_error, joins_of

# 版本号**不随新增字段动**：BI 这一轮加的是四种图表类型与 `chart.series`，全是加法——
# 老 JSON 一字不改仍然合法；而客户端与 sidecar 是同一个包发出去的，不存在「新客户端读老
# sidecar」这种组合。真要出现破坏性变更时再动它。
VERSION = "1.0"
# 主题名：颜色的真相源在 client 的 `src/lib/report-theme.ts`。这里只管**名字合不合法**
# （落盘时把关），取值各面自己带。**加减一个要两边一起动**——少一个的样子是「面板上选得到、
# 保存时 BAD_THEME」。名字本身是落盘的值，所以改文案（如 `screen` 从「大屏」改叫「夜幕」）
# 不动这里。
# **老 59 套 + 共享 96 套**（2026-10-17：irt 的主题换成 AI 画廊那一份）。老名字只为存量定义
# 还能保存；面板与产物工具条现在铺的是共享那 96 套（`REPORT_THEME_NAMES`）。名字是落盘的值，
# 改文案（如 `screen` 从「大屏」改叫「夜幕」）不动这里；加减主题要 client 与这边一起动。
THEMES = {
"business", "vivid", "muted", "pastel",
    "paper", "inkwash", "ink",
    "glacier", "sky", "lake", "sea",
    "azure", "indigo", "navy",
    "celadon", "billow",
    "mint", "fresh", "peacock", "deepgreen",
    "bamboo", "olive", "sage", "lime",
    "turmeric", "champagne", "khaki",
    "apricot", "warm", "oat", "camel",
    "latte", "cocoa",
    "dousha", "pomegranate", "wine", "rose",
    "rosegold", "coral", "peach", "magenta", "rouge",
    "violetblue", "violet", "grape", "lilac",
    "mulberry", "lotus",
    "forest", "abyss", "screen", "midnight", "starry",
    "nocturne", "ember", "ingot",
    "graphite", "obsidian", "dusk",
    # ── 2026-10-17：irt 的主题换成 AI 画廊那 96 套（共享表 packages/shared/src/report-themes.ts）──
    "biz-blue", "biz-graphite", "biz-navy-gold", "biz-brown", "biz-wine", "biz-olive",
    "biz-steel", "biz-deepblue", "biz-platinum", "biz-slate", "biz-ochre", "biz-pine",
    "min-pure", "min-cream", "min-gray", "min-paper", "min-ink", "min-airy",
    "min-plain", "min-snow", "min-ivory", "min-sand", "min-hairline", "min-coolgray",
    "tech-deepspace", "tech-terminal", "tech-cyber", "tech-data", "tech-neon", "tech-matrix",
    "tech-aurora", "tech-quantum", "tech-circuit", "tech-holo", "tech-nebula", "tech-abyss",
    "edu-blackboard", "edu-chalk", "edu-notebook", "edu-kids", "edu-campus", "edu-grass",
    "edu-library", "edu-exam", "edu-workbook", "edu-timetable", "edu-award", "edu-lab",
    "nat-forest", "nat-ocean", "nat-desert", "nat-tundra", "nat-bamboo", "nat-dawn",
    "nat-rock", "nat-rainforest", "nat-lake", "nat-meadow", "nat-autumn", "nat-snowfield",
    "vib-coral", "vib-lemon", "vib-berry", "vib-tangerine", "vib-mint", "vib-peach",
    "vib-grape", "vib-watermelon", "vib-lime", "vib-dragon", "vib-soda", "vib-sakura",
    "dark-midnight", "dark-charcoal", "dark-nightblue", "dark-violet", "dark-forest", "dark-crimson",
    "dark-amber", "dark-onyx", "dark-teal", "dark-rose", "dark-gold", "dark-indigo",
    "news-paper", "news-magazine", "news-headline", "news-column", "news-finance", "news-academic",
    "news-annual", "news-weekly", "news-editorial", "news-atlas", "news-notice", "news-almanac",
}

# --- C4：作者逐格改过的颜色（`report.customTheme`） ---------------------------------------
#
# 可改的那 16 个槽（与 client 的 `report-theme.THEME_SLOTS` **逐字同序**，由
# `report-theme.spec.ts` 的跨语言镜像钉住）。**16 个槽全是颜色**——槽表里根本没有字号/行高
# 这种格子，所以「主题只换颜色」那条硬约束在这里是结构上成立的，不用再写一条校验去守。
# 顺序是给报错文案用的（`allowed=` 那一列按它排），与 `COMPONENT_TYPE_ORDER` 同一个理由。
THEME_SLOTS = (
    "ec.tick", "ec.legend", "ec.axisLine", "ec.split", "ec.palette",
    "page.bg", "page.text", "page.muted", "page.cardBg", "page.cardBorder",
    "page.rowBorder", "page.headBg",
    "tone.good", "tone.warn", "tone.bad",
    "scale",
)
# 两个**数组槽**的长度规则：`scale` 恰好 2 个（色阶两端），`ec.palette` 1..MAX_PALETTE 个。
# 与 `FORMAT_ICONS` 那些闭集同一条口径——这是**取值规则**（少了画不出来、多了没处用），
# 不是安全边界。`ec.palette` 那 12 与 client 的 `report-theme.PALETTE_MAX` 同值。
THEME_LIST_LEN = {"scale": (2, 2), "ec.palette": (1, 12)}

# 颜色只认 `#rgb` / `#rrggbb`（与 client 的 `report-theme.COLOR_RE` 同一口径，客户端在解析
# 那一层把三位简写展成六位）。**刻意不收 `#rrggbbaa`**：这 16 个槽在下游每一处都被当成不透明色
# （色阶两端插值、数据条的 rgba、产物里的悬停色、PPTX 的 RGBColor），那四处的尺子都是六位——
# 八位进来会在那儿被静默丢掉，症状是「色阶变成一整片同色」。当场拒比静默错好。
#
# 与上面那个 `BAR_COLOR_RE` 不是同一条：那条管的是**数据条这一条规则自己的**颜色（C2），
# 只收六位，口径没动过。两处别合并。
THEME_COLOR_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")

# 产物**打开时**的形态：分页（一次一页）/ 瀑布（整篇连排）。与导出面板那条 `opts.layout ?? 'paged'`
# 同一条口径——这里只管名字合不合法，取值各面自己带。
VIEWS = {"paged", "flow"}
# 卡片样式（`report.cardStyle`，2026-10-13 第一百三十一轮）：**整份报表一档**，管这一份里所有
# 卡片的同一副长相。四档与 client 的 `report-component-types.REPORT_CARD_STYLES` 同序同值
# ——那边靠 `Object.keys(CARD_LOOKS)` 派生，这边写死一份是因为一个 TS 一个 Python。
# 缺省 `plain`：不写这个键 = 加这个字段之前的样子，所以存量报表一字不改还是原来那张脸。
CARD_STYLES = ("plain", "outline", "shadow", "round")
COMPONENT_TYPES = {
    "kpi", "table", "chart", "compare", "text", "image", "filter", "panel",
    # 版式件三个（2026-10-13，第一百三十一轮）：不取数，只管版面。
    "divider", "heading", "spacer",
    # 数据展示件三个：取数，但都不带下钻。
    "progress", "rank", "metric_group",
    # 组合卡：一条查询画两块（上面图、下面明细表）。
    "chart_table",
}
# 同一份名单的**书写顺序**（人的那一份）：只用来把错误文案里的类型列出来。写成第二份而不是
# `sorted(COMPONENT_TYPES)`，是因为报错信息里那个顺序是给作者读的（表格挨着指标卡、图片挨着
# 文本块），而字典/集合的遍历顺序不承担这个责任；两处漂了也只是文案难看，不影响判据。
# **加类型要连这一份一起加**（`report-component-types.spec.ts` 那条镜像钉的是上面那个集合，
# 漏了这一份只表现为报错文案里少一个名字）。
COMPONENT_TYPE_ORDER = (
    "kpi", "table", "chart", "compare", "text", "image", "filter", "panel",
    "divider", "heading", "spacer",
    "progress", "rank", "metric_group",
    "chart_table",
)
# 取数的类型。`panel` 不在里面：窗口是**容器**，它自己不带查询，装的是别人的卡片。
# 三个版式件同理不取数——它们连查询都没有（登记表那边 `want` 是 0 维 0 指标）。
DATA_TYPES = {"kpi", "table", "chart", "compare", "progress", "rank", "metric_group", "chart_table"}
# 能**发起**下钻的组件（`component.drill` 只在这几类上有意义）：表、图，以及对比卡
# （对比卡的可点处是**行标签那一格**——维度取值，就是「点一根柱子」在表格上的对应物；
# 没有维度列、不分组的那张卡没有标签格，那是运行期的事，这里只管类型）。kpi 不能：下钻这个手势
# 的定义是「点一个具体的取值把它锁进面包屑」，而 KPI 上没有取值点（它的查询没有维度）——它是
# 下钻的跟随者，不声明阶梯照样吃面包屑过滤，一声明就是结构上无解。
DRILL_TYPES = {"table", "chart", "compare"}
# 文本块的档位与对齐。**尺寸的真相源在 client 的 `src/lib/report-text.ts`**，这里只管
# **名字合不合法**（落盘时把关），与 `THEMES` 同一条口径。
# 顺序即下拉顺序，所以用元组而不是集合。
TEXT_TIERS = ("body", "subhead", "title", "note")
TEXT_ALIGNS = ("left", "center", "right")
# 垂直对齐。`middle` 而不是 `center`——水平那套已经是 left/center/right，两套同名最容易接错线。
TEXT_VALIGNS = ("top", "middle", "bottom")
# 指标卡的字号档（`§22.9` S2）。**与文本块那四档是同一套词、不是同一张表**：那边问的是
# 「一段字多大」，这边问的是「一张卡的那两个数多大」，同一个档名在两处不是同一个号。
# 尺寸的真相源在 client 的 `report-cell.ts` 的 `KPI_TIERS`，这里只管**名字合不合法**。
KPI_TIERS = ("note", "body", "subhead", "title")
# 指标卡那两行的排布（`§22.9` S3）：标签在值上 / 两者同排 / 只印值。
KPI_ARRANGES = ("stack", "inline", "valueOnly")
KPI_STYLE_KEYS = {"align", "valign", "tier", "arrange", "title", "progress", "share"}
# 自定义标题的上限（字符数）。**与 `report_schema` 里别的串同一个路子**：给一个上限是为了
# 让「一张卡上写了一篇文章」当场被拒，而不是在某个面上把版面撑破之后才发现。
MAX_KPI_TITLE = 200
# 全部图型与**各自的字段需求**。前四个是 V1 的稳妥集，其余是把 ECharts 内置图型铺开接进来的。
#
# 需求的三档，与 client 的 `report-chart-types.ts` 同义（那边是界面上「先给一句提示」，
# 这边是落盘把关——用户看到的警告与保存时被拒的理由必须是同一条）：
#   measures        至少要几个度量列
#   exact_measures  **恰好**几个。按位读的两种（K 线 开/收/低/高、箱线 最小/四分位/中位/
#                   四分位/最大）多给一列不是「多一条系列」，是把第 5 列读成了 high，语义整个错位
#   dims            至少要几个维度列（热力图/流向/河流/层级这几族要两个维度当两轴或两端）
#
# **顺序即 client 左栏磁贴的顺序**（族内、族间都是）：那边用 `Object.keys` 保序，这边这个
# dict 也是插入序。两份名单的对齐由 `report-chart-types.spec.ts` 的跨语言镜像钉住。
#
# 刻意**没有**接的：地图（要 geoJSON）、3D（要 echarts-gl）、词云/水球（社区扩展）。
# 它们不是「再加一个名字」的事，得先有额外资源打进产物，所以留了口子没开。
CHART_NEEDS = {
    # --- 柱状 / 条形：全是直角坐标系 + 类目轴，横向那几种把两轴对调 ---
    "bar": {},
    "h_bar": {},
    "stack_bar": {},
    "h_stack_bar": {},
    "percent_bar": {},
    "h_percent_bar": {},
    "pictorial_bar": {},
    # 甘特：一个维度（任务名）+ 两个度量（开始，然后 结束值/工期）。ECharts 没有甘特系列，
    # client 侧是用「透明偏移条 + 可见条」两条堆叠柱凑出的几何（见 report-chart-types.ts）。
    # 两个图型而不是一个加开关：判别式猜错时画出来都是一根条，看不出错，所以不给缺省。
    "gantt_end": {"measures": 2},
    "gantt_duration": {"measures": 2},
    # --- 折线 / 面积：combo 也在这族（它是柱+线的组合，数据仍是一维度多度量）---
    # 🔴 **组合型不再要求两个度量**（2026-10-17 用户：「一个指标照样可以绘制曲线」，照参考报表）：
    # 只有一个度量时 client 把它画成**折线**（没有「第 2 条系列」可当线，画柱+线又是同一份数）。
    "line": {},
    "step_line": {},
    "stack_line": {},
    "area": {},
    "stack_area": {},
    "combo": {},
    # **柱族那六种的「显示折线」版**（2026-09-26 用户：「加上各自保形」）：形状全在基型上
    # （横向 / 堆叠 / 百分比 / 象形），这里只是多一条折线系列那一版。配对表在 client 的
    # `report-chart-types.MIXED_PAIRS`，渲染侧按 `MIXED_BASE` 判形状。
    "h_combo": {},
    "stack_combo": {},
    "h_stack_combo": {},
    "percent_combo": {},
    "h_percent_combo": {},
    "pictorial_combo": {},
    # --- 饼图 / 占比：只有第一个度量进画，别的度量在这个形状里没有位置 ---
    "pie": {},
    "pie_plain": {},
    "rose": {},
    "funnel": {},
    "gauge": {},
    # --- 散点 / 分布：X/Y 按位取前两个度量（热力图例外，它是两维一格）---
    "scatter": {"measures": 2},
    "bubble": {"measures": 3},
    "effect_scatter": {"measures": 2},
    "heatmap": {"dims": 2},
    # 日历只有一个维度：那一列是日期，落在日历的哪一格由日期自己算
    "calendar": {},
    # 矩阵与热力图读数一样（两个维度当两轴），差别在 x/y 各自可以有父子层级
    "matrix": {"dims": 2},
    # --- 极坐标 / 雷达：雷达的每根轴是一个**度量**，一条系列是一行 ---
    "polar_bar": {},
    "polar_stack_bar": {},
    "radar": {"measures": 3},
    # --- 层级 / 流向：两个维度分别是「父与子」或「源与靶」 ---
    "treemap": {},
    "sunburst": {},
    "tree": {},
    "sankey": {"dims": 2},
    "graph": {"dims": 2},
    "chord": {"dims": 2},
    "theme_river": {"dims": 2},
    # --- 统计 / 专业：这几个的度量是「一列一个统计量」，按位读 ---
    "candlestick": {"exact_measures": 4},
    "boxplot": {"exact_measures": 5},
    "parallel": {"measures": 2},
}
CHART_TYPES = set(CHART_NEEDS)
SERIES_KINDS = {"bar", "line", "area"}   # combo 里每个系列自己的形态
# 「有折线的那一族」：`combo` 与柱族那六种组合型。**只有它们读 `chart.series`**，
# 判据与 client 的 `MIXED_PAIRS` 同源（`report-chart-types.spec.ts` 的镜像钉着）。
MIXED_TYPES = {"combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo"}
SERIES_AXES = {"left", "right"}          # combo 里每个系列挂哪根 Y 轴

# `chart.style` 的六个可读性旋钮（协议声明在 client 的 `ReportChartStyle`）。值是**这个旋钮在哪些
# 图型上真的看得见**——判据是「写上去之后画面上有没有它」，不是「字段收不收」。
# （原来还有第七个 `unit`，2026-09-22 挪进了 `numberFormats[].unit`；那一步把这里变成了白名单的
# 唯一意义所在：旧文档里留着的 `style.unit` 现在会被下面按未知键拒掉，所以读入侧必须有迁移。）
#
# 与 client 的 `report-chart-types.CHART_STYLE_APPLIES` 是**同一张表**，靠
# `report-chart-types.spec.ts` 的跨语言镜像钉住（照 `CHART_NEEDS` 那套）。两边漂了就会出现
# 「面板上根本不给这个开关，保存却被拒」。改这里必须同时改那边。
#
# 几条不是手滑的例外（TS 侧同一段注释里有完整理由）：`smooth` 不收 `step_line`（阶梯线的拐角
# 定义就是方的）；`radius` 只收不堆叠的柱（堆叠逐段圆角会变成一串胶囊）且不收 `pictorial_bar`
# （象形柱是符号块，不吃 `borderRadius`）；`refLine` 不收 K 线/箱线（数据项是一组数，
# `type:'average'` 在数组上没有定义），但 `zoom` 收——那两族的长类目轴正需要缩。甘特只收
# `numbers` 与 `zoom`：没有线可平滑、可见系列只有一条（图例是废话）、可见条是堆叠段
# （照堆叠柱不收 radius）、任务轴上一条横线没有意义。
CHART_STYLE_APPLIES = {
    "smooth": ("line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo"),
    "numbers": (
        "bar", "h_bar", "stack_bar", "h_stack_bar", "percent_bar", "h_percent_bar", "pictorial_bar",
        "gantt_end", "gantt_duration",
        "line", "step_line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo",
        "pie", "pie_plain", "rose", "funnel", "heatmap", "calendar", "matrix",
        "polar_bar", "polar_stack_bar",
    ),
    "legend": (
        "bar", "h_bar", "stack_bar", "h_stack_bar", "percent_bar", "h_percent_bar", "pictorial_bar",
        "line", "step_line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo",
        "pie", "pie_plain", "rose", "radar", "theme_river",
        "polar_bar", "polar_stack_bar",
    ),
"legendAlign": (
        "bar", "h_bar", "stack_bar", "h_stack_bar", "percent_bar", "h_percent_bar", "pictorial_bar",
        "line", "step_line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo",
        "pie", "pie_plain", "rose", "radar", "theme_river",
        "polar_bar", "polar_stack_bar",
    ),
    "radius": ("bar", "h_bar", "combo", "h_combo"),
    "zoom": (
        "bar", "h_bar", "stack_bar", "h_stack_bar", "percent_bar", "h_percent_bar", "pictorial_bar",
        "gantt_end", "gantt_duration",
        "line", "step_line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo",
        "candlestick", "boxplot",
    ),
    "refLine": (
        "bar", "h_bar", "stack_bar", "h_stack_bar", "percent_bar", "h_percent_bar", "pictorial_bar",
        "line", "step_line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo",
    ),
}
CHART_STYLE_KEYS = set(CHART_STYLE_APPLIES)

# **哪些图型印得出单位**。原 `chart.style.unit` 是 2026-09-22 删掉的，`numberFormats[].unit` 又是
# 2026-10-17 删的（数字格式只做模板）——但**这张名单与那个键无关了**：它说的是「这个型有没有一个
# 地方能放下数值后缀」。而 2026-10-17 之后那个后缀住在**模板末尾的字面量**里（`#,##0 万元`），
# 由 `_unit_of_format` 认回来：认得出单位的模板就受这张名单管（与 `unit` 当年一模一样）。
# 饼/漏斗/热力图/日历/矩阵那几族的单位只出现在数值标签里，所以要跟 `style.numbers` 一起开才看得见；
# 甘特不收——常见那一档横轴是时间轴，挂单位名是替用户说假话。
# 与 client 的 `report-chart-types.CHART_UNIT_TYPES` 靠 `report-chart-types.spec.ts` 的镜像钉住。
CHART_UNIT_TYPES = (
    "bar", "h_bar", "stack_bar", "h_stack_bar", "percent_bar", "h_percent_bar", "pictorial_bar",
    "line", "step_line", "stack_line", "area", "stack_area", "combo", "h_combo", "stack_combo", "h_stack_combo", "percent_combo", "h_percent_combo", "pictorial_combo",
    "pie", "pie_plain", "rose", "funnel", "heatmap", "calendar", "matrix",
    "polar_bar", "polar_stack_bar",
    "scatter", "bubble", "effect_scatter",
    "candlestick", "boxplot", "gauge",
)
LEGEND_POSITIONS = {"auto", "none", "top", "bottom"}
REFLINE_KINDS = {"avg", "value"}
MAX_STYLE_RADIUS = 20       # 柱子圆角（像素）。再大就把柱子磨成胶囊，看不出是柱状图了

# 🔴 **2026-10-17：只收 `col` 与 `template`**（用户选定 B：数字格式只做模板）。那三位
# （`decimals`/`unit`/`percent`）**已经删掉**：客户端 `report-migrate.migrateNumberFormats` 在**读入时**
# 就把它们折成 `template` 并删键（同一轮落的地），所以任何还写着它们的定义一被打开再存，落盘的
# 就是模板。不在这里给它们开口子：放行等于两个写法并存，「两个都写了听谁的」没有答案
# （`chart.style.unit` 当年那一刀同一条理由）。
NUMBER_FORMAT_KEYS = {"col", "template"}
MAX_NUMBER_FORMATS = 8      # 与 client 的 report-format.MAX_NUMBER_FORMATS 同一个值
# 协议上已经没有任何一处写 `decimals` 了（模板自己带小数位）；这个数**只剩镜像用途**：
# 客户端把老键折成模板时要夹取（`report-format.withLegacyTemplate`），夹到几由它说了算。
# 与 `report-format.MAX_DECIMALS` 同值，两边都由各自的 spec 钉着。
MAX_DECIMALS = 6

# 日期格式的**闭集**（`component.dateFormats` 的 `pattern`）。与 client 的
# `report-format.DATE_PATTERNS` 逐字同值同序（面板那个下拉直接吃它那份），
# 由 client 侧 `report-format.spec.ts` 那条「五个档位」钉住——两处漂了的表现是
# 「面板上选得到、存不进去」。
DATE_FORMAT_KEYS = {"col", "pattern"}
DATE_PATTERNS = ("YYYY-MM-DD", "YYYY-MM", "YYYY年M月", "M月D日", "MM-DD")

FORMAT_KINDS = {"sign", "threshold", "scale", "bar", "icon"}
FORMAT_TONES = {"good", "warn", "bad"}   # 取色见各渲染面的主题表（theme.tone）
# 两种**只有表格认得**的规则（C2）：数据条画在格子里、图标集插在数字前面，别的组件没有这样的
# 格子——图表连格子都没有，KPI 只有一格而「列内最值归一」在一格上恒等于半条（与色阶在 KPI 上
# 的退化是同一件事，面板那边同样不给）。两处口径一致：面板不出选项，这里写进去当场拒。
FORMAT_TABLE_KINDS = {"bar", "icon"}
# 对比卡上条件格式的**取址域**（§22.10 G4）：那四档值列。规则平时按输出列名写，而这张卡上的
# 差额与差额率是渲染时现算的、没有输出列名；本期与对照虽然有列，但「哪一列是本期」随对照那一档
# 换来源（`measure` 是第二个指标、`period` 是引擎多算的一列、`const` 连列都没有）。所以那张卡
# 一律按这套**保留列键**解——与 client 的 `report-compare.COMPARE_VALUE_KEYS` 逐字同值同序。
#
# 按度量名写的规则在这张卡上**一条都不生效**，但仍然存得下去（这里不拒）：那个键在别的组件上
# 是讲得通的，而存量定义里可能真有——为此新增一条保存期的红字，换来的只是「本来存得好好的
# 定义忽然存不下了」，那正是这仓反复踩的那类错。
COMPARE_FORMAT_COLS = {"cur", "base", "diff", "pct"}
# 对比卡只认阈值这一档（§22.10 G4）：色阶与数据条要**一整列的定义域**（这张卡那四列是一格一个
# 数现算的）、符号档只看正负（而差额的正负已经有「涨跌口径」这一档在说）、图标集要往格子里塞
# 形状。面板那边同一条判据（`kinds` 只给阈值），两处口径一致。
COMPARE_FORMAT_KIND = "threshold"
# 图标集的**闭集**（与 client 的 `report-format.ICON_PATHS` 的键逐字一致）。形状是内联 SVG 路径：
# 产物零外部依赖，所以「图标」不能是任意名字（字体图标就是外部依赖），也不是任意 emoji
# （同一个字符各平台画出来不是一回事）。名字不在集里 = 画不出来。
FORMAT_ICONS = {"up", "flat", "down", "dot", "warn"}
# 一格图标集最多几档（与 client 的 `report-format.MAX_ICON_STEPS` 同一个值）。**排版取舍，不是
# 安全边界**：再多的话一格里的图案彼此认不出来。
MAX_ICON_STEPS = 5
# 数据条的颜色只认 `#rrggbb`（与 client 的 `report-format.parseHex` 收的那一种）。别的写法
# （`#abc`、`rgb()`、颜色名）不是实现不了，是**多一种写法就多一处要跟着解析的地方**，而这个色
# 面板上点得出来、AI 也只会写这一种。写错的表现是浏览器静默丢掉那条背景——所以当场拒。
BAR_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

# 归并之后那两个算子（A3）：`data.query.topN` / `data.query.having`。
# 算子这一套**就是 `filters` 那六个比较算子**（同值：`query_dsl._CMP_OPS` 的键），不另造
# `eq/ne/gt` 那种第二套写法——同一份 query 里两处比大小、两种拼法，AI 与原稿都会写混，
# 而混了的表现是「保存被拒」，不是「存下去不生效」。`in`/`contains`/`is_null` 那几个不在此列：
# 它们比的是**行**，而这里比的是**聚合之后的数**。
TOPN_KEYS = {"measure", "n", "order"}
HAVING_KEYS = {"measure", "op", "value"}
HAVING_OPS = ("=", "!=", ">", ">=", "<", "<=")
# `data.query` 认得的键——就是 `DatasetQuerySpec` 那一份（A3 的两个也在里面）。
# 见 `_validate_binding` 里那段「为什么这里才判」。
QUERY_KEYS = {"sheet", "dimensions", "measures", "filters", "sort", "limit", "mode", "topN", "having"}

MAX_LAYOUT_H = 20
# **页数、画布高度、组件总数都没有上限**。三条依次撤掉：
#   `MAX_PAGES = 12`（`TOO_MANY_PAGES`）—— 页数预算，**2026-10-09 撤**（用户：「正文页和视图都
#     不要限制页数」）。视图页与正文页从前**共用这一个池子**（`REPORT-DRILL-VIEWS-PLAN.md` §2），
#     现在两边都不封顶。**撤的时候要连 client 侧一起**：`report-design.MAX_PAGES` 与两栏「新建」
#     的置灰判据（只撤客户端那一层的表现是「加得进去、保存被打回」）。
#   `MAX_LAYOUT_BOTTOM = 60`（2026-09-26）—— 卡片底边不许落到第 60 行以下。页有多高本来就该由
#     **内容**决定（渲染侧那两处都是隐式行：客户端 `ReportGrid` 用 `gridAutoRows` 铺，快照/长图按
#     `gridRows` 算高），那个 60 从来不是渲染能力的边界，只是写作时的一条预算。
#   `MAX_COMPONENTS = 40`（`TOO_MANY_COMPONENTS`，2026-09-26）—— 整张报表的组件总数。同上。
# **剩下来的这个是另一回事**：`MAX_LAYOUT_H` 管的是**单张卡**的行数（一块文本一口气铺 60 行长文
# 是排版事故，不是需求），按**卡自己**算，与「画布多大、有几页」都无关。
GRID_COLS = 12
MAX_COMPONENT_LIMIT = 1000  # 预览是同步渲染；DSL 自己的上限（MAX_ROW_LIMIT）比这宽松得多
# 下钻阶梯最多几级。**不是礼仪性上限，是 cube 物化的行数预算**：grain 的行数是各列的笛卡尔
# 去重数，多一级约等于「上一层每个值下平均几个这一层值」倍——阶梯深度是乘性的。
MAX_DRILL_LEVELS = 5
# 三种「展开方式」（`drill.steps[].how`）。**中文面值**，与 `THEMES` 只管名字合不合法同一条口径。
# 缺省 = `原位`（写盘时省略该键），所以老定义升级后行为逐位不变（§2.2）。
# 与 client 的 `DrillHow` 联合类型同集，由 report-drill.spec.ts 那条「三种展开方式的名字」钉住。
# `弹窗` 紧跟在 `抽屉` 之后：两者是**同一件事的两种壳**（容器里展哪份视图、开在屏幕哪一侧）。
#
# **`明细` 不在这里**（2026-09-23 用户拍板）：「明细」不是第四种展开方式，也**不再是一种内置内容**
# ——想要行级明细就自己建一份视图挂在链尾那一步上。所以「点到底那一格开抽屉还是
# 弹窗」由链尾步自己的 `how` 说了算（`_is_tail`）——从前那个「明细步 + 一个 `container` 键」的
# 第二个真源随之删掉。
#
# `页面` 与 `结束`（2026-09-23）：`页面` 是**同一样东西的第三种几何**（容器里装的还是作者挑的那份
# 视图，只是铺满整个视口），认的键与 `弹窗` 完全相同；`结束` 是**唯一那个不是容器的取值**——它的
# 意思就是「从这一级起不再往下钻」，一步都不展开，所以它的允许键是空的。它与 `原位` 的区别在链尾：
# `原位` 在链尾等于什么都不做（那一步不该存在），而 `结束` 在链尾是**显式说「这张卡不下钻」的唯一
# 写法**（与 client 的 `DrillHow` 同一张表，跨语言用对拍代替单点实现）。
DRILL_HOWS = ("原位", "抽屉", "弹窗", "页面", "结束")
# 链尾步认哪些 `how`：三种容器 + `结束`（与 client 的 `TAIL_HOWS` 逐条对齐）。**`原位` 不在里面**。
TAIL_HOWS = ("抽屉", "弹窗", "页面", "结束")
# 三种容器壳：`页面` 与另外两种在协议上完全同款，只有渲染那侧按它分流。
BOX_HOWS = ("抽屉", "弹窗", "页面")
# 逐卡的下钻参数口径（`component.drillParams`，§5.4）：**就这三样**，作者只能调「吃哪几样」，
# 不能自造第四样。三样一一对应三层收窄（静态过滤 ∩ 筛选条件 ∩ 下钻路径），
# 与 client 的 `ReportDrillParams` 三个字段同名同集。缺省（不写）= 全吃 = 今天的行为。
DRILL_PARAM_KEYS = ("click", "filters", "path")
# 一个抽屉步最多挂几张成员卡片。每张成员在运行时都要**各建一个图实例**，所以这条是延迟预算，
# 不是排版预算（§11 第 3 条）。
MAX_DRAWER_MEMBERS = 6
# 逐级的「点一格干什么」（`drill.steps[].act`，2026-09-25 从卡片级下放到每一级）。
#
# **取值与 `component.onClick` 是同一套字面量**（`narrow`/`select`/`jump`，不是 `how` 那种中文面值）：
# 那四个点法本来就是同一件事，写同一套词，读侧那条回落才是一句话——
# `steps[j].act ?? comp.onClick ?? "drill"`（老定义里只有一个卡片级 `onClick`，见下面 `_step_of`）。
# **`'drill'` 不在里面**：缺省就是它，写上它只是给每一级多一个字节（与 `原位` 省略同一条口径）。
#
# 与 client 的 `report-drill.STEP_ACTS` **同集同序**（跨语言用对拍代替单点实现，照 `DRILL_HOWS`
# 那条现成的判据），改一处必须改两处。
STEP_ACTS = ("narrow", "select", "jump")
MAX_FORMAT_RULES = 8        # 与 client 的 report-format.MAX_FORMAT_RULES 同一个值
# 报表级筛选器的条数上限。与 query_dsl.MAX_FILTERS 同值但**不是同一个东西**：那边是单条 query
# 的条件数，这边是筛选栏上的控件数（每个控件会并进多条 query）。同值只是「别让筛选栏比查询还长」
# 这个手感上的取舍，别把两处合并。
MAX_REPORT_FILTERS = 20
# 顺序即下拉顺序。日期那两种只该配在日期字段上（`report_cube.filter_term` 对 `>=`/`<=`/`between`
# 要求 `type in ("number","date")`，配到字符串列上会到保存时才报 OP_TYPE_MISMATCH）——但那道闸
# 在**设计器**里（面板按字段类型给选项），不在协议里：协议看得见的只有字段名，判不了类型。
#
# **`number` 是唯一不选值的那一档**（§22.5）：`field` 写的是**指标名**，读者在框里敲一个数，
# 那一个数变成一条 `having` 挂进 cube 视图（`report-dataset.measureHavingOf`）。所以它比别的四档
# 多两个键（`op`/`min`/`max`），而且**不参与 `filterGrain`**——那一条通道收的是聚合**之前**的
# 维度掩码，而阈值是聚合**之后**的事，两条路互不相干（见 `_grain_pass` 第 5 步的跳过）。
FILTER_CONTROLS = ("select", "multi", "date", "dateRange", "number")
# `number` 那一档多出来的三个键（其余四档写了它们没有任何意义 → `BAD_REPORT_SHAPE`）。
# `op` 与 `query.having` 的算子**同一套**（`HAVING_OPS`）：编出来的东西就是一条 having，
# 不是另一套拼法。`min`/`max` 只约束读者那个输入框，不参与任何取数口径。
FILTER_NUMBER_KEYS = ("op", "min", "max")
# 窗口容器（`component.type == "panel"`，设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）。
# 三条都与 client 的 `report-panels.MAX_PANELS` / `MAX_PANEL_DEPTH` / `PANEL_PAD_MAX` **同值**
# ——它们是协议不是手感：超了要么存不进去、要么渲染面自己钳掉，钳完的那份文档与作者以为的
# 那份不是同一份。
MAX_PANELS = 20
# 窗口里套窗口最深几层。**W 轮是 2，D3 放到 8**（`docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.4）——
# 上限不是观感，是**代价**：几何递归要在四个面各跑一遍，而产物 runtime 是内联出去的源码、
# PNG 那一面还是同步渲染的。8 取自「12 列减内边距还能分出 3 列」的极限。
MAX_PANEL_DEPTH = 8
MAX_PANEL_PAD = 24
# 内边距缺省值，与 client 的 `report-panels.PANEL_PAD_DEFAULT` 同值。**2026-09-25 从 6 改成 12**
# （用户：「卡片放进去边距无法统一」——全仓别处那一圈间隔都是 12）。老定义会跟着变，用户拍过
# 「老的定义可以删掉重做」。
# **方向与退役的组框相反**：组框的 pad 是往外探的（压在栅格缝里），窗口的 pad 是往内收的
# （内容区让出那一圈）。
PANEL_PAD_DEFAULT = 12
# 标题栏占几整行。**整行**是刻意的：子卡的行坐标因此永远是整数（`report-layout.panelInnerOf`）。
MAX_PANEL_HEADER_ROWS = 3
# 一个窗口的标题栏上最多摆几条筛选器（`panel.filters`，2026-09-25，`docs/REPORT-FILTER-SCOPE-PLAN.md` §8）。
# **与 client 的 `report-panels.MAX_PANEL_FILTERS` 同值**（有跨语言判据钉着，`report-design.spec.ts`）。
# 上限的理由不是观感：标题栏是一整行、控件不换行，一条下拉最少 160px、日期区间 240px
# ——再多就是画出来但点不着（右端被 `.pnl` 的 `overflow: hidden` 裁掉）。
# 面板上也会拦（还没选上的置灰），这里拦的是**手写 / AI 写进来**的。
MAX_PANEL_FILTERS = 3


def _err_at(path: str, code: str, msg: str, **extra) -> dict:
    return {"path": path, "code": code, "message": msg, **extra}


def _int(v) -> bool:
    # bool 是 int 的子类，layout 里 true 不该被当成 1
    return isinstance(v, int) and not isinstance(v, bool)


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------

def _validate_layout(comp: dict, path: str, errors: list[dict]):
    layout = comp.get("layout")
    if not isinstance(layout, dict):
        errors.append(_err_at(f"{path}.layout", "LAYOUT_RANGE",
                              "layout 要写 {x,y,w,h}（12 列栅格）"))
        return
    bad = [k for k in ("x", "y", "w", "h") if not _int(layout.get(k))]
    if bad:
        errors.append(_err_at(f"{path}.layout", "LAYOUT_RANGE",
                              f"layout 的 {'/'.join(bad)} 要是整数", got={k: layout.get(k) for k in bad}))
        return
    x, y, w, h = (layout[k] for k in ("x", "y", "w", "h"))
    if not 1 <= w <= GRID_COLS or x < 0 or x + w > GRID_COLS:
        errors.append(_err_at(f"{path}.layout", "LAYOUT_RANGE",
                              f"横向要落在 {GRID_COLS} 列内：要求 w 在 1..{GRID_COLS} 且 x+w ≤ {GRID_COLS}",
                              got={"x": x, "w": w}))
    # 🔴 **窗口（`type == "panel"`）的行数不封顶**（2026-10-16）：`MAX_LAYOUT_H` 管的是**单张卡**
    #    的行数（见上面那段：一块文本一口气铺 60 行长文是排版事故），而一只**容器**的高本来就该
    #    由**内容**决定 —— 与「页有多高由内容决定」是同一条口径（页数、画布高度、组件总数三者
    #    早已撤掉上限）。封顶的后果是实打实的死循环：三张 8 行的卡放进一只框（内容要 25 行）
    #    ⇒ 框只能到 20 行 ⇒ 第三张**露在框外** ⇒ 又被下面的 `PANEL_CHILD_OUTSIDE` 拒 ——
    #    用户那两句「窗口内也是流式，为什么撑不开」与「存盘报纵向越界」就是这么互相咬住的。
    #    客户端同步放行：`report-design.fitPanelsInPage`（框随内容长，不封顶）、`clampLayouts`
    #    （窗口不夹 h）、以及设计器拖动那一处的合法性判据（窗口按 `Infinity` 判）。
    # **适应内容的表格同样不封顶**（2026-10-17）：它的高由数据行数决定，行多时超过 20 行
    # 是正常的；与窗口那条同一个理由（封顶就等于让滚动条回来，而且客户端会按内容再撑回去）。
    fits = comp.get("type") in ("table", "chart_table") \
        and isinstance(comp.get("table"), dict) and comp["table"].get("height") == "content"
    if comp.get("type") == "panel" or fits:
        if h < 1 or y < 0:
            errors.append(_err_at(f"{path}.layout", "LAYOUT_RANGE",
                                  "纵向越界：h 要 ≥ 1 且 y ≥ 0（高由内容决定，不设上限）",
                                  got={"y": y, "h": h}))
    elif not 1 <= h <= MAX_LAYOUT_H or y < 0:
        errors.append(_err_at(f"{path}.layout", "LAYOUT_RANGE",
                              f"纵向越界：要求 h 在 1..{MAX_LAYOUT_H} 且 y ≥ 0",
                              got={"y": y, "h": h}))


def _validate_chart(comp: dict, path: str, errors: list[dict]):
    """图表的形状与类型枚举。与输出列有关的那部分（度量个数、series 对齐）留给
    `_validate_chart_axis`——那时才有 plan 给的列角色。"""
    chart = comp.get("chart")
    if not isinstance(chart, dict):
        errors.append(_err_at(f"{path}.chart", "BAD_CHART_TYPE",
                              f'chart 要写 {{"type": "{sorted(CHART_TYPES)[0]}"}} 等'))
        return
    ctype = chart.get("type")
    if ctype not in CHART_TYPES:
        errors.append(_err_at(f"{path}.chart.type", "BAD_CHART_TYPE",
                              f"chart.type 只能是 {'/'.join(sorted(CHART_TYPES))}",
                              got=ctype, allowed=sorted(CHART_TYPES)))
        return

    series = chart.get("series")
    if series is None:
        return
    # 与 `_validate_format` 里「kpi 不写 col」同一个口径：写了却没有意义的东西当场报，
    # 否则 LLM 会以为它生效了（而失败的那一面是「屏幕上没变化」这种不报错的失败）。
    if ctype not in MIXED_TYPES:
        errors.append(_err_at(f"{path}.chart.series", "BAD_CHART_SERIES",
                              f"series 只有组合型读它（{ctype} 的每个指标就是一个系列），把 series 去掉"))
        return
    if not isinstance(series, list) or not series:
        errors.append(_err_at(f"{path}.chart.series", "BAD_CHART_SERIES",
                              'series 要写数组：[{"kind": "bar", "axis": "left"}, …]，与指标列一一对应；'
                              "不写就是缺省（第 1 个指标柱/左轴，其余线/右轴）"))
        return
    for si, s in enumerate(series):
        spath = f"{path}.chart.series[{si}]"
        if not isinstance(s, dict):
            errors.append(_err_at(spath, "BAD_CHART_SERIES", "每个系列要是对象 {kind, axis}"))
            continue
        if s.get("kind") is not None and s["kind"] not in SERIES_KINDS:
            errors.append(_err_at(f"{spath}.kind", "BAD_CHART_SERIES", "kind 只能是 bar/line/area",
                                  got=s["kind"], allowed=sorted(SERIES_KINDS)))
        if s.get("axis") is not None and s["axis"] not in SERIES_AXES:
            errors.append(_err_at(f"{spath}.axis", "BAD_CHART_SERIES", "axis 只能是 left/right",
                                  got=s["axis"], allowed=sorted(SERIES_AXES)))


def _validate_chart_style(comp: dict, path: str, errors: list[dict]):
    """`chart.style` 那六个可读性旋钮。

    **这一棵子树是本模块（连同 `numberFormats`）唯一的白名单来源之一。** 别处（`comp` 层、
    `chart.series[]`）一律「取已知键逐个读」，认不出的键静默留着——那是既有口径，本轮不动。
    而 style 里拼错的键（`smoth`）后果是「屏幕上没变化」这种不报错的失败，正是这里最该拦的一种。
    单位原本在这里（第七项），2026-09-22 挪进了 `numberFormats`（见 `_validate_number_formats`）。
    """
    chart = comp.get("chart") or {}
    ctype = chart.get("type")
    style = chart.get("style")
    if style is None:
        return
    spath = f"{path}.chart.style"
    if not isinstance(style, dict):
        errors.append(_err_at(spath, "BAD_CHART_STYLE",
                              'style 要写对象，如 {"numbers": true}；六项都可缺省，'
                              "不写就是各图型原来的样子"))
        return

    unknown = sorted(set(style) - CHART_STYLE_KEYS)
    if unknown:
        errors.append(_err_at(spath, "BAD_CHART_STYLE",
                              f"style 里认不出 {'/'.join(unknown)}（写错的话画面上不会有任何变化），"
                              f"能写的是 {'/'.join(sorted(CHART_STYLE_KEYS))}",
                              got=unknown, allowed=sorted(CHART_STYLE_KEYS)))

    for key in ("smooth", "numbers", "zoom"):
        v = style.get(key)
        if v is not None and not isinstance(v, bool):
            errors.append(_err_at(f"{spath}.{key}", "BAD_CHART_STYLE",
                                  f"{key} 只能是 true 或 false", got=v))

    legend = style.get("legend")
    if legend is not None and legend not in LEGEND_POSITIONS:
        errors.append(_err_at(f"{spath}.legend", "BAD_CHART_STYLE",
                              "legend 只能是 auto（按图型缺省）/none（不画）/top/bottom",
                              got=legend, allowed=sorted(LEGEND_POSITIONS)))

    radius = style.get("radius")
    if radius is not None and (not _int(radius) or not 0 <= radius <= MAX_STYLE_RADIUS):
        errors.append(_err_at(f"{spath}.radius", "STYLE_RANGE",
                              f"radius 要 {0}..{MAX_STYLE_RADIUS} 之间的整数（像素）"
                              f"（0 = 直角，就是现在这样）", got=radius))

    ref = style.get("refLine")
    if ref is not None:
        rpath = f"{spath}.refLine"
        if not isinstance(ref, dict) or ref.get("kind") not in REFLINE_KINDS:
            errors.append(_err_at(rpath, "BAD_CHART_STYLE",
                                  'refLine 要写 {"kind": "avg"}（平均值）或 '
                                  '{"kind": "value", "value": 100}（一条定值标线）',
                                  got=ref, allowed=sorted(REFLINE_KINDS)))
        elif ref["kind"] == "avg":
            if "value" in ref:
                errors.append(_err_at(f"{rpath}.value", "BAD_CHART_STYLE",
                                      "kind 是 avg 时 value 不生效（平均值由图表自己算），把它去掉"))
        else:
            v = ref.get("value")
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v):
                errors.append(_err_at(f"{rpath}.value", "BAD_CHART_STYLE",
                                      'kind 是 value 时要给一个有限数字，如 "value": 100', got=v))

    # 用在不生效的图型上：与 `series` 写错图型同一个口径——不报的话模型会以为它生效了
    for knob in sorted(set(style) & CHART_STYLE_KEYS):
        applies = CHART_STYLE_APPLIES[knob]
        if ctype in CHART_TYPES and ctype not in applies:
            errors.append(_err_at(f"{spath}.{knob}", "CHART_STYLE_UNUSED",
                                  f"{knob} 对 {ctype} 不起作用，把 chart.style.{knob} 去掉",
                                  got=ctype, allowed=sorted(applies)))


def _chart_needs_issue(ctype: str, dims: int, measures: int):
    """这一种图型缺什么。判的顺序与 client 的 `chartNeedsText` **逐字一致**
    （维度 → 恰好 → 至少）——两边顺序不同时，同一份报表在界面上提示的和保存时被拒的
    会不是同一条，用户会以为改了没用。

    返回 (code, 该补到几个, 是哪一档) 或 None。"""
    need = CHART_NEEDS.get(ctype) or {}
    if need.get("dims") and dims < need["dims"]:
        return ("CHART_NEEDS_DIMS", need["dims"], "dims")
    if need.get("exact_measures") and measures != need["exact_measures"]:
        return ("CHART_NEEDS_MEASURES", need["exact_measures"], "exact")
    if need.get("measures") and measures < need["measures"]:
        return ("CHART_NEEDS_MEASURES", need["measures"], "measures")
    return None


def _validate_chart_axis(comp: dict, path: str, planned: dict, errors: list[dict]):
    """要看输出列才知道对不对的图表约束：各图型要几个维度/度量，series 要与度量列对齐。"""
    chart = comp.get("chart") or {}
    ctype = chart.get("type")
    cols = planned.get("columns") or []
    dimensions = [c.get("name") for c in cols if c.get("role") == "dimension"]
    measures = [c.get("name") for c in cols if c.get("role") != "dimension"]
    query_path = f"{path}.data.query.measures"

    issue = _chart_needs_issue(ctype, len(dimensions), len(measures))
    if issue:
        code, n, kind = issue
        if kind == "dims":
            errors.append(_err_at(f"{path}.data.query.dimensions", code,
                                  f"{ctype} 要 {n} 个维度当两轴/两端，现在只有 {len(dimensions)} 个"
                                  f"（{dimensions}），再加一个维度",
                                  need=n, got=len(dimensions)))
        elif kind == "exact":
            errors.append(_err_at(query_path, code,
                                  f"{ctype} 的每个指标是一个**统计量**（按位读），"
                                  f"要正好 {n} 个，现在有 {len(measures)} 个（{measures}）",
                                  need=n, got=len(measures)))
        else:
            errors.append(_err_at(query_path, code,
                                  f"{ctype} 要至少 {n} 个指标，现在只有 {len(measures)} 个"
                                  f"（{measures}），再加 {n - len(measures)} 个指标",
                                  need=n, got=len(measures)))

    series = chart.get("series")
    if isinstance(series, list) and len(series) > len(measures):
        errors.append(_err_at(f"{path}.chart.series", "BAD_CHART_SERIES",
                              f"series 有 {len(series)} 项，但这个组件只取到 {len(measures)} 个指标列，"
                              "多出来的项无从对应", available=measures))


def _validate_binding(comp: dict, path: str, model: dict, profile: dict, errors: list[dict]) -> dict | None:
    """校验 data.query，成功后**返回 plan 的结果**——条件格式要靠它给的输出列名与列角色
    才能真校验 `col`（列名拼错当场报错，而不是等到渲染时静默不上色）。"""
    data = comp.get("data")
    if not isinstance(data, dict):
        errors.append(_err_at(f"{path}.data", "MISSING_DATA",
                              "kpi/table/chart/compare 都要有 data.query（取数靠它，数字不由模型算）"))
        return None
    query = data.get("query")
    if query is None:
        if data.get("values") is None:
            errors.append(_err_at(f"{path}.data", "MISSING_DATA", "data 里要有 query"))
        return None
    if not isinstance(query, dict):
        errors.append(_err_at(f"{path}.data.query", "BAD_FIELD_SHAPE", "query 必须是对象"))
        return None

    prefix = f"{path}.data.query"
    # `data.query` 的键白名单。**这是本模块第一处「协议自己那一层」的白名单**（别处管的是
    # 显示选项），理由是同一个：`plan` 对不认识的键**静默放过**（`DatasetQuerySpec` 被
    # `dataset_query` 与 AI 工具 schema 逐字共用，所以 `plan` 那一层不能拒），于是
    # `"topn"`（小写）这种写法在**屏幕上不会有任何变化**——它既不是错、也不生效。
    # 键清单就是 `DatasetQuerySpec` 的那几个，A3 的两个也在里面。
    for key in sorted(set(query) - QUERY_KEYS):
        errors.append(_err_at(f"{prefix}.{key}", "BAD_QUERY_KEY",
                              f"query 里认不出「{key}」——写错的话屏幕上不会有任何变化"
                              "（编译 SQL 的那一层对不认识的键静默放过）",
                              got=key, allowed=sorted(QUERY_KEYS)))
    planned = plan_query(query, model, profile)
    if "errors" in planned:
        for e in planned["errors"]:
            p = e.get("path") or ""
            # plan 对「query 整体形状不对」给的 path 就是 "query"，前缀上去会变成 …query.query
            errors.append({**e, "path": prefix if p == "query" else f"{prefix}.{p}"})
        return None

    limit = planned.get("limit")
    if isinstance(limit, int) and limit > MAX_COMPONENT_LIMIT:
        errors.append(_err_at(f"{prefix}.limit", "LIMIT_RANGE",
                              f"报表组件一次最多取 {MAX_COMPONENT_LIMIT} 行（预览要即时渲染），收到 {limit}"))
    return planned


def _axis_id(entry, dims: list[dict]):
    """一个维度条目 → 「它在轴上是谁」：`(物理列, 粒度)`。**「同一根轴」的判据只有这一条。**

    两种写法说的是同一根轴时**字面并不相同**：卡片写对象形态
    （`{"column":"下单日期","transform":"month"}`，界面上那句「按月」），而阶梯写语义维度名
    （`下单日期月`，日期链盖章盖出来的正是它）。按字面比会把一份完全合法的定义判成
    `DRILL_LEVEL_MISMATCH`——而「首维是日期」的报表保存时就是那个形态。

    反过来也不能只看名字像不像：`订单日期` 与 `订单日期月` 轴不同（原值 vs 截到月），
    锁上去是一条永不命中的过滤条件，数字看着还是好的——这正是下钻最贵的失败模式。

    `dims` 是**这张表**的维度条目（由 `_validate_drill` 按 `query.sheet` 取）。语义层把维度按表
    分家（`model["sheets"][i]["dimensions"]`），所以这里收的是条目列表而不是整份 model。
    """
    if isinstance(entry, dict):
        col = entry.get("column")
        return (col, entry.get("transform")) if isinstance(col, str) and col else None
    if not isinstance(entry, str):
        return None
    for d in dims:
        if d.get("name") == entry:
            return (d.get("column") or entry, d.get("transform"))
    return (entry, None)      # 语义层里没有这个名字 → 当物理列（`_resolve` 也是这条回落）


def _axis_name(entry, dims: list[dict]):
    """这根轴**该写成的名字**。报错文案里要用它：作者得看到 `下单日期月` 才改得动，
    照抄一个 `{"column": …}` 是无从下手的。语义层里找得到同一根轴的名字就用它。"""
    if isinstance(entry, str):
        return entry
    got = _axis_id(entry, dims)
    if got is None:
        return None
    for d in dims:
        if (d.get("column"), d.get("transform")) == got:
            return d.get("name")
    return got[0]


def _validate_drill_level(level: str, path: str, model: dict, profile: dict, errors: list[dict],
                          code: str = "DRILL_UNKNOWN_LEVEL") -> bool:
    """阶梯上某一级合不合法，返回「认出来了吗」。**拿 plan 自己去问**
    （与 `_validate_filter_field` 同一条口径）：「这个名字是维度、是度量、还是换了个日期口径」
    只有 `query_dsl._resolve` 一处实现，复制一份必然漂移。

    `code` 是**这条错该报哪个码**：老定义（裸 `levels`）报沿用至今的 `DRILL_UNKNOWN_LEVEL`，
    步骤表（`steps[]`）报 `DRILL_STEP_DIMENSION`——定义层换形状之后，指针与错误码也该跟着指到
    定义层那几行上（§5.7）。判据一个字没变，所以这里只换码不换逻辑。"""
    probe = plan_query({"dimensions": [level]}, model, profile)
    bad = False
    for e in probe.get("errors") or []:
        c = e.get("code")
        bad = True
        if c == "MEASURE_IN_FILTER":
            errors.append(_err_at(path, code,
                                  f"「{level}」是指标，台阶上每一级都得是维度",
                                  hint="指标不下钻——它跟着面包屑一起变小"))
        elif c == "UNKNOWN_FIELD":
            errors.append(_err_at(path, code, f"没有维度「{level}」",
                                  **{k: e[k] for k in ("available", "hint") if k in e}))
        else:
            errors.append({**e, "path": path})
    return not bad


def _is_name(v) -> bool:
    """非空字符串。与 client 的 `report-drill.isName` 同一条（跨语言对拍的那份口径）。"""
    return isinstance(v, str) and v.strip() != ""


# 步内配置的**形状**白名单：这个值 `_step_of` 认不认得，也就是「写下去会不会被当成没写」。
# 「值合不合法」是 `_validate_drawer` / `_validate_view` 的事，这里只管形状——因为**读侧认不出的键
# 会被 `_step_of` 当成「没写」丢掉**（读侧容错那条口径），校验层再也见不到它，于是 `"view": 7`
# 等价于「这一步没挑视图」，什么都不报。
#
# 2026-09-23 起这张表只剩两个键：`columns` / `perGroup`（明细帧的行配置）与 `withDetail` 跟着链尾步
# 一起换掉了——链尾步的容器里装的现在是**作者自己挂的一份视图**，没有什么行配置可写。
#
# `how` 不在表里：它有自己那个错误码（`DRILL_BAD_HOW`），写在 `_validate_steps` 里。
STEP_CONFIG_SHAPES = {
    "view": (_is_name, "要写视图页的 id（那一页要带 drillView: true）"),
    "members": (lambda v: isinstance(v, list), '要写组件 id 数组，如 ["c7", "c9"]'),
    # 逐级的跳转目标（2026-09-25）：形状在这里管，**内容**（目标页存不存在、是不是视图页、
    # `param.field` 解不解得开）与组件级那个 `jump` 共用一处（`_validate_jump_obj`）。
    "jump": (lambda v: isinstance(v, dict), '要写对象，如 {"to": "p2"}（只在 act 是 "jump" 时有意义）'),
}


def _is_tail(step: dict) -> bool:
    """这一步是不是**链尾步**：没有 `to` 的那一步，说的是「读到最细那层之后再点一格会怎样」
    ——容器（`抽屉` / `弹窗`）里装的就是那一格的**内容**，也就是作者挂上来的那份视图。

    与 client 的 `report-drill.isTailStep` 同一件事（跨语言用对拍代替单点实现，§2.1）。
    **它是这一步的身份，不是某个键的值**：`to` 在不在，就是「这一步指向更细的一级」与「这一步
    就是最后一站」的区别。所以判定只许有这一处（本模块里），别处一律调它。"""
    return not _is_name(step.get("to"))


def _step_of(raw):
    """一步的读取归一：只留认得出来的字段。**不在这里做合法性判断**（链断没断、维度认不认得是
    校验那一层的事）——读侧只负责「这个对象能不能当一步用」。与 client 的 `report-drill.stepOf`
    逐条对齐（§2.1：同语言内才谈得上单点实现，跨语言退一格——**用对拍代替**）。

    **`to` 缺席 = 链尾步**：只认 `TAIL_HOWS` 那四个 `how`（三种容器 + `结束`）**或者带 `act`**
    ——`原位` 在链尾等于什么都不做，那一步就不该存在。认不出的（既没有 `to`、`how` 又不是那四个、
    也没有 `act`）整步丢掉：读侧宁可少一步，也不要造一条 `from` 指向虚空、还带着 `原位` 的残步。
    **`act` 那一半是 2026-09-25 加的**：末级选了「当筛选器 / 高亮 / 跳到某一页」写出来的那一步
    正是「没有 `to`、也没有 `how`、只有一个 `act`」——漏了它，那一级会被**静默吃掉**，
    链短一级，而屏幕上只是「最后一级不见了」（本仓最贵的那类静默）。

    `view` 的**值**同样不在这里判（那个页存不存在、是不是一张视图）：只认形状（非空字符串），
    与 `members` 那条同一个尺度；`act` / `jump` 照此办理——`act` 只认那三个字面量（认不出的当
    没写，校验层那边另有一条 `BAD_STEP_ACT` 专管「写了个认不出的档」），`jump` 只认对象。"""
    if not isinstance(raw, dict):
        return None
    frm = raw.get("from")
    if not _is_name(frm):
        return None
    raw_how = raw.get("how")
    how = raw_how if raw_how in DRILL_HOWS else None
    raw_act = raw.get("act")
    act = raw_act if raw_act in STEP_ACTS else None
    to = raw.get("to")
    if _is_name(to):
        step = {"from": frm, "to": to}
    elif how in TAIL_HOWS or act:
        step = {"from": frm}
    else:
        return None
    if how and how != "原位":
        step["how"] = how
    if act:
        step["act"] = act
    if _is_name(raw.get("view")):
        step["view"] = raw["view"]
    if isinstance(raw.get("jump"), dict):
        step["jump"] = raw["jump"]
    members = raw.get("members")
    members = [m for m in members if _is_name(m)] if isinstance(members, list) else []
    if members:
        step["members"] = members
    return step


def _steps_from_levels(drill: dict) -> list[dict]:
    """老定义（`{levels, into}`）→ 步骤表（§2.1 的升级规则）。**末步恒消失**，于是
    `steps.length = levels.length − 1`（单级老阶梯因此升级成空阶梯，见本文档 §12 第 16 条）。

    **老定义里的 `detail` 不升级**（2026-09-23）：那一套 `{columns, perGroup}` 是「系统给一张明细表」，
    已经从模型里删掉了；升级时它整个丢掉——链尾步存不存在现在只由作者配不配容器说了算。

    与 client 的 `report-drill.stepsFromLevels` 逐条对齐。"""
    levels = drill.get("levels")
    names = [x for x in levels if _is_name(x)] if isinstance(levels, list) else []
    if not names:
        return []
    # 组件级的 `into`：初稿把它放在整条阶梯上。
    how = "抽屉" if drill.get("into") == "抽屉" else None
    out: list[dict] = []
    for i in range(len(names) - 1):
        step = {"from": names[i], "to": names[i + 1]}
        if how:
            step["how"] = how
        out.append(step)
    return out


def _normalize_drill(drill: dict) -> tuple[list[dict], list[str]]:
    """→ `(steps, levels)`。**`levels` 是派生值**（§2 第 4 条：换真源就是换一个访问器的实现，
    于是物化层——cube 阶梯、`drillGrain`、字节布局——一行都不改）。

    `steps` 只要是个**数组**就算数（哪怕是空数组）：真源优先，有它就不再拿 `levels` 兜底——
    两种形状混着写时谁说了算必须是确定的，否则「删掉 steps 之后老阶梯又回来了」。"""
    raw = drill.get("steps")
    if isinstance(raw, list):
        steps = [s for s in (_step_of(x) for x in raw) if s is not None]
    else:
        steps = _steps_from_levels(drill)
    levels: list[str] = []
    if steps:
        levels.append(steps[0]["from"])
        # **链尾步不贡献 level**（§2.1）：它没有 `to`，不是更细的一层。
        for s in steps:
            if not _is_tail(s):
                levels.append(s["to"])
    return steps, levels


def _validate_steps(drill: dict, dpath: str, ctype: str, comp: dict, model: dict, profile: dict,
                    errors: list[dict]) -> tuple[list[dict] | None, list[str], bool]:
    """步骤表的**链**校验（§5.7）。返回 `(steps, levels, names_ok)`；链上有错时 `steps` 回 `None`。

    **链校验先于步内校验**（那个 `None` 就是这条纪律的落点）：链断了（`to ≠ from`）就不必再报
    「第 2 步的列不认识」——一次只报最上游那条，免得一个手滑的改名刷出十条错。

    `names_ok` 单独回一个值：**名字认不出来时，与名字无关的那两条（级数上限、过滤条件预算）照样
    要报**——老形状那条路一直是这个行为（`_validate_drill` 的 `ok` 只闸住轴那两条），
    少报一条就等于让作者多存一轮、多花一轮的钱。"""
    spath = f"{dpath}.steps"
    raw = drill["steps"]
    # 空数组与整个键省掉是同一件事。存下来只会让「这张卡片有没有阶梯」两个说法并存（表现层判的
    # 就是这个键在不在），而它一个行为都不改。
    if not raw:
        errors.append(_err_at(spath, "BAD_REPORT_SHAPE", "steps 空着就等于没下钻，把这个键去掉"))
        return None, [], False
    bad = False
    steps: list[dict] = []
    for i, x in enumerate(raw):
        ipath = f"{spath}[{i}]"
        s = _step_of(x)
        if s is None:
            errors.append(_err_at(ipath, "BAD_REPORT_SHAPE",
                                  "每一步要写 from（一个非空的维度名），以及 to（更细的那一级）；"
                                  "链尾那一步没有 to，它的 how 要是「抽屉」「弹窗」「页面」或「结束」",
                                  got=x))
            bad = True
            continue
        how = x.get("how")
        if how is not None and how not in DRILL_HOWS:
            errors.append(_err_at(f"{ipath}.how", "DRILL_BAD_HOW",
                                  f"how 只能是 {'/'.join(DRILL_HOWS)}"
                                  "（原位＝卡片自己换维度／抽屉·弹窗·页面＝下一层开在一个容器里／"
                                  "结束＝从这一级起不再往下钻）",
                                  got=how, available=list(DRILL_HOWS)))
            bad = True
        # 逐级的点法（2026-09-25）：认得出来的档在 `_step_of` 里已经留下了，走到这儿还留着的
        # 一定是**认不出的那个词**（`_step_of` 把认不出的当没写丢掉）。与 `how` 那条同一个位置、
        # 同一个理由：写错一个词的症状是「这一级点了什么都不发生」，没有任何一处会报。
        raw_act = x.get("act")
        if raw_act is not None and raw_act not in STEP_ACTS:
            errors.append(_err_at(f"{ipath}.act", "BAD_STEP_ACT",
                                  f"act 只能是 {'/'.join(STEP_ACTS)}"
                                  "（narrow＝当筛选器／select＝高亮／jump＝跳到某一页）；"
                                  "不写就是「往下钻」，那一档不必写出来",
                                  got=raw_act, available=list(STEP_ACTS)))
            bad = True
        # 类型写错先拦下来：这一步过了以后 `_step_of` 已经把认不出的键丢掉了，步内校验看到的是
        # 「这个键没写」。写错类型与写错值在这里表现一模一样（都是静默），所以只有这一层拦得住。
        for k, (ok_shape, hint) in STEP_CONFIG_SHAPES.items():
            if x.get(k) is not None and not ok_shape(x[k]):
                errors.append(_err_at(f"{ipath}.{k}", "BAD_REPORT_SHAPE",
                                      f"{k} {hint}", got=x[k]))
                bad = True
        steps.append(s)
    if bad:
        return None, [], False

    # 链尾步（没有 `to` 的那一步）**只能是末步，且至多一个**：它之后没有「下一级」可去——这条从
    # 「步骤是链」直接推出来，不需要额外的概念（§2 第 2 条）。排在这一条之前的链校验也要靠它：
    # 非末步一定带 `to`，那句 `steps[i]["to"]` 才取得到。
    tails = [i for i, s in enumerate(steps) if _is_tail(s)]
    for i in tails:
        if i != len(steps) - 1:
            errors.append(_err_at(f"{spath}[{i}]", "TAIL_STEP_NOT_LAST",
                                  "链尾步只能是最后一步（它是这条链的最后一站，后面没有更细的一层了）",
                                  got=i, expected=len(steps) - 1))
            bad = True
    if bad:
        return None, [], False

    # 链：`steps[i].to === steps[i+1].from`。初稿把链藏在顺序里（裸 `levels`），写错一个名字要到
    # 运行时「点了没反应」才发现；现在它在定义里显式成对写出来，就能在这里当场拦下（§2 第 3 条）。
    for i in range(len(steps) - 1):
        if steps[i]["to"] != steps[i + 1]["from"]:
            errors.append(_err_at(f"{spath}[{i + 1}]", "DRILL_STEP_CHAIN_BREAK",
                                  f"这一步的 from 要接上一步的 to（「{steps[i]['to']}」），"
                                  f"现在写的是「{steps[i + 1]['from']}」——链断了",
                                  got=steps[i + 1]["from"], expected=steps[i]["to"]))
            bad = True
    if bad:
        return None, [], False

    # 级数上限长在这里、数与老形状同一件事：**物化出来的那几层**（cube 的行数是按它乘上去的）。
    # `steps` 的链尾步不贡献级，所以数的是派生出来的 `levels` 而不是 `steps.length`——
    # 两边因此数的是同一个量。位置也照老形状（**名字之前**）：阶梯太长比某一级写错更上游。
    # `_normalize_drill` 是纯读，不校验，这里先借它算一遍。
    steps, levels = _normalize_drill(drill)
    if len(levels) > MAX_DRILL_LEVELS:
        errors.append(_err_at(spath, "DRILL_TOO_MANY_LEVELS",
                              f"下钻阶梯最多 {MAX_DRILL_LEVELS} 级（cube 的行数是按级数乘上去的）",
                              got=len(levels), max=MAX_DRILL_LEVELS))

    # 每一步的 from/to 都得**认得出来**，走的是与老 `levels` 完全同一处判断（`plan_query`），
    # 只换了错误码与指针。链尾步没有 `to`，所以它只验 `from` 那一个名字。
    names_ok = True
    for i, s in enumerate(steps):
        if not _validate_drill_level(s["from"], f"{spath}[{i}].from", model, profile, errors,
                                     "DRILL_STEP_DIMENSION"):
            names_ok = False
        if _is_tail(s):
            continue
        if not _validate_drill_level(s["to"], f"{spath}[{i}].to", model, profile, errors,
                                     "DRILL_STEP_DIMENSION"):
            names_ok = False
    if not names_ok:
        return None, levels, False

    # **可达性**：这条是从步骤模型自己推出来的硬约束，不是礼貌限制。运行时的门槛是
    # `canDrill = j + floor < len`，而链尾步恒在 `j = len − 1`——二维图（floor = 2）上 `j`
    # 永远到不了 `len − 1`，那一格压根长不出热点（§5.7）。
    #
    # **只判容器那三种**（2026-09-23）：`结束` 那一步什么都不开，它说的正是「到这儿为止」——
    # 二维图末级够不着与否对它没有意义（面板那边同理：末级那颗「结束」在二维图上照旧可选）。
    floor = _drill_dims_floor(ctype, comp)
    boxes = [i for i in tails if steps[i].get("how") in BOX_HOWS]
    if boxes and floor != 1:
        i = boxes[0]
        errors.append(_err_at(f"{spath}[{i}]", "TAIL_UNREACHABLE",
                              "这张图要两根轴才画得出来，钻到最深一级时轴上还得留着它们——"
                              "链尾这一步永远走不到。要挂容器就换成表格或一维图型",
                              got=floor, expected=1))
        return None, levels, False

    return steps, levels, True


def _validate_drawer(step: dict, spath: str, source_id, comp_index: dict, errors: list[dict],
                     comp_kind: dict | None = None) -> bool:
    """抽屉步的步内配置（§5.7）。

    这条校验**必须放在 sidecar**：成员在别的页上、可能是另一份源，客户端面板只能按同源过滤候选，
    挡不住手改 JSON 的定义。跨源成员的表现是「抽屉里有张图不跟着动」，比报错难查得多。"""
    members = step.get("members")
    if members is not None and not isinstance(members, list):
        # 类型错的键在 `_step_of` 那关就被丢掉了，这里是兜底
        errors.append(_err_at(f"{spath}.members", "BAD_REPORT_SHAPE",
                              'members 要写组件 id 数组，如 ["c7", "c9"]', got=members))
        return False
    # `members` 里的 id **去重后**判数：写两遍同一个 id 是笔误，去重后合法就放行（渲染时也去重），
    # 不为此报错（§5.7 第 2 个注意点）。
    uniq = list(dict.fromkeys(m for m in (members or []) if _is_name(m)))
    if len(uniq) > MAX_DRAWER_MEMBERS:
        errors.append(_err_at(f"{spath}.members", "DRAWER_TOO_MANY",
                              f"抽屉里最多 {MAX_DRAWER_MEMBERS} 张成员卡片"
                              "（每一张都要在运行时各建一个图实例）",
                              got=len(uniq), max=MAX_DRAWER_MEMBERS))
        return False
    ok = True
    kinds = comp_kind or {}
    for m in uniq:
        if m not in comp_index:
            errors.append(_err_at(f"{spath}.members", "DRAWER_UNKNOWN_COMPONENT",
                                  f"这张报表里没有 id 为「{m}」的组件", got=m,
                                  available=sorted(comp_index)))
            ok = False
            continue
        # 图片块**不能当成员**（T7，与 `report-component-types` 里 `image` 那行同一条理由）：
        # 抽屉里那一格是运行时按 cube 视图填的（`fillCard` → `paintCard`），而图片块**没有视图**
        # （它不取数，cube 表头里根本没有它）——于是成员列表里写一张图，运行到那儿只会留一个
        # 空格子。面板那一头早就没有第二颗「抽屉成员」多选了（§3.2 读侧只认 `view`），
        # 这条挡的是手改 JSON 与老定义：真配上了就是「配了却读不到」的死配置。
        if kinds.get(m) == "image":
            errors.append(_err_at(f"{spath}.members", "DRAWER_IMAGE_MEMBER",
                                  f"成员「{m}」是图片块——抽屉里的一格由图库视图填，"
                                  "图片块没有视图，摆进去只会是一个空格子（把图片块放到页上，"
                                  "或改挂一份视图）", got=m))
            ok = False
            continue
        bound = comp_index[m]
        # 两边都拿得到源才谈得上「同不同源」：成员自己带着 UNKNOWN_SOURCE 时那个组件已经被判掉了，
        # 再叠一条「跨源」只会把人指错地方。
        if bound is not None and source_id is not None and bound != source_id:
            errors.append(_err_at(f"{spath}.members", "DRAWER_CROSS_SOURCE",
                                  f"成员「{m}」在数据源「{bound}」上，发起卡片在「{source_id}」上"
                                  "——抽屉里的每一张都要跟着同一条面包屑走，跨源做不到",
                                  got=bound, expected=source_id))
            ok = False
    return ok


def _validate_view(step: dict, spath: str, page_index: dict, errors: list[dict]) -> bool:
    """容器步的 `view`：**指的那一页必须是一张视图**（设计见 `docs/REPORT-DRILL-VIEWS-PLAN.md` §3.2/§9）。

    两条为什么必须是**硬错**而不是「认不出就当没写」：

    - `VIEW_UNKNOWN`：页被删了（或 id 打错）。运行时的降级是「容器里只含发起卡片自己」——
      不报错的话，作者看到的是一个**看起来正常**的空容器，只会以为视图没配好。
    - `VIEW_NOT_A_VIEW`：指向了一张**普通页**。这个尤其阴：普通页在正文里是看得见的，
      作者选错页时屏幕上什么都不缺，只有点开容器才发现里面不是他要的东西。

    视图页自己的两条形状（`drillView` 只许是 `true`、里面不许放筛选器格子）在**页面那一趟**里判
    （`_validate_report` 的页循环），因为它们是**页**的属性不是这一步的属性。"""
    view = step.get("view")
    if view is None:
        return True
    page = page_index.get(view)
    if page is None:
        errors.append(_err_at(f"{spath}.view", "VIEW_UNKNOWN",
                              f"这张报表里没有 id 为「{view}」的页",
                              got=view, available=sorted(page_index),
                              hint="视图就是带 drillView 的一页；先在页签那排新建一个"))
        return False
    if page.get("drillView") is not True:
        errors.append(_err_at(f"{spath}.view", "VIEW_NOT_A_VIEW",
                              f"「{view}」是一张普通页，不是视图——普通页已经画在正文里了，"
                              "容器要展的是**不在正文里**的那一份",
                              got=view,
                              hint="要么在页签那排新建一个视图，要么把这一页标成视图（drillView: true）"))
        return False
    return True


def _validate_drill_params(comp: dict, path: str, errors: list[dict]) -> bool:
    """逐卡的下钻参数口径（`component.drillParams`，设计见 `docs/REPORT-DRILL-VIEWS-PLAN.md` §5.4）。

    **必须显式校验**：`validate()` 从不遍历 `comp.keys()`（没有白名单），形状写错本来会一路静默
    穿过——而这一棵子树写错的表现是「我以为关掉了筛选、它其实照吃」，正是最贵的那种静默。

    三个键**都缺省为开**，所以不写、写 `{}`、写 `{"click": true}` 三种写法里前两种等价于今天；
    写 `false` 是**显式关**。键名写错（`clicks`）与值不是布尔都拦在这里：前者会静默失效，
    后者在运行时是「真值判断」，`"false"` 那种字符串会被当成开。"""
    params = comp.get("drillParams")
    if params is None:
        return True
    if not isinstance(params, dict):
        errors.append(_err_at(f"{path}.drillParams", "BAD_REPORT_SHAPE",
                              'drillParams 要写对象，如 {"filters": false}',
                              got=type(params).__name__))
        return False
    ok = True
    unknown = [k for k in params if k not in DRILL_PARAM_KEYS]
    if unknown:
        errors.append(_err_at(f"{path}.drillParams", "BAD_REPORT_SHAPE",
                              f"没有这几个参数：{'、'.join(unknown)}",
                              got=unknown, available=list(DRILL_PARAM_KEYS),
                              hint="只有这三样：click（当前点击值）／filters（当前筛选条件）／"
                                   "path（下钻路径）"))
        ok = False
    for k in DRILL_PARAM_KEYS:
        if k in params and not isinstance(params[k], bool):
            errors.append(_err_at(f"{path}.drillParams.{k}", "BAD_REPORT_SHAPE",
                                  "要写 true 或 false", got=params[k]))
            ok = False
    return ok


def _validate_step_config(step: dict, spath: str, comp: dict, model: dict, profile: dict,
                          source_id, comp_index: dict, errors: list[dict],
                          page_index: dict | None = None, comp_kind: dict | None = None,
                          src_ctx: dict | None = None, src_ids: list[str] | None = None) -> bool:
    """一个步骤的步内配置**该带哪些键**，由**它是不是链尾步**、它的 `how`、以及**它有没有 `act`**
    决定（§2.2 那张表；`act` 那一支是 2026-09-25 逐级点一格加的）。

    「带错键」在这里是硬错（`BAD_REPORT_SHAPE` / `STEP_ACT_WITH_HOW` / `STEP_JUMP_UNUSED`）而不是
    静默忽略：`原位` 步上写 `members`、链尾步上写 `members`（链尾的抽屉里装的是一份视图，不是成员
    卡片）、**有 `act` 的步上写 `how`/`view`/`members`**、**`act` 不是 `jump` 的步上写 `jump`**，
    都是**没有任何一处会读它**的死配置——作者配完、存下了、以为生效了，而屏幕上什么都不会变。
    这正是本仓反复吃过的那种静默失败。

    **`act` 那一支排在最前**：它说的是「这一步点了不往下钻」，于是 `how` 那一整套（含链尾那几条）
    对它全不适用——先判它，后面那张表才不会被两套规则同时套住。

    ⚠️ 一处**判不到**的角落（读侧归一造成的，不是漏写）：`_step_of` 会把**显式写的缺省值**
    （`how: "原位"`）当成没写丢掉，所以「`how: "原位"` + `act`」这种自相矛盾的写法走到这里时
    `how` 已经不在对象上了。它判不到也没关系——那句话与不写 `how` 逐位同义，不是死配置。"""
    act = step.get("act")
    # `jump` 只在 `act == "jump"` 时有意义——**没有 `act` 的步也一样**：那一步是「往下钻」，
    # 它读的是 `how`，没有任何一处会读 `jump`（读侧的回落是「卡片级 `jump`」，不是这一份）。
    if act != "jump" and step.get("jump") is not None:
        errors.append(_err_at(f"{spath}.jump", "STEP_JUMP_UNUSED",
                              "jump 只在 act 是「jump」（跳到某一页）时才有意义——"
                              f"这一步的 act 是「{act or '往下钻（没写）'}」，写了也不会被读",
                              got=step.get("jump"), act=act, allowed=list(STEP_ACTS)))
        return False
    if act:
        for k in ("how", "view", "members"):
            if step.get(k) is None:
                continue
            errors.append(_err_at(f"{spath}.{k}", "STEP_ACT_WITH_HOW",
                                  f"这一步的 act 是「{act}」——它**不往下钻**，所以 {k} 一个都不该写"
                                  "（写了也没有任何一处会读它）。要留着容器就把 act 去掉",
                                  got=step.get(k), act=act))
            return False
        if act != "jump":
            return True
        jump = step.get("jump")
        if not isinstance(jump, dict):
            errors.append(_err_at(f"{spath}.jump", "BAD_JUMP",
                                  'act 是 "jump" 就得写 jump（跳到哪一页），如 {"to": "p2"}',
                                  got=jump))
            return False
        return _validate_jump_obj(jump, f"{spath}.jump", errors, page_index or {}, src_ctx, src_ids)
    how = step.get("how") or "原位"
    tail = _is_tail(step)
    if tail:
        # 链尾步的容器里装的是**作者挂的那份视图**，不是成员集合。
        # **`结束` 例外**（2026-09-23）：它不是容器，什么都不展开，所以一个键都不认——
        # 留着一份 `view` 就是「配了却读不到」的死配置。
        allowed: tuple[str, ...] = () if how == "结束" else ("view",)
    elif how == "抽屉":
        allowed = ("view", "members")
    elif how == "弹窗" or how == "页面":
        allowed = ("view",)
    else:
        allowed = ()
    for k in ("view", "members"):
        if k in allowed or step.get(k) is None:
            continue
        owner = "抽屉" if k == "members" else "抽屉/弹窗/页面"
        errors.append(_err_at(f"{spath}.{k}", "BAD_REPORT_SHAPE",
                              f"{k} 只在「{owner}」那一步上有意义（这一步是「{how}」），把它去掉"))
        return False
    ok = True
    if how in BOX_HOWS:
        # 视图与旧 members 并存时**以 view 为准**（§3.2 的读侧规则），所以这里不报错——
        # 面板写 view 时会顺手删掉 members，但手改 JSON 的定义不必为此被拒。
        ok = _validate_view(step, spath, page_index or {}, errors) and ok
    if how == "抽屉":
        ok = _validate_drawer(step, spath, source_id, comp_index, errors, comp_kind) and ok
    return ok


def _drill_dims_floor(ctype: str, comp: dict) -> int:
    """这个组件画出来**至少要几个维度**，也就是「最后 n 层只显示、不再可点」里的那个 n。

    六种二维图型要两根轴（`CHART_NEEDS[...]["dims"] == 2`），其余图与表只要一根。取的是**图型自己
    最低要几维**，不是组件当前声明了几维：声明了两维的矩形树图在尾部能退回一层平铺，桑基那种最低
    两维的到那儿只能停住（与 client 的 `drillDimsFloor` 同一口径，由 report-chart-types.spec.ts 钉住）。"""
    if ctype != "chart":
        return 1
    t = (comp.get("chart") or {}).get("type")
    if not isinstance(t, str):
        return 1
    return (CHART_NEEDS.get(t) or {}).get("dims", 1)


def _validate_levels_shape(drill: dict, dpath: str, model: dict, profile: dict,
                           errors: list[dict]) -> tuple[list[dict] | None, list[str], bool]:
    """**老定义**（裸 `levels`）的形状与名字校验，返回 `(steps, levels, names_ok)`。

    报错仍旧落在 `levels` 那几个指针上、错误码也一个字没改——线上那批定义全是这个形状，
    而作者（与 LLM）是按错误码自我纠正的，改码就等于让所有存量报错换一套说法。
    校验本身与步骤表那条**同源同判**：先按 §2.1 的升级规则归一化成步骤表，再逐级认名字。

    `names_ok` 为假时回的是 `steps=None`（名字都认不出，步内配置就无从谈起）**但 `levels` 照常
    返回**：级数上限与过滤条件预算与名字无关，老行为里它们照样报（那个 `ok` 只闸住轴那两条）。"""
    lpath = f"{dpath}.levels"
    levels = drill.get("levels")
    if not isinstance(levels, list):
        errors.append(_err_at(lpath, "BAD_REPORT_SHAPE",
                              'drill 要写 steps 数组，如 "steps": [{"from": "地区", "to": "城市"}]'
                              '（老的 "levels": ["地区", "城市"] 也照收）', got=levels))
        return None, [], False
    # 空数组与整个键省掉是同一件事。存下来只会让「这张卡片有没有阶梯」两个说法并存（表现层判的
    # 就是这个键在不在），而它一个行为都不改。
    if not levels:
        errors.append(_err_at(lpath, "BAD_REPORT_SHAPE", "levels 空着就等于没下钻，把这个键去掉"))
        return None, [], False
    if len(levels) > MAX_DRILL_LEVELS:
        errors.append(_err_at(lpath, "DRILL_TOO_MANY_LEVELS",
                              f"下钻阶梯最多 {MAX_DRILL_LEVELS} 级（cube 的行数是按级数乘上去的）",
                              got=len(levels), max=MAX_DRILL_LEVELS))
    bad = [i for i, x in enumerate(levels) if not isinstance(x, str) or not x.strip()]
    for i in bad:
        errors.append(_err_at(f"{lpath}[{i}]", "BAD_REPORT_SHAPE",
                              "每一级要写维度名（字符串）", got=levels[i]))
    if bad:
        return None, [], False
    # 每一级先各自成立（名字认得出、是维度不是度量），**再**谈与轴对齐：名字都还没认出来时，
    # 「与它对不上」只是噪音——一条错叠成两条，作者还得先猜哪条才是真错。
    names_ok = True
    for i, level in enumerate(levels):
        if not _validate_drill_level(level, f"{lpath}[{i}]", model, profile, errors):
            names_ok = False
    if not names_ok:
        return None, levels, False
    steps, _levels = _normalize_drill(drill)
    return steps, levels, True


def _validate_levels_against_axis(comp: dict, ctype: str, levels: list, lpath: str, names_ok: bool,
                                  model: dict, profile: dict, errors: list[dict]):
    """阶梯（**派生值**）与轴的关系 + 过滤条件预算。

    这两条看到的一律是 `levels`，**不管定义写的是哪种形状**：cube 的阶梯、`drillGrain`、
    字节布局看到的也是它（§2 第 4 条）——所以它们不是定义层的规矩，是**物化层**的，
    也就没有必要在步骤表那条路上重写一遍。

    `names_ok` 只闸住「与轴对不上」那两条：名字都还没认出来时，说「与它对不上」只是噪音
    （一条错叠成两条，作者还得先猜哪条才是真错）。过滤条件预算与名字无关——它是纯粹按级数算的，
    老行为里一直照报，所以这里也不闸。级数上限则在各自那条路上就报过了（老形状报在 `levels` 上、
    步骤表报在 `steps` 上），不在这里重复。"""
    query = comp["data"]["query"]
    dims = [d for d in (query.get("dimensions") or [])]
    # 比「是不是同一根轴」要问语义层，而语义层把维度按表分家：`订单日期月` 与
    # `{column: 订单日期, transform: month}` 是同一根轴这件事只有这张表的条目说得清。落在哪张表
    # 由 `query.sheet` 决定——走 plan 用的同一个 `resolve_sheet`，别自己再判一次「不带 sheet 打在哪」。
    sheet_model, _sheet, _phys = resolve_sheet(query.get("sheet"), model, profile)
    if sheet_model is not None:
        axis_dims = sheet_model.get("dimensions") or []
    else:
        # 表都没落上（plan 那边已经报过 UNKNOWN_SHEET 了）就把几张表摊平着找：只影响报错文案
        # 会举出哪个名字，不影响判据。
        axis_dims = [d for s in (model.get("sheets") or []) for d in (s.get("dimensions") or [])]
    n = _drill_dims_floor(ctype, comp)
    # 画在轴上的那几维就是「当前走到的层」，所以阶梯的头几项必须是**同一根轴**（`_axis_id`
    # 而不是字面相等，理由见它那段）。
    #
    # 维度连 n 个都不到时，「与轴对齐」无从谈起：下钻锁的是**轴上某个维度的取值**，一个维度都
    # 没有的卡片（KPI 之所以不能发起下钻就是这个道理）锁出来的是一条值为 undefined 的过滤条件，
    # 数字看着还是好的。二维图型缺维度已经由 `CHART_NEEDS_DIMS` 报在 dimensions 上了，别叠第二条。
    if names_ok and len(dims) < n:
        t = (comp.get("chart") or {}).get("type")
        if not (ctype == "chart" and (CHART_NEEDS.get(t) or {}).get("dims")):
            errors.append(_err_at(lpath, "DRILL_LEVEL_MISMATCH",
                                  f"这张卡片只有 {len(dims)} 个维度，阶梯的前 {n} 项没有轴可以对齐"
                                  "（下钻锁的是某个维度上的取值）",
                                  got=list(levels[:n]),
                                  expected=[_axis_name(d, axis_dims) for d in dims[:n]]))
    elif names_ok and ctype == "chart":
        # **图**：只画 `n` 个维度（二维图两个），不画出来的维度没有格子可点——所以那几维就是阶梯
        # 的头几项，逐位同一根轴。
        if ([_axis_id(x, axis_dims) for x in levels[:n]] != [_axis_id(d, axis_dims) for d in dims[:n]]):
            errors.append(_err_at(lpath, "DRILL_LEVEL_MISMATCH",
                                  f"阶梯的前 {n} 项要与 data.query.dimensions 的前 {n} 项是同一根轴"
                                  "（前几维已经画在轴上了）",
                                  got=list(levels[:n]),
                                  expected=[_axis_name(d, axis_dims) for d in dims[:n]]))
    elif names_ok and _axis_id(levels[0], axis_dims) not in {_axis_id(d, axis_dims) for d in dims}:
        # **表**（2026-09-26 用户：「解耦」）：表把每一维都画着，所以「下钻从哪一列开始」由作者挑
        # （`levels[0]`），与 `dimensions[0]` 是两件事。只要求它是**这张卡的某一维**——不是的话
        # 读者根本没有那一格可点，钻不动。
        # （`n` 对表恒为 1，所以这里只判头一项。）
        errors.append(_err_at(lpath, "DRILL_LEVEL_MISMATCH",
                              "阶梯的第一级要是这张卡片的某一维（读者得能点到它）",
                              got=list(levels[:1]),
                              expected=[_axis_name(d, axis_dims) for d in dims]))

    # 钻到最深一级时这条查询要带上的过滤条件数：原有那几条，加上路径上每一级各一条。末级那个 -1 是
    # 因为**第一级不产生过滤**——首维已经在 dimensions 里了，锁它只是把维度换成下一层。
    used = len(query.get("filters") or []) + len(levels) - 1
    if used > MAX_FILTERS:
        errors.append(_err_at(lpath, "DRILL_FILTER_BUDGET",
                              f"钻到最深一级时这条查询会有 {used} 个过滤条件，超过单条查询上限 {MAX_FILTERS}",
                              got=used, max=MAX_FILTERS, hint="把 query.filters 里用不上的条件去掉，或把阶梯改短"))


def _validate_drill(comp: dict, path: str, ctype: str, model: dict, profile: dict, errors: list[dict],
                    source_id=None, comp_index: dict | None = None,
                    page_index: dict | None = None, comp_kind: dict | None = None,
                    src_ctx: dict | None = None, src_ids: list[str] | None = None):
    """下钻（`component.drill`，**真源是 `steps` 这张步骤表**，`levels` 是它的派生视图）。

    设计见 `docs/REPORT-DRILL-MODES-PLAN.md` §2（形状）与 §5.7（校验）。老定义（裸 `levels` +
    组件级 `into`/`detail`）在**读边界**升级（§2.1），所以下面每一步看到的都是步骤表——
    两种形状走的是**同一段**校验，这正是「换真源 = 换一个访问器的实现」那句的落地。

    **必须显式校验**：`validate()` 从不遍历 `comp.keys()`（没有白名单，见 `_validate_text_style`），
    形状写错本来会一路静默穿过——而「静默」恰是这个功能最贵的失败模式（点下去锁成**另一个**取值，
    数字看着还是好的）。

    只在 `data.query` 已经 plan 通过之后跑（调用点就在 `_validate_binding` 后面）：query 自己的维度名
    都还错着的时候，再叠一条「阶梯与它对不上」只是噪音。
    """
    if ctype not in DRILL_TYPES:
        return      # 不能下钻的组件已经报过 BAD_DRILL，别再叠一条
    drill = comp.get("drill")
    if drill is None:
        return
    dpath = f"{path}.drill"
    if not isinstance(drill, dict):
        errors.append(_err_at(dpath, "BAD_REPORT_SHAPE",
                              "drill 要写对象（steps 一张步骤表）", got=type(drill).__name__))
        return

    # `steps` 只要是个**数组**就算数（哪怕是空数组）：真源优先，有它就不再拿 `levels` 兜底——
    # 两种形状混着写时谁说了算必须是确定的（与 `_normalize_drill` 同一条）。
    #
    # 写了、但不是数组：**当场拦下**，别退回 `levels` 那条老路。退回的话作者会看到一个指着
    # `…​.drill.levels` 的报错（他压根没写过这个键），更糟的是他若同时留着老 `levels`，
    # 那份老阶梯会**悄悄接管**——定义里明写着一张步骤表，跑起来的却是另一回事。
    raw_steps = drill.get("steps")
    by_steps = isinstance(raw_steps, list)
    if "steps" in drill and not by_steps:
        errors.append(_err_at(f"{dpath}.steps", "BAD_REPORT_SHAPE",
                              'steps 要写数组，如 "steps": [{"from": "地区", "to": "城市"}]',
                              got=raw_steps))
        return
    if by_steps:
        lpath = f"{dpath}.steps"
        steps, levels, names_ok = _validate_steps(drill, dpath, ctype, comp, model, profile, errors)
    else:
        lpath = f"{dpath}.levels"
        steps, levels, names_ok = _validate_levels_shape(drill, dpath, model, profile, errors)

    # 轴与预算走的是**派生出来的 levels**（两条形状同一处判断）。`levels` 空着说明形状都还没成形
    # （那几条各自已经报过了），此时谈不上轴与预算；名字没认出来时只报预算，轴那两条由 names_ok 闸住。
    if levels:
        _validate_levels_against_axis(comp, ctype, levels, lpath, names_ok, model, profile, errors)
    if steps is None:
        return

    index = comp_index or {}
    for i, step in enumerate(steps):
        # 报错要指回**作者真正写下这些键的那一层**：新形状是 `…​.steps[i]`；老形状只有一条裸阶梯，
        # 步内配置一律挂在 `drill` 那一层（老形状里也不可能再有链尾步——`detail` 2026-09-23 已废）。
        spath = f"{dpath}.steps[{i}]" if by_steps else dpath
        _validate_step_config(step, spath, comp, model, profile, source_id, index, errors,
                              page_index=page_index, comp_kind=comp_kind,
                              src_ctx=src_ctx, src_ids=src_ids)


def _validate_head(comp: dict, path: str, errors: list[dict]):
    """**卡片头**（大标题 / 小标题 / 对齐）——用户口径 2026-10-14：

    > irt 所有组件都要支持添加大标题小标题，而且还可以统一设置对齐方式

    🔴 **它与 `textStyle` / `kpiStyle` / `table` … 那一族相反**：那些「只对某一型有意义」、
    两个方向都拒；这一棵**每一型都认**（与 `fill` / `border` 同档）⇒ 这里**不判 ctype**，
    调用处也要挂在那几条 `continue` **之前**（挂后面就漏掉 text/image/filter 那几支）。

    三项都可缺省；**整棵不写 = 今天的样子**（老定义一字不改，不写迁移）。
    名字只认那三个、值只认字符串与三档对齐 —— 与 `_validate_text_style` 同一条口径。
    尺寸/位置/字号**都不在这里**：那是 client 各个面的画法的事，这里只管名字与取值合不合法。"""
    head = comp.get("head")
    if head is None:
        return
    hpath = f"{path}.head"
    if not isinstance(head, dict):
        errors.append(_err_at(hpath, "BAD_HEAD",
                              'head 要写对象（title / subtitle / align 三项都可缺省）', got=head))
        return
    if head.get("title") is not None and not isinstance(head["title"], str):
        errors.append(_err_at(f"{hpath}.title", "BAD_HEAD", "title 要写字符串", got=head.get("title")))
    if head.get("subtitle") is not None and not isinstance(head["subtitle"], str):
        errors.append(_err_at(f"{hpath}.subtitle", "BAD_HEAD", "subtitle 要写字符串", got=head.get("subtitle")))
    align = head.get("align")
    if align is not None and align not in TEXT_ALIGNS:
        errors.append(_err_at(f"{hpath}.align", "BAD_HEAD",
                              "align 只能是 " + "/".join(TEXT_ALIGNS), got=align, allowed=list(TEXT_ALIGNS)))


def _validate_text_style(comp: dict, path: str, errors: list[dict]):
    """文本块的档位/对齐/壳/富文本。

    **`validate()` 从不遍历 `comp.keys()`**（没有白名单），所以这棵子树不会因为「未知」被拒——
    但也**不会自动被校验**，形状得在这里自己写。五个键都可缺省，全缺省 = 整棵不写（默认档）。
    尺寸不在这里管：那是 client 的 report-text 的事，
    这里只认名字——与 `THEMES` 只管名字合不合法同一条口径。"""
    style = comp.get("textStyle")
    if style is None:
        return
    if not isinstance(style, dict):
        errors.append(_err_at(f"{path}.textStyle", "BAD_TEXT_STYLE",
                              "textStyle 要写对象（tier/align/valign/boxed/rich 五项都可缺省）",
                              got=type(style).__name__))
        return
    tier = style.get("tier")
    if tier is not None and tier not in TEXT_TIERS:
        errors.append(_err_at(f"{path}.textStyle.tier", "BAD_TEXT_STYLE",
                              "tier 只能是 body（正文）/subhead（小标题）/title（大标题）/note（说明）",
                              got=tier, allowed=list(TEXT_TIERS)))
    align = style.get("align")
    if align is not None and align not in TEXT_ALIGNS:
        errors.append(_err_at(f"{path}.textStyle.align", "BAD_TEXT_STYLE",
                              "align 只能是 left（左）/center（中）/right（右）",
                              got=align, allowed=list(TEXT_ALIGNS)))
    valign = style.get("valign")
    if valign is not None and valign not in TEXT_VALIGNS:
        errors.append(_err_at(f"{path}.textStyle.valign", "BAD_TEXT_STYLE",
                              "valign 只能是 top（顶）/middle（中）/bottom（底）",
                              got=valign, allowed=list(TEXT_VALIGNS)))
    boxed = style.get("boxed")
    if boxed is not None and not isinstance(boxed, bool):
        errors.append(_err_at(f"{path}.textStyle.boxed", "BAD_TEXT_STYLE",
                              "boxed 只能是布尔（要不要给文本块画卡片壳）",
                              got=type(boxed).__name__))
    # `rich`（§22.6）：**这一条不是样式校验，是协议开关的形状校验**。开着才有 `**` 与分段
    # 那套语义，所以形状写错（写成 `"true"` / `1`）的后果比别的键重——它会静默落到 `== True`
    # 那类真值判断上，作者看到的字与他想的不一样却查不出为什么。
    rich = style.get("rich")
    if rich is not None and not isinstance(rich, bool):
        errors.append(_err_at(f"{path}.textStyle.rich", "BAD_TEXT_STYLE",
                              "rich 只能是布尔（要不要按富文本解释 text：** 强调 + 换行分段）",
                              got=type(rich).__name__))


def _validate_filter_style(comp: dict, path: str, errors: list[dict]):
    """筛选器格子里那排控件的摆放（水平 / 垂直对齐）。

    与 `_validate_text_style` 同一个路子：`validate()` 从不遍历 `comp.keys()`，所以这棵子树
    不会因为「未知」被拒、也不会自动被校验，形状得在这里自己写。两个键都可缺省，全缺省 = 整棵不写。

    **取值表与文本块共用**（`TEXT_ALIGNS` / `TEXT_VALIGNS`）：两处要的本来就是同一对轴。
    不同的是**缺省**——文本缺省 `top`（贴着内容框上沿写），筛选器缺省 `middle`（那排控件本来就居中，
    见 client 的 `FILTER_VALIGN_DEFAULT`）；那件事归渲染面管，这里只管名字合不合法。"""
    style = comp.get("filterStyle")
    if style is None:
        return
    if not isinstance(style, dict):
        errors.append(_err_at(f"{path}.filterStyle", "BAD_FILTER_STYLE",
                              "filterStyle 要写对象（align / valign 两项都可缺省）",
                              got=type(style).__name__))
        return
    align = style.get("align")
    if align is not None and align not in TEXT_ALIGNS:
        errors.append(_err_at(f"{path}.filterStyle.align", "BAD_FILTER_STYLE",
                              "align 只能是 left（左）/center（中）/right（右）",
                              got=align, allowed=list(TEXT_ALIGNS)))
    valign = style.get("valign")
    if valign is not None and valign not in TEXT_VALIGNS:
        errors.append(_err_at(f"{path}.filterStyle.valign", "BAD_FILTER_STYLE",
                              "valign 只能是 top（顶）/middle（中）/bottom（底）",
                              got=valign, allowed=list(TEXT_VALIGNS)))


def _validate_kpi_style(comp: dict, path: str, errors: list[dict]):
    """指标卡的版面旋钮（`§22.9` S1–S3 + G1/G3/G4）。

    与 `_validate_text_style` 同一个路子：`validate()` 从不遍历 `comp.keys()`，所以这棵子树
    不会因为「未知」被拒、也不会自动被校验，形状得在这里自己写。七项都可缺省，
    **全缺省 = 加这个字段之前那张卡**（左对齐 / 垂直居中 / 13+28 / 堆叠 / 算出来的标签 /
    不画达成率 / 不画占比）。

    这里**不判语义**：`progress: true` 但对照那一档不是手填目标时「整行不画」（`§22.9` D4）、
    `share: true` 但这张卡没有分组维度时「整行不画」（占比恒 100%）都是渲染面的事，
    不是文档错——面板上那两句 hint 说清是哪一条不成立，而文档本身是合法的。"""
    style = comp.get("kpiStyle")
    if style is None:
        return
    if not isinstance(style, dict):
        errors.append(_err_at(f"{path}.kpiStyle", "BAD_KPI_STYLE",
                              "kpiStyle 要写对象（align/valign/tier/arrange/title/progress/share 七项都可缺省）",
                              got=type(style).__name__))
        return
    unknown = sorted(set(style) - KPI_STYLE_KEYS)
    if unknown:
        errors.append(_err_at(f"{path}.kpiStyle", "BAD_KPI_STYLE",
                              f"kpiStyle 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=sorted(KPI_STYLE_KEYS)))
    align = style.get("align")
    if align is not None and align not in TEXT_ALIGNS:
        errors.append(_err_at(f"{path}.kpiStyle.align", "BAD_KPI_STYLE",
                              "align 只能是 left（左）/center（中）/right（右）",
                              got=align, allowed=list(TEXT_ALIGNS)))
    valign = style.get("valign")
    if valign is not None and valign not in TEXT_VALIGNS:
        errors.append(_err_at(f"{path}.kpiStyle.valign", "BAD_KPI_STYLE",
                              "valign 只能是 top（顶）/middle（中）/bottom（底），摆的是整块"
                              "（标签 + 数值 + 达成率 + 迷你趋势）",
                              got=valign, allowed=list(TEXT_VALIGNS)))
    tier = style.get("tier")
    if tier is not None and tier not in KPI_TIERS:
        errors.append(_err_at(f"{path}.kpiStyle.tier", "BAD_KPI_STYLE",
                              "tier 只能是 note（说明）/body（正文）/subhead（小标题）/title（大标题）",
                              got=tier, allowed=list(KPI_TIERS)))
    arrange = style.get("arrange")
    if arrange is not None and arrange not in KPI_ARRANGES:
        errors.append(_err_at(f"{path}.kpiStyle.arrange", "BAD_KPI_STYLE",
                              "arrange 只能是 stack（标签在值上）/inline（两者同排）/valueOnly（只印值）",
                              got=arrange, allowed=list(KPI_ARRANGES)))
    title = style.get("title")
    if title is not None:
        if not isinstance(title, str) or not title.strip():
            errors.append(_err_at(f"{path}.kpiStyle.title", "BAD_KPI_STYLE",
                                  "kpiStyle.title 要写非空字符串（不写就用算出来的那个标签）",
                                  got=title))
        elif len(title) > MAX_KPI_TITLE:
            errors.append(_err_at(f"{path}.kpiStyle.title", "BAD_KPI_STYLE",
                                  f"kpiStyle.title 最多 {MAX_KPI_TITLE} 字", got=len(title)))
    progress = style.get("progress")
    if progress is not None and not isinstance(progress, bool):
        errors.append(_err_at(f"{path}.kpiStyle.progress", "BAD_KPI_STYLE",
                              "progress 只能是布尔（画不画「达成率 + 进度条」）",
                              got=type(progress).__name__))
    share = style.get("share")
    if share is not None and not isinstance(share, bool):
        errors.append(_err_at(f"{path}.kpiStyle.share", "BAD_KPI_STYLE",
                              "share 只能是布尔（画不画「占比」那一行读数）",
                              got=type(share).__name__))


# 认的四种图片格式。**只收位图**：SVG 是一份能带脚本的文档（`<script>`、`onload` 都写得进去），
# 而产物是要发给别人打开的——把一份可执行的 XML 嵌进去等于让分享页替作者跑一段代码。
# 与 client 的 `report-picture.IMAGE_MIMES` 逐字同值（靠 `report-picture.spec.ts` 抽本文件比对）。
IMAGE_MIMES = ("image/png", "image/jpeg", "image/gif", "image/webp")
IMAGE_FITS = ("contain", "cover", "fill")
IMAGE_KEYS = {"data", "fit", "alt"}
# 单张图的上限（**base64 之后的字节数**）与一份报表的图片张数。**两条都不是审美问题**：
# 定义会被 `file-versions/<fileId>/` 每一次快照复制一份，图片进定义就是进每一次历史。
# 与 client 的 `report-picture.MAX_IMAGE_B64` / `MAX_IMAGES` 同值（同一个镜像测试钉住）。
# **2026-09-24 定的 256 KB，2026-09-27 用户抬到 2 MB**（`REPORT-ENHANCEMENTS-PLAN.md` §22.7）：
# 256 KB 在真机上太紧（手机拍一张就超）。代价那一栏没变、只是变大了——2 MB × 8 张 = 16 MB/份定义，
# 用户明确接受、不加总量上限、张数照旧 8。
MAX_IMAGE_B64 = 2 * 1024 * 1024
MAX_IMAGES = 8
MAX_IMAGE_ALT = 120         # 替代文字的长度上限。它是一句替代说明，不是第二个标题


def _size_label(n: int) -> str:
    """上限那句话里那个数。**整 MB 就报 MB**：2 MB 写成「2048KB」读者要先做一次除法才知道那有多大，
    而用户下的那条指示本身就是「单张 2 MB」——文案跟指示用同一把尺（client 那一侧是
    `report-picture.imageLimitLabel`，两边同一个口径）。"""
    mb = n / (1024 * 1024)
    return f"{int(mb)} MB" if mb == int(mb) else f"{n // 1024} KB"


# 定义里那串 data URI 的**合法形状**：认得的四种格式之一 + 规规整整的一段 base64（允许 `=` 补位）。
# 空白、换行、别的字符一律不收——落盘这一侧只收一种形状，判据比读的那一侧严（见 client 的
# `imageSrcOf` 那段：读的时候要容忍别的工具编码出来的空白，写的时候不必）。
_IMAGE_DATA_RE = re.compile(r"^data:(image/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$")


def _validate_image(comp: dict, path: str, errors: list[dict]):
    """图片块（`component.image`：data / fit / alt，T7）。

    **图片以 data URI 进定义**（用户 2026-09-24 重申的那条不变量：产物是一份自足的单文件 HTML）。
    所以这一棵里最要紧的一条是：`data` 必须是 `data:image/…;base64,…`。写相对路径
    （`logo.png`）在分享页里 404、写外链（`https://…`）被产物那几条钉子直接毙掉——两种都得在
    落盘这一关就拦下，不能等到读者那边断图才发现。

    **`data` 是必填的**：图片块没有「占位」这一档（不像文本块有个 `FALLBACK_TEXT`），
    一张没有图的图片块是个永远画不出来的空盒子。面板根本不制造这种定义（选文件那一步取消掉就
    不放这张卡），手写 JSON 的一律在这儿驳回。

    **只有 image 认这一棵**：别的类型写它就是硬错（那一条在组件循环里判，与 `textStyle` 同一处），
    四个渲染面在别的类型上根本不读 `image`。"""
    cfg = comp.get("image")
    if cfg is None:
        errors.append(_err_at(f"{path}.image", "IMAGE_MISSING",
                              "图片块要写 image（data 是那串 data:image/…;base64）——没有图就不该有这一格",
                              hint="在右栏点「选图片」，从本机挑一张 png/jpg/gif/webp"))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.image", "BAD_IMAGE",
                              "image 要写对象（data 必填，fit / alt 可缺省）", got=cfg))
        return
    unknown = sorted(set(cfg) - IMAGE_KEYS)
    if unknown:
        errors.append(_err_at(f"{path}.image", "BAD_IMAGE",
                              f"image 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=sorted(IMAGE_KEYS)))

    data = cfg.get("data")
    if data is None:
        errors.append(_err_at(f"{path}.image.data", "IMAGE_MISSING",
                              "image.data 是那张图本身（data:image/…;base64,…），不能缺",
                              hint="在右栏点「选图片」，从本机挑一张 png/jpg/gif/webp"))
    elif not isinstance(data, str):
        errors.append(_err_at(f"{path}.image.data", "BAD_IMAGE",
                              "image.data 要写字符串（data URI）", got=type(data).__name__))
    elif not data.startswith("data:"):
        errors.append(_err_at(f"{path}.image.data", "IMAGE_DATA_URI",
                              "图片要写 data URI（data:image/png;base64,…）：相对路径在分享页里会 404，"
                              "外链在这份产物里根本取不到",
                              hint="在右栏点「选图片」重新挑一张——本机的文件会被读成 base64 写进定义",
                              got=data[:40]))
    else:
        m = _IMAGE_DATA_RE.match(data)
        if not m:
            errors.append(_err_at(f"{path}.image.data", "IMAGE_DATA_URI",
                                  "只认 data:image/png|jpeg|gif|webp;base64,… 这一种形状"
                                  "（SVG 是能带脚本的文档，不收）",
                                  allowed=[f"data:{mi};base64,…" for mi in IMAGE_MIMES],
                                  got=data[:40]))
        elif len(m.group(2)) > MAX_IMAGE_B64:
            errors.append(_err_at(f"{path}.image.data", "IMAGE_TOO_LARGE",
                                  f"单张图最大 {_size_label(MAX_IMAGE_B64)}（base64 之后）——"
                                  "图片存在定义里，定义会被每一次版本快照复制一份",
                                  got=len(m.group(2)), max=MAX_IMAGE_B64))

    fit = cfg.get("fit")
    if fit is not None and fit not in IMAGE_FITS:
        errors.append(_err_at(f"{path}.image.fit", "BAD_IMAGE",
                              "fit 只能是 contain（整张都在、留白）/cover（铺满、超出裁掉）"
                              "/fill（拉伸到正好）",
                              got=fit, allowed=list(IMAGE_FITS)))

    alt = cfg.get("alt")
    if alt is not None:
        if not isinstance(alt, str):
            errors.append(_err_at(f"{path}.image.alt", "BAD_IMAGE",
                                  "alt 要写字符串（替代文字）", got=type(alt).__name__))
        elif len(alt) > MAX_IMAGE_ALT:
            errors.append(_err_at(f"{path}.image.alt", "BAD_IMAGE",
                                  f"alt 最长 {MAX_IMAGE_ALT} 字（它是一句替代说明，不是第二个标题）",
                                  got=len(alt), max=MAX_IMAGE_ALT))


# --- 2026-10-13（第一百三十一轮）新加的那七种组件 -----------------------------------------
#
# 三族（与 client 的 `report-component-types.COMPONENT_KINDS` 同一套）：
#   · **版式件** `divider` / `heading` / `spacer`——**不取数**，只管版面。它们与
#     text/image/filter/panel 一样在组件循环里各自 `continue` 走掉，所以「取数组件才有的
#     东西混进来了」那一条由 `_reject_layout_keys` 一次拒干净（挂在那几支里就只管得住那一支）。
#   · **数据展示件** `progress` / `rank` / `metric_group`——取数，但**不发起下钻**
#     （`DRILL_TYPES` 里没有它们：名次/进度/指标组都不是「一个值可以钻进去」的东西）。
#   · **组合卡** `chart_table`——取数，上半张那个图型走**老的 `chart` 键**（见 office-client
#     里 `ReportChartTable` 那段说明：另开一个图型键等于把图型那整套判据复制一份）。
#
# 这里只判**取值形状**；「该怎么算」在 client 的 `report-extra.ts`（四个渲染面共用那一份判据）。
# 与 `_validate_kpi_style` 那条「这里不判语义」同一条分法——面板上配不出来的形状在这儿拦，
# 算得出来算不出来的事不在这儿管。
DIVIDER_DIRS = ("h", "v")
DIVIDER_LINES = ("solid", "dashed", "dotted")
MAX_DIVIDER_THICK = 8       # 再粗就不是分隔线了，是一条色块
PROGRESS_SHAPES = ("bar", "ring")
MAX_RANK_TOP = 50           # 与 client `report-extra.clampInt(r.top, 1, 50, 8)` 同一把尺
MAX_METRIC_COLS = 4         # 一格最多摆四个数，再多每个数就窄得印不下读数
CHART_TABLE_SPLIT = (20, 80)   # 图那半占几成高
MAX_CHART_TABLE_ROWS = 20


def _is_num(v) -> bool:
    """认「一个真的数」。**`bool` 要排除**——Python 里 `True` 是 `1`，`thick: true` 若不排
    就会静默当成 1px，而作者本意多半是「这条线要不要画」。`NaN`/`inf` 同理。"""
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _reject_layout_keys(comp: dict, path: str, subject: str, errors: list[dict]):
    """版式件（divider / heading / spacer）上「取数组件才有的东西」一次拒干净。

    这七个键的性质各不相同，但都是**在这一格上永远不会被读**的死字段：
    `data`/`format`/`numberFormats`/`dateFormats` 要一条查询才谈得上（版式件连查询都没有）；
    `drill`/`onClick`/`jump` 要「可点的取值」；`textStyle`/`filterStyle`/`image`/`kpiStyle` 是
    别的类型的专属长相；`compare`/`spark`/`table`/`chart`/`totals`/`subtotals` 同理。
    协议对未知键静默放行，不拦就没人发现——而它下次打开一定被误读成「配了没生效」。

    与 `_reject_format_keys` 同一个路子：**一处收口**，各版式件分支只管调它。"""
    for key, code, why in (
        ("data", "BAD_REPORT_SHAPE", "不取数"),
        ("format", "BAD_FORMAT", "不取数，条件格式无从作用"),
        ("numberFormats", "BAD_NUMBER_FORMAT", "不取数，没有数字可格式化"),
        ("dateFormats", "BAD_DATE_FORMAT", "不取数，没有日期可格式化"),
        ("drill", "BAD_DRILL", "上面没有可点的取值"),
        ("onClick", "BAD_ON_CLICK", "上面没有可点的格子"),
        ("jump", "BAD_JUMP", "上面没有可点的格子"),
        ("textStyle", "BAD_TEXT_STYLE", "textStyle 只对 text 组件有意义"),
        ("filterStyle", "BAD_FILTER_STYLE", "filterStyle 只对 filter 组件有意义"),
        ("image", "BAD_IMAGE", "image 只对 image 组件有意义"),
        ("kpiStyle", "BAD_KPI_STYLE", "kpiStyle 只对 kpi 组件有意义"),
        ("compare", "BAD_COMPARE", "compare 只对 compare / kpi 组件有意义"),
        ("spark", "BAD_SPARK", "spark 只对 kpi 组件有意义"),
        ("table", "BAD_TABLE", "table 只对 table 组件有意义"),
        ("chart", "BAD_CHART", "chart 只对 chart / chart_table 组件有意义"),
        ("totals", "BAD_TOTALS", "totals 只对 table 组件有意义"),
        ("subtotals", "BAD_TOTALS", "subtotals 只对 table 组件有意义"),
    ):
        if comp.get(key) is not None:
            errors.append(_err_at(f"{path}.{key}", code,
                                  f"{subject}{why}，把 {key} 去掉", got=comp.get(key)))


def _validate_divider(comp: dict, path: str, ctype: str, errors: list[dict]):
    """分隔线。三个键都可缺省——**一个都不写就是一条 1px 的横向实线**（那是最常见的用法，
    所以它也是缺省）。四个渲染面读的是 `report-extra.dividerSpecOf` 那一份判据。

    **只对 divider 有意义**（与 `textStyle` 同一套互斥语言）：长在别的类型上是个永远不生效的
    死字段。这一条与形状那一半同处判——挂错了类型连形状都不用看。"""
    cfg = comp.get("divider")
    if cfg is None:
        return
    if ctype != "divider":
        errors.append(_err_at(f"{path}.divider", "BAD_DIVIDER",
                              f"divider 只对 divider 组件有意义（{ctype} 上不是一条分隔线）",
                              got=ctype, allowed=["divider"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.divider", "BAD_DIVIDER",
                              "divider 要写对象（dir / line / thick 三项都可缺省，或整个键省掉）",
                              got=type(cfg).__name__))
        return
    unknown = sorted(set(cfg) - {"dir", "line", "thick"})
    if unknown:
        errors.append(_err_at(f"{path}.divider", "BAD_DIVIDER",
                              f"divider 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=["dir", "line", "thick"]))
    direction = cfg.get("dir")
    if direction is not None and direction not in DIVIDER_DIRS:
        errors.append(_err_at(f"{path}.divider.dir", "BAD_DIVIDER",
                              "dir 只能是 h（横）/v（竖）", got=direction,
                              allowed=list(DIVIDER_DIRS)))
    line = cfg.get("line")
    if line is not None and line not in DIVIDER_LINES:
        errors.append(_err_at(f"{path}.divider.line", "BAD_DIVIDER",
                              "line 只能是 solid（实线）/dashed（虚线）/dotted（点线）",
                              got=line, allowed=list(DIVIDER_LINES)))
    thick = cfg.get("thick")
    if thick is not None and not _is_num(thick):
        errors.append(_err_at(f"{path}.divider.thick", "BAD_DIVIDER",
                              "thick 要写数字（线宽，像素）", got=thick))
    elif thick is not None and not (1 <= thick <= MAX_DIVIDER_THICK):
        errors.append(_err_at(f"{path}.divider.thick", "BAD_DIVIDER",
                              f"thick 在 1–{MAX_DIVIDER_THICK} 之间（再粗就不是分隔线了）",
                              got=thick, max=MAX_DIVIDER_THICK))


def _validate_heading(comp: dict, path: str, ctype: str, errors: list[dict]):
    """标题条。`text` 支持 `{{变量}}` 插值（与文本块同一个渲染器），所以这里**不判语义**,
    只判它是不是一句话。`bar` 缺省**出**（左边那道主色竖条就是这个组件的辨识度），
    `rule` 缺省**不出**（底下那条通栏细线一画，标题就像换页了）。只对 `heading` 有意义。"""
    cfg = comp.get("heading")
    if cfg is None:
        return
    if ctype != "heading":
        errors.append(_err_at(f"{path}.heading", "BAD_HEADING",
                              f"heading 只对 heading 组件有意义（{ctype} 不是标题条）",
                              got=ctype, allowed=["heading"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.heading", "BAD_HEADING",
                              "heading 要写对象（text / bar / rule / align 四项都可缺省）",
                              got=type(cfg).__name__))
        return
    unknown = sorted(set(cfg) - {"text", "bar", "rule", "align"})
    if unknown:
        errors.append(_err_at(f"{path}.heading", "BAD_HEADING",
                              f"heading 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=["text", "bar", "rule", "align"]))
    text = cfg.get("text")
    if text is not None and not isinstance(text, str):
        errors.append(_err_at(f"{path}.heading.text", "BAD_HEADING",
                              "heading.text 要写字符串（可以带 {{变量}}）", got=text))
    elif isinstance(text, str) and len(text) > MAX_KPI_TITLE:
        errors.append(_err_at(f"{path}.heading.text", "BAD_HEADING",
                              f"heading.text 最多 {MAX_KPI_TITLE} 字（它是一行标题，不是一段正文）",
                              got=len(text), max=MAX_KPI_TITLE))
    for key in ("bar", "rule"):
        val = cfg.get(key)
        if val is not None and not isinstance(val, bool):
            errors.append(_err_at(f"{path}.heading.{key}", "BAD_HEADING",
                                  f"heading.{key} 要写 true / false", got=val))
    align = cfg.get("align")
    if align is not None and align not in TEXT_ALIGNS:
        errors.append(_err_at(f"{path}.heading.align", "BAD_HEADING",
                              "align 只能是 left（左）/center（中）/right（右）",
                              got=align, allowed=list(TEXT_ALIGNS)))


def _validate_progress(comp: dict, path: str, ctype: str, errors: list[dict]):
    """进度。三个键都可缺省（条 / 满格 100 / 不画目标线）。只对 `progress` 有意义。

    **`max` 收正数、`target` 收任意有限数**：`max <= 0` 在渲染侧被顶回 100（分母 0 的条恒空，
    那是「看着像坏了」而不是「数据如此」，见 `report-extra.progressSpecOf`），所以这一档
    **落盘就拒**——让它在面板上当场改，而不是留一个静默被改写过的值。`target` 可以是 0 或负数
    （预算类的目标本来就可能为 0），也可以超过 `max`（目标定得比满格还高是常事）。"""
    cfg = comp.get("progress")
    if cfg is None:
        return
    if ctype != "progress":
        errors.append(_err_at(f"{path}.progress", "BAD_PROGRESS",
                              f"progress 只对 progress 组件有意义（{ctype} 上不是一条进度）",
                              got=ctype, allowed=["progress"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.progress", "BAD_PROGRESS",
                              "progress 要写对象（shape / max / target 三项都可缺省）",
                              got=type(cfg).__name__))
        return
    unknown = sorted(set(cfg) - {"shape", "max", "target"})
    if unknown:
        errors.append(_err_at(f"{path}.progress", "BAD_PROGRESS",
                              f"progress 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=["shape", "max", "target"]))
    shape = cfg.get("shape")
    if shape is not None and shape not in PROGRESS_SHAPES:
        errors.append(_err_at(f"{path}.progress.shape", "BAD_PROGRESS",
                              "shape 只能是 bar（条）/ring（环）", got=shape,
                              allowed=list(PROGRESS_SHAPES)))
    max_v = cfg.get("max")
    if max_v is not None and not _is_num(max_v):
        errors.append(_err_at(f"{path}.progress.max", "BAD_PROGRESS",
                              "max 要写数字（满格值）", got=max_v))
    elif max_v is not None and max_v <= 0:
        errors.append(_err_at(f"{path}.progress.max", "BAD_PROGRESS",
                              "max 要写正数（它是分母，0 会让条恒空——那是「看着像坏了」）",
                              got=max_v))
    target = cfg.get("target")
    if target is not None and not _is_num(target):
        errors.append(_err_at(f"{path}.progress.target", "BAD_PROGRESS",
                              "target 要写数字（达标线）", got=target))


def _validate_rank(comp: dict, path: str, ctype: str, errors: list[dict]):
    """排行。`top` 是**画几名**，与查询那个「前 N」无关（`query.topN` 是取数时截行，
    这里是画之前的再排一次——两件事，见 `report-extra.rankSpecOf`）。只对 `rank` 有意义。"""
    cfg = comp.get("rank")
    if cfg is None:
        return
    if ctype != "rank":
        errors.append(_err_at(f"{path}.rank", "BAD_RANK",
                              f"rank 只对 rank 组件有意义（{ctype} 上不是一张排行榜）",
                              got=ctype, allowed=["rank"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.rank", "BAD_RANK",
                              "rank 要写对象（top / bar 两项都可缺省）", got=type(cfg).__name__))
        return
    unknown = sorted(set(cfg) - {"top", "bar"})
    if unknown:
        errors.append(_err_at(f"{path}.rank", "BAD_RANK",
                              f"rank 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=["top", "bar"]))
    top = cfg.get("top")
    if top is not None and not _is_num(top):
        errors.append(_err_at(f"{path}.rank.top", "BAD_RANK",
                              "top 要写数字（画前几名）", got=top))
    elif top is not None and not (1 <= top <= MAX_RANK_TOP):
        errors.append(_err_at(f"{path}.rank.top", "BAD_RANK",
                              f"top 在 1–{MAX_RANK_TOP} 之间", got=top, max=MAX_RANK_TOP))
    bar = cfg.get("bar")
    if bar is not None and not isinstance(bar, bool):
        errors.append(_err_at(f"{path}.rank.bar", "BAD_RANK",
                              "bar 要写 true / false（每行那条底色条）", got=bar))


def _validate_metric_group(comp: dict, path: str, ctype: str, errors: list[dict]):
    """指标组。摆几个数**不在这里定**——查询里有几个度量就摆几个（`want.measures = 3` 只管
    新建时默认给几个），少摆一个是不出声的丢数据，所以这个键只管「一行摆几个」。
    只对 `metric_group` 有意义。"""
    cfg = comp.get("metricGroup")
    if cfg is None:
        return
    if ctype != "metric_group":
        errors.append(_err_at(f"{path}.metricGroup", "BAD_METRIC_GROUP",
                              f"metricGroup 只对 metric_group 组件有意义（{ctype} 上不是一组数）",
                              got=ctype, allowed=["metric_group"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.metricGroup", "BAD_METRIC_GROUP",
                              "metricGroup 要写对象（cols / label 两项都可缺省）",
                              got=type(cfg).__name__))
        return
    unknown = sorted(set(cfg) - {"cols", "label"})
    if unknown:
        errors.append(_err_at(f"{path}.metricGroup", "BAD_METRIC_GROUP",
                              f"metricGroup 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=["cols", "label"]))
    cols = cfg.get("cols")
    if cols is not None and not _is_num(cols):
        errors.append(_err_at(f"{path}.metricGroup.cols", "BAD_METRIC_GROUP",
                              "cols 要写数字（一行摆几个）", got=cols))
    elif cols is not None and not (1 <= cols <= MAX_METRIC_COLS):
        errors.append(_err_at(f"{path}.metricGroup.cols", "BAD_METRIC_GROUP",
                              f"cols 在 1–{MAX_METRIC_COLS} 之间", got=cols,
                              max=MAX_METRIC_COLS))
    label = cfg.get("label")
    if label is not None and not isinstance(label, bool):
        errors.append(_err_at(f"{path}.metricGroup.label", "BAD_METRIC_GROUP",
                              "label 要写 true / false（每个数上面那行标签）", got=label))


def _validate_chart_table(comp: dict, path: str, ctype: str, errors: list[dict]):
    """图表 + 明细表。两个数都是**怎么分上下**；图型走老的 `chart` 键（那条由
    `_validate_chart` 管，这里不重复判）。只对 `chart_table` 有意义。"""
    cfg = comp.get("chartTable")
    if cfg is None:
        return
    if ctype != "chart_table":
        errors.append(_err_at(f"{path}.chartTable", "BAD_CHART_TABLE",
                              f"chartTable 只对 chart_table 组件有意义（{ctype} 没有明细表那一半）",
                              got=ctype, allowed=["chart_table"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.chartTable", "BAD_CHART_TABLE",
                              "chartTable 要写对象（split / rows 两项都可缺省）",
                              got=type(cfg).__name__))
        return
    unknown = sorted(set(cfg) - {"split", "rows"})
    if unknown:
        errors.append(_err_at(f"{path}.chartTable", "BAD_CHART_TABLE",
                              f"chartTable 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=["split", "rows"]))
    lo, hi = CHART_TABLE_SPLIT
    split = cfg.get("split")
    if split is not None and not _is_num(split):
        errors.append(_err_at(f"{path}.chartTable.split", "BAD_CHART_TABLE",
                              "split 要写数字（图占几成高）", got=split))
    elif split is not None and not (lo <= split <= hi):
        errors.append(_err_at(f"{path}.chartTable.split", "BAD_CHART_TABLE",
                              f"split 在 {lo}–{hi} 之间（两头都是「另一半没地方了」）",
                              got=split, allowed=[lo, hi]))
    rows = cfg.get("rows")
    if rows is not None and not _is_num(rows):
        errors.append(_err_at(f"{path}.chartTable.rows", "BAD_CHART_TABLE",
                              "rows 要写数字（明细最多几行）", got=rows))
    elif rows is not None and not (1 <= rows <= MAX_CHART_TABLE_ROWS):
        errors.append(_err_at(f"{path}.chartTable.rows", "BAD_CHART_TABLE",
                              f"rows 在 1–{MAX_CHART_TABLE_ROWS} 之间", got=rows,
                              max=MAX_CHART_TABLE_ROWS))


def _validate_format(comp: dict, path: str, ctype: str, planned: dict, errors: list[dict]):
    """条件格式（§17 V2）的形状与列引用。**规则由 LLM 声明**：哪一列是「环比增长」只有它知道；
    至于用什么颜色，由各渲染面按主题算——**取色的真相源在 client 的 `report-format.ts`**，
    五个面都从它那儿拿（sidecar 一个面都不画：从前那半句「xlsx 的 `_column_styles`」跟着
    Excel 出口一起没了）。

    这里只管这几件确定性的事：形状、`gte` 递减 / `at` 递增、`col` 真的存在且是数值列、
    图标名与数据条颜色的闭集、以及**只有表格认得那两档**（`bar`/`icon`）。

    **不判**「哪一列的条该跟哪一列比」这种口径问题：数据条的归一域是整列（各渲染面在
    `columnStyles` 里统一取全列，不是「这一面画得出的那几行」），那是渲染面之间的一致性问题，
    写在 client 那侧（`report-format.ts` 文件头），协议这一层看不见。"""
    fmt = comp.get("format")
    if fmt is None:
        return
    if not isinstance(fmt, list):
        errors.append(_err_at(f"{path}.format", "BAD_FORMAT", "format 要写数组（每条一个规则对象）",
                              got=type(fmt).__name__))
        return
    if len(fmt) > MAX_FORMAT_RULES:
        errors.append(_err_at(f"{path}.format", "FORMAT_RANGE",
                              f"一个组件最多 {MAX_FORMAT_RULES} 条条件格式，收到 {len(fmt)}"))
    cols = {c.get("name"): c.get("role") for c in (planned.get("columns") or [])}

    for i, rule in enumerate(fmt[:MAX_FORMAT_RULES]):
        rpath = f"{path}.format[{i}]"
        if not isinstance(rule, dict):
            errors.append(_err_at(rpath, "BAD_FORMAT", "每条规则要是对象"))
            continue
        kind = rule.get("kind")
        if kind not in FORMAT_KINDS:
            errors.append(_err_at(f"{rpath}.kind", "BAD_FORMAT",
                                  "kind 只能是 sign（正负着色）/threshold（阈值区间）/scale（色阶）"
                                  "/bar（数据条）/icon（图标集）",
                                  got=kind, allowed=sorted(FORMAT_KINDS)))
            continue

        if kind in FORMAT_TABLE_KINDS and ctype != "table":
            # 报完接着往下判（`col` 那几条同样有意义），不 `continue`——一次把话说完，好一轮改完。
            errors.append(_err_at(f"{rpath}.kind", "FORMAT_ON_NON_TABLE",
                                  f"{kind} 只画在表格的格子里：图表没有格子，KPI 只有一格"
                                  "（一格上的「列内最值归一」恒等于半条，与色阶在 KPI 上退化成"
                                  "中点色是同一件事）",
                                  got=kind, allowed=["table"]))

        col = rule.get("col")
        if ctype == "kpi":
            if col is not None:
                errors.append(_err_at(f"{rpath}.col", "BAD_FORMAT",
                                      "kpi 只有一个指标，规则不写 col（写了也无从判断作用在哪一列）"))
        elif not isinstance(col, str) or not col.strip():
            errors.append(_err_at(f"{rpath}.col", "BAD_FORMAT",
                                  "table/chart/compare 的规则要写 col：table 与 chart 写这个组件"
                                  " query 输出的列名，compare 写 cur/base/diff/pct 四个保留列键之一"))
        elif ctype == "compare" and col in COMPARE_FORMAT_COLS:
            # **对比卡的保留列键**（§22.10 G4）：走到这里说明 `col` 是那四档之一，所以不必再查
            # 输出列（它们本来就不是列名），也就不必判维度——这四个键各自对应一格现算的值。
            # 只剩一件事：这张卡只有阈值那一档认得（理由见 `COMPARE_FORMAT_KIND` 那段）。
            if kind != COMPARE_FORMAT_KIND:
                errors.append(_err_at(f"{rpath}.kind", "FORMAT_COMPARE_KIND",
                                      f"对比卡上只有 {COMPARE_FORMAT_KIND}（阈值）这一档：色阶与"
                                      "数据条要一整列的定义域，而这张卡的四个值列是一格一个数现算的；"
                                      "符号档只看正负，而差额的正负已经有「涨跌口径」在说",
                                      got=kind, allowed=[COMPARE_FORMAT_KIND]))
        elif col not in cols:
            errors.append(_err_at(f"{rpath}.col", "UNKNOWN_COLUMN",
                                  f"列「{col}」不在这个组件的输出列里（只写 query 里用到的维度/指标名）",
                                  available=sorted(cols)))
        elif cols[col] == "dimension":
            # 判据是**列的形态**（是不是数值列），不是「聚合过没有」——所以明细没有例外：明细的
            # 数值列在 `query_dsl.plan` 里报的就是 `measure`，这一条自然放过金额列、挡下订单号。
            # 措辞按「数值列」而不按「指标列」：明细表里一个指标都没有，而这里同样会报出来。
            errors.append(_err_at(f"{rpath}.col", "FORMAT_COL_NOT_MEASURE",
                                  f"「{col}」不是数值列，数值着色对它没有意义，请选数值列",
                                  available=sorted(k for k, v in cols.items() if v != "dimension")))

        if kind == "bar":
            # 这三样是**别的档的键**：留着不读就是「配了没反应」。色阶当年留了一个没人读的
            # `steps`（面板在那一档上还在编它），这里不跟着松——新加的两档没有历史包袱。
            for stray in ("steps", "iconSteps", "else"):
                if rule.get(stray) is not None:
                    errors.append(_err_at(f"{rpath}.{stray}", "BAD_FORMAT",
                                          f"bar 不读 {stray}（数据条只按列内最值归一，没有档位）"))
            color = rule.get("color")
            if color is not None and (not isinstance(color, str) or not BAR_COLOR_RE.match(color)):
                errors.append(_err_at(f"{rpath}.color", "BAD_FORMAT",
                                      "color 只认 #rrggbb（六位十六进制，如 #4f7cff）——别的写法"
                                      "会被浏览器静默丢掉",
                                      got=color))
            continue

        if kind == "icon":
            for stray in ("steps", "else", "color"):
                if rule.get(stray) is not None:
                    extra = "（图标集的档位写在 iconSteps 里，每一档是 {at, icon}）" if stray == "steps" else ""
                    errors.append(_err_at(f"{rpath}.{stray}", "BAD_FORMAT", f"icon 不读 {stray}{extra}"))
            steps = rule.get("iconSteps")
            if not isinstance(steps, list) or not steps:
                errors.append(_err_at(f"{rpath}.iconSteps", "BAD_FORMAT",
                                      'icon 要写 iconSteps：[{"at": 0, "icon": "down"}, …]，'
                                      "按 at 从小到大"))
                continue
            if len(steps) > MAX_ICON_STEPS:
                errors.append(_err_at(f"{rpath}.iconSteps", "FORMAT_RANGE",
                                      f"一格里最多 {MAX_ICON_STEPS} 档（再多就认不出来了）",
                                      got=len(steps), max=MAX_ICON_STEPS))
            last = None
            for si, st in enumerate(steps):
                spath = f"{rpath}.iconSteps[{si}]"
                if not isinstance(st, dict):
                    errors.append(_err_at(spath, "BAD_FORMAT", "每一档要是对象 {at, icon}"))
                    continue
                at = st.get("at")
                if not isinstance(at, (int, float)) or isinstance(at, bool):
                    errors.append(_err_at(f"{spath}.at", "BAD_FORMAT",
                                          "at 要是数字（本格数值 ≥ at 即命中那一档）", got=at))
                    continue
                if st.get("icon") not in FORMAT_ICONS:
                    errors.append(_err_at(f"{spath}.icon", "BAD_FORMAT",
                                          "icon 只能是 up/flat/down/dot/warn（内联 SVG 的闭集五个）",
                                          got=st.get("icon"), allowed=sorted(FORMAT_ICONS)))
                if last is not None and at <= last:
                    errors.append(_err_at(f"{spath}.at", "FORMAT_RANGE",
                                          f"iconSteps 要按 at 严格递增（上一档 {last}，这一档 {at}）"
                                          "——同档或写反了会命中错档，不是「也能用」"))
                last = at
            continue

        if kind != "threshold":
            continue
        steps = rule.get("steps")
        if not isinstance(steps, list) or not steps:
            errors.append(_err_at(f"{rpath}.steps", "BAD_FORMAT",
                                  'threshold 要写 steps：[{"gte": 90, "tone": "good"}, …]，按 gte 从大到小'))
        else:
            last = None
            for si, st in enumerate(steps):
                spath = f"{rpath}.steps[{si}]"
                if not isinstance(st, dict):
                    errors.append(_err_at(spath, "BAD_FORMAT", "每一档要是对象 {gte, tone}"))
                    continue
                gte = st.get("gte")
                if not isinstance(gte, (int, float)) or isinstance(gte, bool):
                    errors.append(_err_at(f"{spath}.gte", "BAD_FORMAT", "gte 要是数字", got=gte))
                    continue
                if st.get("tone") not in FORMAT_TONES:
                    errors.append(_err_at(f"{spath}.tone", "BAD_FORMAT", "tone 只能是 good/warn/bad",
                                          got=st.get("tone"), allowed=sorted(FORMAT_TONES)))
                if last is not None and gte >= last:
                    errors.append(_err_at(f"{spath}.gte", "FORMAT_RANGE",
                                          f"steps 要按 gte 严格递减（上一档 {last}，这一档 {gte}）"
                                          "——写反了会命中错档，不是「也能用」"))
                last = gte
        if rule.get("else") is not None and rule.get("else") not in FORMAT_TONES:
            errors.append(_err_at(f"{rpath}.else", "BAD_FORMAT", "else 只能是 good/warn/bad",
                                  got=rule.get("else"), allowed=sorted(FORMAT_TONES)))


def _unit_of_format(rule: dict) -> str:
    """一条数字格式里的**单位** —— 只给「一个名字管一片区域」的地方用（图表轴名那道闸）。

    取法与 client 的 `report-format.unitOfFormat` **同一套**（那边是本尊，这里跟着走）：只写模板的
    从**数字段之后**那几笔字面量里认（`#,##0 万元` ⇒ `万元`，而 `¥#,##0` 那种前缀一个都不算），
    `%` 不算单位（它自己就说明这是比例）。两边漂了的表现是「面板上存得下、保存却拒」——
    与 `CHART_UNIT_TYPES` 那份镜像同一个道理（那份由 spec 钉着，这一处靠这条注释）。

    老定义里还留着 `unit` 的（客户端读入时才会折，sidecar 偶尔会直接吃到盘上那份原文）：
    照收，显式写的赢。"""
    unit = rule.get("unit")
    if isinstance(unit, str) and unit.strip():
        return unit.strip()
    tpl = rule.get("template")
    if not isinstance(tpl, str) or not tpl.strip():
        return ""
    sec = tpl.split(";")[0]
    hi = -1
    for i, ch in enumerate(sec):
        if ch in "0#,.":
            hi = i
    if hi < 0:
        return ""
    return sec[hi + 1:].replace("%", "").strip()


def _validate_number_formats(comp: dict, path: str, ctype: str, planned: dict, errors: list[dict]):
    """数字格式（`component.numberFormats`）：这一个数印成什么文本。

    与 `_validate_format` **同形**（数组 + `col`），所以校验码、右栏编辑器、提示词句式都是照抄的
    ——两者正交：`format` 管颜色，这里管文本，可以同时作用在同一列上。

    这里只管三件确定性的事：形状、`col` 存在且是度量列、以及**模板本身能不能用**
    （非空、不含 `{`/`}`/换行、不太长）。另外一条归类在图表上：模板末尾带单位的，只有
    `CHART_UNIT_TYPES` 里那些图型放得下（见 `_unit_of_format`）。

    **这是本模块第二处白名单**（另一处是 `chart.style`），理由同 `_validate_chart_style`：
    键拼错（`decimal`）只表现为「屏幕上没变化」，不报错的失败最难查。"""
    fmt = comp.get("numberFormats")
    if fmt is None:
        return
    if not isinstance(fmt, list):
        errors.append(_err_at(f"{path}.numberFormats", "BAD_NUMBER_FORMAT",
                              "numberFormats 要写数组（每条一个 {col, template} 对象）",
                              got=type(fmt).__name__))
        return
    if len(fmt) > MAX_NUMBER_FORMATS:
        errors.append(_err_at(f"{path}.numberFormats", "NUMBER_FORMAT_RANGE",
                              f"一个组件最多 {MAX_NUMBER_FORMATS} 条数字格式，收到 {len(fmt)}"))
    cols = {c.get("name"): c.get("role") for c in (planned.get("columns") or [])}
    seen: set = set()

    for i, rule in enumerate(fmt[:MAX_NUMBER_FORMATS]):
        rpath = f"{path}.numberFormats[{i}]"
        if not isinstance(rule, dict):
            errors.append(_err_at(rpath, "BAD_NUMBER_FORMAT", "每一条要是对象"))
            continue

        unknown = sorted(set(rule) - NUMBER_FORMAT_KEYS)
        if unknown:
            errors.append(_err_at(rpath, "BAD_NUMBER_FORMAT",
                                  f"认不出 {'/'.join(unknown)}（写错的话屏幕上不会有任何变化），"
                                  f"能写的是 {'/'.join(sorted(NUMBER_FORMAT_KEYS))}",
                                  got=unknown, allowed=sorted(NUMBER_FORMAT_KEYS)))

        col = rule.get("col")
        if ctype == "report":
            # 报表级那一份（`report.numberFormats`，2026-10-16）：**col 不校验** —— 它没有
            # 「这一件的输出列」可比（那支调用方给的是空 planned），语义是「按列名的缺省」；
            # 而**没写 `col` 的那一条更是有意的**：那是「全篇缺省」，所有数值列都吃它。
            pass
        elif ctype == "kpi":
            if col is not None:
                errors.append(_err_at(f"{rpath}.col", "BAD_NUMBER_FORMAT",
                                      "kpi 只有一个指标，格式不写 col（写了也无从判断作用在哪一列）"))
            elif seen:
                # 没有 col 就没有「哪一列」这个键，第二条只会在 `numberFormatOf` 里永远找不到而静默不生效
                errors.append(_err_at(rpath, "BAD_NUMBER_FORMAT",
                                      "kpi 只有一个指标，数字格式只写一条（多的那条不会生效）"))
            seen.add("")
        elif not isinstance(col, str) or not col.strip():
            errors.append(_err_at(f"{rpath}.col", "BAD_NUMBER_FORMAT",
                                  "table/chart 的格式要写 col（就用这个组件 query 输出的列名）"))
        elif col not in cols:
            errors.append(_err_at(f"{rpath}.col", "UNKNOWN_COLUMN",
                                  f"列「{col}」不在这个组件的输出列里（只写 query 里用到的维度/指标名）",
                                  available=sorted(cols)))
        elif cols[col] == "dimension":
            # 与 `_validate_format` 那一条同一套：判据是列的形态，明细没有例外（明细的数值列
            # 报 `measure`）。措辞也说「数值列」——明细表里没有指标。
            errors.append(_err_at(f"{rpath}.col", "FORMAT_COL_NOT_MEASURE",
                                  f"「{col}」不是数值列，数字格式对它没有意义，请选数值列",
                                  available=sorted(k for k, v in cols.items() if v != "dimension")))
        else:
            # 同一列两条：两条都生效的话「谁都算对、结果看顺序」，而顺序是不确定的（各面遍历方式不同）
            if col in seen:
                errors.append(_err_at(f"{rpath}.col", "BAD_NUMBER_FORMAT",
                                      f"列「{col}」写了不止一条数字格式，把它们合成一条"))
            seen.add(col)

        tpl = rule.get("template")
        if tpl is not None:
            # **模板**（2026-10-17）：它就是画在格子里 / 轴名上 / hover 那一行的文本。
            # `{` `}` 与换行**必须拦** —— chart 的 tooltip 是 ECharts 的字符串模板（`{a0}: {c0}`），
            # 撞上就把 tooltip 弄坏（与 `unit` 当年那三条同源）。长度是排版取舍，不是安全边界。
            if not isinstance(tpl, str) or not tpl.strip():
                errors.append(_err_at(f"{rpath}.template", "BAD_NUMBER_FORMAT",
                                      'template 要写非空字符串，如 "#,##0.00 元"（不要的整个键去掉）', got=tpl))
            elif any(ch in tpl for ch in "{}") or chr(10) in tpl or chr(13) in tpl:
                errors.append(_err_at(f"{rpath}.template", "BAD_NUMBER_FORMAT",
                                      "template 不能含 { } 或换行（它会被拼进图表模板与单元格，"
                                      "这两个字符会把模板弄坏）", got=tpl))
            elif len(tpl) > 40:
                errors.append(_err_at(f"{rpath}.template", "NUMBER_FORMAT_RANGE",
                                      "template 最长 40 个字（画在格子里/轴名上，再长就压住内容了）",
                                      got=tpl, need=40))

        if ctype == "chart":
            # **这道闸看的是「模板末尾有没有单位」**（2026-10-17 起 `unit` 那个键没了，
            # 单位改住在模板的字面量里 —— 见 `_unit_of_format`）。原来它拒两样东西：
            # `decimals`（数值轴刻度的小数位是 ECharts 自己算的）与 `percent`（会改数值本身）。
            # 现在小数位落到了**图上 hover 那一行**（产物 runtime 给 tooltip 换了个函数版
            # formatter，见 `hoverFormatJs`）⇒ 只剩「单位放不放得下」这一条，判据与当年 `unit`
            # 那一条逐字同源：轴名/标签上没地方写单位的图型，末尾别挂单位。
            ctype_ = (comp.get("chart") or {}).get("type")
            if _unit_of_format(rule) and ctype_ in CHART_TYPES and ctype_ not in CHART_UNIT_TYPES:
                errors.append(_err_at(rpath, "NUMBER_FORMAT_ON_CHART",
                                      f"{ctype_} 上没地方显示单位（它没有数值轴，也没有常在的数值读数），"
                                      "把模板末尾那几笔单位去掉",
                                      got=ctype_, allowed=sorted(CHART_UNIT_TYPES)))


def _validate_date_formats(comp: dict, path: str, ctype: str, planned: dict, errors: list[dict]):
    """日期列的显示格式（`component.dateFormats`）：这一个日期印成什么文本。

    **与 `numberFormats` 并列而不是扩它**：那边的一个条目管的是「几位小数、什么单位」，
    对一个日期列它只能报 `FORMAT_COL_NOT_MEASURE`（日期是维度列）。两条规则各管一种列，
    交叉的场景（同一天既想按日期印又想按数字印）不存在。

    这里管四件确定性的事：形状与条数、`pattern` 的闭集、`col` 在输出列里、`col` 确实是日期列。
    最后一条的判据是 **`plan` 输出的 `dateLike`**（`query_dsl.dim_entry_sql` 的第 4 项，
    底下是 `semantic.is_date_like`：**看值不看列名**）——不用「列名叫『日期』/『月份』」这种猜法：
    一张表里叫「月份」的列可能存的是 `"2026-09"` 也可能是 `"9月"`，后者按日期印会原样吐回来，
    正是「面板上给得出、存下去没反应」那类最难查的失败。

    **与 `_validate_format` / `_validate_number_formats` 同一个位置调用**（都要 plan）：
    形状那一半本可以放在那两条 `continue` 之前，但这里只在组件已经绑上源、plan 成功之后才有意义
    ——提前判的话，一份「源还没选」的半成品报表会同时收到「没数据源」与一堆格式错。

    这里**不判**「kpi 不写 col」那种面板纪律：kpi 只有一个值，写不写 `col` 都落回同一条
    （`dateFormatOf(comp)` 取的就是那条没写 `col` 的），写了的照样生效，所以不是错。"""
    fmt = comp.get("dateFormats")
    if fmt is None:
        return
    if not isinstance(fmt, list):
        errors.append(_err_at(f"{path}.dateFormats", "BAD_DATE_FORMAT",
                              "dateFormats 要写数组（每条一个 {col, pattern} 对象）",
                              got=type(fmt).__name__))
        return
    if len(fmt) > MAX_NUMBER_FORMATS:
        errors.append(_err_at(f"{path}.dateFormats", "TOO_MANY_FORMATS",
                              f"一个组件最多 {MAX_NUMBER_FORMATS} 条日期格式，收到 {len(fmt)}"
                              "（与数字格式同一个上限：一列一条显示口径）"))
    if ctype == "chart":
        errors.append(_err_at(f"{path}.dateFormats", "DATE_FORMAT_ON_CHART",
                              "图表上没有哪一处印得出这个值：横轴的标签由 ECharts 自己格式化，"
                              "我们的字符串模板够不着（与 `numberFormats` 在图上只认 unit 同一个理由）。"
                              "要把日期轴改成别的样子，改那条 query 的维度粒度，或用表格/KPI 卡片"))
        return
    cols = {c.get("name"): c.get("role") for c in (planned.get("columns") or [])}
    # `plan` 只在为真时写 `dateLike`，所以这里读的是**同一个判据**（不是近似）
    date_cols = {c.get("name") for c in (planned.get("columns") or []) if c.get("dateLike")}
    num_cols = {r.get("col") for r in (comp.get("numberFormats") or [])
                if isinstance(r, dict) and isinstance(r.get("col"), str)}
    seen: set = set()

    for i, rule in enumerate(fmt[:MAX_NUMBER_FORMATS]):
        rpath = f"{path}.dateFormats[{i}]"
        if not isinstance(rule, dict):
            errors.append(_err_at(rpath, "BAD_DATE_FORMAT", "每一条要是对象"))
            continue

        unknown = sorted(set(rule) - DATE_FORMAT_KEYS)
        if unknown:
            errors.append(_err_at(rpath, "BAD_DATE_FORMAT",
                                  f"认不出 {'/'.join(unknown)}（写错的话屏幕上不会有任何变化），"
                                  f"能写的是 {'/'.join(sorted(DATE_FORMAT_KEYS))}",
                                  got=unknown, allowed=sorted(DATE_FORMAT_KEYS)))

        col = rule.get("col")
        if col is not None and (not isinstance(col, str) or not col.strip()):
            errors.append(_err_at(f"{rpath}.col", "BAD_DATE_FORMAT",
                                  "col 要写非空字符串，或整个键去掉（kpi 只有一个值，不写 col）",
                                  got=col))
        elif isinstance(col, str) and col not in cols:
            errors.append(_err_at(f"{rpath}.col", "UNKNOWN_COLUMN",
                                  f"列「{col}」不在这个组件的输出列里（只写 query 里用到的维度名）",
                                  available=sorted(cols)))
        elif isinstance(col, str) and col not in date_cols:
            errors.append(_err_at(f"{rpath}.col", "FORMAT_COL_NOT_DATE",
                                  f"「{col}」不是日期列，日期格式对它没有意义（它是个"
                                  f"{cols.get(col)}列，印出来只会把原值原样吐回去）",
                                  available=sorted(date_cols)))
        elif isinstance(col, str) and col in num_cols:
            # 同一天既按日期印又按数字印：两条都生效的话谁说了算是不确定的（渲染面按声明分派、
            # 日期优先，那就等于那条数字格式静默失效）。**当场拒**，别让它看着像生效了
            errors.append(_err_at(f"{rpath}.col", "FORMAT_COL_CONFLICT",
                                  f"列「{col}」同时写了数字格式与日期格式，两者只能留一条"
                                  "（日期列不该有数字格式）", got=col))
        elif isinstance(col, str):
            if col in seen:
                errors.append(_err_at(f"{rpath}.col", "BAD_DATE_FORMAT",
                                      f"列「{col}」写了不止一条日期格式，把它们合成一条"))
            seen.add(col)

        pattern = rule.get("pattern")
        if pattern not in DATE_PATTERNS:
            errors.append(_err_at(f"{rpath}.pattern", "BAD_DATE_PATTERN",
                                  "pattern 要从这几个里挑一个（**闭集**：任意格式串要五面各实现"
                                  "一遍解析器，而日期格式是各家各说各话的重灾区）",
                                  got=pattern, allowed=list(DATE_PATTERNS)))


MAX_HAVING = 5              # `having` 最多几条（一列一条，与别的「一条一格」同量级）
MAX_TOPN = 500              # 「前 N」的 N 上限。500 是「明显写错了」的量级，不是画得下的量级


def _validate_measure_filter(comp: dict, path: str, ctype: str, planned: dict, errors: list[dict]):
    """归并之后的两个算子（A3）：`query.topN`（前 N 组）与 `query.having`（度量筛选）。

    **两个都写在 `data.query` 上、而不是组件上**：它们改的是**这份取数**的结果集，
    与 `dimensions`/`measures`/`filters` 同一层（`DatasetQuerySpec` 的注释里写着同一条理由：
    读这份 query 的有五处，放组件上每一处都得先做一次「组件 → query」的翻译）。

    这里管五件确定性的事：
    - `measure` 必须是**本卡 `measures` 之一**（`UNKNOWN_MEASURE`）。判据是 `plan` 的输出列，
      取其中的度量列——**不是**「这个名字在语义层里存在」：一个语义度量写了但没进这张卡的
      `measures`，归并层根本算不出它，那个 Top-N 会静默退化成「这张表没排序」。
    - `n` 是 1..`MAX_TOPN` 的整数、`order` ∈ {desc, asc}（`BAD_TOPN`）；
    - `having` 每条 `{measure, op, value}` 的形状、条数 ≤ `MAX_HAVING`、`value` 是有限数
      （`BAD_HAVING`）；
    - **`having` / `topN` 与 `totals`（表尾合计）、`having` 与 `subtotals` 互斥**。理由是一条
      口径而不是一条 bug：这三个算子里前两个**筛掉/截掉的行不进表尾**，于是「合计」底下那行
      是筛后的数、而读者没法从表面看出这一点。一期不给「两个口径同时存在」的机会，比在提示词
      与面板上解释它便宜。小计那一档多一条：`cubeSubtotalsFor` 是**按掩码**重归并的，
      它不知道 `having`——留着它会出现「上面三行的和与下面那行的和不相等」的表。
    - 两个键的**形状**（对象 / 数组）。

    「开着没有」的判据是**键在不在**（`is not None`），与 `_validate_pivot` 那条互斥（小计）
    同一把尺子：面板只写 `true`、关掉时整个键删掉，`false` 只可能来自手改的 JSON——那种时候多报一次
    比漏报一次好（拦下来的代价是重存一次，漏过去的代价是一张读者看不出问题的表）。

    **不判「明细表不能写」**：明细表的 `measures` 必须为空（`query_dsl` 的
    `DETAIL_HAS_MEASURES`），而这两个算子的 `measure` 必须是本卡度量——两条合起来已经把它
    挡在门外了，再写一条 `DETAIL_NO_TOPN` 只是同一个结论的第二种说法。"""
    top = (comp.get("data") or {}).get("query") if isinstance(comp.get("data"), dict) else None
    if not isinstance(top, dict):
        return
    top_n = top.get("topN")
    having = top.get("having")
    if top_n is None and having is None:
        return

    measures = [c.get("name") for c in (planned.get("columns") or []) if c.get("role") != "dimension"]
    qpath = f"{path}.data.query"

    if having is not None:
        for key, code, why in (("totals", "HAVING_WITH_TOTALS",
                                "度量筛选筛掉的行不进表尾合计，那一行就成了「筛后合计」——"
                                "与读者看到的明细不是一个口径"),
                               ("subtotals", "HAVING_WITH_SUBTOTALS",
                                "小计是按掩码重归并的（它不知道度量筛选），"
                                "留着会出现「上面几行的和与下面那行的和不相等」的表")):
            if comp.get(key) is not None:
                errors.append(_err_at(f"{path}.{key}", code,
                                      f"开了「指标筛选」就不能再开{why}",
                                      hint="两个只能留一个：要么去掉度量筛选，要么关掉它"))
    if top_n is not None and comp.get("totals") is not None:
        errors.append(_err_at(f"{path}.totals", "TOPN_WITH_TOTALS",
                              "「只看前 N」截掉的那些组不进表尾合计，那一行是全表的合计而"
                              "明细只有 N 行——读者没法知道底下那个数是谁的合计",
                              hint="两个只能留一个：要么去掉「只看前 N」，要么关掉合计"))

    if top_n is not None:
        if not isinstance(top_n, dict):
            errors.append(_err_at(f"{qpath}.topN", "BAD_TOPN",
                                  "topN 要写对象 {measure, n, order}",
                                  got=type(top_n).__name__))
        else:
            unknown = sorted(set(top_n) - TOPN_KEYS)
            if unknown:
                errors.append(_err_at(f"{qpath}.topN", "BAD_TOPN",
                                      f"认不出 {'/'.join(unknown)}（写错的话屏幕上不会有任何变化）",
                                      got=unknown, allowed=sorted(TOPN_KEYS)))
            m = top_n.get("measure")
            if not isinstance(m, str) or not m.strip():
                errors.append(_err_at(f"{qpath}.topN.measure", "BAD_TOPN",
                                      "topN 要写按哪个指标排（measure）", got=m))
            elif m not in measures:
                errors.append(_err_at(f"{qpath}.topN.measure", "UNKNOWN_MEASURE",
                                      f"「{m}」不是这个组件的指标（排序要拿本卡的指标列去排）",
                                      available=measures))
            n = top_n.get("n")
            if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= MAX_TOPN:
                errors.append(_err_at(f"{qpath}.topN.n", "BAD_TOPN",
                                      f"「前 N」的 N 要 1..{MAX_TOPN} 的整数", got=n,
                                      max=MAX_TOPN))
            order = top_n.get("order")
            if order is not None and order not in ("desc", "asc"):
                errors.append(_err_at(f"{qpath}.topN.order", "BAD_TOPN",
                                      "order 只有两档：desc（前 N，缺省）/ asc（最差的 N 个）",
                                      got=order, allowed=["desc", "asc"]))

    if having is not None:
        if not isinstance(having, list) or not having:
            errors.append(_err_at(f"{qpath}.having", "BAD_HAVING",
                                  "having 要写数组（每条一个 {measure, op, value}）",
                                  got=type(having).__name__))
            return
        if len(having) > MAX_HAVING:
            errors.append(_err_at(f"{qpath}.having", "BAD_HAVING",
                                  f"最多 {MAX_HAVING} 条度量筛选，收到 {len(having)}",
                                  max=MAX_HAVING))
        for i, rule in enumerate(having[:MAX_HAVING]):
            rpath = f"{qpath}.having[{i}]"
            if not isinstance(rule, dict):
                errors.append(_err_at(rpath, "BAD_HAVING", "每一条要是对象"))
                continue
            unknown = sorted(set(rule) - HAVING_KEYS)
            if unknown:
                errors.append(_err_at(rpath, "BAD_HAVING",
                                      f"认不出 {'/'.join(unknown)}（写错的话屏幕上不会有任何变化）",
                                      got=unknown, allowed=sorted(HAVING_KEYS)))
            m = rule.get("measure")
            if not isinstance(m, str) or not m.strip():
                errors.append(_err_at(f"{rpath}.measure", "BAD_HAVING",
                                      "having 要写筛哪个指标（measure）", got=m))
            elif m not in measures:
                errors.append(_err_at(f"{rpath}.measure", "UNKNOWN_MEASURE",
                                      f"「{m}」不是这个组件的指标（度量筛选筛的是本卡的指标列）",
                                      available=measures))
            if rule.get("op") not in HAVING_OPS:
                errors.append(_err_at(f"{rpath}.op", "BAD_HAVING",
                                      "op 要从这六个里挑一个（**与 filters 同一套比较算子**，"
                                      "只是这里比的是聚合之后的数）",
                                      got=rule.get("op"), allowed=list(HAVING_OPS)))
            v = rule.get("value")
            # `bool` 是 `int` 的子类，`True` 混进来会变成「大于 1」——当场拦掉
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                errors.append(_err_at(f"{rpath}.value", "BAD_HAVING",
                                      "value 要写一个数（度量筛选比的是聚合之后的数值）", got=v))


def _reject_format_keys(comp: dict, path: str, subject: str, errors: list[dict]):
    """不取数的组件上那两个「显示格式」键的互斥（filter / text / image / panel）。

    两个键都靠 `plan` 给的列角色才校验得了，而这四类组件根本没有查询——它们在上面的分支里
    各自 `continue` 走了，不进下面那条绑定路径，于是键会**静默穿过**（不报错的死键最难查，
    见 `_validate_text_style` 同一条理由）。

    四处各写一遍必然漏一处（A5 加第二个键时就是四处一起要改），所以收在这里。
    `subject` 是「它是什么/有什么」那半句。"""
    for key, code, kind in (("numberFormats", "BAD_NUMBER_FORMAT", "数字"),
                            ("dateFormats", "BAD_DATE_FORMAT", "日期")):
        if comp.get(key) is not None:
            errors.append(_err_at(f"{path}.{key}", code,
                                  f"{subject}，没有{kind}可格式化，把 {key} 去掉"))


def _validate_totals(comp: dict, path: str, ctype: str, errors: list[dict]):
    """表尾合计 / 分组小计这两个开关（`component.totals` / `component.subtotals`）。

    **只有 table 有意义**：kpi 只有一个数（它本身就是合计）、图表的合计该是另一条系列、text/filter
    根本不取数。别的类型写了就是硬错——不是「不生效」，而是这个键在那些组件上到底该是什么意思
    谁都说不清，留着它下次打开必然被误读。

    两个开关都是布尔；**维度不够时不拒**（`totals` 要 ≥1 个分组维度、`subtotals` 要 ≥2 个）
    ——AI 写一次就驳回整份报表，代价远大于一个不生效的开关。渲染侧按同一条判据抑制（既不查库
    也不画），面板把这个开关置灰并说明原因，人看得见。所以这里**只**判类型与布尔性，不判维度数：
    那要 plan 给的列角色，而它的结论与渲染侧那三处（`totalsRow`/`totalsSpecOf`/`cubeTotalsFor`）
    本来就是同一条，多一处校验只会多一个「谁说了算」。"""
    for key in ("totals", "subtotals"):
        val = comp.get(key)
        if val is None:
            continue
        if not isinstance(val, bool):
            errors.append(_err_at(f"{path}.{key}", "BAD_TOTALS",
                                  f"{key} 只能是 true 或 false", got=val))
        elif ctype != "table":
            errors.append(_err_at(f"{path}.{key}", "BAD_TOTALS",
                                  f"{key} 只对 table 有意义（{ctype} 上没有「表尾」这个概念）",
                                  got=ctype))


def _validate_table_mode(comp: dict, path: str, ctype: str, errors: list[dict]):
    """`query.mode` 与它**连带的三条排斥**（T5 明细表）。与 `_validate_totals` 同一处调用：
    那两条 `continue`（text/filter）之前，否则这两个类型上混进来的 `mode` 没人拦。

    三件事，每一件都是「留着就是一份读起来像真的、其实不是」的定义：
    - `mode` **只有 table 认**：kpi 一个数、chart 的轴要聚合、text/filter 不取数——明细对它们
      没有意义，写了就是个死字段（协议对未知键静默放行，不拦就没人发现）；
    - 明细 + `totals`/`subtotals`：整张表就是原始行，没有「合计那一行」可加（`DETAIL_NO_TOTALS`）；
    - 明细 + `drill`：下钻走的是 cube 的行轴，而明细卡**根本进不了 cube**（`report_cube` 那条
      「明细卡不进物化数据」）——留着它，读者点下去什么都不会发生。

    `format` / `numberFormats` **不在这里拒**：它们在明细态照样讲得通（原始列也能上色、也能定
    小数位）。两个格式器也**没有为明细放宽什么**——那两条检查问的是「这一列是不是数值列」，
    而明细的数值列在 `query_dsl.plan` 里报的就是 `measure`（见那段注释）。"""
    mode = None
    q = (comp.get("data") or {}).get("query") if isinstance(comp.get("data"), dict) else None
    if isinstance(q, dict):
        mode = q.get("mode")
    if mode is None:
        return
    if ctype != "table":
        errors.append(_err_at(f"{path}.data.query.mode", "MODE_NOT_TABLE",
                              f"只有 table 有「明细」这一档（{ctype} 上它不是「不聚合」，是没有意义）",
                              got=ctype))
        return
    if mode != "detail":
        # 别的取值由 `query_dsl.plan` 报（`BAD_QUERY_MODE`），这里不重复判一遍
        return
    for key in ("totals", "subtotals"):
        if comp.get(key) is not None:
            errors.append(_err_at(f"{path}.{key}", "DETAIL_NO_TOTALS",
                                  f"明细表没有「{key}」这一行（它出的是原始行，本来就没有表尾）"))
    if comp.get("drill") is not None:
        errors.append(_err_at(f"{path}.drill", "DETAIL_NO_DRILL",
                              "明细表不能下钻：下钻走的是物化数据的行轴，而明细卡不进物化数据",
                              hint="要下钻就把这张表的形态切回「汇总」"))


TABLE_KEYS = {"columns", "frozen", "frozenRight", "search", "pageSize", "pivot", "height"}
TABLE_COL_KEYS = {"w", "hidden"}
MIN_COL_W = 24              # 列宽下限（像素）。再窄连表头那两个字都排不下，拖到这儿就该停手
MAX_COL_W = 2000            # 列宽上限。一页 12 栏栅格最宽也就一千出头，两千是「明显写错了」的量级


def _validate_table(comp: dict, path: str, ctype: str, errors: list[dict]):
    """表格的显示选项（`component.table`：列宽 / 列显隐 / 冻结列 / 表内搜索，T6）——**与 plan 无关的那一半**。

    「列名对不对」「是不是全藏了」那两条要 plan 给的输出列，所以它们在 `_validate_table_columns` 里
    （与 `_validate_compare` / `_validate_compare_measure` 同一套分法）。这一半与 `_validate_totals` /
    `_validate_table_mode` / `_validate_compare` 同一处调用：text/filter 两条 `continue` **之前**——
    挂在后面判，这两个类型上混进来的 `table` 就没人拦了。

    **与 `query.mode` 是两件事，键也因此分在两个地方**：`mode` 管「怎么取值」（聚合还是原始行），
    这一棵管「怎么显示」——同一份取数结果，显示选项改的是它怎么摆出来。

    **只有 table 认这一棵**：kpi 只有一个数、chart 没有列宽、compare 的列是它自己拼的、
    text/filter 不取数。别的类型写了就是硬错——留着它下次打开必然被误读，而协议对未知键静默放行。

    **这是本模块第四处白名单**（前三处是 `chart.style` / `numberFormats` / `compare`），理由一样：
    写错的键（`width`、`frozenColumn`）不报错，只表现为「面板里配了、屏幕上看不见」。

    两件不判的事，各自有理由：
    - **`frozen` 大于列数**：四个渲染面一律 `min(frozen, 列数)` 夹一次，写大了退化成「全都冻住」，
      是个自洽的结果；为此驳回整份报表不划算。
    - **`hidden` 与 `numberFormats`/`format` 撞车**：藏起来的列不上色、不格式化，本来就是「不显示」，
      没有自相矛盾可言。"""
    cfg = comp.get("table")
    if cfg is None:
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.table", "BAD_TABLE",
                              "table 要写对象（columns / frozen / search 三格都可缺省）", got=cfg))
        return
    if ctype == "chart_table":
        # 2026-10-17：组合卡只认 `height`（下半张表也要能「适应内容」）。列宽 / 冻结 / 搜索 /
        # 分页 / 透视仍然只属于明细表——那些在组合卡上要么说不清指哪一半，要么根本没有那一半。
        extra = sorted(set(cfg) - {"height"})
        if extra:
            errors.append(_err_at(f"{path}.table", "BAD_TABLE",
                                  f"chart_table 上的 table 只认 height（收到 {'/'.join(extra)}）；"
                                  "列宽 / 冻结列 / 搜索 / 分页 / 透视只对明细表有意义",
                                  got=extra, allowed=["height"]))
            return
    elif ctype != "table":
        errors.append(_err_at(f"{path}.table", "BAD_TABLE",
                              f"table 只对 table 组件有意义（{ctype} 上没有列宽与冻结列这回事）",
                              got=ctype))
        return
    unknown = sorted(set(cfg) - TABLE_KEYS)
    if unknown:
        errors.append(_err_at(f"{path}.table", "BAD_TABLE",
                              f"table 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=sorted(TABLE_KEYS)))

    cols = cfg.get("columns")
    if cols is not None:
        if not isinstance(cols, dict):
            errors.append(_err_at(f"{path}.table.columns", "BAD_TABLE",
                                  'columns 要写对象（键是输出列名，值是 {"w": 像素, "hidden": true}）',
                                  got=cols))
        else:
            for name in sorted(cols):
                cpath = f"{path}.table.columns.{name}"
                one = cols[name]
                if not isinstance(one, dict):
                    errors.append(_err_at(cpath, "BAD_TABLE",
                                          "每一列要写对象（w 是像素宽、hidden 是是否隐藏）", got=one))
                    continue
                bad = sorted(set(one) - TABLE_COL_KEYS)
                if bad:
                    errors.append(_err_at(cpath, "BAD_TABLE",
                                          f"认不出 {'/'.join(bad)}（写错的话屏幕上不会有任何变化）",
                                          got=bad, allowed=sorted(TABLE_COL_KEYS)))
                w = one.get("w")
                if w is not None:
                    # `w != w` 是 NaN（JSON 里写不出来，但内存里的定义可以）
                    if isinstance(w, bool) or not isinstance(w, (int, float)) or w != w:
                        errors.append(_err_at(f"{cpath}.w", "BAD_TABLE",
                                              "w 要写一个数（像素宽，作者在画布上拖出来的）", got=w))
                    elif not MIN_COL_W <= w <= MAX_COL_W:
                        errors.append(_err_at(f"{cpath}.w", "TABLE_COL_W_RANGE",
                                              f"w 要 {MIN_COL_W}..{MAX_COL_W} 之间的像素宽"
                                              "（再窄排不下表头，再宽一页也放不下）", got=w))
                hid = one.get("hidden")
                if hid is not None and not isinstance(hid, bool):
                    errors.append(_err_at(f"{cpath}.hidden", "BAD_TABLE",
                                          "hidden 只能是 true 或 false（要显示就把这一格删掉）", got=hid))

    frozen = cfg.get("frozen")
    if frozen is not None and (not _int(frozen) or frozen < 0):
        errors.append(_err_at(f"{path}.table.frozen", "BAD_TABLE",
                              "frozen 要写非负整数（前 n 列冻住；不冻就把它删掉）", got=frozen))
    # **右边**冻几列（`frozenRight`，2026-09-26）：与 `frozen` 同一条形状判据。
    # 「两边加起来会不会吃光可滚的列」**不在这一趟判**：那要按输出列数算，而列数在这一层
    # 还不知道（`_validate_table_columns` 那边才有）——渲染侧一律 `min(frozenRight, 行轴列数 −
    # frozen)` 夹一次，写大了退化成「右边全冻住」，与 `frozen` 写大了同一种兜法。
    frozen_right = cfg.get("frozenRight")
    if frozen_right is not None and (not _int(frozen_right) or frozen_right < 0):
        errors.append(_err_at(f"{path}.table.frozenRight", "BAD_TABLE",
                              "frozenRight 要写非负整数（后 n 列冻住；不冻就把它删掉）", got=frozen_right))

    search = cfg.get("search")
    if search is not None and not isinstance(search, bool):
        errors.append(_err_at(f"{path}.table.search", "BAD_TABLE",
                              "search 只能是 true 或 false", got=search))

    # **每页几行**（`pageSize`，2026-09-26 用户：「右侧面板支持设置每页条数」）。
    # 范围与客户端那两颗常量（`MIN_PAGE_SIZE` / `MAX_PAGE_SIZE`，5..200）同一套。
    # **这里拒、不夹**：夹是渲染侧的兜底（`pageSizeOf`），而「面板上写着 500、产物里按 200 出」
    # 那种事与其让作者自己发现，不如保存时就说明白——与列宽那条 `TABLE_COL_W_RANGE` 同一个姿态
    # （两边各判一次，各自的理由是「让面板永远不产生非法值」与「让手改 JSON 的人当场知道」）。
    page_size = cfg.get("pageSize")
    if page_size is not None and (not _int(page_size) or not (5 <= page_size <= 200)):
        errors.append(_err_at(f"{path}.table.pageSize", "BAD_TABLE",
                              "pageSize 要写 5 到 200 之间的整数（每页几行；用缺省就把它删掉）",
                              got=page_size))

    # **高度怎么定**（2026-10-17：「固定高度 / 适应内容」）。`fixed` 是缺省，写不写都一样；
    # 只收这两个值——认不出的词会让渲染侧静默按固定处理，作者以为配了「适应内容」却没生效。
    height = cfg.get("height")
    if height is not None and height not in ("fixed", "content"):
        errors.append(_err_at(f"{path}.table.height", "BAD_TABLE",
                              'height 只能是 "fixed" 或 "content"',
                              got=height))

    # 透视（A2）：`pivot` 是**列轴取哪一维**（行轴是其余的维度）。这里只判三件与 plan 无关的：
    # 形状、以及它与合计/小计那两条互斥。「这个名字在不在输出列里」「维度够不够两根轴」要 plan
    # 给的列角色，在 `_validate_table_columns` 里。`ctype != "table"` 上面已经挡掉并 return 了
    # （那条 `BAD_TABLE` 就是「透视只对表有意义」的说法），不再单独报一条。
    pivot = cfg.get("pivot")
    if pivot is not None:
        if not isinstance(pivot, str) or not pivot.strip():
            errors.append(_err_at(f"{path}.table.pivot", "BAD_PIVOT",
                                  "pivot 要写一个维度名（`query.dimensions` 里的哪一个当列轴）",
                                  got=pivot))
        else:
            # **小计摆不进透视表**，不是「不生效」而是那个数无处安放：小计只按第一个维度聚合，
            # 列轴那一维没有它的位置。渲染侧（`report-cell.pivotValues`）照样把这个键摘掉兜底，
            # 但那是给手改过的 JSON 用的——真从这条路走过来的定义当场报，作者才知道要二选一。
            #
            # **合计不在这一条里**（§22.2）：同一颗开关在透视形状下指的就是「最右那一组列合计」，
            # 那个数有地方摆（去掉列轴那一维再归并/再查一次，见 `cubePivotTotalsFor` /
            # `pivotTotalsSpecOf`）。从前这里报 `PIVOT_WITH_TOTALS`，是「平面表那份合计」摆不进去
            # ——现在那个形状根本不生成，判据改成「有列轴就不算平面表」（`wantsTotals`）。
            if comp.get("subtotals") is not None:
                errors.append(_err_at(f"{path}.subtotals", "PIVOT_WITH_SUBTOTALS",
                                      "透视表不能同时开「subtotals」：小计只按行轴那一维聚合，"
                                      "列轴那一维没有它的位置",
                                      hint="透视与小计二选一"))


def _validate_table_columns(comp: dict, path: str, planned: dict, errors: list[dict]):
    """`component.table.columns` 里那两件**只有 plan 说得出**的事：列名在不在输出列里、是不是全藏了。
    透视（`table.pivot`）那两件同理，也在这里（同一份 `planned` 的列清单）。

    两处都算「静默走样」而不是「无害的死字段」，所以当场报：
    - **未知列名**：它连是哪个列都指不出来（多半是把指标名写成了查询里的别名），留着既不生效果，
      又让面板上那排勾选框少一格；
    - **全藏**：一张只剩表头的空表看起来像「这份数据一行都没有」。渲染侧的兜底是「全藏就当没配」
      （见 `report-cell.visibleTableValues`），两处口径相反时屏幕与导出会各说各话。

    「列名在不在」用**空清单不判**的规矩：计划本身没出列时（查询那一侧已经报过了），逐个列名报
    「不在输出列里」是拿一份空清单当判据，只会把 AI 引去改一处本来没错的配置。

    **`pivot` 拿的是输出列里那个维度**（不是 `query.dimensions` 的原样写法）：渲染侧认的就是
    plan 出来的列名（`report-cell.pivotValues` 逐字比 `columns[].name`），这里跟着它判才有意义
    ——按 `query.dimensions` 判的话，带粒度的那种写法（`{column, transform}`）会出现「校验过了、
    屏幕上一列都没折」的静默状态。"""
    cfg = comp.get("table")
    if not isinstance(cfg, dict):
        return
    colnames = [n for n in (c.get("name") for c in (planned.get("columns") or [])) if isinstance(n, str)]
    known = set(colnames)
    pivot = cfg.get("pivot")
    if isinstance(pivot, str) and pivot.strip():
        # 维度只有一根轴时不判「在不在输出列里」（上面全藏那条同一条规矩的镜像：清单都还没有）
        dimnames = [c.get("name") for c in (planned.get("columns") or []) if c.get("role") == "dimension"]
        if known and pivot not in set(dimnames):
            # 两种错都落在这里：名字写错、以及**写了一个度量**——渲染侧只认 `role == "dimension"`
            # 的列（`report-cell.pivotValues`），指着度量的话它当「没配」，屏幕上一列都不折
            errors.append(_err_at(f"{path}.table.pivot", "UNKNOWN_COLUMN",
                                  f"「{pivot}」不是一个分组维度（透视的列轴只能取一个维度）",
                                  available=sorted(dimnames)))
        if len(dimnames) == 1:
            errors.append(_err_at(f"{path}.table.pivot", "PIVOT_NEEDS_TWO_DIMS",
                                  f"透视要至少两个维度（一个当行轴、一个当列轴），现在只有「{dimnames[0]}」"
                                  "——没有行轴的话折出来只剩一行",
                                  hint="再加一个分组维度，或者把 pivot 去掉"))
    cols = cfg.get("columns")
    if not isinstance(cols, dict) or not cols:
        return
    hidden: set = set()
    for name in sorted(cols):
        one = cols[name]
        if isinstance(one, dict) and one.get("hidden") is True:
            hidden.add(name)
        if known and name not in known:
            errors.append(_err_at(f"{path}.table.columns.{name}", "UNKNOWN_COLUMN",
                                  f"列「{name}」不在这个组件的输出列里"
                                  "（只写 query 里用到的维度/指标名）",
                                  available=sorted(known)))
    if colnames and all(n in hidden for n in colnames):
        errors.append(_err_at(f"{path}.table.columns", "TABLE_ALL_HIDDEN",
                              "所有列都被藏起来了，这张表只会剩一行表头",
                              hint="想收窄就留下列要看的，想整张拿掉就把这个组件删掉"))


COMPARE_BASELINE_KINDS = ("none", "const", "measure", "period")
# `totals` 是 §22.10 G3 加的：表尾那一行合计。**与表格那颗同名同义、共用同一条取数通道**
# （`report-sources.wantsTotals` 的 bit 1：去掉分组维度再算一遍），但**键住在 `compare` 下面**
# ——顶层那个 `totals` 是平面表的（在透视表上指列合计），两件事不是一回事。
COMPARE_KEYS = {"baseline", "show", "goodWhen", "sort", "top", "style", "totals"}
# 按哪一列摆行（§22.10 G2）。**与 `CompareCol.key` 同一套词**（少了 `bar`——那根条上没有可比的
# 数；`label` 排的是标签的字，其余四列排的是数）。
COMPARE_SORT_BY = ("label", "cur", "base", "diff", "pct")
COMPARE_SORT_KEYS = {"by", "dir"}
# 「只看前 N 行」的上限。与 TS 侧 `COMPARE_TOP_MAX` 是同一个数（两处各写一份迟早分家）。
COMPARE_TOP_MAX = 200
# 版面那六档（§22.10 S1–S3 + S5，`bar` 是 S4 加的）。**四组取值与 TS 那份逐字相同**
# （`report-compare.COMPARE_TIERS` 的键、`COMPARE_DENSITY` 的键、`ReportCompareHead`、
# `ReportCompareBar`）——那边是渲染用的数，这边只认词。
# 标题的字数上限同理（`COMPARE_TITLE_MAX`）：它是**一行**，超了裁成省略号，写长了只会在卡上
# 剩一排省略号，不如在存的时候就说清楚。
COMPARE_STYLE_KEYS = {"tier", "density", "zebra", "head", "bar", "title"}
COMPARE_STYLE_TIERS = ("note", "body", "subhead", "title")
COMPARE_STYLE_DENSITIES = ("compact", "cozy", "loose")
COMPARE_STYLE_HEADS = ("plain", "tinted", "none")
COMPARE_STYLE_BARS = ("rail", "delta", "duo")
COMPARE_TITLE_MAX = 60
# 认 `compare` 的两类组件。**KPI 认它是 T8 加的**：那张卡上挂的是一枚涨跌徽标
# （`▲ +24.0%`），算的是同一条 `compareModel`，只是没有对照列——所以下面那三样「按列来配」
# 的东西（`measure` / `show` / `baseline.label`）在它这里被单独挡掉。
COMPARE_TYPES = {"compare", "kpi"}
COMPARE_BASELINE_KEYS = {"kind", "value", "label", "mode"}
COMPARE_SHOW_KEYS = {"base", "diff", "pct", "bar"}
COMPARE_PERIOD_MODES = ("prev", "yoy")


def _date_range_filters(report: dict) -> list[dict]:
    """文档级筛选器里那几条 `control == 'dateRange'` 的。

    对比卡的同期那一档要拿**恰好一条**这样的筛选器当时间轴（它当前选的那段窗就是本期，平移一个
    周期就是对照期）。这里只挑出来，条数够不够由 `_validate_compare` 判——两处各数一遍的话，
    「几条算多」这件事迟早有第二种说法。"""
    out = []
    for f in report.get("filters") or []:
        if isinstance(f, dict) and f.get("control") == "dateRange":
            out.append(f)
    return out


def _validate_compare(comp: dict, path: str, ctype: str, errors: list[dict],
                      range_filters: list[dict] | None = None):
    """对照的配置（`component.compare`）——**与 plan 无关的那一半**，对比卡与指标卡共用。

    「要不要第二个指标」那一条要 plan 给的列角色，所以它在 `_validate_compare_measure` 里，
    调用点在 `_validate_number_formats` 旁边（与 `_validate_chart` / `_validate_chart_axis`
    同一套分法）。这一半放在 `_validate_totals` 隔壁，是因为那儿在 text/filter 两条 `continue`
    **之前**：挂在后面判，这两个类型上混进来的 `compare` 就没人拦了。

    认它的组件是 `COMPARE_TYPES` 那两个（compare 与 kpi）。指标卡上挂的是**一枚涨跌徽标**
    ——同一套算法（`report-compare.ts` 的 `compareModel`，那张卡不分组、只有一行），但没有对照列，
    所以它比对比卡**少三样**，见下面那段 `if ctype == "kpi"`。

    `range_filters` = 文档级筛选器里那几条日期区间（`_date_range_filters`）。同期那一档要拿它当
    时间轴，所以**它是这一半唯一的跨卡片依赖**——判在形状这一侧而不是 plan 那一侧，因为它要的是
    文档而不是数据模型。

    **这是本模块第三处白名单**（前两处是 `chart.style` 与 `numberFormats`），理由一样：
    `validate()` 从不遍历 `comp.keys()`，所以这棵子树里写错的键会一路静默穿过，到渲染时
    「面板配了、屏幕上看不见」——而对比卡上少一列看着像数据缺了，不像配置写错了。

    对照值有三种来源，**判别式三支各自带全自己的载荷**：`const` 是字面量（根本不查库，必带
    `value`），`measure` 是同一个查询里的第二个指标列，`period` 是同一段窗往前挪一期的数
    （必带 `mode`——「哪一期」不写就没有第二种办法知道，而「上一期」与「去年同期」差得很远）。
    所以 `value` 只在 `const` 上合法、`mode` 只在 `period` 上合法。

    **不判 `show` 与 `goodWhen` 的语义**，只判形状：那两样在任何数据下都自洽
    （关掉一列就是不画那一列）。"""
    cfg = comp.get("compare")
    if cfg is None:
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.compare", "BAD_COMPARE", "compare 必须是对象", got=cfg))
        return
    if ctype not in COMPARE_TYPES:
        errors.append(_err_at(f"{path}.compare", "BAD_COMPARE",
                              f"compare 只对 compare 与 kpi 组件有意义（{ctype} 没有对照这回事）",
                              got=ctype, allowed=sorted(COMPARE_TYPES)))
        return
    unknown = sorted(set(cfg) - COMPARE_KEYS)
    if unknown:
        errors.append(_err_at(f"{path}.compare", "BAD_COMPARE",
                              f"compare 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=sorted(COMPARE_KEYS)))

    # --- KPI 上这棵子树只有「对照值 + 涨跌口径」两样（T8）---
    #
    # 徽标是一串字（`▲ +24.0%`），**没有列**。所以对比卡上那两样按列来配的东西在这里没有落点：
    # `measure` 要的是查询里的第二个指标列、`show` 说的是「画哪几列」。两样写进去都不会有任何
    # 变化——而 KPI 上「没变化」比别处更难发现：整张卡就一个数，旁边少一枚徽标不像配置写错了，
    # 像这一格本来就没配对照（面板也不给这两样，所以只可能是手改文档或模型写的）。与
    # `kpi 只有一个指标，规则不写 col` 是同一条纪律。
    #
    # **`baseline.label` 从前也在这一串里，2026-09-27 解禁**（`§22.9` G2）：它在对比卡上是
    # 「那一列的表头」，在 KPI 上是**「在跟什么比」那句话**（「较上月 / 较目标」）——落点是徽标
    # 左侧那枚 `.kpi-vs`。从前禁它是因为照着「对比卡少三样」一刀切，而那一条对 label 不成立。
    if ctype == "kpi":
        base_cfg = cfg.get("baseline")
        if isinstance(base_cfg, dict) and base_cfg.get("kind") == "measure":
            errors.append(_err_at(f"{path}.compare.baseline.kind", "BAD_COMPARE",
                                  "指标卡只画一个指标，没有第二个可以当对照"
                                  "（这一档是对比卡的，指标卡请用固定值或同期）",
                                  got="measure", allowed=["none", "const", "period"]))
        if "show" in cfg:
            errors.append(_err_at(f"{path}.compare.show", "BAD_COMPARE",
                                  "指标卡上只有一枚徽标、没有列，show 无从下手，把它去掉"))
        # `sort` / `top` 与 `show` 同一条：它们说的是「怎么摆那些行」，而 KPI 卡**没有行**
        # （不分组、只有一行）。写进去不会报错也不会生效——而 KPI 上「没生效」最难发现。
        for k in ("sort", "top"):
            if k in cfg:
                errors.append(_err_at(f"{path}.compare.{k}", "BAD_COMPARE",
                                      f"指标卡只有一行，{k}（怎么摆这些行）无从下手，把它去掉"))
        # `totals`（§22.10 G3）也在这一族里，但不是「怎么摆行」：它是**表尾多加一行**，
        # 而 KPI 卡上那一个数本身就是合计。所以它单独一句，别混进上面那条。
        if "totals" in cfg:
            errors.append(_err_at(f"{path}.compare.totals", "BAD_COMPARE",
                                  "指标卡上只有一个数（它本身就是合计），没有表尾可以再加一行，"
                                  "把 totals 去掉"))
        # `style` 也是同一条（§22.10）：六档里「字号 / 行距 / 隔行底色 / 表头 / 条样式」说的全是
        # **那张表**怎么画，而 KPI 卡上没有表——字号它有自己的那一档（`kpi.style.tier`），两处并存
        # 只会让人猜哪个说了算。**标题那一档也一并挡掉**：KPI 卡顶上那一行是它自己的标题，另有落点。
        if "style" in cfg:
            errors.append(_err_at(f"{path}.compare.style", "BAD_COMPARE",
                                  "指标卡上没有表格，style（字号/行距/隔行底色/表头/条样式/标题）"
                                  "无从下手，把它去掉（字号用 kpi.style.tier、标题用卡片自己的标题）"))

    good = cfg.get("goodWhen")
    if good is not None and good not in ("up", "down"):
        errors.append(_err_at(f"{path}.compare.goodWhen", "BAD_COMPARE",
                              "goodWhen 只能是 up（涨是好）或 down（跌是好）", got=good))

    show = cfg.get("show")
    if show is not None:
        if not isinstance(show, dict):
            errors.append(_err_at(f"{path}.compare.show", "BAD_COMPARE", "show 必须是对象", got=show))
        else:
            bad = sorted(k for k in show if k not in COMPARE_SHOW_KEYS)
            if bad:
                errors.append(_err_at(f"{path}.compare.show", "BAD_COMPARE",
                                      f"show 里不认识的键：{'/'.join(bad)}",
                                      got=bad, allowed=sorted(COMPARE_SHOW_KEYS)))
            for k, v in sorted(show.items()):
                if k in COMPARE_SHOW_KEYS and not isinstance(v, bool):
                    errors.append(_err_at(f"{path}.compare.show.{k}", "BAD_COMPARE",
                                          f"show.{k} 只能是 true 或 false", got=v))

    # --- 排序与前 N（§22.10 G2）---
    #
    # 只判形状不判语义：`by` 里的那一列在这张卡上有没有（比如只出「本期」一列却按差额排）落在
    # 渲染那一侧（`orderRows` 认不出的键当没配），这里判它会多出一份与 TS 侧不同的口径。
    sort = cfg.get("sort")
    if sort is not None:
        if not isinstance(sort, dict):
            errors.append(_err_at(f"{path}.compare.sort", "BAD_COMPARE", "sort 必须是对象", got=sort))
        else:
            bad = sorted(k for k in sort if k not in COMPARE_SORT_KEYS)
            if bad:
                errors.append(_err_at(f"{path}.compare.sort", "BAD_COMPARE",
                                      f"sort 里不认识的键：{'/'.join(bad)}",
                                      got=bad, allowed=sorted(COMPARE_SORT_KEYS)))
            by = sort.get("by")
            if by is not None and by not in COMPARE_SORT_BY:
                errors.append(_err_at(f"{path}.compare.sort.by", "BAD_COMPARE",
                                      "sort.by 只能按这五样之一摆：标签 / 本期 / 对照 / 差额 / 差额率"
                                      "（不写 sort 就是取数结果本来的顺序）",
                                      got=by, allowed=list(COMPARE_SORT_BY)))
            dr = sort.get("dir")
            if dr is not None and dr not in ("asc", "desc"):
                errors.append(_err_at(f"{path}.compare.sort.dir", "BAD_COMPARE",
                                      "sort.dir 只能是 asc（小到大）或 desc（大到小）", got=dr))
    top = cfg.get("top")
    if top is not None:
        # `bool` 是 `int` 的子类：`top: true` 会被当成 1，得单独挡（与 `baseline.value` 同款）
        if isinstance(top, bool) or not isinstance(top, int) or top < 1 or top > COMPARE_TOP_MAX:
            errors.append(_err_at(f"{path}.compare.top", "BAD_COMPARE",
                                  f"top 是「只看前几行」，要写 1..{COMPARE_TOP_MAX} 的整数"
                                  "（不写就是全画）", got=top))

    # --- 表尾合计（§22.10 G3）---
    #
    # 只判形状（`true` / `false` 都可以，`false` 与不写同义）。**「加不加得上」不在这里判**：
    # 一个分组维度都没有的卡整张就是一行合计（取了数也画不出那一行），那与表格那颗一样落在
    # 渲染侧的抑制里（`compareModel` 的 `footer` 那几道条件）——这里再判一次就是第二份口径。
    totals = cfg.get("totals")
    if totals is not None and not isinstance(totals, bool):
        errors.append(_err_at(f"{path}.compare.totals", "BAD_COMPARE",
                              "totals 是「要不要在最后加一行合计」，只能是 true 或 false",
                              got=totals))

    # --- 版面那六档（§22.10 S1–S4 + S5）---
    #
    # 只判形状，与 `show`/`sort` 同一套：六档全是纯外观，配成什么都能画（顶多是难看）。**取值
    # 认得出才收**——`tier` 写成 `huge` 时渲染那侧会当没配（`compareStyleOf` 那条纪律），于是
    # 面板上看着「改了没反应」，不如在这里直接告诉他可用的是哪几个词。
    #
    # **显式写 `null` 与「不写这个键」同义**（`is not None` 这个惯用法全文件一致：chart 的
    # smooth/numbers/zoom、text 的 boxed/rich、kpi 的 progress/share 都是这么写的），所以
    # 下面每一档都只在「写了且不是 null」时判取值——`null` 不是错，它就是「没配」。
    style = cfg.get("style")
    if style is not None:
        if not isinstance(style, dict):
            errors.append(_err_at(f"{path}.compare.style", "BAD_COMPARE", "style 必须是对象", got=style))
        else:
            bad = sorted(k for k in style if k not in COMPARE_STYLE_KEYS)
            if bad:
                errors.append(_err_at(f"{path}.compare.style", "BAD_COMPARE",
                                      f"style 里不认识的键：{'/'.join(bad)}",
                                      got=bad, allowed=sorted(COMPARE_STYLE_KEYS)))
            tier = style.get("tier")
            if tier is not None and tier not in COMPARE_STYLE_TIERS:
                errors.append(_err_at(f"{path}.compare.style.tier", "BAD_COMPARE",
                                      "style.tier 只能是这四个字号档之一：note（小）/ body（正常）"
                                      "/ subhead（中）/ title（大）；不写就是 body",
                                      got=tier, allowed=list(COMPARE_STYLE_TIERS)))
            den = style.get("density")
            if den is not None and den not in COMPARE_STYLE_DENSITIES:
                errors.append(_err_at(f"{path}.compare.style.density", "BAD_COMPARE",
                                      "style.density 只能是 compact（紧凑）/ cozy（适中）"
                                      "/ loose（宽松）；不写就是 cozy",
                                      got=den, allowed=list(COMPARE_STYLE_DENSITIES)))
            head = style.get("head")
            if head is not None and head not in COMPARE_STYLE_HEADS:
                errors.append(_err_at(f"{path}.compare.style.head", "BAD_COMPARE",
                                      "style.head 只能是 plain（素）/ tinted（带底色）"
                                      "/ none（不画这一行）；不写就是 plain",
                                      got=head, allowed=list(COMPARE_STYLE_HEADS)))
            bar = style.get("bar")
            if bar is not None and bar not in COMPARE_STYLE_BARS:
                # 三档的名字是**画法**不是数量（`rail` 两根并排 / `delta` 只画差额 / `duo` 背靠背），
                # 后两个词在别的上下文里另有含义，所以每条后面都缀一句画成什么样。
                errors.append(_err_at(f"{path}.compare.style.bar", "BAD_COMPARE",
                                      "style.bar 只能是 rail（对照在上、本期在下两根）"
                                      "/ delta（只画差额那一根）/ duo（本期往右、对照往左背靠背）；"
                                      "不写就是 rail",
                                      got=bar, allowed=list(COMPARE_STYLE_BARS)))
            zeb = style.get("zebra")
            if zeb is not None and not isinstance(zeb, bool):
                errors.append(_err_at(f"{path}.compare.style.zebra", "BAD_COMPARE",
                                      "style.zebra 只能是 true 或 false", got=zeb))
            title = style.get("title")
            if title is not None:
                # 空串与「不写这个键」在渲染那一侧是一回事（都不画）——留着它只会让两份
                # 「什么都没配」的卡在文档里长得不一样，所以按写错处理（与 baseline.label 同款）
                if not isinstance(title, str) or not title.strip():
                    errors.append(_err_at(f"{path}.compare.style.title", "BAD_COMPARE",
                                          "style.title 是非空的卡片标题（不想画标题就不写它）", got=title))
                elif len(title.strip()) > COMPARE_TITLE_MAX:
                    errors.append(_err_at(f"{path}.compare.style.title", "BAD_COMPARE",
                                          f"style.title 最多 {COMPARE_TITLE_MAX} 个字"
                                          "（它是卡片顶上那一行，超了会被裁成省略号）",
                                          got=title))

    base = cfg.get("baseline")
    if base is None:
        return
    if not isinstance(base, dict):
        errors.append(_err_at(f"{path}.compare.baseline", "BAD_COMPARE", "baseline 必须是对象", got=base))
        return
    bad = sorted(set(base) - COMPARE_BASELINE_KEYS)
    if bad:
        errors.append(_err_at(f"{path}.compare.baseline", "BAD_COMPARE",
                              f"baseline 里不认识的键：{'/'.join(bad)}",
                              got=bad, allowed=sorted(COMPARE_BASELINE_KEYS)))
    label = base.get("label")
    if label is not None and (not isinstance(label, str) or not label.strip()):
        errors.append(_err_at(f"{path}.compare.baseline.label", "BAD_COMPARE",
                              "baseline.label 是非空的对照列名（想用缺省的「对照」就不写它）", got=label))
    kind = base.get("kind")
    if kind is None:
        errors.append(_err_at(f"{path}.compare.baseline.kind", "BAD_COMPARE",
                              "baseline 要写 kind（none / const / measure / period）",
                              allowed=list(COMPARE_BASELINE_KINDS)))
        return
    if kind not in COMPARE_BASELINE_KINDS:
        errors.append(_err_at(f"{path}.compare.baseline.kind", "BAD_COMPARE",
                              "baseline.kind 只能是 none（不比）/ const（拿一个固定数当对照）/ "
                              "measure（拿第二个指标当对照）/ period（拿上一期或去年同期当对照）",
                              got=kind, allowed=list(COMPARE_BASELINE_KINDS)))
        return
    value = base.get("value")
    if kind == "const":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            errors.append(_err_at(f"{path}.compare.baseline.value", "BAD_COMPARE",
                                  "kind 是 const 时 baseline.value 要写一个数（预算 / 目标 / 上年手填的数）",
                                  got=value))
    elif value is not None:
        errors.append(_err_at(f"{path}.compare.baseline.value", "BAD_COMPARE",
                              f"kind 是 {kind} 时对照值不从 value 来，把它去掉"
                              + ("（比的是同一个查询里的第二个指标）" if kind == "measure"
                                 else "（比的是同一段窗往前挪一期的数）" if kind == "period" else ""),
                              got=value))

    # `mode`（哪一期）只属于 `period` 那一支。**必写**：`ReportBaseline` 把这一支的 `mode` 声明成
    # 必填（与 `const` 必带 `value` 同一个道理——判别式的每一支各自带全自己的载荷），而「上一期」
    # 与「去年同期」算出来的数差得很远，缺省猜错一次就是一张看着对的错卡。
    mode = base.get("mode")
    if kind == "period":
        if mode is None:
            errors.append(_err_at(f"{path}.compare.baseline.mode", "BAD_COMPARE",
                                  "kind 是 period 时要写 mode：prev（上一期）或 yoy（去年同期）",
                                  allowed=list(COMPARE_PERIOD_MODES)))
        elif mode not in COMPARE_PERIOD_MODES:
            errors.append(_err_at(f"{path}.compare.baseline.mode", "BAD_COMPARE",
                                  "baseline.mode 只能是 prev（上一期）或 yoy（去年同期）",
                                  got=mode, allowed=list(COMPARE_PERIOD_MODES)))
    elif mode is not None:
        errors.append(_err_at(f"{path}.compare.baseline.mode", "BAD_COMPARE",
                              f"kind 是 {kind} 时没有「哪一期」这回事，把 mode 去掉", got=mode))

    # 同期对照要**恰好一条**日期区间筛选器：那条窗就是时间轴，引擎按它平移一个周期再归并一次
    # （`report_cube` 那条视图里只带得下一个 filter id）。零条时无窗可平移；两条时不知道信哪一条
    # ——两种都是「写进文档也画不出对照列」，而屏幕上那只是**少了一列**，读者看不出是配置错了。
    if kind == "period" and range_filters is not None and len(range_filters) != 1:
        have = [f.get("id") for f in range_filters]
        errors.append(_err_at(f"{path}.compare.baseline.kind", "COMPARE_NEEDS_RANGE",
                              f"同期对照要有一条日期区间筛选器当时间轴，这份报表里有 {len(have)} 条"
                              + ("（一条都没有，去 filters 里加一条 control 是 dateRange 的）"
                                 if not have else f"（{have}，只留一条）"),
                              got=len(have), need=1))


SPARK_KEYS = {"dimension", "points"}

# 迷你趋势的期数上限（T9）= 五年按月。与缺省 12 同一个理由的反面：**不封顶就画不出线**——
# 一条上百个点的序列在那个宽度上每点不足半个像素，画出来是一团实心。
#
# **这个数在 TS 那份（`report-dataset.MAX_SPARK_POINTS`）里逐字重写了一遍**：那边要整段
# 内联进产物、连模块常量都碰不得，这边也读不到那边的常量，只能两处各写一个。改一处就得改
# 另一处，`test_report_cube.py` 的 `test_spark_points_constants_match_the_client` 钉着这一对。
MAX_SPARK_POINTS = 60


def _validate_spark(comp: dict, path: str, ctype: str, errors: list[dict]):
    """迷你趋势的配置（`component.spark`，T9）——**形状这一半**，只认 kpi。

    与 `_validate_compare` 同一处调用、同一个理由：`validate()` 从不遍历 `comp.keys()`，
    这棵子树里写错的键会一路静默穿过，到渲染时「面板配了、屏幕上看不见」——而指标卡上少一条
    小折线看着像这张卡本来就没配，不像配置写错了。**挂错了类型更隐蔽**：`spark` 只有 kpi 画，
    别的类型上它是个既不生效也不报错的死字段。

    **日期那一关不在这儿判**：那要看数据（`semantic.is_date_like` 看值不看列名），
    在生成 cube 时判（`report_cube` 的 `SPARK_NOT_DATE`）。这一半只判形状——字段在不在、
    是不是非空字符串、期数是不是正整数。

    这里也**不判维度名解析不解析得了**：那条判据只有生成 cube 时手上的那张表模型说了算
    （`report_cube` 走的是 `dim_entry_sql`，与 `plan` 判普通维度同一处），解析不了时那边会报
    一条字段级的错——两处各判一遍只会出现两种说法。"""
    cfg = comp.get("spark")
    if cfg is None:
        return
    if ctype != "kpi":
        errors.append(_err_at(f"{path}.spark", "BAD_SPARK",
                              f"迷你趋势只对 kpi 组件有意义（{ctype} 没有「一个数」可画趋势）",
                              got=ctype, allowed=["kpi"]))
        return
    if not isinstance(cfg, dict):
        errors.append(_err_at(f"{path}.spark", "BAD_SPARK", "spark 必须是对象", got=cfg))
        return
    unknown = sorted(set(cfg) - SPARK_KEYS)
    if unknown:
        errors.append(_err_at(f"{path}.spark", "BAD_SPARK",
                              f"spark 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=sorted(SPARK_KEYS)))
    dim = cfg.get("dimension")
    # 两种形状都收，与 `query.dimensions` 逐字相同（字符串 = 语义维度名或物理列名；
    # 对象 = `{column, transform}` 带粒度）。**在这一层只判形状**，名字解不解得了是 cube 那边的活。
    ok_dim = (isinstance(dim, str) and bool(dim.strip())) or (
        isinstance(dim, dict) and isinstance(dim.get("column"), str) and bool(dim["column"].strip()))
    if not ok_dim:
        errors.append(_err_at(f"{path}.spark.dimension", "BAD_SPARK",
                              "spark.dimension 是画那条折线用的日期列（写列名，或 {column, transform} 带粒度）",
                              got=dim))
    pts = cfg.get("points")
    # `bool` 是 `int` 的子类：`points: true` 不收（那种写法只有手改文档或模型才写得出来）。
    # 上限就是 `MAX_SPARK_POINTS`（那个常量带着「为什么是这个数」的说明）。
    if pts is not None and (isinstance(pts, bool) or not isinstance(pts, int)
                            or not 1 <= pts <= MAX_SPARK_POINTS):
        errors.append(_err_at(f"{path}.spark.points", "BAD_SPARK",
                              f"spark.points 是取末几期（1..{MAX_SPARK_POINTS} 的整数，缺省 12）", got=pts))


ON_CLICK_MODES = ("drill", "narrow", "select")
SELECT_SCOPES = ("card", "source")
# 淡化系数的上限。**0.9 以上那一格基本看不见**，读者会以为数据没了——那是另一类静默错，
# 所以上面不是「0..1 的自然边界」而是刻意压到 0.8（与客户端的滑块同一个数）。
SELECT_FADE_MAX = 0.8
SELECT_STYLE_KEYS = ("scope", "fade")


def _validate_on_click(comp: dict, path: str, ctype: str, errors: list[dict]):
    """点一格干什么（`component.onClick`，T10 / D1）＋它的样子（`component.selectStyle`，D1）。
    三档：`'drill'`（缺省）= 开着容器往下钻；`'narrow'` = 把这一格当筛选条件、只收窄**同源的
    别的卡**；`'select'` = 高亮——把这一格标出来，**数字一个都不动**。

    与 `drill` / `drillParams` 同一处调用、同一个理由：`validate()` 从不遍历 `comp.keys()`，
    写错的键会一路静默穿过。这里的静默尤其贵——**档位写错了，屏幕上看不出区别**：
    一张配成 `'narrow'` 的图点下去不会开容器，作者会以为「容器没配好」，而其实是他自己把这张卡
    设成了筛选器（反过来也一样：想当筛选器的图一路开容器，读者拿它筛不动任何东西）。

    **只对 table / chart / compare 有意义**（与 `drill` 同一张类型表）：别的类型上没有可点的
    取值点，配了就是个谁也不读的死字段。对比卡上的可点处是**行标签那一格**（维度取值）。
    `kpi` 尤其要拦——它不是「没有取值点」，是**只有一格**，
    点它收窄等于把整份源锁成一个值，作者想要的通常是「点某张明细表去筛它」。

    `selectStyle` 与它同处判（**不新开一节**）：它是这一档的样子，判据全都要问「档位是不是
    `select`」。三件事，第三件是它独有的坑：
    ① 两个键名各自只有两个取值；② `fade` 落在 0..`SELECT_FADE_MAX`；
    ③ **只在 `onClick == 'select'` 时合法**——写在别的档位上是个既不生效也不报错的死配置
    （`SELECT_STYLE_UNUSED`），而它的症状正是「面板里调了淡化、屏幕上什么都没变」。

    `'drill'` 是缺省，写出来也收（面板来回切会让它落进文档）；只拒绝读不出来的值。
    `onClick` 读不出来时**形状照判**（两个键的取值/范围），只跳过第 ③ 条——档位都不知道，
    判「有没有配错档」就成了瞎猜。"""
    mode = comp.get("onClick")
    style = comp.get("selectStyle")
    if mode is None and style is None:
        return
    if ctype not in DRILL_TYPES:
        if mode is not None:
            errors.append(_err_at(f"{path}.onClick", "BAD_ON_CLICK",
                                  f"{ctype} 组件不能设点击行为（它上面没有可点的取值）",
                                  got=ctype, allowed=sorted(DRILL_TYPES)))
        if style is not None:
            errors.append(_err_at(f"{path}.selectStyle", "SELECT_STYLE_UNUSED",
                                  f"{ctype} 组件不能高亮（它上面没有可点的取值）",
                                  got=ctype, allowed=sorted(DRILL_TYPES)))
        return
    mode_known = True
    if mode is not None and mode not in ON_CLICK_MODES:
        errors.append(_err_at(f"{path}.onClick", "BAD_ON_CLICK",
                              "onClick 只能是 drill（点一格往下钻，缺省）／narrow"
                              "（点一格收窄同源的别的卡）／select（点一格高亮，数字一个都不变）",
                              got=mode, allowed=list(ON_CLICK_MODES)))
        # 档位读不出来：形状照判，第 ③ 条跳过（见 docstring 末句）
        mode_known = False
    if style is None:
        return
    if not isinstance(style, dict):
        errors.append(_err_at(f"{path}.selectStyle", "BAD_SELECT_STYLE",
                              'selectStyle 要写对象，如 {"scope": "source"}',
                              got=type(style).__name__))
        return
    unknown = sorted(set(style) - set(SELECT_STYLE_KEYS))
    if unknown:
        errors.append(_err_at(f"{path}.selectStyle", "BAD_SELECT_STYLE",
                              f"selectStyle 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=list(SELECT_STYLE_KEYS)))
    scope = style.get("scope")
    if scope is not None and scope not in SELECT_SCOPES:
        errors.append(_err_at(f"{path}.selectStyle.scope", "BAD_SELECT_STYLE",
                              "scope 只能是 card（只标本卡这一格，缺省）或 source"
                              "（同源的卡一起标）",
                              got=scope, allowed=list(SELECT_SCOPES)))
    fade = style.get("fade")
    # `bool` 是 `int` 的子类：`fade: true` 不收（那种写法只有手改文档或模型才写得出来）。
    if fade is not None and (isinstance(fade, bool) or not isinstance(fade, (int, float))
                             or not 0 <= fade <= SELECT_FADE_MAX):
        errors.append(_err_at(f"{path}.selectStyle.fade", "BAD_SELECT_STYLE",
                              f"fade 是 0..{SELECT_FADE_MAX} 的淡化系数（缺省 0.45，0 = 只描边不淡化）"
                              "——再高那一格就看不见了",
                              got=fade))
    if mode_known and mode != "select":
        errors.append(_err_at(f"{path}.selectStyle", "SELECT_STYLE_UNUSED",
                              "这个键只在「点一格高亮」（onClick 写 \"select\"）那一档有用，"
                              "别的档位写了它什么都不会发生",
                              got=mode,
                              hint="要么把 onClick 改成 \"select\"，要么把这个键去掉"))


JUMP_KEYS = ("to", "param")
JUMP_PARAM_KEYS = ("field", "sources")


def _validate_jump(comp: dict, path: str, ctype: str, errors: list[dict],
                   page_index: dict, src_ctx: dict | None, src_ids: list[str]):
    """点一格**跳到哪儿**（`component.jump`，D2／`docs/REPORT-D2-JUMP-PLAN.md` §5.1）。

    与 `_validate_on_click` 同一处调用、同一张类型表（只有 table / chart / compare 有可点的取值点），
    与 `drill` / `drillParams` 同一个理由：`validate()` 从不遍历 `comp.keys()`，写错的键会一路
    静默穿过——而这一棵写错的症状**全都在读者那一侧**，作者在编辑器里看不出来：

    - `to` 指向不存在的页（`JUMP_UNKNOWN_PAGE`）：运行时那只手点下去什么都没发生。**页被删掉
      留下悬空引用是最常见的一种**，而删页时不可能顺着一份一份报表去清。
    - `to` 指向**视图页**（`JUMP_TO_VIEW`）：视图是某张卡的投影，不在正文里，没有「那一页」可跳。
    - `field` 一份源都解析不出（`JUMP_PARAM_UNRESOLVED`）：跳过去了，目标页的卡按这个名字筛，
      一个都筛不着——于是读者看到的目标页**与不带参数时逐字相同**，他会以为「跳转本来就这样」。
      判据与筛选器 `field` **同一处**（`_fields_resolve`），不另写一套。
    - `param.sources` 里有个不存在的 id（`UNKNOWN_SOURCE`，沿用现成的码）：那一份源上的卡
      永远不会吃到这条参数，静默。
    - 与 `onClick` 并存（`JUMP_WITH_ON_CLICK`）：**两样都是「点一格干什么」**，同时写就是打架，
      而打架的形态是「点下去随机走一条」——读者永远查不明白。

    **判据一律按「写下来了没有」**（`onClick` 就报，哪怕写的是缺省那一档 `'drill'`）：这不是
    误伤——手写 `"onClick": "drill"` **同时**又写 `jump`，本身就是一句自相矛盾的话。客户端面板
    切回「往下钻」那一档时写的是 `undefined`（见 `ReportPropertyPanel` 的 `onChange`），
    所以这条严格判法不会把面板正常操作判成非法。

    **判不了的那一半要写明**：目标页上究竟**有没有卡吃**这条参数，静态判不了——读者会点哪一格、
    那一格的维度名在目标页的源上解不解得开，是运行期的事（§5.1 末段）。这里只查**文档级**查得
    出来的那一半（`param.field` 在这份报表的源上写不写得出来），面板上用一句提示补另一半。"""
    jump = comp.get("jump")
    if jump is None:
        return
    if ctype not in DRILL_TYPES:
        errors.append(_err_at(f"{path}.jump", "BAD_JUMP",
                              f"{ctype} 组件不能跳转（它上面没有可点的取值）",
                              got=ctype, allowed=sorted(DRILL_TYPES)))
        return
    if comp.get("onClick") is not None:
        errors.append(_err_at(f"{path}.jump", "JUMP_WITH_ON_CLICK",
                              "点一格只能干一件事：要么跳过去，要么收窄/下钻。"
                              "两个都写了，读者点下去走哪一条没有答案",
                              got=comp.get("onClick"),
                              hint="要跳转就把 onClick 去掉（写了 jump 的卡，onClick 不生效）"))
    _validate_jump_obj(jump, f"{path}.jump", errors, page_index, src_ctx, src_ids)


def _validate_jump_obj(jump, jpath: str, errors: list[dict], page_index: dict,
                       src_ctx: dict | None, src_ids: list[str] | None) -> bool:
    """**一个 `jump` 对象本身**合不合法（形状 / 认不认识的键 / `to` / `param`）——与它是谁写的无关。

    **一处实现、两条入口**（2026-09-25 逐级点一格）：组件级那个 `jump`（D2，卡片级「点一格跳到
    哪儿」）与步内那个（`drill.steps[i].jump`，逐级的同一件事）**形状逐字相同**，判据也就该逐条
    相同——各写一遍的话，「页删了留下悬空引用」「跳去一张视图页」这两类错会在其中一条入口上静默。
    两条入口各自的**上下文**（组件级那张类型表、与 `onClick` 互斥；步内那条「`act` 得是 `jump`」）
    留在各自的壳里，不进这个函数。

    返回值是「这一棵子树有没有毛病」，调用方按它的惯例用（组件级那条忽略返回值）。

    **判不了的那一半**（原样搬过来）：目标页上究竟有没有卡吃这条参数，静态判不了——读者会点哪一格、
    那一格的维度名在目标页的源上解不解得开，是运行期的事（§5.1 末段）。"""
    if not isinstance(jump, dict):
        errors.append(_err_at(jpath, "BAD_JUMP",
                              'jump 要写对象，如 {"to": "p2"}',
                              got=type(jump).__name__))
        return False
    unknown = sorted(set(jump) - set(JUMP_KEYS))
    if unknown:
        errors.append(_err_at(jpath, "BAD_JUMP",
                              f"jump 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=list(JUMP_KEYS)))

    to = jump.get("to")
    if not _is_name(to):
        errors.append(_err_at(f"{jpath}.to", "BAD_JUMP",
                              "jump 要写 to（目标页 id，就是 doc.pages[].id）", got=to))
    elif to not in page_index:
        errors.append(_err_at(f"{jpath}.to", "JUMP_UNKNOWN_PAGE",
                              f"这张报表里没有 id 为「{to}」的页",
                              got=to, available=sorted(page_index),
                              hint="to 写的是页的 id（不是页名）；页被删掉后这里就成了悬空引用"))
    elif page_index[to].get("drillView") is True:
        errors.append(_err_at(f"{jpath}.to", "JUMP_TO_VIEW",
                              f"「{to}」是一张视图页，不是正文页——视图是某张卡的投影，"
                              "不在正文里，跳过去没有「那一页」",
                              got=to,
                              hint="跳到一张普通页；视图只该由容器步（drill.steps[].view）打开"))

    param = jump.get("param")
    if param is None:
        return True
    if not isinstance(param, dict):
        errors.append(_err_at(f"{jpath}.param", "BAD_JUMP",
                              'param 要写对象，如 {"field": "地区"}；不写就是'
                              "「用被点那一格自己的维度名」",
                              got=type(param).__name__))
        return False
    unknown = sorted(set(param) - set(JUMP_PARAM_KEYS))
    if unknown:
        errors.append(_err_at(f"{jpath}.param", "BAD_JUMP",
                              f"param 里不认识的键：{'/'.join(unknown)}",
                              got=unknown, allowed=list(JUMP_PARAM_KEYS)))

    # 落在哪些源上：与 `ReportFilter.sources` **同一口径**——它是**收窄**这个自动范围，
    # 不是开启筛选的前提。所以形状只认「源 id 的字符串数组」，不认别的写法。
    scope = param.get("sources")
    targets = list(src_ctx or ())
    if scope is not None:
        if not isinstance(scope, list) or not all(isinstance(x, str) and x.strip() for x in scope):
            errors.append(_err_at(f"{jpath}.param.sources", "BAD_JUMP",
                                  "sources 要写源 id 的数组（这条参数落在哪几份源上）；"
                                  "不写就是按字段名自动", got=scope))
        else:
            unknown = [x for x in scope if x not in (src_ids or [])]
            if unknown:
                errors.append(_err_at(f"{jpath}.param.sources", "UNKNOWN_SOURCE",
                                      f"没有名为「{'」「'.join(unknown)}」的数据源",
                                      available=src_ids or [],
                                      hint="sources 写的是 dataSources[].id；不写就是按字段名自动"))
            targets = [x for x in scope if x in targets]

    field = param.get("field")
    if field is not None and not _is_name(field):
        errors.append(_err_at(f"{jpath}.param.field", "BAD_JUMP",
                              "param.field 要写字段名（在目标页上按它筛）；不写就是"
                              "「用被点那一格自己的维度名」", got=field))
        return False
    # `field` 缺省时**不判这一条**：缺省用的是「被点那一格的维度名」，而那一格是谁只有运行期知道
    # ——静态层连它在哪张卡上都不知道（跳转可以发生在同一页，也可以跨页）。
    if not _is_name(field) or not src_ctx:
        return True
    if not targets:
        errors.append(_err_at(f"{jpath}.param.field", "JUMP_PARAM_UNRESOLVED",
                              "这条参数限定的源都不在了，它一份数据都筛不着", sources=scope))
        return False
    # 能拿这份字段去问的源：声明在册、且模型解析出来了（空报表那几份的 model 是 None）
    usable = [s for s in targets if s in src_ctx and src_ctx[s][0] is not None]
    if not usable or any(_fields_resolve(field, *src_ctx[s]) for s in usable):
        return True
    errors.append(_err_at(f"{jpath}.param.field", "JUMP_PARAM_UNRESOLVED",
                          f"「{field}」在这些源里都解析不出来：{'、'.join(usable)}",
                          got=field, sources=usable,
                          hint="目标页上要真有卡按这个名字筛，跳过去才看得见变化；"
                               "字段名念的是数据源那份清单"))
    return False


def _validate_compare_measure(comp: dict, path: str, planned: dict, errors: list[dict]):
    """`baseline.kind == 'measure'` 要求查询里**有第二个指标**。

    `measure` 那一档的对照就是 `query.measures[1]`（见 `report-compare.ts`：对照值不从别处来，
    查询是唯一真源）。只有一个指标而配了这一档，渲染侧会**静默**退化成「没有对照」
    ——屏幕上是一张只有「本期」一列的卡，读者看不出是配置写错了还是数据缺了。所以当场报。

    **指标卡不进这一条**：它压根没有这一档（形状那一半已经拒了，`_validate_compare` 里那段
    `if ctype == "kpi"`），在这儿再报一次「再加一个指标」，给的是**错的**那条路——指标卡只画
    一个数，加第二个指标不会让它多出一枚徽标。"""
    if comp.get("type") == "kpi":
        return
    cfg = comp.get("compare")
    base = cfg.get("baseline") if isinstance(cfg, dict) else None
    if not isinstance(base, dict) or base.get("kind") != "measure":
        return
    measures = [c.get("name") for c in (planned.get("columns") or []) if c.get("role") != "dimension"]
    if len(measures) < 2:
        errors.append(_err_at(f"{path}.data.query.measures", "COMPARE_NEEDS_MEASURE",
                              f"对照比的是**第二个指标**，但这个组件只取到 {len(measures)} 个"
                              f"（{measures}），再加一个指标",
                              got=measures, need=2))


def _validate_filter_field(field: str, path: str, model: dict, profile: dict, errors: list[dict]):
    """筛选器的字段名合不合法。

    **拿 plan 自己去问**，而不是在这里另写一遍「这个名字是维度、是度量、还是换了个日期口径」——
    那套解析只有 `query_dsl._resolve` + `_dim_sql` 一处，复制一份必然漂移。这里把一个只含该字段的
    假查询丢进去，再把 plan 的诊断翻译成筛选器的说法。
    """
    probe = plan_query({"dimensions": [field]}, model, profile)
    for e in probe.get("errors") or []:
        code = e.get("code")
        if code == "MEASURE_IN_FILTER":
            # **这一条从「不支持」变成了「换个控件」**（§22.5：「度量」这一档的筛选器做出来了，
            # 只是它走的不是维度那条通道）。文案里点名控件取值，读它的 LLM 才改得动地方。
            errors.append(_err_at(path, "FILTER_NOT_FILTERABLE",
                                  f"「{field}」是指标，不能当维度筛",
                                  hint="要按聚合之后的数筛，把这条筛选器的 control 写成 number"
                                       "（指标筛选器），field 就写这个指标名"))
        elif code == "UNKNOWN_FIELD":
            errors.append(_err_at(path, "FILTER_NOT_FILTERABLE", f"没有维度或列「{field}」",
                                  **{k: e[k] for k in ("available", "hint") if k in e}))
        else:
            errors.append({**e, "path": path})


def _validate_filter_measure_field(field: str, path: str, model: dict, profile: dict, errors: list[dict]):
    """`control: "number"` 那一档的字段名：它要是这份源的**一个指标**。

    与 `_validate_filter_field` 是同一件事的**另一面**，也是同一个做法（把假查询丢给 plan）：
    那边问 `dimensions: [field]`，这边问 `measures: [field]`。两边都只问「解析得出来吗」，
    **不另判一次「这名字是维度还是指标」**——那就是 `query_dsl._resolve` 的事。

    报错口径与维度那条**互补**：维度档指着一个指标时报「你不能当维度筛」，这一档指着一个维度时
    报「它不是指标」。两条都说清该换成哪一档控件，因为这两种错最容易的修法就是换控件。
    """
    probe = plan_query({"measures": [field]}, model, profile)
    for e in probe.get("errors") or []:
        code = e.get("code")
        if code == "UNKNOWN_MEASURE":
            # 维度与物理列都可能是用户真正想写的——把 plan 给的候选一并带上（它已经分好了
            # available 是不是维度的名字），LLM 靠它一轮改对。
            errors.append(_err_at(path, "FILTER_NOT_FILTERABLE",
                                  f"「{field}」不是这份数据源的指标",
                                  hint="指标筛选器的 field 写语义层里的指标名；"
                                       "要按维度取值筛就把 control 换成 select / multi",
                                  **{k: e[k] for k in ("available",) if k in e}))
        else:
            errors.append({**e, "path": path})


def _fields_resolve(field: str, model: dict, profile: dict) -> bool:
    """这个名字在这份源里解析得出来吗。**与 `plan` 同一处判断**（探测查询），不另写一套。"""
    return not plan_query({"dimensions": [field]}, model, profile).get("errors")


def _measure_resolve(field: str, model: dict, profile: dict) -> bool:
    """这个名字在这份源里是个**指标**吗。与 `_fields_resolve` 同款，问的是另一面。

    用途是**作用范围那一趟**（「这条指标筛选器筛得着哪几份源」）：`_fields_resolve` 对任何一个
    指标名都恒为假，拿它去问一条 `number` 筛选器，多源报表里它会一份源都吃不到——控件当场变哑，
    而屏幕上看不出任何异常。与 client 那边的 `knowsMeasure` 是同一条判断（两处同改）。"""
    return not plan_query({"measures": [field]}, model, profile).get("errors")


def _filter_field_resolves(f: dict, model: dict, profile: dict) -> bool:
    """一条筛选器的 `field` 在这份源里解析得出来吗。**按控件类型分岔的那一处**——
    与 client 的 `knowsFilterField` 同一条（两处同改：分家的话「命中几份源」与产物里
    「哪几份源真的吃它」会对不上）。"""
    field = f.get("field")
    if f.get("control") == "number":
        return _measure_resolve(field, model, profile)
    return _fields_resolve(field, model, profile)


def _validate_filter_default(control, default, path: str, errors: list[dict]):
    """`default`（打开这份报表时预选什么）的形状。

    **只管新增的三种控件**（两种日期 + 指标），`select`/`multi` 的形状一律不碰：存量的形状本来
    就杂（单选历史上也收过数组），补一道校验只会把能打开、能导出的报表判成非法。这三种是新的，
    没有存量可伤。

    形状不对的后果是**静默**的：`default` 是个值，形状不对它照样落进产物，读者打开看见「全部」，
    而文档里明明写着值——所以在这里当场报，别等到有人问「我设的默认值上哪去了」。

    `number` 那一档收**一个有限数**（`bool` 是 `int` 的子类，`True` 会变成「不低于 1」——当场
    拦掉，与 `query.having` 的 `value` 同一条）。"""
    if default is None:
        return
    if control == "number":
        if isinstance(default, bool) or not isinstance(default, (int, float)):
            errors.append(_err_at(path, "BAD_REPORT_SHAPE",
                                  "number 控件的 default 要写一个数（读者打开时预选的那道门槛）",
                                  got=default))
        elif not math.isfinite(default):
            errors.append(_err_at(path, "BAD_REPORT_SHAPE",
                                  "number 控件的 default 要是有限数", got=default))
        return
    if control not in ("date", "dateRange"):
        return
    if control == "date":
        if not isinstance(default, str):
            errors.append(_err_at(path, "BAD_REPORT_SHAPE",
                                  "date 控件的 default 要写一个日期字符串（YYYY-MM-DD）", got=default))
        return
    # dateRange：`[起]` / `[起, 止]` 都合法——只填一端是常态（「2024 年起」）
    if not isinstance(default, list) or len(default) > 2 \
            or not all(isinstance(v, str) for v in default):
        errors.append(_err_at(path, "BAD_REPORT_SHAPE",
                              "dateRange 控件的 default 要写 [起, 止] 两个日期字符串（只填一端就写一个元素）",
                              got=default))


def _validate_filter_number(f: dict, path: str, errors: list[dict]):
    """`number` 那一档多出来的三个键（`op`/`min`/`max`）：形状 + 互斥。

    **形状**：`op` ∈ `HAVING_OPS`（与 `query.having` 同一套六个算子）、`min`/`max` 是有限数
    （都写时 `min ≤ max`，否则那个框是个永远打不出值的死框）。

    **互斥**：其余四档上写这三个键一律报——它们一个字都不读，留着就是「作者以为是那个意思」
    而读侧根本不看的键（与 `panel` 那几条死键同一条纪律）。

    `min`/`max` 的后果是**手感**不是口径（它们只约束那个输入框，读者打不出界外的数），所以
    写反了只是框坏掉，不至于让数字错——但仍然当场报，因为「框坏了」在屏幕上看不出原因。"""
    control = f.get("control")
    present = [k for k in FILTER_NUMBER_KEYS if f.get(k) is not None]
    if control != "number":
        if present:
            errors.append(_err_at(f"{path}.{present[0]}", "BAD_REPORT_SHAPE",
                                  f"{'/'.join(present)} 只对 number 控件（指标筛选器）有意义，"
                                  "把它去掉",
                                  got=f.get(present[0])))
        return
    op = f.get("op")
    if op is not None and op not in HAVING_OPS:
        errors.append(_err_at(f"{path}.op", "BAD_REPORT_SHAPE",
                              "op 要从这六个里挑一个（与 query.having 同一套比较算子）",
                              got=op, allowed=list(HAVING_OPS)))
    lo, hi = f.get("min"), f.get("max")
    for key, v in (("min", lo), ("max", hi)):
        if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float))
                              or not math.isfinite(v)):
            errors.append(_err_at(f"{path}.{key}", "BAD_REPORT_SHAPE",
                                  f"{key} 要写一个有限数（读者那个输入框的上下界）", got=v))
    if isinstance(lo, (int, float)) and not isinstance(lo, bool) \
            and isinstance(hi, (int, float)) and not isinstance(hi, bool) and lo > hi:
        errors.append(_err_at(f"{path}.min", "BAD_REPORT_SHAPE",
                              f"min（{lo}）比 max（{hi}）大：那个输入框里打什么都不合法",
                              hint="两个只写一个，或把小的写在 min"))


def _measure_filters(report: dict, src_ctx: dict | None, src_ids: list[str]) -> list[dict]:
    """报表里那几条**指标筛选器**（`control == "number"`），连同它们**算出来的**作用范围。

    作用范围那两档（明写 `sources` / 按指标名自动）的差别**只在这里出现一次**：下游只判
    「这份源在不在 `sources` 里」。判据与 `report_cube._slice_for_source` 逐字同一条——
    分家的话「这里说这张卡会被筛、产物里其实没有」或者反过来，两种都没人看得出来。

    字段名写得不合法的那几条**不进这份清单**（`_validate_filters` 已经报过了）：再往下传只会
    让同一个错在好几处各报一遍，而报错的地方越多、LLM 越容易改错地方。"""
    out: list[dict] = []
    for f in report.get("filters") or []:
        if not isinstance(f, dict) or f.get("control") != "number":
            continue
        field = f.get("field")
        if not isinstance(field, str) or not field.strip():
            continue
        scope = f.get("sources")
        if isinstance(scope, list) and scope:
            hits = [s for s in src_ids if s in scope]
        else:
            # 缺省 = 按指标名自动：**认得这个指标的源**才在范围里；单源报表照旧全吃
            # （与 `_slice_for_source` 的 `n_sources <= 1` 那一条同款）。
            hits = [s for s in src_ids
                    if len(src_ids) <= 1
                    or (s in src_ctx and src_ctx[s][0] is not None
                        and _measure_resolve(field, *src_ctx[s]))]
        out.append({"id": f.get("id"), "label": f.get("label") or field,
                    "field": field, "sources": hits})
    return out


def _validate_measure_filter_host(comp: dict, path: str, source_id: str | None,
                                  planned: dict, mfilters: list[dict], errors: list[dict]):
    """报表级的**指标门槛**落在这张卡上、而这张卡又开了合计 / 小计 → 报错（§22.5）。

    **为什么这是硬错**：读者那道门槛（以及作者用 `query.having` 配的那条）都在**归并层**执行，
    而归并层实现只有一处（`report-dataset.measureHavingOf`）。合计与小计是**另外几次归并**，
    它们各自重建视图、都不带那道门槛（见 `report-dataset` 里那四个函数的注释）——于是表上会出现
    「上面几行的和 ≠ 底下那一行的合计」，而读者没有任何线索能判断哪个数是对的。

    `query.having` 早就有一条同款互斥（`HAVING_WITH_TOTALS` / `HAVING_WITH_SUBTOTALS`）；这一条
    是它**在报表级那一边的对偶**：作者配的 having 他能看见、也知道自己开了合计，而**读者拨的
    那个数**绕开了那份保证（它不在定义里），所以得由这里拦。

    「这张卡会不会被筛」的判据与产物 runtime 里那一处**逐字同源**：卡片输出的指标列里有这个
    指标名（cube 视图的 `measures`，也就是 `role == "measure"` 的那些），且这张卡的源在作用范围里。
    判宽了是让作者白改一次，判窄了是一张读者看不出问题的表。"""
    if not mfilters or source_id is None:
        return
    if comp.get("totals") is None and comp.get("subtotals") is None:
        return
    measures = [c.get("name") for c in (planned.get("columns") or []) if c.get("role") == "measure"]
    for mf in mfilters:
        if source_id not in mf["sources"] or mf["field"] not in measures:
            continue
        why = "合计那一次归并看不见读者拨的那道门槛，表上会出现「上面几行的和 ≠ 底下那行的合计」"
        for key, name, code in (("totals", "表尾合计", "MEASURE_FILTER_WITH_TOTALS"),
                                ("subtotals", "分组小计", "MEASURE_FILTER_WITH_SUBTOTALS")):
            if comp.get(key) is None:
                continue
            errors.append(_err_at(f"{path}.{key}", code,
                                  f"这张卡会被指标筛选器「{mf['label']}」筛（它按聚合之后的数筛行），"
                                  f"而它又开了{name}——{why}",
                                  hint="两个只能留一个：要么去掉那条指标筛选器，要么关掉它"
                                       "（要让合计跟着阈值走，本阶段做不到）"))


def _validate_filters(report: dict, src_ctx: dict | None, src_ids: list[str], errors: list[dict]):
    """报表级筛选栏。`filters` 可缺省（存量报表一字不改），给了就得是合法的一串。

    `src_ctx` = `{源 id: (model, profile)}`，每份源**已按它的 sheet 收窄**；`None`/空 = 这张报表
    还没绑上数据源（那会儿组件那边已经报过 NO_DATASOURCE，这里不再重复报）。

    「一个筛选器要至少在一份**适用**的源里解析得出来」是这一层最要紧的闸：跨源筛选本来就靠
    「按字段名各自解析」，一个在所有源里都解析不出的字段，到了产物里就是一条**拨了没反应**的
    控件——那比报错还坏，因为它看起来是好的。单源文档下这条精确退化成本来的行为。
    """
    filters = report.get("filters")
    if filters is None:
        return
    if not isinstance(filters, list):
        errors.append(_err_at("filters", "BAD_REPORT_SHAPE",
                              "filters 要写数组（每条一个筛选器），不要就整个键省掉",
                              got=type(filters).__name__))
        return
    if len(filters) > MAX_REPORT_FILTERS:
        errors.append(_err_at("filters", "TOO_MANY_FILTERS",
                              f"一张报表最多 {MAX_REPORT_FILTERS} 个筛选器", got=len(filters)))

    seen: set[str] = set()
    for i, f in enumerate(filters[:MAX_REPORT_FILTERS]):
        path = f"filters[{i}]"
        if not isinstance(f, dict):
            errors.append(_err_at(path, "BAD_REPORT_SHAPE", "每个筛选器要是对象"))
            continue
        fid = f.get("id")
        if not isinstance(fid, str) or not fid.strip():
            errors.append(_err_at(f"{path}.id", "BAD_REPORT_SHAPE", "筛选器要写非空的 id"))
        elif fid in seen:
            errors.append(_err_at(f"{path}.id", "DUPLICATE_ID", f"id「{fid}」重复了"))
        else:
            seen.add(fid)
        if not isinstance(f.get("label"), str) or not f["label"].strip():
            errors.append(_err_at(f"{path}.label", "BAD_REPORT_SHAPE", "筛选器要写 label（显示名）"))
        if f.get("control") not in FILTER_CONTROLS:
            errors.append(_err_at(f"{path}.control", "BAD_REPORT_SHAPE",
                                  "control 只能是 select（单选）/multi（多选）/date（日期）/"
                                  "dateRange（日期范围）/number（指标门槛）",
                                  got=f.get("control"), allowed=list(FILTER_CONTROLS)))
        _validate_filter_default(f.get("control"), f.get("default"), f"{path}.default", errors)
        _validate_filter_number(f, path, errors)

        # 作用范围（缺省 = 按字段名自动，即所有源）。写错的 id 当场报——它不会「自己好」，
        # 只会在产物里变成一条谁都不筛的控件。
        scope = f.get("sources")
        targets = list(src_ctx or ())
        if scope is not None:
            if not isinstance(scope, list) or not all(isinstance(x, str) and x.strip() for x in scope):
                errors.append(_err_at(f"{path}.sources", "BAD_REPORT_SHAPE",
                                      'sources 要写源 id 的数组（哪几份源受这个筛选器管）；'
                                      "不写就是按字段名自动", got=scope))
            else:
                unknown = [x for x in scope if x not in src_ids]
                if unknown:
                    errors.append(_err_at(f"{path}.sources", "UNKNOWN_SOURCE",
                                          f"没有名为「{'」「'.join(unknown)}」的数据源",
                                          available=src_ids,
                                          hint="sources 写的是 dataSources[].id；不写就是按字段名自动"))
                targets = [x for x in scope if x in targets]

        field = f.get("field")
        if not isinstance(field, str) or not field.strip():
            errors.append(_err_at(f"{path}.field", "BAD_REPORT_SHAPE", "筛选器要写 field（维度名）"))
            continue
        if not src_ctx:
            continue    # 还没绑数据源：组件那边已经报过 NO_DATASOURCE
        if not targets:
            errors.append(_err_at(f"{path}.field", "FILTER_NOT_FILTERABLE",
                                  "这个筛选器限定的源都不在了，它一份数据都筛不着",
                                  sources=scope))
            continue
        # 能拿这份字段去问的源：声明在册、且模型解析出来了（空报表那几份的 model 是 None）
        usable = [s for s in targets if s in src_ctx and src_ctx[s][0] is not None]
        if not usable:
            continue
        # 「认得」按控件类型分岔（`number` 问指标、其余问维度/列）。两处共用一个函数，
        # 因为下面那句整体报错与逐源探测**必须是同一条判断**——分家的话会出现「整体说认得、
        # 单源说认不得」这种自相矛盾的诊断。
        if any(_filter_field_resolves(f, *src_ctx[s]) for s in usable):
            continue
        # 一份都解析不出来。**只有一份适用源时照旧把 plan 的诊断原样翻译**——错误码与文案
        # 与单源时代逐字相同（LLM 靠错误码改地方）；多份源时得说清是「哪几份都不认这个字段」。
        if len(usable) == 1:
            probe = _validate_filter_measure_field if f.get("control") == "number" \
                else _validate_filter_field
            probe(field, f"{path}.field", *src_ctx[usable[0]], errors)
        else:
            kind = "指标" if f.get("control") == "number" else "维度或列"
            errors.append(_err_at(f"{path}.field", "FILTER_NOT_FILTERABLE",
                                  f"「{field}」在这些源里都不是{kind}：{'、'.join(usable)}",
                                  sources=usable))


def _validate_panel(comp: dict, cpath: str, ctype: str, errors: list[dict]):
    """窗口容器（`component.type == "panel"`，设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）。

    分两半，与 `_validate_compare` / `_validate_table` 同一套分法：

    - **形状**（这里）：`panel` 那一棵的键与取值范围，以及「内容区至少剩一行」。
      几何里的另外两条（部分重叠、层数）要**同一页的其它卡片**，只有页循环末尾看得见
      （`_validate_page_panels`）。
    - **类型互斥**（也在这里）：`panel` 只对 `panel` 有意义，别的类型上带着它是个死键。

    **`headerRows` 是整行**：子卡的行坐标因此永远是整数，归属判定只需要整数加减
    （`report-layout.panelInnerOf`），不用考虑「标题栏吃掉半行」那种没有答案的情形。

    **`fill` / `border` 只认 `false`**（与 `textStyle.boxed` 同一条规矩）：缺省＝有底色有边框，
    所以「要」就是不写。写 `true` 是硬错——留着它，定义里就多出一处「作者以为是这个意思」
    而读侧根本不看的键。
    """
    raw = comp.get("panel")
    if ctype != "panel":
        if raw is not None:
            errors.append(_err_at(f"{cpath}.panel", "PANEL_ON_OTHER_TYPE",
                                  "panel 只对 panel 组件（窗口容器）有意义，把 panel 去掉",
                                  got=ctype))
        # `children`（装的是谁）与 `panel`（长什么样）都是窗口专属，同一条互斥语言。
        # 顶格放着**不代表**它就是通用键——别的组件「装着谁」没有意义。
        if comp.get("children") is not None:
            errors.append(_err_at(f"{cpath}.children", "PANEL_ON_OTHER_TYPE",
                                  "children 只对 panel 组件（窗口容器）有意义，把 children 去掉",
                                  got=ctype))
        return
    if raw is not None and not isinstance(raw, dict):
        errors.append(_err_at(f"{cpath}.panel", "BAD_PANEL",
                              "panel 要么不写，要么写 {title, headerRows, pad, fill, border}"
                              "（不写＝有标题栏、有底色有边框、内边距 6）"))
        return

    # **内容区至少剩一行**。判据与 `report-layout.panelInnerOf` 一字不差：h - headerRows ≥ 1。
    # 这里是**硬错**而不是渲染面钳掉——一个内容区为空的窗口画出来是个纯装饰条，谁也不知道
    # 作者本来想装什么。
    #
    # **它排在下面那趟形状检查之前，而且与 `panel` 这个键在不在无关**：`panel` 整棵不写是
    # 常态（缺省＝有标题栏、有底色有边框），而「框只有一行高」正是最常见的坏形状——把这段
    # 放在「没写 panel 就 return」之后，最常见的那个坏形状恰好一次都报不出来。
    rows = raw.get("headerRows") if isinstance(raw, dict) else None
    eff_rows = rows if (_int(rows) and 1 <= rows <= MAX_PANEL_HEADER_ROWS) else 1
    layout = comp.get("layout")
    if isinstance(layout, dict) and _int(layout.get("h")) and layout["h"] - eff_rows < 1:
        errors.append(_err_at(f"{cpath}.panel.headerRows", "PANEL_TOO_SHALLOW",
                              f"窗口高 {layout['h']} 行，扣掉标题栏的 {eff_rows} 行就什么都不剩了",
                              hint="把框拉高几行，或者把 headerRows 调小",
                              got={"h": layout["h"], "headerRows": eff_rows}))
    # **`children` 的形状**。⚠️ 位置很要紧：它必须排在下面那句 `if raw is None: return` **之前**
    # ——`children` 是**顶格**的（见 `ReportComponent.children`），一个「缺省外观但装着卡」的窗口
    # 只写 `children` 不写 `panel`，而那种窗口正是最常见的一种。放在那个 return 之后，它就一次
    # 都查不到。（与上面 `PANEL_TOO_SHALLOW` 同一个坑，那一段的注释里也写着同一条。）
    #
    # 这里只判**形状**：「id 在不在、是不是本页的、有没有两个爹」都要看同一页的其它组件，
    # 归页循环末尾那一趟（`_validate_page_panels`）。
    kids = comp.get("children")
    if kids is not None:
        if not isinstance(kids, list) or any(not isinstance(k, str) or not k for k in kids):
            errors.append(_err_at(f"{cpath}.children", "BAD_PANEL",
                                  "children 要么不写，要么写组件 id 的字符串数组"
                                  "（不写＝这个窗口里没装东西）", got=kids))
        elif len(set(kids)) != len(kids):
            dup = sorted({k for k in kids if kids.count(k) > 1})
            errors.append(_err_at(f"{cpath}.children", "BAD_PANEL",
                                  "children 里有重复的 id——同一个组件在这个窗口里只能装一次"
                                  "（顺序即画序，重复画两遍没有意义）",
                                  got=dup, available=sorted(set(kids))))
    if raw is None:
        return

    if raw.get("title") is not None and not isinstance(raw["title"], str):
        errors.append(_err_at(f"{cpath}.panel.title", "BAD_PANEL",
                              "panel.title 要么不写，要么写字符串", got=raw["title"]))
    if rows is not None and (not _int(rows) or not 1 <= rows <= MAX_PANEL_HEADER_ROWS):
        errors.append(_err_at(f"{cpath}.panel.headerRows", "BAD_PANEL",
                              f"panel.headerRows 要是 1..{MAX_PANEL_HEADER_ROWS} 的整数（不写＝1），"
                              "标题栏按**整行**算——子卡的行坐标因此永远是整数",
                              got=rows))
    pad = raw.get("pad")
    if pad is not None and (not _int(pad) or not 0 <= pad <= MAX_PANEL_PAD):
        errors.append(_err_at(f"{cpath}.panel.pad", "BAD_PANEL",
                              f"panel.pad 要是 0..{MAX_PANEL_PAD} 的整数（不写＝{PANEL_PAD_DEFAULT}）",
                              got=pad))
    for k in ("fill", "border"):
        if k in raw and raw[k] is not False:
            errors.append(_err_at(f"{cpath}.panel.{k}", "BAD_PANEL",
                                  f"panel.{k} 只能写 false（＝关掉）；缺省就是开，"
                                  "所以「要」就是不写这个键",
                                  got=raw[k]))
    # 标题栏里摆哪几条筛选器（`panel.filters[]`，2026-09-25，`docs/REPORT-FILTER-SCOPE-PLAN.md`）。
    # 形状与 `children` 同一套；**空数组单独报**：写了它等于「这个窗口的标题栏上一条都不摆」，
    # 那是死配置（要清就删键，与 `steps: []` 同一条口径）。
    # 「id 在不在」是**关系**，要整份报表的 `filters` 才判得了，落在 `_validate_panel_filters`。
    pf = raw.get("filters")
    if pf is not None:
        if not isinstance(pf, list) or any(not isinstance(k, str) or not k for k in pf):
            errors.append(_err_at(f"{cpath}.panel.filters", "BAD_PANEL",
                                  "panel.filters 要么不写，要么写筛选器 id 的字符串数组"
                                  "（不写＝这个窗口的标题栏上没有筛选器）", got=pf))
        elif not pf:
            errors.append(_err_at(f"{cpath}.panel.filters", "PANEL_FILTER_EMPTY",
                                  "panel.filters 空着就等于「这个窗口没有标题栏筛选器」，"
                                  "把这个键去掉"))
        elif len(pf) > MAX_PANEL_FILTERS:
            # **上限与 `children` / `steps` 那几条不同**：那些是「再多就画不下 / 跑不动」，
            # 这条是「再多就**看不见**」——标题栏是一整行、控件不换行，超出去的会被
            # `.pnl` 的 `overflow: hidden` 裁掉，读者拨不到、作者在设计器里也点不着。
            errors.append(_err_at(f"{cpath}.panel.filters", "PANEL_FILTER_TOO_MANY",
                                  f"一个窗口的标题栏上最多摆 {MAX_PANEL_FILTERS} 条筛选器"
                                  "（一行摆不下就会被裁掉，读者拨不到）",
                                  got=pf, max=MAX_PANEL_FILTERS))
        elif len(set(pf)) != len(pf):
            dup = sorted({k for k in pf if pf.count(k) > 1})
            errors.append(_err_at(f"{cpath}.panel.filters", "BAD_PANEL",
                                  "panel.filters 里有重复的 id——同一条筛选器在一个标题栏上只摆一次",
                                  got=dup, available=sorted(set(pf))))


def _validate_panel_filters(report: dict, errors: list[dict]) -> None:
    """`panel.filters` 里那些 id **是不是这份报表里真有的筛选器**（2026-09-25）。

    **为什么单独一趟**：判据是**关系**（跨页跨组件：窗口在页里、筛选器在 `report.filters`），
    形状那一半在 `_validate_panel`（那里只有这一个组件）。这一趟在**页循环之后**跑，
    与 `_validate_page_panels` 同一个位置、同一个理由。

    **悬空的症状是静默的**：标题栏那一格画了个不存在的东西，或者那条筛选器**哪儿都不作用**
    （它的作用域就是「被哪个窗口列上」，列表里全是野 id ⇒ 它一条卡都够不着），
    而读者拨它的时候什么都不变。删筛选器那条路已经由客户端顺手清引用
    （`report-design.clearPanelFilterRefs`），这里拦的是**手写 / AI 写**进来的。"""
    live = {f.get("id") for f in (report.get("filters") or []) if isinstance(f, dict)}
    for page in report.get("pages") or []:
        if not isinstance(page, dict):
            continue
        for i, comp in enumerate(page.get("components") or []):
            if not isinstance(comp, dict):
                continue
            raw = comp.get("panel")
            if not isinstance(raw, dict):
                continue
            pf = raw.get("filters")
            if not isinstance(pf, list):
                continue
            unknown = [k for k in pf if isinstance(k, str) and k not in live]
            if unknown:
                errors.append(_err_at(
                    f"pages[{report.get('pages', []).index(page)}].components[{i}].panel.filters",
                    "PANEL_FILTER_UNKNOWN",
                    f"这份报表里没有 id 为「{'」「'.join(unknown)}」的筛选器",
                    got=unknown, available=sorted(x for x in live if x)))


def _validate_filter_hosts(report: dict, errors: list[dict]) -> None:
    """报表级 `filters` 里每一条都得有**画得出来的落脚点**（2026-09-27）。

    落脚点只有两个（client 侧同一份判据：`report-design.hostlessFilterIds`）：
    ① 某一页的**筛选器格子**（`type:'filter'`）；② 某个**窗口的标题栏**（`panel.filters` 把它
    列上，作用域跟着窗口走）。两个都不占的筛选器在产物里既不出现、在设计器里也选不中
    ——**读者拨不到、作者改不了**，而文档看上去是好的。

    **从前这条是静默的**：那种筛选器好歹还画在正文上方那条「回落栏」里。2026-09-27 那条栏
    整个撤掉了（筛选栏只长在舞台上），所以漏网的写法必须在这里拦住——否则就是一条
    谁也够不着的死数据。存量报表由读入时的迁移补格子（`report-migrate.ensureFilterHosts`），
    这条拦的是**手写 / AI 写**进来的新定义。

    与 `_validate_panel_filters` 同一处（页循环之外）：判的是跨页的关系。"""
    filters = report.get("filters")
    if not isinstance(filters, list):
        return
    ids = {f["id"] for f in filters[:MAX_REPORT_FILTERS]
           if isinstance(f, dict) and isinstance(f.get("id"), str) and f["id"].strip()}
    if not ids:
        return
    claimed: set[str] = set()
    has_cell = False
    for page in report.get("pages") or []:
        if not isinstance(page, dict):
            continue
        for comp in page.get("components") or []:
            if not isinstance(comp, dict):
                continue
            if comp.get("type") == "filter":
                has_cell = True
            raw = comp.get("panel")
            pf = raw.get("filters") if isinstance(raw, dict) else None
            if isinstance(pf, list):
                claimed.update(k for k in pf if isinstance(k, str))
    # 有格子就够了：落不到格子里的那几条本来就该由窗口去认领（"归窗口管"是作者的选择，
    # 不是漏写），而格子这一侧画的是 `filters` 减去被认领的（client 的 `pageFiltersOf`）
    if has_cell:
        return
    stray = sorted(ids - claimed)
    if not stray:
        return
    errors.append(_err_at(
        "filters", "FILTER_NO_CELL",
        f"筛选器「{'」「'.join(stray)}」没有落脚点：整份文档里既没有筛选器格子，"
        f"也没有窗口把它们列在标题栏上",
        hint="在正文页顶部放一个 {\"id\":\"fx\",\"type\":\"filter\",\"layout\":{\"x\":0,\"y\":0,"
             "\"w\":12,\"h\":2}}，并把该页其余组件整体下移 2 行；或者把这些 id 交给某个窗口的 "
             "panel.filters。视图页不许放筛选器格子，别放错页",
        got=stray))


def _panel_inner(comp: dict) -> dict | None:
    """窗口的**内容区**（栅格单位）：外框去掉标题栏那几行。与 client 的
    `report-layout.panelInnerOf` 是**同一个式子**——归属判定与「装不装得下」都用它，
    两边各写一遍就会分家（那正是「屏幕上进得去、保存时判成重叠」的来路）。

    坏定义（layout 不是对象、h 不是整数、`panel` 不是对象）返回 None：那几种上面已经报过，
    这里不再叠一条。**`panel` 不是对象这一条也要防**——`cfg.get(...)` 长在 list 上会
    直接抛 AttributeError，那是个 500，不是一条校验错误。"""
    layout = comp.get("layout")
    if not isinstance(layout, dict):
        return None
    if not all(_int(layout.get(k)) for k in ("x", "y", "w", "h")):
        return None
    cfg = comp.get("panel")
    rows = cfg.get("headerRows") if isinstance(cfg, dict) else None
    eff_rows = rows if (_int(rows) and 1 <= rows <= MAX_PANEL_HEADER_ROWS) else 1
    return {"x": layout["x"], "y": layout["y"] + eff_rows,
            "w": layout["w"], "h": layout["h"] - eff_rows}


def _panel_contains(inner: dict, r: dict) -> bool:
    """`inner` 是否**完全**罩住 `r`（边贴边算罩住——「正好铺满内容区」正是要允许的）。
    与 client 的 `report-layout.contains` 同一个式子。"""
    return (r["x"] >= inner["x"] and r["y"] >= inner["y"]
            and r["x"] + r["w"] <= inner["x"] + inner["w"]
            and r["y"] + r["h"] <= inner["y"] + inner["h"])


def _panel_parents(comps: list, panels: list) -> dict:
    """每个组件**声明的**父窗口：`id(组件)` → 窗口。没写在任何 `children` 里的不入表。

    与 client 的 `report-panels.renderLayerOf` 是同一件事：**只看声明**，不回落几何（§3.1）。
    几何回落只在「一条 `children` 都没有」的老世界里是对的；一旦有人写了 `children`，那一片的
    坐标就成了**相对父**的，再拿包含关系去算归属就是在两个坐标系之间比大小。

    `children` 里写了窗口**自己**的那一笔照收（`{id(p): p}`）：它是一条长度为 1 的环，交给 ⓪ 报
    `PANEL_CYCLE`——比报「位置对不上」准确得多。同一张卡写在两个窗口里时取**文档序靠前**的那个：
    `PANEL_TWO_PARENTS` 会单独报，这里只需要一个确定的答案（层得算得下去）。
    """
    by_id = {}
    for c in comps:
        cid = c.get("id")
        if isinstance(cid, str) and cid:
            by_id.setdefault(cid, c)
    parents: dict = {}
    for p in panels:
        kids = p.get("children")
        if not isinstance(kids, list):
            continue
        for k in kids:
            if not isinstance(k, str) or not k:
                continue                      # 形状坏的那几种：`BAD_PANEL` 已经报过
            c = by_id.get(k)
            if c is None:
                continue                      # 这一页上没这个 id：正向那一条报 UNKNOWN_CHILD
            parents.setdefault(id(c), p)
    return parents


def _layer_key(parents: dict, c: dict):
    """一个组件**画在哪一层**：声明它的那个窗口的 `id()`；没声明的画在页上（`None`）。

    层就是**坐标系**：同一层的两个组件才在一套单位里（相对同一个内容区），拿分属两层的矩形比
    几何是噪声。页那一层用 `None`——窗口对象本身不能当字典键（不可哈希的语义会随 `__eq__` 漂），
    而 `id()` 与 `None` 不会撞。"""
    p = parents.get(id(c))
    return None if p is None else id(p)


def _panel_depth(panels: list, p: dict, parents: dict | None = None) -> int:
    """窗口 `p` 的层数：装的是卡片就是 1 层，里面还套了一个窗口就是 2 层。

    **声明优先**（D3.8）：`p` 写在某个窗口的 `children` 里就沿声明的父链数上去，几何一个都不问
    ——子卡的坐标是**相对父**的（§3.2），它的 `layout` 与页上任何一个 `inner` 都不在同一个坐标系
    里，比出来的「罩住」是噪声。没有声明的父（＝画在页上）才走几何那条老路：数「有几个窗口的
    内容区罩着我」再加 1，**不递归**——两者同值：罩着我的那些窗口**彼此必然是层层相套的**（它们
    都罩着 p，任意两个要么相套要么相交，而相交那一条被「不许部分重叠」挡掉了），所以它们是一条
    链，链长 +1 就是层数。client 的 `report-panels.panelDepth` 写的是递归版，两边给的是同一个数。

    `parents` 缺省空表＝**强制走几何**：`_validate_page_panel_children` 算「层内深浅」时正是这么
    用的（那一层的坐标就是那一套，被几个框套着是一道纯几何题）。

    **两处用它**：`_validate_page_panels` 判上限，`_validate_page_panel_children` 找「最内层
    那个父」。第二处正是要一个**可比较的深浅**——包含是传递的，一个组件的外框同时落在好几层
    窗口的内容区里，**只有最内那一层是它的父**（§5 的「一个卡不能有两个父」）。
    """
    parents = parents or {}
    deep = 1
    seen = {id(p)}
    cur = parents.get(id(p))
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        deep += 1
        cur = parents.get(id(cur))
    if deep > 1:
        return deep                       # 声明链没有环就数到这里；有环也停下（⓪ 单独报那一条）
    layout = p.get("layout")
    if not (isinstance(layout, dict) and all(_int(layout.get(k)) for k in ("x", "y", "w", "h"))):
        return 1
    for q in panels:
        if q is p:
            continue
        qinner = _panel_inner(q)
        if qinner is None or qinner["h"] < 1:
            continue
        if _panel_contains(qinner, layout):
            deep += 1
    return deep


def _panel_owner(c: dict, panels: list, depths: dict) -> dict | None:
    """罩住组件 `c` 的**最内层**窗口（没有就 None）——也就是它的父。

    与 client 的 `report-panels.containingPanelOf` 同一件事。**必须是「最内」**：包含是传递的，
    一份三层嵌套里最里面那张卡同时落在三层的 `inner` 里，而它的父只有一个，就是最里面那层。
    取「最内」＝取层数最大的那个（同一页的窗口彼此相套，层数互不相同）。

    ⚠️ `panels` / `depths` **由调用方给，而且是同一层的**（D3.8）：这里的判据是像素/栅格几何，
    只在**一套单位**里成立。层是坐标系，不是筛选——`_validate_page_panel_children` 传的就是
    目标那一层的窗口与那一层的深浅（`_panel_depth(层内的窗口们, q)`，故意不传 `parents`）。"""
    cl = c.get("layout")
    if not (isinstance(cl, dict) and all(_int(cl.get(k)) for k in ("x", "y", "w", "h"))):
        return None
    best = None
    for q in panels:
        if q is c:
            continue
        qinner = _panel_inner(q)
        if qinner is None or qinner["h"] < 1:
            continue
        if not _panel_contains(qinner, cl):
            continue
        if best is None or depths.get(id(q), 1) >= depths.get(id(best), 1):
            best = q
    return best


def _validate_page_panels(page: dict, ppath: str, errors: list[dict]):
    """一页上的窗口：**几条要互相看**的判据。逐组件那一趟判不了——它们问的是「和别的卡片
    什么关系」。

    ① **不许部分重叠**：窗口与**同一层**里任何别的组件，要么整个装进去、要么整个在外面。半进半出
       时「这张卡算不算在窗口里」这个问题**没有答案**（`contains` 是二值的），而两边的答法都
       说不通：算进去，它的另一半露在框外面；不算，那半截伸进框里的东西又是什么。
    ② **层数**不超过 `MAX_PANEL_DEPTH`。有声明的父就沿父链数（`_panel_depth`），没有才按几何数。
    ③ 一页最多 `MAX_PANELS` 个窗口。

    **「同一层」是 D3.8 加的**（§3.1；`report-layout` 的文件头写着同一条）：窗口里的子卡坐标是
    **相对父**的，拿它去比另一个窗口的**页绝对** `inner`，两个读数根本不在一个坐标系里——比出来
    的「撞」与「不撞」都是噪声。所以只跟**同一层**的成员比，层＝「声明在同一个父下的那些」
    （`_panel_parents`），没声明的一律画在页上、全在同一层里。**老定义（一条 `children` 都没有）
    里每个人都在页上**，于是这一条与从前逐字相同。

    两个推论，都是**有意**的：窗口与**它自己的**子卡不再走这一条——相对坐标下子卡横向永远在
    12 列内（横向越不出去），纵向由 `PANEL_CHILD_OUTSIDE` 单独报；跨层的窗口（一个在框里、
    一个在页上）也不再互相比——那是拖放那一侧的落点判据（client 的 `dropTargetsOf`，在**页像素**
    上做）管的事，本函数不做跨层换算。

    **判环在 ⓪**（`_validate_page_panel_children`），不在这里：那条要的是 `children`，是归属那
    一半的事。W 轮那句「几何上不可能成环」在相对坐标下不成立了，所以那里从「用不着」变成「必须
    有」——见那一段。
    """
    comps = [c for c in (page.get("components") or []) if isinstance(c, dict)]
    panels = [c for c in comps if c.get("type") == "panel"]
    if not panels:
        return
    if len(panels) > MAX_PANELS:
        errors.append(_err_at(f"{ppath}.components", "TOO_MANY_PANELS",
                              f"一页最多 {MAX_PANELS} 个窗口", got=len(panels)))

    parents = _panel_parents(comps, panels)
    layers: dict = {}
    for c in comps:
        layers.setdefault(_layer_key(parents, c), []).append(c)

    for ci, p in enumerate(comps):
        # ⚠️ 索引取的是**在 `comps` 里的位置**，不是「第几个窗口」——`ppath_i` 要指回真实那一项。
        # （原来是 `enumerate(panels)`，报出来的 `components[i]` 指的是别的组件：窗口排在第 3 位
        # 而它是第 1 个窗口时，报错会指到 `components[0]`。窗口的报错路径因此一直是错的。）
        if p.get("type") != "panel":
            continue
        ppath_i = f"{ppath}.components[{ci}]"
        inner = _panel_inner(p)
        if inner is None or inner["h"] < 1:
            continue                      # 上面 `_validate_panel` 已经报过（TOO_SHALLOW / LAYOUT_RANGE）
        for c in layers[_layer_key(parents, p)]:
            if c is p:
                continue
            layout = c.get("layout")
            if not isinstance(layout, dict) or not all(_int(layout.get(k)) for k in ("x", "y", "w", "h")):
                continue                  # 那张卡片自己上面报过
            # 相不相交：边贴边不算（并排摆一张卡在窗口右边正是要点），与 `report-layout.overlaps` 一致
            if not (layout["x"] < inner["x"] + inner["w"] and inner["x"] < layout["x"] + layout["w"]
                    and layout["y"] < inner["y"] + inner["h"] and inner["y"] < layout["y"] + layout["h"]):
                continue
            if _panel_contains(inner, layout):
                continue                  # 整个装进内容区 = 它是这个窗口的子卡
            # **反方向也放行**：反过来罩住它的那个窗口（p 在 c 的内容区里）。这是「窗口里套
            # 窗口」那一层——两个框是包含关系，不是相邻关系，`contains` 在那一侧同样成立。
            # 只对**窗口**放行：别的组件（卡片）都不是容器，一张大卡片把窗口圈住没有意义，
            # 客户端那边的 `canPlace` 也是同一条（`isPanelHolding` 只认 `type === 'panel'`）。
            if c.get("type") == "panel":
                cinner = _panel_inner(c)
                if cinner is not None and cinner["h"] >= 1 and _panel_contains(cinner, p["layout"]):
                    continue
            errors.append(_err_at(f"{ppath_i}.layout", "PANEL_PARTIAL_OVERLAP",
                                  f"窗口「{p.get('id')}」与卡片「{c.get('id')}」只叠了一部分"
                                  "——要么把它整个圈进内容区，要么挪开",
                                  got={"panel": p.get("id"), "component": c.get("id")},
                                  hint="半进半出时「这张卡算不算在窗口里」没有答案："
                                       "算进去，它的另一半露在框外；不算，伸进框里的那半截又是什么"))
        deep = _panel_depth(panels, p, parents)
        if deep > MAX_PANEL_DEPTH:
            errors.append(_err_at(f"{ppath_i}.layout", "PANEL_TOO_DEEP",
                                  f"窗口里套窗口最多 {MAX_PANEL_DEPTH} 层，「{p.get('id')}」是 {deep} 层",
                                  got=deep))

    _validate_page_panel_children(comps, panels, ppath, errors, parents)


def _validate_page_panel_children(comps: list, panels: list, ppath: str, errors: list, parents: dict):
    """`children` 与**几何**之间的一致性（`docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.1 / §5）。

    §3.1 把归属从「几何现算」改成「显式关系」，代价是多出**两份真相**：文档里的 `children`
    与卡片实际摆的位置。这份函数就是那道缝的看守——**两个方向都查**：

    - 写在 `children` 里、坐标却越出内容区 → 文档说它在这个窗口里，画面却不是；
    - 摆在这一层里、却没写进 `children` → 画面像在窗口里，文档说不是。

    只查一边的话，另一边的错会**静默**画成一个「看起来没问题但不跟手」的画面。子卡跟着窗口走、
    自己却画在页坐标上，作者看到的是「窗口里那张卡没进去」，根因却是两个字段打架。

    **缺省那一侧的闸**：一个窗口**根本没写 `children` 这个键**时，两个方向都不查它——那表示
    「这个窗口的关系还是 W 轮那套（几何现算）」，本方案 §4.1 的读入迁移会在作者碰到它时补上
    （D3.8 的**懒迁移**：不批量改用户文件），补之前不该报错。老定义因此逐字过（D3.1 的验收③）。
    **写了就得对**：写了 `children: []` 而这一层里躺着卡片，正是第二条要报的。

    **层（D3.8）**：`children` 一旦写上，那一片的坐标就是**相对父的内容区**的（§3.2）。于是
    「一致」这个词有了主语——只有**同一层**的两个矩形才在一套单位里。层＝「声明在同一个父下的
    那些」（`_panel_parents`），页那一层是「没声明过的那些」。两个方向都按层查：
    ② 是「相对坐标有没有越出内容区行数」（纯行数题，横向归 `LAYOUT_RANGE`）；
    ③ 是「**这一层**里最内层那个父是不是我」（`owner_in`，`_panel_owner` 的层内版）。
    ⚠️ ③ 因此**不再**用页坐标去问一个窗口里那张卡——那是两个坐标系比大小（D3.1–D3.3 那几轮
    里它是对的，因为那时子卡坐标还是页绝对的）。

    **`children` 装的是「直接子卡」，不是「里面所有的东西」（§5 的「一个卡不能有两个父」就是
    这条的推论）。** 包含是**传递**的：三层嵌套里最里面那张卡同时落在三层的 `inner` 里，若要
    「落在 `inner` 里就得写进 `children`」不加限定，它就得同时写进三层的 `children`——那正是
    规则「一个卡不能有两个父」要报的，两条判据会互相打架，而且嵌套越深报得越多。所以两侧都以
    **最内层的那个窗口**为准：一个组件只有一个父，`children` 是这棵树的边。

    **⓪ 环**：见那一段——D3.1 落地时不加 `PANEL_CYCLE` 的理由（几何上不可能成环）在相对坐标下
    不成立了，所以这一条从「用不着」变成「必须有」。
    """
    by_id = {}
    for c in comps:
        cid = c.get("id")
        if isinstance(cid, str) and cid:
            by_id.setdefault(cid, c)

    # 层：键是容器的 `id()`，页那一层是 `None`（见 `_layer_key`）
    layers: dict = {}
    for c in comps:
        layers.setdefault(_layer_key(parents, c), []).append(c)
    depth_cache: dict = {}

    def owner_in(key, c):
        """`c` 在**这一层**里归哪个窗口：层内最内层的那个（`_panel_owner` 的层内版）。

        `ps` 里是这一层的窗口；深浅也按这一层算（`_panel_depth(ps, q)` **不传 `parents`**，
        强制走几何）——同一层的坐标就是同一套，「被几个框套着」在这一层里是道纯几何题。"""
        ps = [q for q in layers.get(key, []) if q.get("type") == "panel"]
        if key not in depth_cache:
            depth_cache[key] = {id(q): _panel_depth(ps, q) for q in ps}
        return _panel_owner(c, ps, depth_cache[key])

    # ⓪ **不成环**。`children` 一旦成环，沿父链走的每一处都绕不出来：渲染树（`renderLayerOf`）、
    #    层数、读入迁移，全都建在「父链有限」这条上；本函数自己的 `_panel_depth` 也走这条链，
    #    所以它排在最前面。
    #    **为什么 D3.1 记的是「不加」**：那时的理由是几何——「A 罩住 B」蕴含 `A.y < B.y` 且
    #    `A.y + A.h ≥ B.y + B.h`，两条方向相反的大小关系不可能同时成立，于是两个窗口互相罩住
    #    在几何上就不存在。**相对坐标把那个证明拿掉了**（子卡的 layout 是相对父算的，「谁在谁
    #    里面」不再是一个可以比的数），所以这条从「用不着」变成「必须有」——那条记录就此作废。
    #    ⚠️ **客户端的写侧造不出环**：落点判据（`report-panels.dropTargetsOf`）挑的是**最内层**
    #    那个容器，一个窗口要成为搬运工的后代，它的内容区就得整个落在搬运工的内容区里——那时它
    #    自己就是那条「罩着的框」，两条豁免（`f.id === id` 与 `mine` 罩住 `f.outer`）把它排除掉。
    #    环只能从手改 / AI 生成那条路进来。
    seen_rings = set()
    for p in panels:
        index: dict = {}
        path: list = []
        cur = p
        while cur is not None:
            if id(cur) in index:
                ring = path[index[id(cur)]:]
                key = frozenset(id(x) for x in ring)
                if key not in seen_rings:
                    seen_rings.add(key)
                    names = [str(x.get("id")) for x in ring]
                    errors.append(_err_at(
                        f"{ppath}.components", "PANEL_CYCLE",
                        "窗口的 children 绕成了一个环：" + " → ".join(names + names[:1])
                        + "——子卡跟着父走，环里谁都不动",
                        got=names,
                        hint="`children` 是一棵树：父链要能走到头。"
                             "（自己写进自己的 children 也是这一条）"))
                break
            index[id(cur)] = len(path)
            path.append(cur)
            cur = parents.get(id(cur))

    # ① **一个组件只能有一个父**。子卡坐标是相对父的，「父是谁」必须有唯一答案。
    owners: dict = {}
    for p in panels:
        kids = p.get("children")
        if not isinstance(kids, list):
            continue
        for k in kids:
            if isinstance(k, str) and k:
                owners.setdefault(k, []).append(p)
    for kid, ps in owners.items():
        if len(ps) > 1:
            errors.append(_err_at(f"{ppath}.components", "PANEL_TWO_PARENTS",
                                  f"组件「{kid}」同时写在 {len(ps)} 个窗口的 children 里"
                                  "——一个组件只能有一个父",
                                  got={"child": kid, "panels": [p.get("id") for p in ps]},
                                  hint="子卡坐标是**相对父**的：两个父就等于同一个 layout.x "
                                       "有两种解读，同一份定义会画出两个样子"
                                       "（三层嵌套时最里面那张卡**只属于最内层**，外层不写它）"))

    for p in panels:
        kids = p.get("children")
        if not isinstance(kids, list):
            continue                      # 没写这个键 = 关系还没声明（读入迁移会补），两侧都不查
        pid = p.get("id")
        listed = [k for k in kids if isinstance(k, str) and k]
        inner = _panel_inner(p)

        # ② 正向：写进去的 id 得真实存在，而且**坐标得落在父的内容区里**。
        #    ⚠️ 判据在 D3.8 **换过**：从前是「几何上整个落在 `inner` 里」（那时子卡坐标还是页
        #    绝对的），现在子卡坐标是**相对父的内容区**的，于是这条变成一道纯行数题——相对坐标的
        #    第 0 行就是内容区顶，`y + h` 不能超过内容区的行数。**横向不用查**：相对坐标的 12 列
        #    **就是**父的内容区（§3.2 逐层重算列宽），`x + w ≤ 12` 由 `_validate_layout` 的
        #    `LAYOUT_RANGE` 管着——这就是 §5 那条 `PANEL_CHILD_OUTSIDE` 今天才诞生的理由：
        #    它只在「坐标是相对的」文档上有意义，而那种文档从 D3.8 起才产生。
        #    从前那个「落在更内层窗口的内容区里 ⇒ 认错父」的分支换了写法：比较得在**同一层**
        #    里做（`owner_in`），跨层的矩形不比大小。
        for k in listed:
            if k not in by_id:
                errors.append(_err_at(f"{ppath}.components", "PANEL_UNKNOWN_CHILD",
                                      f"窗口「{pid}」的 children 里有「{k}」，这一页上没有这个组件",
                                      got={"panel": pid, "child": k},
                                      available=sorted(by_id)))
                continue
            c = by_id[k]
            if c is p:
                continue                  # 自己写自己 = 长度为 1 的环，上面 ⓪ 报过（比这里准）
            layout = c.get("layout")
            if inner is None or inner["h"] < 1:
                continue                  # 这个窗口自己形状坏，上面报过
            if not (isinstance(layout, dict)
                    and all(_int(layout.get(q)) for q in ("x", "y", "w", "h"))):
                continue                  # 那张卡自己上面报过
            if layout["y"] + layout["h"] > inner["h"]:
                errors.append(_err_at(f"{ppath}.components", "PANEL_CHILD_OUTSIDE",
                                      f"窗口「{pid}」的 children 里写着「{k}」，它的坐标越出了内容区："
                                      f"y + h = {layout['y'] + layout['h']}，内容区只有 "
                                      f"{inner['h']} 行",
                                      got={"panel": pid, "child": k, "childLayout": layout,
                                           "rows": inner["h"]},
                                      hint="子卡坐标是**相对父的内容区**的：第 0 行是内容区顶"
                                           "（标题栏**不**算在里面），最后一行是"
                                           "「外框行数 − 标题栏行数」"))
                continue
            # 「认错父」：同一层里还有更内层的窗口罩着它。⚠️ 层键取 `id(p)`——**p 自己那一层**
            # （p 的 children 所在的那一套坐标），不是 `_layer_key(parents, p)`（p 属于哪一层）。
            # 两个键差一层，取错了比的就是两组不相干的矩形。
            near = owner_in(id(p), c)
            if near is not None and near is not p:
                errors.append(_err_at(f"{ppath}.components", "PANEL_CHILD_MISMATCH",
                                      f"窗口「{pid}」的 children 里写着「{k}」，但它落在同一层里更"
                                      f"里面的窗口「{near.get('id')}」的内容区里——它的父是那个，"
                                      "不是这个",
                                      got={"panel": pid, "child": k, "inner": inner,
                                           "nearer": near.get("id")},
                                      hint="children 记的是**直接**子卡：最里面那张卡只写在"
                                           "最内层的 children 里，外层不写它"))

    # ③ 反向：**直接**归这个窗口、却没写进 children 的。判据不是「落在我 inner 里」——那是传递的，
    #    会把孙子也算成儿子（见 docstring）。是「**这一层**里最内层的那个父就是我」。
    #    ⚠️ 查的是 **p 所在的那一层**（`layers` 的键就是层）：判据要拿**同一套单位**的矩形比大小，
    #    而 p 的 children 是另一层（`id(p)` 那一层）。所以这一条在层内问 p 的**同层成员**——
    #    那正是「画在框里却不跟框走」的画面：它没声明在 p 底下，坐标却落在 p 的内容区里。
    for key, members in layers.items():
        for p in [q for q in members if q.get("type") == "panel"]:
            kids = p.get("children")
            if not isinstance(kids, list):
                continue                  # 同上：没声明过关系的窗口，两侧都不查
            pid = p.get("id")
            listed = [k for k in kids if isinstance(k, str) and k]
            for c in members:
                cid = c.get("id")
                if c is p or not isinstance(cid, str) or not cid or cid in listed:
                    continue
                if owner_in(key, c) is not p:
                    continue
                layout = c["layout"]
                errors.append(_err_at(f"{ppath}.components", "PANEL_CHILD_MISMATCH",
                                      f"组件「{cid}」摆在窗口「{pid}」的内容区里，却不在它的 "
                                      "children 里——画面上它在窗口里，文档说不是",
                                      got={"panel": pid, "child": cid, "childLayout": layout},
                                      hint="把它写进那个窗口的 children；子卡坐标要相对父算，"
                                           "两份真相不一致时画的和存的是两回事"))


def _validate_join(source: dict, path: str, errors: list[dict]):
    """`dataSources[].join`：**这份源是一条关联，或者一条链**（一条的设计见 §4 的 A1，
    链见 §21）。

    这一层只判「这份定义**自不自洽**」——形状、关联方式、条数、主表写没写、链上有没有同一张表
    出现两次。至于「在这份数据上跑不跑得动」（关联表那个数据集在不在、两边的列在不在、关联后
    多少行）归 `report_join.apply_join` 判：那是同一件事，**不判两遍**（judged 两遍就会漂，而漂掉
    的模样是「保存说可以、导出被拒」）。`report_save` 会把 `apply_join` 的失败抬成 `errors[]` 里的
    一条（`dataSources[i].join`），所以作者看到的仍然是**一次报全部错**。

    **两种写法都收**：对象 = 一条（2026-09-26 之前、存量报表就是这样），数组 = 一条链（按顺序
    依次接上去）。它们在文档里是同一件事（`joins_of` 归一），所以路径也照**实际那一份**念——
    对象写法的错报 `.join.with.sheet`，数组写法的错报 `.join[0].with.sheet`，抄哪一条都能直接
    改到那一行。
    """
    raw = source.get("join")
    if raw is None:
        return
    if not isinstance(raw, (dict, list)):
        errors.append(_err_at(f"{path}.join", "BAD_JOIN",
                              "join 要写对象 {with, on, type}，或它们的数组（一条链）",
                              got=type(raw).__name__))
        return
    if isinstance(raw, list):
        for i, item in enumerate(raw):
            if not isinstance(item, dict):
                errors.append(_err_at(f"{path}.join[{i}]", "BAD_JOIN",
                                      "每一条关联都要写对象 {with, on, type}",
                                      got=type(item).__name__))
    joins = joins_of(source)
    for i, join in enumerate(joins):
        # 对象写法没有 `[i]` 这一段：路径照实际那一份念（见上面那段）
        jpath = f"{path}.join[{i}]" if isinstance(raw, list) else f"{path}.join"
        with_ = join.get("with")
        if not isinstance(with_, dict):
            errors.append(_err_at(f"{jpath}.with", "BAD_JOIN",
                                  "with 要写 {datasetId, sheet}：关联的是哪一份数据集里的哪张表",
                                  got=type(with_).__name__))
        else:
            for key in ("datasetId", "sheet"):
                v = with_.get(key)
                if not isinstance(v, str) or not v.strip():
                    errors.append(_err_at(f"{jpath}.with.{key}", "BAD_JOIN",
                                          f"with.{key} 要写非空字符串"))
        on = join.get("on")
        if not isinstance(on, list) or not on:
            errors.append(_err_at(f"{jpath}.on", "BAD_JOIN",
                                  "on 要写非空的关联键数组：[{left: 左边那列, right: 关联表那列}]",
                                  got=on if on is None else type(on).__name__))
        else:
            for k, pair in enumerate(on):
                if not isinstance(pair, dict) or not _nonempty(pair.get("left")) or not _nonempty(pair.get("right")):
                    errors.append(_err_at(f"{jpath}.on[{k}]", "BAD_JOIN",
                                          "每个关联键要写 {left, right} 两个非空的列名"))
        if join.get("type") not in JOIN_TYPES:
            errors.append(_err_at(f"{jpath}.type", "BAD_JOIN_TYPE",
                                  "关联方式只能写 left（左连接）或 inner（内连接）",
                                  got=join.get("type"), allowed=list(JOIN_TYPES),
                                  hint="right（换个主表）把主表换一下就行；"
                                       "full 在报表里只会造出一组说不清的 NULL"))
    # 同一张表在一条链上出现两次：形状层面的第二条（`chain_error` 与 `apply_join` 共用同一份
    # 实现——那一条是「一个实现、两处调用」，不是判两遍）
    dup = chain_error(joins, (source.get("datasetId"), source.get("sheet")))
    if dup:
        errors.append(_err_at(f"{path}.join", "DUPLICATE_JOIN", dup,
                              hint="要给同一张表挂两次（订单挂两次员工表：销售员、审核员），"
                                   "那得先有「区分两次」的列名前缀，一期没有"))
    # 关联源**必须**写明主表是哪一张：`sheet` 缺省（整份数据集交给 plan）那条老路下，
    # 「左表」是没有定义的——收窄前模型里躺着好几张表。
    if not _nonempty(source.get("sheet")):
        errors.append(_err_at(f"{path}.sheet", "BAD_JOIN",
                              "关联源要写明主表：sheet 写主表那张表的名字",
                              hint="这一份源的主表是哪一张，得有个说法才谈得上「关联」"))


def _nonempty(v) -> bool:
    return isinstance(v, str) and bool(v.strip())


def _resolve_joins(report: dict, contexts: dict, places: dict) -> list[dict]:
    """把带关联的那几份源的上下文换成**关联之后**的模型/画像，返回这上面的错。

    **为什么非得在这儿做**（而不是让 `validate` 自己看 `join`）：这份源的模型决定「哪些列存在」，
    而右表的列（`客户·地区`）只存在于关联之后。不收窄、不关联，拿右表列建的卡片会在保存时被判
    `UNKNOWN_FIELD`——**用户配出来的东西存不下去**，而屏幕上看不出是关联没生效（正是 A1 要防的
    那个孪生形态）。造视图这件事只有 `report_join.apply_join` 一份实现，这里只是替它把连接、
    收窄与「这份源是哪一份数据集」备齐。

    **一份源一条连接**：临时视图是按连接活的，各连各的互不影响；出错时把那份源的 `model` 置 None，
    `validate` 就会跳过它（`src_ctx[sid]` 的 model 是 None = 这份源已经判掉了），不会在下面
    叠出一串「没有可用的数据源」把真正的错埋掉。**链上重表那条是例外**：它在形状层已经报过一遍
    （同一个 `chain_error`），这里只置空、不报第二条（落点会是同一条 path）。
    """
    out: list[dict] = []
    if duckdb is None:
        return out    # 没有 duckdb 时上面的 `ensure_model` 早就回了 PROFILE_MISSING，走不到这里
    if not isinstance(report, dict):
        # **这里先于 `validate`**（调用点就在它上一行），所以「report 不是对象」这条得自己让开：
        # 不判的话 `report.get` 抛 AttributeError → HTTP 500，而它本该是 `validate` 那条
        # `BAD_REPORT_SHAPE`。调用点已经用同一个判断挑过 `_source_requests` 的入参，
        # 这里是同一件事的第二处，别再让它靠「反正下面会拦」。
        return out
    for i, s in enumerate(report.get("dataSources") or []):
        if not isinstance(s, dict) or not joins_of(s):
            continue
        sid = s.get("id")
        place = places.get(sid)
        ctx = contexts.get(sid) or {}
        if not place or ctx.get("model") is None or ctx.get("profile") is None:
            continue    # sheet 不认识之类：这份源上面已经判过，别叠第二条
        if chain_error(joins_of(s), (s.get("datasetId"), s.get("sheet"))):
            # 链上重表那一条**形状层已经报过**（两处调的是同一个 `chain_error`），而它与别的形状码
            # 不同：落点是**同一条** `dataSources[i].join`，报两遍作者看到的是同一句话说两次。
            # 模型照旧要置空——不置空的话，下面会拿一份没关联过的模型去判卡片，
            # 叠出一串假的「字段不存在」（A1 防的那个孪生形态反过来咬一口）。
            contexts[sid] = {"model": None, "profile": None}
            continue
        project_id, dataset_id, ddir = place
        sub_model, sub_profile = for_source(ctx["model"], ctx["profile"], s.get("sheet"))
        if sub_model is None:
            continue
        with _dataset_lock(f"{project_id}/{dataset_id}"):
            con = duckdb.connect(str(ddir / "data.duckdb"), read_only=True)
            try:
                got = apply_join(con, project_id, ddir, s, sub_model, sub_profile)
            except Exception as e:  # noqa: BLE001
                got = {"code": "BAD_JOIN", "message": f"这条关联建不出来：{e}"}
            finally:
                con.close()
        if isinstance(got, dict):
            out.append(_err_at(f"dataSources[{i}].join", got.get("code") or "BAD_JOIN",
                               got.get("message") or "这条关联建不出来",
                               **{k: v for k, v in got.items()
                                  if k in ("hint", "available", "rows", "leftRows",
                                           "rightRows", "limit")}))
            contexts[sid] = {"model": None, "profile": None}
            continue
        contexts[sid] = {"model": got[0], "profile": got[1]}
    return out


def _validate_doc_has_no_groups(report: dict, errors: list[dict]):
    """`doc.groups[]` 已经**退役**（2026-09-24 的 W 轮：窗口容器取代了逻辑分组）。

    报错而不是静默放过：`validate` 对顶层未知键**不设白名单**（`report` / `pages` /
    `dataSources` / `filters` 之外多几个键它一声不吭，那是给将来的键留的口子），所以一份留着
    `groups` 的老定义会**整个保存成功、框一个也不画**——屏幕上静默少一块，事后没人查得出来。
    这正是老组校验那段注释里防的同一个形态，只是这次的坏形状来自**版本升级**，
    不是手改。

    代价为零是有据的：本机 34 份报表定义里 `"groups"` 出现 **0** 次（`grep -rl '"dataSources"'`
    之后逐份查），所以这条不是迁移拦路虎，是给「从别处拿了一份老定义」那种情形的一句话。"""
    if report.get("groups") is None:
        return
    errors.append(_err_at("groups", "GROUPS_RETIRED",
                          "分组容器已经退役，改用窗口容器（`type: \"panel\"` 的组件）",
                          hint="窗口是一个组件：矩形写在 layout 里（能拉大拉小），"
                               "归属按几何包含现算——把框拉回来罩住原来那几张卡片即可，"
                               "然后把 groups 这个键删掉"))


def _validate_custom_theme(meta: dict, errors: list[dict], prefix: str = "report",
                           shape_code: str = "BAD_REPORT_SHAPE"):
    """`<prefix>.customTheme`（C4）的形状。**整键可省**（省掉 = 走 `report.theme` 那一套预置，
    与加这个字段之前逐字一致）；写了就必须两样都写全：`base` + `overrides`。

    **两处都必写**而不是「缺省就当 business」：这份定义是面板写出来的，它永远两样都写；
    对手写/拷来的 JSON，一句「要写 base」比一个静默的缺省值好查——与 `dataSources` 那条
    「没有源就写 []」同一条口径（写清楚比猜出来好）。

    三个错误码（计划 §C4.3 那张表）：名字不在预置那几套里 = `BAD_THEME`（与 `report.theme` 同一个码，
    它俩本来就是一回事）；槽名不在那 16 个里 = `BAD_THEME_SLOT`；颜色写错、或数组槽长度不对
    = `BAD_COLOR`。

    **`overrides` 是空对象合法且有意义**：作者进了自定义模式但还没动手改任何一格。
    那种状态下解析出来的颜色与 `base` 逐格相同（`base` 又多半就是 `report.theme` 那一套），
    客户端于是连产物里那第五个主题都不发（`extraThemeOfDoc` 判的就是「颜色与预置有没有差别」）
    ——但定义本身是合法的，不该拒。

    **`prefix` 与 `shape_code` 是给文档那一份用的**（`doc_schema`）：主题与槽位是**三族共用的
    机械**（方案 §1 —— 这一份里写不出任何按族分派），所以校验器只有这里一份，文档那边把这两样
    传进来即可。**`shape_code` 也要传**，不只是路径：`doc_schema` 自己那套错误码里「形状不对」
    叫 `BAD_DOC_SHAPE`，从它那儿冒出一个 `BAD_REPORT_SHAPE` 会让读日志的人以为报表那条链坏了
    （这个码只有测试在读，改它不牵动客户端）。两个默认值让报表那条路的调用点一个字都不用改。
    """
    ct = meta.get("customTheme")
    if ct is None:
        return
    if not isinstance(ct, dict):
        errors.append(_err_at(f"{prefix}.customTheme", shape_code,
                              'customTheme 要写 {"base": "business", "overrides": {}}，'
                              "不要就整个键省掉",
                              got=type(ct).__name__))
        return

    base = ct.get("base")
    if not isinstance(base, str) or base not in THEMES:
        errors.append(_err_at(f"{prefix}.customTheme.base", "BAD_THEME",
                              f"base 只能是 {'/'.join(sorted(THEMES))}"
                              f"（它就是「从哪一套预置开始改」，与 {prefix}.theme 同一份名单）",
                              got=base, allowed=sorted(THEMES)))

    ov = ct.get("overrides")
    if not isinstance(ov, dict):
        errors.append(_err_at(f"{prefix}.customTheme.overrides", shape_code,
                              'overrides 要写对象（改过的格子 {"page.bg": "#ffffff"}）；'
                              "一格都没改就写 {}",
                              got=type(ov).__name__))
        return

    for slot, val in ov.items():
        spath = f"{prefix}.customTheme.overrides.{slot}"
        if slot not in THEME_SLOTS:
            # 报出来而不是静默丢掉：留着不读就是「配了没反应」（与 C2 那两档拒写错键同一条口径）。
            errors.append(_err_at(spath, "BAD_THEME_SLOT",
                                  "这个槽不在可改的名单里（槽表只有颜色，字号/行高一类都不在其中）",
                                  got=slot, allowed=list(THEME_SLOTS)))
            continue
        _validate_theme_slot_value(slot, val, spath, errors)


def _validate_theme_slot_value(slot: str, val, spath: str, errors: list[dict]):
    """一个槽上的值。`scale` / `ec.palette` 是颜色数组，其余 14 个是一支颜色。

    **数组里坏一个颜色整槽报出来**（不是丢掉那一个）：半条色板比没有更难看，而这里已经是
    落盘前最后一道闸，报全比截断有用。"""
    rng = THEME_LIST_LEN.get(slot)
    if rng is None:
        if not isinstance(val, str) or not THEME_COLOR_RE.match(val):
            errors.append(_err_at(spath, "BAD_COLOR",
                                  f"{slot} 要写一支颜色，形如 #4f7cff 或 #abc（三位/六位十六进制）",
                                  got=val))
        return
    lo, hi = rng
    if not isinstance(val, list):
        errors.append(_err_at(spath, "BAD_COLOR",
                              f"{slot} 要写颜色**数组**（{'色阶两端' if slot == 'scale' else '图表色板'}）",
                              got=type(val).__name__))
        return
    if not lo <= len(val) <= hi:
        errors.append(_err_at(spath, "BAD_COLOR",
                              f"{slot} 要 {lo} 个颜色" if lo == hi else f"{slot} 要 {lo}..{hi} 个颜色",
                              got=len(val), min=lo, max=hi))
    for i, c in enumerate(val):
        if not isinstance(c, str) or not THEME_COLOR_RE.match(c):
            errors.append(_err_at(f"{spath}[{i}]", "BAD_COLOR",
                                  "颜色要形如 #4f7cff 或 #abc（三位/六位十六进制）", got=c))


def validate(report, sources: dict | None) -> list[dict]:
    """结构 + 语义，一次报全部错。返回空列表即通过。

    `sources` = `{源 id: {"model": …, "profile": …}}`，**每份源各自那份模型**（没按 sheet 收窄的
    整份，收窄在这里做）；`None` = 这张报表还没绑数据源（先在文件夹里建出空报表、进去再选源），
    那时任何取数组件都报 `NO_DATASOURCE`，纯文本的文档则一路通过。
    """
    errors: list[dict] = []
    if not isinstance(report, dict):
        return [_err_at("", "BAD_REPORT_SHAPE", "report 必须是对象")]

    ver = report.get("version", VERSION)
    if ver != VERSION:
        errors.append(_err_at("version", "BAD_VERSION", f"version 只能是「{VERSION}」，收到「{ver}」"))

    meta = report.get("report")
    if not isinstance(meta, dict):
        errors.append(_err_at("report", "BAD_REPORT_SHAPE", "report 要写 {name}（报表标题）"))
    else:
        if not isinstance(meta.get("name"), str) or not meta["name"].strip():
            errors.append(_err_at("report.name", "BAD_REPORT_SHAPE", "report.name 要是非空字符串"))
        theme = meta.get("theme")
        if theme is not None and theme not in THEMES:
            errors.append(_err_at("report.theme", "BAD_THEME", f"theme 只能是 {'/'.join(sorted(THEMES))}",
                                  got=theme, allowed=sorted(THEMES)))
        # 作者逐格改过的颜色（C4）。与 `theme` **并存**：给了 customTheme 时它的 `base` 说了算，
        # `theme` 退成「作者上一次挑的预置」（也是下次进自定义模式时的种子）。所以这里**不判**
        # 「两个都写了该报谁」——两个都写是常态，不是冲突。
        _validate_custom_theme(meta, errors)
        # 整份报表的卡片样式一档。缺省（整个键不写）＝ plain ＝ 加这个字段之前的样子。
        card_style = meta.get("cardStyle")
        if card_style is not None and card_style not in CARD_STYLES:
            errors.append(_err_at("report.cardStyle", "BAD_CARD_STYLE",
                                  "cardStyle 只能是 " + "/".join(CARD_STYLES)
                                  + "（plain 扁平 / outline 描边 / shadow 阴影 / round 圆角）",
                                  got=card_style, allowed=list(CARD_STYLES)))
        # **卡片头的对齐默认**（`report.headAlign`，2026-10-14）。与上面那一档同一条：整份报表一档，
        # 替的是「自己没写对齐的那些卡」的缺省；单卡写了自己的 `head.align` 就听它的。
        # 缺省（整个键不写）＝ left ＝ 加这个字段之前的样子。三值与 client 的 `ReportAlign` 同值。
        head_align = meta.get("headAlign")
        if head_align is not None and head_align not in TEXT_ALIGNS:
            errors.append(_err_at("report.headAlign", "BAD_HEAD_ALIGN",
                                  "headAlign 只能是 " + "/".join(TEXT_ALIGNS) + "（左 / 中 / 右）",
                                  got=head_align, allowed=list(TEXT_ALIGNS)))
        # **数值列的报表级默认格式**（`report.numberFormats`，2026-10-16 用户：「画布上的元件都只
        # 显示数据，没有单位的」→ 选定「报表级默认」那一档）。形状与单卡那个**逐位相同** ⇒
        # **复用同一支校验器**：键白名单、模板那三条，一条都不用在这儿再抄一遍
        # （抄一遍就是第二个真相）。差别只有一处，见 `ctype == "report"`
        # 那一支：`col` 不校验存在性。
        _validate_number_formats({"numberFormats": meta.get("numberFormats")}, "report", "report", {}, errors)
        # 产物打开时的形态。缺省（整个键不写）＝ paged，与加这个字段之前逐字一致。
        view = meta.get("view")
        if view is not None and view not in VIEWS:
            errors.append(_err_at("report.view", "BAD_VIEW", f"view 只能是 {'/'.join(sorted(VIEWS))}",
                                  got=view, allowed=sorted(VIEWS)))
        # 产物里那两颗控件锁不锁：true = 不出那颗控件、读者改不了，作者定的那套说了算。
        # **缺省就是都不锁**（不写这个键、或只写一半都算），所以存量报表自动获得这两颗控件。
        lock = meta.get("lock")
        if lock is not None:
            if not isinstance(lock, dict):
                errors.append(_err_at("report.lock", "BAD_REPORT_SHAPE",
                                      "lock 要写对象 {theme, view}，不要就整个键省掉",
                                      got=type(lock).__name__))
            else:
                for key in ("theme", "view"):
                    if key in lock and not isinstance(lock[key], bool):
                        errors.append(_err_at(f"report.lock.{key}", "BAD_REPORT_SHAPE",
                                              f"lock.{key} 要写 true / false",
                                              got=type(lock[key]).__name__))

    # --- 数据源（LLM 只写逻辑 id；真实 datasetId 落盘时由 stamp_sources 盖） ---
    # **空数组是合法的**：文件夹上「新建报表」先建出一份没有源的空壳，进设计器再选数据源。
    # 那时组件只可能是 text（取数组件由下面的 NO_DATASOURCE 拦），所以空真的能自洽。
    # 源的**条数**不设上限（挂一本工作簿 = 把它每张有数据的表各挂一条，条数由文件决定，不是用户
    # 一格一格拨的）。真正的闸是 `report_cube.MAX_CUBE_TOTAL_BYTES`——那是内嵌数据的总字节数，
    # 撞上了逐源降级成 frozen（卡片照旧显示数据，只是不随筛选变），**不拒存**。
    src_ctx: dict[str, tuple] = {}
    src_ids: list[str] = []
    raw_sources = report.get("dataSources")
    if not isinstance(raw_sources, list):
        errors.append(_err_at("dataSources", "BAD_REPORT_SHAPE",
                              'dataSources 要写 [{"id": "订单"}]；这份报表还没选数据源就写 []'))
    else:
        for i, s in enumerate(raw_sources):
            spath = f"dataSources[{i}]"
            if not isinstance(s, dict):
                errors.append(_err_at(spath, "BAD_REPORT_SHAPE", "每一份数据源要是对象"))
                continue
            sid = s.get("id")
            if not isinstance(sid, str) or not sid.strip():
                errors.append(_err_at(f"{spath}.id", "BAD_REPORT_SHAPE",
                                      '数据源要写 {"id": "订单"}（名字随你起，`{数据源}` 印的就是它）'))
                continue
            if sid in src_ids:
                # id 是文档里的键（组件按它认源），重了就没法说清谁是谁
                errors.append(_err_at(f"{spath}.id", "DUPLICATE_ID", f"id「{sid}」重复了"))
                continue
            src_ids.append(sid)
            sheet = s.get("sheet")
            if sheet is not None and (not isinstance(sheet, str) or not sheet.strip()):
                errors.append(_err_at(f"{spath}.sheet", "BAD_REPORT_SHAPE",
                                      "sheet 要么不写（整份数据集交给 plan），要么写一张表的名字",
                                      got=sheet))
                continue
            ctx = (sources or {}).get(sid) or {}
            model, profile = ctx.get("model"), ctx.get("profile")
            if model is not None and sheet:
                names = [x.get("name") for x in model.get("sheets") or []]
                if sheet not in names:
                    errors.append(_err_at(f"{spath}.sheet", "UNKNOWN_SHEET",
                                          f"这个数据集里没有 sheet「{sheet}」", available=names,
                                          hint="sheet 只在同一份工作簿里有多张表、要挑一张时才写"))
                    continue    # 这份源本身已经判掉了，绑它的组件不再重复报一次「没数据源」
            # 关联那条形状闸（跑不跑得动由 `apply_join` 判，见 `_validate_join`）。
            # **放在收窄之前**：形状不对时 `for_source` 的结果没有意义。
            _validate_join(s, spath, errors)
            src_ctx[sid] = for_source(model, profile, sheet)

    _validate_filters(report, src_ctx, src_ids, errors)
    # 读者那道**指标门槛**（§22.5）落在哪几张卡上、那几张卡又开了合计/小计 → 组件那一趟要用。
    # 与 `_validate_filters` 同一处算：它要的正是同一份 `src_ctx`/`src_ids`。
    mfilters = _measure_filters(report, src_ctx, src_ids)
    # 窗口的**标题栏筛选器**（`panel.filters`）指的那些 id 在不在：关系判据，要整份报表的
    # `filters` 才判得了，所以与筛选栏那一趟同一处（页循环之后）。见 `_validate_panel_filters`。
    _validate_panel_filters(report, errors)
    # 反过来那一半：一条筛选器**两个宿主都没占**（没有格子、也没有窗口列它）。同样要整份报表
    # 才判得了，所以也在这一处。见 `_validate_filter_hosts`。
    _validate_filter_hosts(report, errors)
    # 日期区间筛选器那几条（对比卡同期那一档要拿它当时间轴）。**在这里数一次**往下传：判在组件
    # 那一侧会变成逐卡重数一遍，而「几条算多」这件事只该有一处说法（见 `_date_range_filters`）。
    range_filters = _date_range_filters(report)

    # --- 页面与组件 ---
    pages = report.get("pages")
    if not isinstance(pages, list) or not pages:
        errors.append(_err_at("pages", "BAD_REPORT_SHAPE", "pages 要是非空数组"))
        return errors
    seen_ids: dict[str, str] = {}
    # 「这张报表里有哪些组件、各落在哪份源上」——抽屉的成员必须能在**本报表任意页**找到、且与
    # 发起卡片**同源**（§5.7）。索引整份建在这里而不是校验循环里边走边建：成员可能指向**后面**
    # 的页，那时它还没被遍历到，会被判成「没有这个组件」。
    comp_index: dict[str, str | None] = {}
    # 「这个 id 是**哪种**组件」——图片块不能当抽屉成员（它没有视图，摆进去只是一格空的），
    # 而那条判据要按 id 查类型。与 `comp_index` 同一趟建、同一个理由（成员可能指向后面的页）。
    comp_kind: dict[str, str] = {}
    # 整份文档里有几张图（图片块那条上限是**按份**算的，不是按页，见 `_validate_image`）。
    # 与 `comp_index` 同一个位置：跨页的账都得在页循环外面记。
    image_count = 0
    # 「这一页是什么」——**视图页要能被容器步认出来**（`step.view` 指的那一页必须带 `drillView`，
    # §3.2）。与 `comp_index` 同一趟建、同一个理由：`view` 可能指向**后面**的页。
    page_index: dict[str, dict] = {}
    for _page in pages:
        if not isinstance(_page, dict):
            continue
        _pid = _page.get("id")
        if _is_name(_pid) and _pid not in page_index:
            page_index[_pid] = _page
        for _comp in _page.get("components") or []:
            if not isinstance(_comp, dict) or not _is_name(_comp.get("id")):
                continue        # 没 id / id 不合法的组件下面自己会报，别进索引冒充成员
            _data = _comp.get("data")
            _bound = _data.get("source") if isinstance(_data, dict) else None
            if _bound is None:
                _bound = src_ids[0] if src_ids else None
            elif _bound not in src_ids:
                # 自己就带着 UNKNOWN_SOURCE，下面那条路会判掉它；别让它顶着个不存在的源名去
                # 污染别人的「跨源」判断（那一对错误指向的地方完全不同）。
                _bound = None
            comp_index[_comp["id"]] = _bound
            comp_kind[_comp["id"]] = _comp.get("type") if isinstance(_comp.get("type"), str) else ""
    for pi, page in enumerate(pages):
        ppath = f"pages[{pi}]"
        if not isinstance(page, dict):
            errors.append(_err_at(ppath, "BAD_REPORT_SHAPE", "每一页要是对象"))
            continue
        page_id = page.get("id")
        if not isinstance(page_id, str) or not page_id.strip():
            errors.append(_err_at(f"{ppath}.id", "BAD_REPORT_SHAPE", "页面要写非空的 id"))
        elif page_id in seen_ids:
            errors.append(_err_at(f"{ppath}.id", "DUPLICATE_ID", f"id「{page_id}」重复了"))
        else:
            seen_ids[page_id] = ppath
        if not isinstance(page.get("title"), str) or not page["title"].strip():
            errors.append(_err_at(f"{ppath}.title", "BAD_REPORT_SHAPE", "页面要写 title"))

        # **视图旗标**（`drillView`，设计见 `docs/REPORT-DRILL-VIEWS-PLAN.md` §2.2）：只许写 `true`。
        # 「不写」与「写 false」是两件事——后者会在这份定义里留下一个说不清的第三种状态，
        # 而九处过滤枚举里只要有一处写成 `page.get("drillView") is not False`，两种写法就分家了。
        if page.get("drillView") is not None and page.get("drillView") is not True:
            errors.append(_err_at(f"{ppath}.drillView", "BAD_REPORT_SHAPE",
                                  "drillView 只能写 true（不写就是普通页）；写成 false 与不写是两件事，"
                                  "把它删掉"))

        comps = page.get("components")
        if not isinstance(comps, list) or not comps:
            errors.append(_err_at(f"{ppath}.components", "BAD_REPORT_SHAPE", "页面要有至少一个组件"))
            continue
        has_filter = False
        for ci, comp in enumerate(comps):
            cpath = f"{ppath}.components[{ci}]"
            if not isinstance(comp, dict):
                errors.append(_err_at(cpath, "BAD_REPORT_SHAPE", "每个组件要是对象"))
                continue
            cid = comp.get("id")
            if not isinstance(cid, str) or not cid.strip():
                errors.append(_err_at(f"{cpath}.id", "BAD_REPORT_SHAPE", "组件要写非空的 id"))
            elif cid in seen_ids:
                errors.append(_err_at(f"{cpath}.id", "DUPLICATE_ID",
                                      f"id「{cid}」重复了（已在 {seen_ids[cid]}）"))
            else:
                seen_ids[cid] = cpath

            ctype = comp.get("type")
            if ctype not in COMPONENT_TYPES:
                errors.append(_err_at(f"{cpath}.type", "BAD_COMPONENT_TYPE",
                                      "组件类型只能是 " + "/".join(COMPONENT_TYPE_ORDER),
                                      got=ctype, allowed=sorted(COMPONENT_TYPES)))
                continue

            _validate_layout(comp, cpath, errors)

            # 合计/小计是 table 专有的，所以要**在下面那几条 continue 之前**判——text/filter 那两个
            # 分支各自 `continue` 走了，挂在某一支里就漏了另外两支。
            _validate_totals(comp, cpath, ctype, errors)
            # 形态（`query.mode`）与它连带的三条排斥，同一个位置、同一个理由
            _validate_table_mode(comp, cpath, ctype, errors)
            # 表格的显示选项（T6）形状那一半同样在这里判（理由与前两条一样：text/filter 各自
            # `continue` 走了）。另一半（列名在不在、是不是全藏了）要 plan，在 `_validate_number_formats`
            # 旁边——与 `_validate_compare` / `_validate_compare_measure` 同一套分法。
            _validate_table(comp, cpath, ctype, errors)

            # 对比卡的配置（形状那一半）也在这里判，理由与上面两条完全相同：text/filter 两个分支
            # 各自 `continue` 走了，挂在后面就漏掉「text 上混进一个 compare」这种死字段。
            # 另一半（要比第二个指标）要 plan，在 `_validate_number_formats` 旁边。
            # `range_filters` 是这一半唯一的跨卡片依赖：同期那一档要一条日期窗当时间轴。
            _validate_compare(comp, cpath, ctype, errors, range_filters)
            # 迷你趋势（T9）的形状同理，也在那几条 continue 之前：它只对 kpi 有意义，
            # 挂在后面判就漏掉「text 上混进一个 spark」这种死字段。
            _validate_spark(comp, cpath, ctype, errors)

            # 下钻阶梯同理，也要在那几条 continue 之前判：能发起的是 table / chart / compare，
            # 别处带上 `drill` 是个永远不生效的死字段（协议对未知键静默放行，不拦就没人发现）。
            if comp.get("drill") is not None and ctype not in DRILL_TYPES:
                errors.append(_err_at(f"{cpath}.drill", "BAD_DRILL",
                                      f"{ctype} 组件不能下钻（它上面没有可点的取值），把 drill 去掉",
                                      got=ctype, allowed=sorted(DRILL_TYPES)))
            # 点一格的去向（T10）与它的样子（D1 的 `selectStyle`）：与 `drill` 同一张类型表、同一处判。
            # 档位写错的静默最贵——屏幕上分不出「配成筛选器了」与「容器没配好」（见 `_validate_on_click`）。
            _validate_on_click(comp, cpath, ctype, errors)
            # 点一格**跳到哪儿**（D2 的 `jump`）：与 `onClick` 同一张类型表、同一处判——两个都是
            # 「点一格干什么」，互斥那一条也要在同一个位置才看得见对方（见 `_validate_jump`）。
            # 它比 `onClick` 多要三样：`page_index`（目标页得真实存在、且不是视图页）、
            # `src_ctx`/`src_ids`（`param.field` 与 `param.sources` 都要问数据源）。
            # 三样在这里都已就绪：`page_index` 与 `comp_index` 同一趟建在页循环**之前**（跨页引用），
            # `src_ctx` 建在数据源那一趟。
            _validate_jump(comp, cpath, ctype, errors, page_index, src_ctx, src_ids)

            # 下钻参数口径同理，也在这里判——而且**它比 `drill` 还宽**：`drill` 只对
            # table / chart / compare 有意义，`drillParams` 对**任何取数的卡片与文本块**都有意义
            # （文本块里那句 `{点击值}` 就是它在管）。所以这一条不按 ctype 过滤，五种类型一视同仁。
            _validate_drill_params(comp, cpath, errors)

            # 窗口容器（T 轮 W：取代逻辑分组）的形状与类型互斥，也在这几条 continue **之前**
            # 判：`filter`/`text`/`image` 各自 `continue` 走了，挂在后面就漏掉「指标卡上混进一个
            # panel」这种死字段。另一半（部分重叠、层数）要同页的其它卡片，在页循环末尾
            # （`_validate_page_panels`），与退役的组校验从前那个位置同一个理由。
            _validate_panel(comp, cpath, ctype, errors)

            # 2026-10-13（第一百三十一轮）新加那七种的形状与「只对 X 有意义」，
            # 与上面几条同一个位置、同一个理由：`filter`/`text`/`image`/`panel` 四个分支各自
            # `continue` 走了，挂在后面就漏掉「表格上混进一个 progress」这种死字段。
            # 六个函数各自把「挂错类型」与「形状不对」一起判（挂错了连形状都不用看）。
            _validate_divider(comp, cpath, ctype, errors)
            _validate_heading(comp, cpath, ctype, errors)
            _validate_progress(comp, cpath, ctype, errors)
            _validate_rank(comp, cpath, ctype, errors)
            _validate_metric_group(comp, cpath, ctype, errors)
            _validate_chart_table(comp, cpath, ctype, errors)

            # **卡片头**（2026-10-14）与上面那六条**相反**：它每一型都认，所以这里**不传 ctype**、
            # 也不在这儿 `continue` —— 但它仍要在各型那些 `continue` **之前**判，否则 text/image/
            # filter 那几支的头就没人看形状了。
            _validate_head(comp, cpath, errors)

            if ctype in ("divider", "heading", "spacer"):
                # 版式件三个：**不取数、没有查询**，与 text/image/filter/panel 同一套互斥语言，
                # 所以也各自在这里 `continue` 走掉（不进下面那条绑定路径——`data` 都没有，
                # 谈不上「打在哪份源上」，走下去只会被判 `NO_DATASOURCE`）。
                # 「取数组件才有的东西混进来」由 `_reject_layout_keys` 一次拒干净：那十七条
                # 逐支写必然漏，而这几支的 `continue` 又让通用尾巴那几条够不着它们。
                _reject_layout_keys(comp, cpath, f"{ctype} 组件不取数", errors)
                continue

            if ctype == "filter":
                # 筛选器组件**只是个位置**：筛选器的配置在文档级 `filters` 里（`_validate_filters` 管），
                # 组件自己只多一棵 `filterStyle`（那排控件在格子里怎么摆，紧跟着表校验）。
                # 所以这里只挡「它带上了别的组件才有的东西」——那些键一旦混进来，就成了一个既不显示
                # 也不生效的死字段，下次打开谁都说不清。
                #
                # **一页可以摆好几格**（2026-09-27）。从前这里有一条 `DUPLICATE_FILTER`：理由
                # 是「筛选器的选择状态是全局一份，同页两个格子渲的是同一排控件，对用户是纯粹
                # 的重影」。用户把那条上限撤了——「筛选器不要限制个数，一页中可以多个，这样可以
                # 满足在不同地方放置方便使用」：一页很长时，页尾要拨条件的人得先滚回页首，同一条
                # 筛选器在几个位置各放一份、取值只有一份（运行时按 `[data-filter]` 的宿主逐个
                # 回写），是**就近可拨**而不是重影。`has_filter` 这一格只留给下面那条
                # `VIEW_HAS_FILTER`（视图里一格都不放），与「几格」无关。
                has_filter = True
                if comp.get("data") is not None:
                    errors.append(_err_at(f"{cpath}.data", "FILTER_HAS_DATA",
                                          "filter 组件不取数，把 data 去掉"))
                if comp.get("format") is not None:
                    errors.append(_err_at(f"{cpath}.format", "BAD_FORMAT",
                                          "filter 组件不取数，条件格式无从作用，把 format 去掉"))
                if comp.get("textStyle") is not None:
                    errors.append(_err_at(f"{cpath}.textStyle", "BAD_TEXT_STYLE",
                                          "textStyle 只对 text 组件有意义，把 textStyle 去掉"))
                _reject_format_keys(comp, cpath, "filter 组件不取数", errors)
                _validate_filter_style(comp, cpath, errors)
                continue

            if ctype == "text":
                if not isinstance(comp.get("text"), str) or not comp["text"].strip():
                    errors.append(_err_at(f"{cpath}.text", "BAD_REPORT_SHAPE", "text 组件要写 text 内容"))
                if comp.get("data") is not None:
                    errors.append(_err_at(f"{cpath}.data", "TEXT_HAS_DATA",
                                          "text 组件不取数，把 data 去掉"))
                if comp.get("format") is not None:
                    errors.append(_err_at(f"{cpath}.format", "BAD_FORMAT",
                                          "text 组件不取数，条件格式无从作用，把 format 去掉"))
                _reject_format_keys(comp, cpath, "text 组件只有一段文字", errors)
                _validate_text_style(comp, cpath, errors)
                continue

            if ctype == "image":
                # 图片块**不取数**：图就在它自己的定义里（`image.data` 那串 data URI）。与文本块
                # 同一套互斥语言——它没有查询，条件格式与数字格式都无从作用。
                if comp.get("data") is not None:
                    errors.append(_err_at(f"{cpath}.data", "IMAGE_HAS_DATA",
                                          "image 组件不取数，把 data 去掉"))
                if comp.get("format") is not None:
                    errors.append(_err_at(f"{cpath}.format", "BAD_FORMAT",
                                          "image 组件不取数，条件格式无从作用，把 format 去掉"))
                _reject_format_keys(comp, cpath, "image 组件只有一张图", errors)
                # 张数在**整份文档**上数（不是每页）：进版本历史的是整份定义。只在越界那一下报一条
                # ——逐张报的话，第 9 张之后每一张都报一遍，一屏几十条同一个错。
                image_count += 1
                if image_count == MAX_IMAGES + 1:
                    errors.append(_err_at(f"{cpath}.image", "IMAGE_TOO_MANY",
                                          f"一份报表最多 {MAX_IMAGES} 张图片"
                                          "（图片存在定义里，定义会被每一次版本快照复制一份）",
                                          max=MAX_IMAGES))
                _validate_image(comp, cpath, errors)
                continue

            if ctype == "panel":
                # 窗口容器**不取数**：它自己不带查询，装的是别人的卡片（与 text/image/filter
                # 同一套互斥语言）。它也不进下面那条绑定路径——`data` 都没有，谈不上「打在哪份源上」，
                # 所以这里必须 `continue`（不然会被判 `NO_DATASOURCE`，而它根本不需要数据源）。
                if comp.get("data") is not None:
                    errors.append(_err_at(f"{cpath}.data", "PANEL_HAS_DATA",
                                          "panel 组件不取数，把 data 去掉",
                                          hint="窗口只是把别的卡片框起来；要取数的是装进去的那些卡片"))
                if comp.get("format") is not None:
                    errors.append(_err_at(f"{cpath}.format", "BAD_FORMAT",
                                          "panel 组件不取数，条件格式无从作用，把 format 去掉"))
                _reject_format_keys(comp, cpath, "panel 组件不取数", errors)
                # 形状那一半**不在这里调**：`_validate_panel` 在上面那几条 `continue` 之前
                # 已经跑过一次（那次对 `panel` 类型走的就是形状那一支），在这里再调一次
                # 每一条形状错都会报两遍。
                continue

            # textStyle 是文本支专有的：长在指标卡/表格/图表上同样是错的，与「text 组件不取数」
            # 同一套互斥语言。不拦的话它会一路静默穿过（没有白名单，见 _validate_text_style）
            if comp.get("textStyle") is not None:
                errors.append(_err_at(f"{cpath}.textStyle", "BAD_TEXT_STYLE",
                                      "textStyle 只对 text 组件有意义，把 textStyle 去掉"))
            # filterStyle 同理，反方向也拦：这里已经是「filter 以外」的那几条分支了
            if comp.get("filterStyle") is not None:
                errors.append(_err_at(f"{cpath}.filterStyle", "BAD_FILTER_STYLE",
                                      "filterStyle 只对 filter 组件有意义，把 filterStyle 去掉"))
            # `image` 也同理：跑到这一行说明这张卡片不是图片块（上面那一支已经 `continue` 走了），
            # 而图只有 image 组件画得出来（四个面在别的类型上根本不读 `image`）。
            if comp.get("image") is not None:
                errors.append(_err_at(f"{cpath}.image", "BAD_IMAGE",
                                      "image 只对 image 组件有意义，把 image 去掉"))
            # kpiStyle（`§22.9`）同理，只是方向相反：它是**指标卡专有**的，长在表格/图表/对比卡上
            # 同样是错的（上面那几支都 `continue` 走了，所以这里只剩这四种类型）。
            # `got`/`allowed` 与 `BAD_SPARK` 那一处逐字同款：屏幕上的症状只有「配了没反应」，
            # 模型得从错里读出「这字段该挂哪儿」才改得动。
            if ctype == "kpi":
                _validate_kpi_style(comp, cpath, errors)
            elif comp.get("kpiStyle") is not None:
                errors.append(_err_at(f"{cpath}.kpiStyle", "BAD_KPI_STYLE",
                                      f"kpiStyle 只对 kpi 组件有意义（{ctype} 没有版面旋钮可调）",
                                      got=ctype, allowed=["kpi"]))

            # `chart_table` 也用 `chart` 那个键（上半张图与图表卡片是同一件事，见 office-client
            # 里 `ReportChartTable` 那段说明），所以图型那一套校验它照样要过。
            if ctype in ("chart", "chart_table"):
                _validate_chart(comp, cpath, errors)
                # 样式旋钮与输出列无关，所以放在这儿（`_validate_chart_axis` 要等 plan 给的列角色）
                _validate_chart_style(comp, cpath, errors)

            # 这张卡片打在哪份源上。**缺省 = 第一份**，所以存量文档一字不改还是「打在第一份源上」；
            # 写了个不存在的 id 必须是硬错——悄悄回落到第一份源等于换了口径还不说。
            bound = (comp.get("data") or {}).get("source") if isinstance(comp.get("data"), dict) else None
            if bound is None:
                bound = src_ids[0] if src_ids else None
            elif bound not in src_ids:
                errors.append(_err_at(f"{cpath}.data.source", "UNKNOWN_SOURCE",
                                      f"没有名为「{bound}」的数据源", available=src_ids,
                                      hint="data.source 写的是 dataSources[].id；不写就是第一份源"))
                continue

            if bound is None or bound not in src_ctx:
                errors.append(_err_at(f"{cpath}.data", "NO_DATASOURCE",
                                      f"{ctype} 组件要取数，但这张报表还没选数据源",
                                      hint="先在左侧选一份数据源（.xlsx/.csv），或把这个组件删掉"))
                continue

            model, profile = src_ctx[bound]
            if model is None:
                # 这份源自己刚被判掉（表名不认识），别再叠一条「没数据源」把人指错地方
                continue

            planned = _validate_binding(comp, cpath, model, profile, errors)
            if planned is not None:
                if ctype in ("chart", "chart_table"):
                    _validate_chart_axis(comp, cpath, planned, errors)
                _validate_format(comp, cpath, ctype, planned, errors)
                # 与条件格式同形、同一个位置：它也要 plan 给的列角色（`col` 必须是度量列）
                _validate_number_formats(comp, cpath, ctype, planned, errors)
                # 日期格式（A5）同理，判据是 `plan` 给的 `dateLike`（日期列那一侧的对偶）
                _validate_date_formats(comp, cpath, ctype, planned, errors)
                # 归并之后那两个算子（A3）。它要 `planned` 的度量列，所以与上面两条同一个位置。
                _validate_measure_filter(comp, cpath, ctype, planned, errors)
                # 报表级那一条**指标门槛**（§22.5）落在这张卡上、而它又开了合计/小计 → 拒。
                # 与上一条同一个位置、同一份 `planned`（它给的度量列名就是「这张卡会不会被筛」）。
                _validate_measure_filter_host(comp, cpath, bound, planned, mfilters, errors)
                # 对比卡「要比第二个指标」那一条同理：有没有第二个指标只有 plan 说得出
                _validate_compare_measure(comp, cpath, planned, errors)
                # 表格的显示选项（T6）另一半：列名对不对、是不是全藏了，只有输出列知道。
                # 形状那一半不需要 plan，所以它在 `_validate_totals` 旁边（那两条 `continue` 之前）。
                _validate_table_columns(comp, cpath, planned, errors)
                # 阶梯要问「这个名字是不是这份源的维度」，也走 plan（同一处判断）。
                # `bound` / `comp_index` 是给抽屉那四条用的：成员要能在整份报表里找到、且同源；
                # `page_index` 是给 `step.view` 那两条用的：指的那一页得真的是一张视图。
                # `src_ctx` / `src_ids` 是给**逐级的 `jump`**（2026-09-25）用的：与组件级那个
                # `jump` 共用一处判据（`_validate_jump_obj`），于是目标页与 `param.field` 那几条
                # 要的上下文这里也得齐——四个都是同一趟建好的，传下去即可。
                _validate_drill(comp, cpath, ctype, model, profile, errors,
                                source_id=bound, comp_index=comp_index, page_index=page_index,
                                comp_kind=comp_kind, src_ctx=src_ctx, src_ids=src_ids)

        # **视图里不许放筛选器格子**（§2.5 ①）。放在**页循环的末尾**（成员循环之外）：
        # 它判的是「这一页里有没有」，与是哪一张卡无关，写在循环里会逐卡报一遍。
        #
        # 三条理由，每条独力就够：① 产物里筛选器按 `[data-filter]` 找宿主，而视图与正文是
        # **两个展示面**——同一份文档级选择绑在两个宿主上，控件的选中态会各画各的；
        # ② 视图默认不进正文，一个**看不见的**格子会让「整份文档有没有筛选器格子」这件事
        # 判错（`FILTER_NO_CELL` 那条会反过来漏报正文页缺格子的定义）；
        # ③ 视图里那排控件的位置由容器宽度决定，作者在画布上摆的位置本来就不作数。
        if page.get("drillView") is True and has_filter:
            errors.append(_err_at(f"{ppath}.components", "VIEW_HAS_FILTER",
                                  "视图里不放筛选器格子——它会与正文那一份绑同一个选择，"
                                  "两处控件的选中态会各画各的",
                                  hint="把筛选器留在正文的页上；视图里只放要展示的卡片"))

        # 窗口容器里那几条**要互相看**的判据（部分重叠 / 层数 / 个数）。放在**页循环的末尾**
        # ——它判的是「这一页上谁压着谁」，与是哪一张卡无关，写在成员循环里会逐卡报一遍。
        # 也放在**页内**而不是页间：归属是几何包含，跨页的两个矩形谈不上包含关系。
        _validate_page_panels(page, ppath, errors)

    # 退役的 `doc.groups[]`：留着它必须**报错**而不是静默放过（`validate` 不设顶层键白名单，
    # 老定义会整个保存成功、框一个不画）。见 `_validate_doc_has_no_groups`。
    _validate_doc_has_no_groups(report, errors)

    return errors


# ---------------------------------------------------------------------------
# 落盘
# ---------------------------------------------------------------------------

def stamp_sources(report: dict, dataset_ids: dict[str, str]) -> dict:
    """把内部 datasetId **逐源**盖进 `dataSources[]`（`{源 id: datasetId}`）。LLM 若自己写了就覆盖
    ——那是它猜的，不值得一次往返。

    同一个工作簿挂两张表时两份源的 datasetId **本来就可以相同**（数据集是按文件建的），
    所以这里按 id 各盖各的，不是「同一个盖给每一条」——后者会在一份源换过文件之后把旧 id
    盖到新源头上。

    `dataset_ids` 为空（还没选数据源的空报表）时只补 version，**不往源里写 null**——
    写进去会让 `{"id": "数据", "datasetId": null}` 这种半成品落盘，而客户端读它时
    「有键但为空」和「没这个键」是两种走法。
    """
    out = copy.deepcopy(report)
    out["version"] = out.get("version") or VERSION
    for s in out.get("dataSources") or []:
        if isinstance(s, dict) and s.get("id") in dataset_ids:
            s["datasetId"] = dataset_ids[s["id"]]
    return out


def _source_requests(req: dict, report: dict) -> tuple[list[tuple[str, dict]], dict | None]:
    """请求 → 逐源的一组「去哪份数据集」子请求：`[(源 id, {projectId, datasetId|sourcePath}), …]`。

    两种形状：
    - **新**：`sources: [{"sourceId": "订单", "datasetId": …|"sourcePath": …}, …]`——每份源各指各的。
      没给 datasetId 就回落到这份源**文档里已经盖着的那个**（存过一次的报表就不必再传一遍）。
    - **旧**：只给顶层 `datasetId`/`sourcePath`，没有 `sources`——那是与 sidecar 同期发布的客户端
      一直在用的形状，当成「整份报表就一份源」，每一条声明都指向它。

    返回 `(请求表, None)` 或 `([], 错误体)`。
    """
    declared = [s.get("id") for s in (report.get("dataSources") or [])
                if isinstance(s, dict) and isinstance(s.get("id"), str) and s["id"].strip()]

    raw = req.get("sources")
    if not isinstance(raw, list) or not raw:
        sub = {k: req.get(k) for k in ("datasetId", "sourcePath")}
        return [(sid, sub) for sid in declared], None

    by_id: dict[str, dict] = {}
    for it in raw:
        if not isinstance(it, dict):
            return [], _err("ARG_INVALID", "sources 里每一项要是对象")
        sid = it.get("sourceId")
        if not isinstance(sid, str) or not sid.strip():
            return [], _err("ARG_INVALID", "sources 里每一项要写 sourceId（= dataSources[].id）")
        by_id[sid] = it

    # 文档里那个盖过的 datasetId：客户端第二次起就不必再传，也让「只改了一个组件」这种保存
    # 不必带上全部源的句柄。**只认文档里的，不认自己猜的。**
    stored = {s.get("id"): s.get("datasetId") for s in (report.get("dataSources") or [])
              if isinstance(s, dict)}
    out: list[tuple[str, dict]] = []
    for sid in declared:
        it = by_id.get(sid) or {}
        sub = {
            "datasetId": it.get("datasetId") or stored.get(sid),
            "sourcePath": it.get("sourcePath"),
        }
        if not sub["datasetId"] and not sub["sourcePath"]:
            return [], _err("ARG_INVALID",
                            f"数据源「{sid}」没给 datasetId，文档里也没有——先导入一次再保存")
        out.append((sid, sub))
    extra = [sid for sid in by_id if sid not in declared]
    if extra:
        return [], _err("ARG_INVALID", f"sources 里的 {'、'.join(extra)} 不在 dataSources 里")
    return out, None


def report_save(req: dict) -> dict:
    """校验 → 逐源盖 datasetId → 把结果回给调用方。

    **不落盘**：Report JSON 是用户的资产，只存在项目树里一份（`projects-files/`），由客户端
    在发布时直接写进去。这里此前还会写一份 `<share>/<runId>/report.json`，那让「哪份是权威」
    随读者而变（换主题读 run 目录那份、重新生成读树里那份，手改会被静默盖掉），已删。

    **没有数据源也能过**：`dataSources: []` 是「先建空壳、进设计器再选源」那条路的入参。
    那时跳过数据集解析，拿 `None` 去校验——取数组件会被 `NO_DATASOURCE` 拦下，纯文本的文档通过。
    空数组与缺键**不是一回事**：键还是要写（写 `[]`），缺了照样报 `BAD_REPORT_SHAPE`——
    生成方漏写这个键是实打实的疏忽，不该被当成「他就是想建空报表」静默收下。

    多源时**一次 IPC 把每份源都解析掉**：`sources` 那组子请求各走一遍 `_existing_dataset` +
    `ensure_model`，同一份 datasetId 只解析一次（一个工作簿挂两张表时它是同一个）。
    """
    report = req.get("report")
    requests, err = _source_requests(req, report if isinstance(report, dict) else {})
    if err:
        return err

    contexts: dict[str, dict] = {}
    dataset_ids: dict[str, str] = {}
    cache: dict[str, tuple] = {}     # 请求里的句柄 → (model, profile, datasetId, ddir)：同一份数据集只解析一次
    places: dict[str, tuple] = {}    # 源 id → (projectId, datasetId, ddir)：带关联的那几份要拿它开连接
    for sid, sub in requests:
        key = sub.get("datasetId") or sub.get("sourcePath") or ""
        got = cache.get(key)
        if got is None:
            pre = _existing_dataset({**sub, "projectId": req.get("projectId")})
            if isinstance(pre, dict):
                return pre
            project_id, dataset_id, ddir = pre
            profile, model = ensure_model(project_id, dataset_id, ddir)
            if profile is None or model is None:
                return _err("PROFILE_MISSING", f"数据集 {dataset_id} 的画像生成失败，无法校验报表")
            got = cache[key] = (model, profile, dataset_id, ddir, project_id)
        contexts[sid] = {"model": got[0], "profile": got[1]}
        dataset_ids[sid] = got[2]
        places[sid] = (got[4], got[2], got[3])

    # 关联那几份源的上下文换成**关联之后**的模型（见 `_resolve_joins`），它的失败也进同一张清单。
    join_errors = _resolve_joins(report, contexts, places)
    errors = join_errors + validate(report, contexts if requests else None)
    if errors:
        return {"ok": False, "category": "REPORT_INVALID", "errors": errors,
                "datasetId": next(iter(dataset_ids.values()), None),
                "message": f"报表有 {len(errors)} 处需要修正",
                "markdown": f"**报表有误**：{len(errors)} 处需要修正"}

    stamped = stamp_sources(report, dataset_ids)
    return {"ok": True, "datasetId": next(iter(dataset_ids.values()), None),
            "datasetIds": dataset_ids, "report": stamped,
            "markdown": f"报表「{(stamped.get('report') or {}).get('name') or ''}」已生成"}
