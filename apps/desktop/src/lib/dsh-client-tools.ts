/**
 * 交给 dsh 的**客户端工具**目录（扁平形状 `{name, description, parameters}`——dsh 的
 * `ToolDefinition` 就长这样，**不是** OpenAI 那层 `{type:'function', function:{…}}`）。
 *
 * 按**入口**给：主面板是 `confirm` + 内嵌浏览器三件；伴随小窗是 `confirm` + 该文件族的读/写两件。
 *
 * ⚠️ 工具**描述**在这里就是契约：dsh 接管之后我们那份 system prompt 没了，模型只能从这里知道
 * "`app`/`wb` 已预绑定"、"改完要 `wb.Save()`"这类事实。这里漏一条，模型就会写出新建/打开工作簿
 * 的代码，或者改完不保存——都是静默的错。
 */
import type { DshEntry } from './dsh';
import type { OfficeFamily } from './office-client';

/** dsh 的 `ToolDefinition` 形状（只用到名字/描述/参数 schema）。 */
export interface DshToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const OBJ = (
  props: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: 'object',
  properties: props,
  ...(required.length ? { required } : {}),
});
const STR = (desc: string): Record<string, unknown> => ({
  type: 'string',
  description: desc,
});
const NUM = (desc: string): Record<string, unknown> => ({
  type: 'number',
  description: desc,
});
const ARR = (
  items: Record<string, unknown>,
  desc: string,
): Record<string, unknown> => ({ type: 'array', items, description: desc });

/**
 * **关键节点确认**：在桥上挂起一次工具调用，把进度/中间结果/待选方案弹给用户。
 * 用户选了什么作为工具结果回给模型；用户也可能不选、改说一句话（那会作为**修改要求**一起回）。
 */
export const CONFIRM_TOOL: DshToolSchema = {
  name: 'confirm',
  description:
    '【关键节点确认】暂停执行，把当前进度/中间结果/待选方案**弹窗**给用户确认。' +
    '在完成重要阶段（如数据计算完成、准备写最终表格前、生成方案后）时调用，不要一条龙静默跑完。\n' +
    '**要给用户选的时候把选项列出来**：\n' +
    '· 只让用户在几个方案里挑**一个** → `mode: "single"` + `options`（界面出单选）；\n' +
    '· 让用户勾**若干项**（要产出哪几张表、要包含哪些列/章节） → `mode: "multi"` + `options`（界面出复选）；\n' +
    '· 只是「看懂了就往下做」 → **不给 `options`**（界面就是一颗「开始执行」）。\n' +
    '· **做报表要挑主题**时用 `preset: "report-theme"`：界面会出**内置主题画廊**（96 套，带色板），' +
    '候选由界面给，**不要自己列主题**；用户挑中的那一套，完整色号会作为工具结果回给你，照它渲染。\n' +
    '用户选了什么会作为工具结果回给你；用户也可能**一项都不选**、只在下面写一句要求' +
    '（那会作为**修改要求**一起回给你）——**这也是回答**，别当成没回应、更不要原地再问一遍。\n' +
    '（"我自己不挑、你定"这条路界面上**已经有一颗键**——页脚的「交给 AI 自主决策」，' +
    '你**不要**再把它列进 `options`。）\n' +
    '⚠️ 选项要**具体可执行**（写清那个选择意味着什么），不要把开放问题伪装成选项。',
  parameters: OBJ(
    {
      text: STR('展示给用户的 Markdown 内容（当前进度/中间结果/待确认的方案）'),
      mode: STR('单选还是多选：`single`（默认，选一个）/ `multi`（可勾多个）。给了 options 才有意义'),
      preset: STR('内建呈现：`report-theme` = 报表主题画廊（96 套色板）。给了它就不要再给 options'),
      options: ARR(
        OBJ(
          {
            label: STR('选项文字（用户看到并选择的那一行）'),
            description: STR('这个选项意味着什么（一句话，可省略）'),
          },
          ['label'],
        ),
        '候选项。只在需要用户做选择时给；不给就是单纯的「确认继续」',
      ),
    },
    ['text'],
  ),
};

/**
 * **伴随小窗**：读 / 改用户**此刻开着的那一份**——三族各一套。
 * 族由**文件后缀**定（`familyOfPath`，与 sidecar 同一套）；伴随窗开在哪一族，
 * 就只注册那一族的两个工具——这样模型看到的变量名与保存方式**与它面对的那个应用一致**。
 */
const READ_MAX_DESC: Record<OfficeFamily, string> = {
  sheet: '每个工作表最多取多少行数据，默认 20',
  doc: '最多取多少个段落，默认 200（文档的"行"是段落）',
  deck: '最多取多少页，默认 80',
};

const EXEC_CONTRACT: Record<OfficeFamily, string> = {
  sheet:
    'python：变量 `app`（Application）与 `wb`（当前工作簿）**已预绑定**（另送 `ws` = 第一张表），直接用；' +
    '禁止新建/打开/关闭工作簿；改完必须 `wb.Save()`（需要重算加 `app.Calculate()`）；不要 import 任何模块，' +
    '不要用 subprocess/os/eval/exec/open/__import__（会被拒绝）。' +
    '单元格里的数字可能是**文本型**（"90" 而不是 90），判断/转数值用 `try: float(cell.Value)` 包住。\n' +
    '工作表增删/移动（真机踩过：写成「先建再搬」+ `Move()` 不带参数，COM 会把表**搬到一个新工作簿**，' +
    '凭空产生「工作簿1/2/3」——不要这样试）：\n' +
    '· **在末尾新建（一次到位，用位置参数）**：`ws = wb.Worksheets.Add(None, wb.Worksheets(wb.Worksheets.Count))`——' +
    'WPS 会**忽略命名参数 `After=`**（表会跑到第一位），位置参数在 Excel/WPS 都认；不要先建再搬；\n' +
    '· **移动已有表**（确需时才做）：`ws.Move(None, wb.Worksheets(wb.Worksheets.Count))`，同样用位置参数；' +
    '**绝不能调用不带参数的 `ws.Move()`**（COM 语义是"移到新工作簿"）；\n' +
    '· 改完立刻自检：`assert ws.Parent.Name == wb.Name`，且 `wb.Worksheets(wb.Worksheets.Count).Name == ws.Name`；' +
    '不成立就**停下如实报告**，同时把误建的工作簿关掉（`app.Workbooks(i).Close(SaveChanges=False)`，' +
    '**从后往前遍历**），不要反复换参数重试；\n' +
    '· 删表 `ws.Delete()`；重命名 `ws.Name = "…"`（重名会抛错，先判断）。\n' +
    'vba：把模块写进当前 .xlsm 工程并运行（**仅 .xlsm**；xlsx/csv 写不进去，要如实告诉用户先转 xlsm）。',
  doc:
    'python：变量 `app`（Word/WPS 文字 Application）与 `doc`（当前文档）**已预绑定**，直接用；' +
    '禁止新建/打开/关闭文档；改完必须 `doc.Save()`；不要 import 任何模块，不要用 subprocess/os/eval/exec/open/__import__（会被拒绝）。\n' +
    '常用对象模型：段落 `doc.Paragraphs(i).Range.Text`（**i 从 1 开始**）、样式名 `doc.Paragraphs(i).Style.NameLocal`、' +
    '表格 `doc.Tables(i).Cell(r, c).Range.Text`、查找替换 `doc.Content.Find.Execute(FindText=..., ReplaceWith=..., Replace=2)`。\n' +
    '⚠️ 读到的段落文本**不带**段落标记（读取时已去掉），改的时候按"一段一条"改，别自己往文本里塞 `\\r`。',
  deck:
    'python：变量 `app`（PowerPoint/WPS 演示 Application）与 `prs`（当前演示稿）**已预绑定**（另送 `slide` = 第一页），直接用；' +
    '禁止新建/打开/关闭演示稿；改完必须 `prs.Save()`；不要 import 任何模块，不要用 subprocess/os/eval/exec/open/__import__（会被拒绝）。\n' +
    '常用对象模型：页 `prs.Slides(i)`（**i 从 1 开始**）、形状 `prs.Slides(i).Shapes(j)`、' +
    '形状文字 `shape.TextFrame.TextRange.Text`（**先判 `shape.HasTextFrame` 与 `shape.TextFrame.HasText`**——' +
    '图片/线条没有文字框，硬读会抛；也别去索引不存在的形状，那会报 Integer out of range）。',
};

/** 该族的两个工具：读「打开中的那份」+ 在它上面执行。 */
function openFileTools(family: OfficeFamily): DshToolSchema[] {
  const [readName, execName, noun, readWhat] = {
    sheet: [
      'read_open_workbook',
      'exec_on_open_workbook',
      '工作簿',
      '每个工作表的名字、行数、表头，以及前若干行数据',
    ],
    doc: [
      'read_open_document',
      'exec_on_open_document',
      '文档',
      '段落清单（**带样式名**，如「标题 1」「正文」）与表格的规模',
    ],
    deck: [
      'read_open_presentation',
      'exec_on_open_presentation',
      '演示稿',
      '每一页的文字（按形状顺序，标题通常在最前）',
    ],
  }[family];
  const readTool: DshToolSchema = {
    name: readName,
    description:
      `读用户**此刻打开着的**那份${noun}：${readWhat}。` +
      '需要更多时再调一次并把 maxRows 调大（想看某几段/某几页就取够覆盖它）。' +
      `**只读，不改任何东西**——要改请用 ${execName}。` +
      (family === 'sheet'
        ? ''
        : '\n⚠️ 这里只回文字与规模，**排版/颜色/图片看不见**：要动它们，先按这里的文字定位到具体位置再说，别凭空猜。'),
    parameters: OBJ(
      {
        maxRows: NUM(READ_MAX_DESC[family]),
        ...(family === 'sheet' ? { sheets: ARR(STR('工作表名'), '只看这几张表；不填则看全部') } : {}),
      },
      [],
    ),
  };
  const execTool: DshToolSchema = {
    name: execName,
    description:
      `在用户**此刻打开着的那个** Office/WPS 实例上执行代码，**直接改那份${noun}**（不是副本，改完用户屏幕上就是新的）。\n` +
      EXEC_CONTRACT[family] +
      '\n需要生成新文件（另存/导出）时保存到**当前文件所在目录**并起个新名字（别覆盖当前文件），用绝对路径。' +
      '\n脚本请写成**幂等可重跑**的（上次可能已留下一部分改动）。执行结果里的 stdout / 报错会回给你，出错就改代码再试。',
    parameters: OBJ(
      {
        code: STR('要执行的代码'),
        ...(family === 'sheet'
          ? {
              lang: STR('python 或 vba；默认 python'),
              moduleName: STR('vba 模块名（lang=vba 时用，默认 Module1；ThisWorkbook 表示写进工作簿事件）'),
            }
          : {}),
        description: STR('这次执行要做什么（一句话，给用户看）'),
      },
      ['code'],
    ),
  };
  return [readTool, execTool];
}

/** 三族 × 两个工具（schema 是常量，建一次就够）。 */
const OPEN_FILE_TOOLS: Record<OfficeFamily, DshToolSchema[]> = {
  sheet: openFileTools('sheet'),
  doc: openFileTools('doc'),
  deck: openFileTools('deck'),
};

/**
 * **内嵌浏览器**（主面板）：截图 / 出 PDF / 应用内打开页面。
 *
 * 🔴 **不要在 `pwsh` 里找 `chrome.exe` / `msedge.exe`**：客户端自己就是 WebView2，
 * 这三个工具由**客户端**渲染（隐藏窗口 + CDP 截图 / PrintToPdf），不起外部进程。
 * 路径一律**绝对路径**（工具跑在客户端进程里，它的 cwd 不是会话工作区）。
 */
export const WEB_SNAPSHOT_TOOL: DshToolSchema = {
  name: 'web_snapshot',
  description:
    '【内嵌浏览器截图】把一个 HTML（或本地 HTML 文件）用客户端内置的 WebView2 渲染成 PNG。' +
    '验自己生成的 HTML / 图表有没有画出来时**用它**，不要用 pwsh 启动 Chrome/Edge。\n' +
    '· `html` 与 `file_path` 二选一（文件不会被改动；`file_path` 也要在会话工作区里）；\n' +
    '· `out_path` 写**绝对路径**（必须在这一轮的会话工作区里，如 `<cwd>/work/shot.png`），父目录会自动建；\n' +
    '· 截完再用 `read_image` 看这张 PNG；\n' +
    '· 图表/外部资源多的时候把 `settle_ms` 调大（缺省 500ms）。' +
    '⚠️ 渲染引擎是 WebView2（Edge），与客户端看到的一致；它不是用户机器上的 Chrome。',
  parameters: OBJ(
    {
      html: STR('要渲染的 HTML 全文（与 file_path 二选一）'),
      file_path: STR('本地 HTML 文件（绝对路径；与 html 二选一）'),
      out_path: STR('PNG 输出路径（绝对路径）'),
      width: NUM('视口宽（px，缺省 1280）'),
      height: NUM('视口高（px，缺省 900）'),
      full_page: { type: 'boolean', description: '截整页（缺省 true）；false = 只截视口' },
      settle_ms: NUM('等页面画完的额外毫秒（缺省 500）'),
    },
    ['out_path'],
  ),
};

export const WEB_PDF_TOOL: DshToolSchema = {
  name: 'web_pdf',
  description:
    '【内嵌浏览器打印 PDF】把 HTML（或本地 HTML 文件）用客户端 WebView2 的 `PrintToPdf` 打成矢量 PDF。' +
    '与 `web_snapshot` 同一条渲染路，只是出口是 PDF；**不要用 pwsh 启动 Chrome 打印**。\n' +
    '· `html` / `file_path` 二选一；`out_path` 写**绝对路径**（`file_path` 与 `out_path` 都要在会话工作区里）；\n' +
    '· 纸型按英寸给（`page_w_in` / `page_h_in`；缺省 A4 横 11.69×8.27）；\n' +
    '· `settle_ms` 同上（图表多就调大）。',
  parameters: OBJ(
    {
      html: STR('要打印的 HTML 全文（与 file_path 二选一）'),
      file_path: STR('本地 HTML 文件（绝对路径；与 html 二选一）'),
      out_path: STR('PDF 输出路径（绝对路径）'),
      page_w_in: NUM('纸宽（英寸）'),
      page_h_in: NUM('纸高（英寸）'),
      content_width_px: NUM('页面内容宽（px，缺省 1228）——打印侧按它算缩放'),
      settle_ms: NUM('等页面画完的额外毫秒（缺省 500）'),
    },
    ['out_path'],
  ),
};

export const WEB_OPEN_TOOL: DshToolSchema = {
  name: 'open_in_app',
  description:
    '【应用内浏览器】在客户端里开一个**可见的** WebView2 窗口打开页面（本地 HTML 绝对路径或 http(s) 链接）。' +
    '要让用户看一个页面时**用它**，不要用 `start` / `explorer` / `msedge` 去开系统浏览器。',
  parameters: OBJ(
    {
      target: STR('本地文件绝对路径，或 http(s) URL'),
      title: STR('窗口标题（可省略）'),
    },
    ['target'],
  ),
};

/** 主面板的内嵌浏览器三件套（顺序即模型看到的工具顺序，放在 `confirm` 之后）。 */
export const WEB_TOOLS: DshToolSchema[] = [WEB_SNAPSHOT_TOOL, WEB_PDF_TOOL, WEB_OPEN_TOOL];

/**
 * 按入口取交给 dsh 的客户端工具目录。
 *
 * - **主面板**：`confirm` + 内嵌浏览器三件（截图 / PDF / 应用内打开）。
 * - **伴随小窗**：`confirm` + **该文件族的**读/写两件——族由伴随窗当前文件的路径定。
 */
export function dshClientTools(
  entry: DshEntry,
  family: OfficeFamily = 'sheet',
): { name: string; description: string; parameters: Record<string, unknown> }[] {
  const picked = entry === 'companion' ? [CONFIRM_TOOL, ...OPEN_FILE_TOOLS[family]] : [CONFIRM_TOOL, ...WEB_TOOLS];
  return picked.map((s) => ({
    name: s.name,
    description: s.description,
    parameters: s.parameters,
  }));
}
