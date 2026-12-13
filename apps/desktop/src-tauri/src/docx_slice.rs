//! **docx 预览截取**：文档太长时，只切出前面一段给预览，末尾补一句"用 WPS/Office 看完整"。
//!
//! 为什么需要它（用户 2026-10-04）：`@silurus/ooxml` 对段落极多的文档会在**卡住主线程十几秒**
//! 之后抛 `NON_CONVERGENCE`（它给"取段落"配的缓存每个对象只留 2 条，未命中累计超 25000 就抛）。
//! 那份自动生成的成绩报告有 11985 段。直接拒绝预览虽然快，但**把预览这个场景弄断了**——
//! 用户要的是"能看前面，末尾告诉我去 WPS 看剩下的"。
//!
//! 做法：**按顶层块截**（整个 `<w:p>` / `<w:tbl>` 地丢），绝不切在块中间——
//! 切坏 XML 得到的是个损坏的 docx，引擎会另报一个更难懂的错误。规则：
//! - 从 `<w:body>` 里顺序保留完整的顶层块，累计段落数到上限就停；
//! - **结尾的 `<w:sectPr>` 永远保留**（页面尺寸/页边距在那里，丢了排版就变了）；
//! - 末尾补一段提示（文案由前端按语言给，这里只负责塞进去）。
//!
//! 只读 + 只写内存：原文件**一个字节都不动**（预览是只读场景）。

use std::io::{Cursor, Read, Write};

/// 顶层块：`(start, end)` 字节区间 + 它含多少段
struct Block {
    start: usize,
    end: usize,
    paragraphs: usize,
    /// 结尾的 `<w:sectPr>`——必须留
    is_sect_pr: bool,
}

/// 数一段 XML 里有多少段（`<w:p>` 或 `<w:p ...>`；**不能连 `<w:pPr>` / `<w:pStyle>` 一起数**，
/// 那会把数字翻一倍：实测 11985 段会被数成 23997）。
fn count_paragraphs(xml: &str, from: usize, to: usize) -> usize {
    let bytes = xml.as_bytes();
    let mut n = 0usize;
    let mut i = from;
    while i + 4 <= to {
        if bytes[i] == b'<' && bytes[i + 1] == b'w' && bytes[i + 2] == b':' && bytes[i + 3] == b'p' {
            match bytes.get(i + 4) {
                Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r') => n += 1,
                _ => {}
            }
        }
        i += 1;
    }
    n
}

/// 扫出 `<body>` 里**顶层**的完整块（深度 1 的 `<w:p>` / `<w:tbl>` / `<w:sectPr>` …）。
///
/// 自己扫而不是引 XML 库：只需要"顶层块的边界"这一件事，而 OOXML 的标签量极大，
/// 引一个 DOM 库既慢又多一份依赖；这里只需正确跳过注释/声明/自闭合与配对计数。
fn top_blocks(xml: &str) -> Option<(usize, usize, Vec<Block>)> {
    let body_at = xml.find("<w:body")?;
    let body_open_end = xml[body_at..].find('>')? + body_at + 1;
    let body_close = xml.rfind("</w:body>")?;
    if body_close < body_open_end {
        return None;
    }

    let bytes = xml.as_bytes();
    let mut blocks: Vec<Block> = Vec::new();
    let mut depth = 1usize; // 已经进到 body 里
    // 块的种类用一个小整数记（`1`=段落 `2`=sectPr `0`=其它）：只为了下面算段落数与判 sectPr，
    // 存 `&str` 会牵出生命周期标注，没必要。
    let mut cur: Option<(usize, u8)> = None;
    let mut i = body_open_end;

    while i < body_close {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        // 注释 / 声明 / DOCTYPE：整块跳过
        if xml[i..].starts_with("<!--") {
            i = xml[i..].find("-->").map(|k| i + k + 3).unwrap_or(body_close);
            continue;
        }
        if xml[i..].starts_with("<?") {
            i = xml[i..].find("?>").map(|k| i + k + 2).unwrap_or(body_close);
            continue;
        }
        if xml[i..].starts_with("<!") {
            i = xml[i..].find('>').map(|k| i + k + 1).unwrap_or(body_close);
            continue;
        }
        let tag_end = match xml[i..].find('>') {
            Some(k) => i + k + 1,
            None => break,
        };
        let inner = xml[i + 1..tag_end - 1].trim_end_matches('/').trim();
        let closing = inner.starts_with('/');
        let self_closing = xml[i..tag_end].ends_with("/>");
        let name: &str = inner.trim_start_matches('/').split(|c: char| c.is_whitespace()).next().unwrap_or("");

        if closing {
            depth = depth.saturating_sub(1);
            if depth == 1 {
                if let Some((start, kind)) = cur.take() {
                    blocks.push(Block {
                        start,
                        end: tag_end,
                        paragraphs: if kind == 1 { 1 } else { count_paragraphs(xml, start, tag_end) },
                        is_sect_pr: kind == 2,
                    });
                }
            }
        } else {
            if depth == 1 && cur.is_none() && !name.is_empty() {
                let short = name.rsplit(':').next().unwrap_or(name);
                cur = Some((i, if short == "p" { 1 } else if short == "sectPr" { 2 } else { 0 }));
            }
            if !self_closing {
                depth += 1;
            } else if depth == 1 {
                // 顶层的自闭合块（如 `<w:p/>`）：自己就是一块
                if let Some((start, kind)) = cur.take() {
                    blocks.push(Block {
                        start,
                        end: tag_end,
                        paragraphs: if kind == 1 { 1 } else { 0 },
                        is_sect_pr: kind == 2,
                    });
                }
            }
        }
        i = tag_end;
    }
    Some((body_open_end, body_close, blocks))
}

/// XML 文本转义（提示语是用户可能带 `&`/`<` 的普通字符串）
fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// 按顶层块截 `document.xml`：保留前 `max_paragraphs` 段，末尾补 `notice` 那一段。
///
/// 返回 `None` 表示**不用截**（本来就在上限内，或结构认不出来）——调用方照原样预览。
pub fn slice_document_xml(xml: &str, max_paragraphs: usize, notice: &str, note_bold: bool) -> Option<(String, usize, usize)> {
    let (open_end, close_at, blocks) = top_blocks(xml)?;
    if blocks.is_empty() {
        return None;
    }
    let total: usize = blocks.iter().map(|b| b.paragraphs).sum();
    if total <= max_paragraphs {
        return None; // 不用截
    }

    // 顺序挑块：**加进来会超就不加**（原来是"先加再看"，结果总会超出一个整块——实测
    // 目标 1200 出来 1660，页数就对不上）。放不下的大表**跳过、继续往后收小的**。
    //
    // ⚠️ 正因如此，拼输出时**必须逐块拼**，绝不能取前缀 `xml[..最后一块的 end]`——
    //   那是这个函数第一版的写法，**只丢得掉尾巴、丢不掉中间**：账算对了、字节一个没少
    //   （真机实测：目标 2400 段，输出仍是 11938 段 / 99% 的字节，等于压根没截）。
    let mut keep: Vec<usize> = Vec::new();
    let mut kept = 0usize;
    let mut dropped = 0usize;
    for (i, b) in blocks.iter().enumerate() {
        if b.is_sect_pr {
            continue; // 单独处理
        }
        if kept + b.paragraphs <= max_paragraphs {
            kept += b.paragraphs;
            keep.push(i);
        } else {
            // ⚠️ **紧跟在"保住的表格"后面的那个段落，哪怕超一点也要留下**：
            //    Word 里**两张相邻的表会自动并成一张**——丢了中间这个段落，后面那张表就被吸上来，
            //    版式整个变样（真机反馈过"切完多出空白页"，这是最像的一条）。
            //    它只有一个段落，超也超不了多少。
            let prev_is_table = i > 0 && !blocks[i - 1].is_sect_pr && blocks[i - 1].paragraphs > 1 && keep.last() == Some(&(i - 1));
            if prev_is_table && b.paragraphs <= 2 {
                kept += b.paragraphs;
                keep.push(i);
            } else {
                dropped += b.paragraphs;
            }
        }
    }
    // 一个块都没保住（上限给得太小）→ 至少留第一块，否则预览是空的
    if keep.is_empty() {
        if let Some((i, first)) = blocks.iter().enumerate().find(|(_, b)| !b.is_sect_pr) {
            keep.push(i);
            kept = first.paragraphs;
            dropped = total - kept;
        }
    }
    let kept_end = keep.last().map(|i| blocks[*i].end).unwrap_or(open_end);

    // 提示做成一条**居中、加粗、琥珀底**的横幅——与 xlsx 那条同款（用户口径 2026-10-04：
    // 「所有底部的提示样式要统一且居中，要显眼突出」）。段落级的底纹/边框不用动 styles.xml。
    let b = if note_bold { "<w:b/>" } else { "" };
    let notice_xml = format!(
        concat!(
            "<w:p><w:pPr><w:spacing w:before=\"240\" w:after=\"200\"/><w:jc w:val=\"center\"/>",
            "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"FFF4E5\"/>",
            "<w:pBdr><w:top w:val=\"single\" w:sz=\"6\" w:space=\"4\" w:color=\"FFB74D\"/>",
            "<w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"4\" w:color=\"FFB74D\"/></w:pBdr></w:pPr>",
            "<w:r><w:rPr>{b_}</w:rPr><w:t xml:space=\"preserve\">{t_}</w:t></w:r></w:p>"
        ),
        b_ = b,
        t_ = esc(notice),
    );
    // 结尾那个 sectPr（最终节属性）永远接在提示后面——它必须在 body 的**最后**。
    let tail_sect = blocks.iter().rev().find(|b| b.is_sect_pr && b.start >= kept_end);
    let mut out = String::with_capacity(xml.len());
    out.push_str(&xml[..open_end]); // `<w:body …>` 那段开标签
    let mut emitted: Vec<String> = Vec::new();
    for i in &keep {
        let seg = &xml[blocks[*i].start..blocks[*i].end];
        if seg.contains("<w:sectPr") && emitted.last().is_some() {
            let prev = emitted.last().unwrap().clone();
            if let Some(merged) = hoist_section_break(&prev, seg) {
                emitted.pop();
                emitted.push(merged);
                continue; // 这一块（空的分节段落）不再单独输出
            }
        }
        emitted.push(seg.to_string());
    }
    for seg in &emitted {
        out.push_str(seg);
    }
    out.push_str(&notice_xml);
    if let Some(b) = tail_sect {
        out.push_str(&xml[b.start..b.end]);
    }
    out.push_str(&xml[close_at..]);
    Some((out, kept, dropped))
}

/// 读出 zip 里的 `word/document.xml`
pub fn read_document_xml(src: &[u8]) -> Result<String, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(src)).map_err(|e| format!("不是有效的 docx: {e}"))?;
    let mut f = zip.by_name("word/document.xml").map_err(|_| "这个 docx 里没有正文（word/document.xml）".to_string())?;
    let mut s = String::new();
    f.read_to_string(&mut s).map_err(|e| format!("读正文失败: {e}"))?;
    Ok(s)
}

/// 重打一份 docx：逐条抄原 zip，只把 `word/document.xml` 换成切好的那份。 */
pub fn rebuild_docx(src: &[u8], new_document_xml: &str) -> Result<Vec<u8>, String> {
    rebuild_zip(src, &[("word/document.xml".to_string(), new_document_xml.to_string())])
}

/// 重打一个 OOXML 包：逐条抄原 zip，**只替换 `replacements` 里点名的那几条**。
/// （保留每条自己的压缩方式——图片那些本来就是 deflate，重压既慢又可能变大；
///   目录条目跳过，否则有些解析器会当成零字节文件。）docx 与 xlsx 两条路共用它。 */
pub fn rebuild_zip(src: &[u8], replacements: &[(String, String)]) -> Result<Vec<u8>, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(src)).map_err(|e| format!("不是有效的 OOXML 包: {e}"))?;
    let mut out = Cursor::new(Vec::new());
    {
        let mut w = zip::ZipWriter::new(&mut out);
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).map_err(|e| format!("读第 {i} 条失败: {e}"))?;
            let name = f.name().to_string();
            // ⚠️ 目录条目（以 `/` 结尾）不能 start_file，否则有些解析器会当成零字节文件
            if name.ends_with('/') {
                continue;
            }
            let opts = zip::write::SimpleFileOptions::default().compression_method(f.compression());
            w.start_file(name.clone(), opts).map_err(|e| format!("写 {name} 失败: {e}"))?;
            if let Some((_, content)) = replacements.iter().find(|(n, _)| *n == name) {
                w.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
            } else {
                let mut buf = Vec::new();
                f.read_to_end(&mut buf).map_err(|e| format!("读 {name} 失败: {e}"))?;
                w.write_all(&buf).map_err(|e| format!("写 {name} 失败: {e}"))?;
            }
        }
        w.finish().map_err(|e| format!("收尾失败: {e}"))?;
    }
    Ok(out.into_inner())
}

// ─────────────────────────── xlsx：同理事，但按**行**截 ───────────────────────────
//
// 与 docx 那套的两个差别，都是格式本身决定的：
// · 切的是 `<row>`（整行丢，XML 安全；`r="N"` 属性因为保的是**前缀**所以仍然连号）；
// · 末行提示要**写在表格里**（用户口径）：Excel 里"少几行"比 Word 里"少几页"更容易
//   被误当成"数据就这些"，所以提示占**一整行**，并**沿用表头那行的样式**（多数表头是加粗/
//   带底色，直接借来最显眼，也不必去改 styles.xml）。

/// 按行截一个 sheet：保留前 `max_rows` 行，末尾补一行提示。`None` = 不用截。
pub fn slice_sheet_xml(xml: &str, max_rows: usize, notice: &str, notice_style: Option<usize>) -> Option<(String, usize, usize)> {
    let data_at = xml.find("<sheetData")?;
    let open_end = xml[data_at..].find('>')? + data_at + 1;
    let close_at = xml.rfind("</sheetData>")?;
    if close_at < open_end {
        return None;
    }
    // 扫完整的 `<row …>…</row>` / `<row …/>`（都在 sheetData 的直接子层）
    let inner = &xml[open_end..close_at];
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while let Some(k) = inner[i..].find("<row") {
        let start = i + k;
        let Some(gt) = inner[start..].find('>') else { break };
        let tag_end = start + gt + 1;
        if inner[start..tag_end].ends_with("/>") {
            spans.push((start, tag_end));
            i = tag_end;
            continue;
        }
        let Some(ec) = inner[tag_end..].find("</row>") else { break };
        let end = tag_end + ec + "</row>".len();
        spans.push((start, end));
        i = end;
    }
    let total = spans.len();
    if total <= max_rows {
        return None;
    }
    let kept = spans[..max_rows].to_vec();
    let kept_end = kept.last().map(|s| s.1).unwrap_or(0);
    let dropped = total - max_rows;

    // 提示行：行号接在最后一行后面；列取**表头行第一格**的列（没有表头就 A）
    let header_cell = kept
        .first()
        .map(|(a, b)| &inner[*a..*b])
        .and_then(|row| {
            let c = row.find("<c ")?;
            let gt = row[c..].find('>')? + c;
            Some(row[c..gt].to_string())
        })
        .unwrap_or_default();
    // 提示行的样式：优先用**我们自己加的那条**（居中 + 琥珀底，见 `add_notice_style`）；
    // 拿不到（styles.xml 结构不认识）才退回借表头样式，再不行就素着——总之提示必须出现。
    let header_style = match notice_style {
        Some(i) => format!(" s=\"{i}\""),
        None => header_cell
            .split_whitespace()
            .find(|a| a.starts_with("s="))
            .map(|a| format!(" {a}"))
            .unwrap_or_default(),
    };
    let last_r = kept
        .last()
        .and_then(|(a, b)| {
            let row = &inner[*a..*b];
            let p = row.find("r=\"")? + 3;
            let e = row[p..].find('"')? + p;
            row[p..e].parse::<usize>().ok()
        })
        .unwrap_or(max_rows);
    let notice_r = last_r + 1;
    // **提示要跨列合并再写**：只写在 A 列时，那一列窄一点就只看得到半个字
    // （用户 2026-10-04：「列窄的时候看不清，应该要合并单元格后再写入」）。
    // 合并范围取到**表头最后一格所在的列**；表头认不出就退到 A（至少不报错）。
    let last_col = header_last_col(&inner, kept_end);
    let merge_ref = format!("A{notice_r}:{last_col}{notice_r}");
    let notice_row = format!(
        "<row r=\"{}\" ht=\"22\" customHeight=\"1\"><c r=\"A{}\"{} t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c></row>",
        notice_r,
        notice_r,
        header_style,
        esc(notice)
    );

    let mut out = String::with_capacity(xml.len());
    out.push_str(&xml[..open_end]);
    out.push_str(&inner[..kept_end]);
    out.push_str(&notice_row);
    out.push_str(&xml[close_at..]);
    // 合并单元格：已经有一组就并进去（数量 +1），没有就新写一组。
    // 位置按 schema 放在 `</sheetData>` 之后——多数生成器那里没有 autoFilter，插这儿是合法顺序。
    let out = add_merge(&out, &merge_ref);
    // `<dimension>` 是给读表人的提示，别让它还写着原行数
    let out = fix_dimension(&out, notice_r);
    Some((out, max_rows, dropped))
}

/// **把挂在空段落上的分节符挪进上一个有内容的段落**。
///
/// 为什么（真机定位）：文档在正文/附录之间分了一节（附录转横向，是有意义的），而那个
/// `<w:sectPr>` 挂在一个**空段落**上。真 Word / WPS 会把这个空段落收在上一页页脚，
/// **我们的预览引擎把它单独推成一页**——于是"源文件没有、预览里多一页空白"。
/// 实测佐证：同一份切出来的文件，真 Word 报 **9 页**、我们报 **10 页**。
///
/// OOXML 的原意本就是：`sectPr` 属于该节**最后一个段落**（不一定非要是空段落）。
/// 所以把它并进上一个有内容的段落，两个引擎就应当一致。
/// 上一个不是段落（比如是表格）就原样返回——表格的 pPr 结构不同，不冒险。
fn hoist_section_break(prev: &str, brk: &str) -> Option<String> {
    let (sp, se) = (brk.find("<w:sectPr")?, brk.find("</w:sectPr>")? + "</w:sectPr>".len());
    let sect = &brk[sp..se];
    // 空段落必须**只有**这个 sectPr：段落里有文字就不能动
    let inner = &brk[brk.find('>')? + 1..brk.rfind("</w:p>")?];
    let stripped = inner.replace(sect, "");
    if !stripped.replace("<w:pPr>", "").replace("</w:pPr>", "").trim().is_empty() {
        return None;
    }
    let ppr = prev.rfind("</w:pPr>")?;
    let mut out = String::with_capacity(prev.len() + sect.len());
    out.push_str(&prev[..ppr]);
    out.push_str(sect);
    out.push_str(&prev[ppr..]);
    Some(out)
}

/// 表头最后一格在哪一列（找不到就给 `A`）——合并范围的右端用它。
fn header_last_col(inner: &str, kept_end: usize) -> String {
    let head = &inner[..kept_end.min(inner.len())];
    // ⚠️ 要取**整行**（到 `</row>` 为止），不是只取开标签——单元格 `<c r="A1">` 在开标签**后面**，
    //    只取开标签会一个列字母都找不到，合并就退化成 A:A（实测踩到：ref 成了 `A1001:A1001`）。
    let first_row = match head.find("<row") {
        Some(a) => match head[a..].find("</row>") {
            Some(g) => &head[a..a + g + "</row>".len()],
            None => match head[a..].find('>') {
                Some(g) => &head[a..a + g + 1],
                None => return "A".to_string(),
            },
        },
        None => return "A".to_string(),
    };
    let mut last = String::new();
    let mut i = 0usize;
    while let Some(k) = first_row[i..].find("r=\"") {
        let p = i + k + 3;
        let Some(e) = first_row[p..].find('"') else { break };
        let v = &first_row[p..p + e];
        let col: String = v.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
        if !col.is_empty() {
            last = col;
        }
        i = p + e;
    }
    if last.is_empty() { "A".to_string() } else { last }
}

/// 给 `xl/styles.xml` 加一条「居中 + 琥珀底」的单元格样式，返回新内容与它的 `cellXfs` 下标。
///
/// 为什么要动这个文件：xlsx 的**对齐和底纹都住在 styles.xml 里**，单元格只能引用一个下标，
/// 想让提示行居中显眼就绕不开它（docx 那边不用——段落级的底纹/边框写在段落里）。
///
/// ⚠️ **`count` 属性必须改对**：它和实际条数对不上，Excel 会当成损坏文件。
///    第一版我就在这里栽了——`trim_end_matches("\"/")` 没吃掉结尾的 `>`，parse 恒失败、count 恒写成 1，
///    产物里 3 个 `<fill>` 配 `count="1"`。现在老老实实按引号取数字。
/// 结构不认识就返回 `None`，调用方退回朴素写法（提示照样出现，只是不居中）。
fn add_notice_style(styles: &str) -> Option<(String, usize)> {
    let fill = "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFFFF4E5\"/><bgColor indexed=\"64\"/></patternFill></fill>";

    // ① 先把 fill 插进 `</fills>` 之前
    let fills_close = styles.find("</fills>")?;
    let mut out = String::with_capacity(styles.len() + fill.len() + 160);
    out.push_str(&styles[..fills_close]);
    out.push_str(fill);
    out.push_str(&styles[fills_close..]);

    // ② 再把 xf 插进 `</cellXfs>` 之前（位置在第一处插入之后，重新找）
    let xfs_close = out.find("</cellXfs>")?;
    let fill_id = count_of(&out, "fills")?.0; // 旧条数 == 新 fill 的下标
    let (xf_count, _) = count_of(&out, "cellXfs")?;
    let xf = format!(
        "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"{fill_id}\" borderId=\"0\" xfId=\"0\" applyFill=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\"/></xf>"
    );
    let mut out2 = String::with_capacity(out.len() + xf.len() + 64);
    out2.push_str(&out[..xfs_close]);
    out2.push_str(&xf);
    out2.push_str(&out[xfs_close..]);

    // ③ 最后把两个 count 都 +1（必须是这一步，否则上面的下标就偏了）
    let out3 = bump_count(&out2, "fills")?;
    let out4 = bump_count(&out3, "cellXfs")?;
    Some((out4, xf_count)) // 新 xf 的下标 == 旧的 cellXfs 条数
}

/// 读 `<tag count="N" …>` 里的 N（**按引号取数字**，别用 trim 猜）。返回 `(count, 数字在串里的起止)`。
fn count_of(xml: &str, tag: &str) -> Option<(usize, (usize, usize))> {
    let at = xml.find(&format!("<{tag}"))?;
    let gt = xml[at..].find('>')? + at;
    let tag_str = &xml[at..gt];
    let p = tag_str.find("count=\"")? + at + 7;
    let q = xml[p..].find('"')? + p;
    let n = xml[p..q].trim().parse::<usize>().ok()?;
    Some((n, (p, q)))
}

/// 把 `<tag count="N" …>` 的 N 改成 N+1
fn bump_count(xml: &str, tag: &str) -> Option<String> {
    let (n, (p, q)) = count_of(xml, tag)?;
    let mut out = String::with_capacity(xml.len() + 2);
    out.push_str(&xml[..p]);
    out.push_str(&(n + 1).to_string());
    out.push_str(&xml[q..]);
    Some(out)
}
/// 把一条合并加进去：已有 `<mergeCells>` 就追加并把 `count` +1，没有就在 `</sheetData>` 后新写一组。
fn add_merge(xml: &str, merge_ref: &str) -> String {
    let entry = format!("<mergeCell ref=\"{merge_ref}\"/>");
    if let Some(at) = xml.find("<mergeCells") {
        let Some(gt) = xml[at..].find('>') else { return xml.to_string() };
        let tag = &xml[at..at + gt + 1];
        let count = tag
            .split_whitespace()
            .find_map(|a| a.strip_prefix("count=\"").and_then(|r| r.trim_end_matches("\"/").parse::<usize>().ok()))
            .unwrap_or(0);
        let new_tag = if tag.contains("count=") {
            let mut t = tag.to_string();
            if let Some(p) = t.find("count=\"") {
                let sp = p + 7;
                if let Some(q) = t[sp..].find('"') {
                    t.replace_range(sp..sp + q, &(count + 1).to_string());
                }
            }
            t
        } else {
            tag.replacen("<mergeCells", &format!("<mergeCells count=\"{}\"", count + 1), 1)
        };
        let mut out = String::with_capacity(xml.len() + entry.len());
        out.push_str(&xml[..at]);
        out.push_str(&new_tag);
        out.push_str(&entry);
        out.push_str(&xml[at + gt + 1..]);
        return out;
    }
    // 没有：插在 `</sheetData>` 之后
    let Some(sd) = xml.find("</sheetData>") else { return xml.to_string() };
    let at = sd + "</sheetData>".len();
    let mut out = String::with_capacity(xml.len() + entry.len() + 40);
    out.push_str(&xml[..at]);
    out.push_str(&format!("<mergeCells count=\"1\">{entry}</mergeCells>"));
    out.push_str(&xml[at..]);
    out
}

/// 把 `<dimension ref="A1:L30000"/>` 改到实际保住的末行（改不动就原样返回）
fn fix_dimension(xml: &str, last_row: usize) -> String {
    let Some(at) = xml.find("<dimension") else { return xml.to_string() };
    let Some(gt) = xml[at..].find('>') else { return xml.to_string() };
    let tag = &xml[at..at + gt + 1];
    let Some(p) = tag.find("ref=\"") else { return xml.to_string() };
    let sp = p + 5;
    let Some(q) = tag[sp..].find('"') else { return xml.to_string() };
    let refv = &tag[sp..sp + q];
    let Some((head, tail)) = refv.split_once(':') else { return xml.to_string() };
    let last_col: String = tail.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if last_col.is_empty() {
        return xml.to_string();
    }
    let new_ref = format!("{head}:{last_col}{last_row}");
    let mut out = String::with_capacity(xml.len());
    out.push_str(&xml[..at + sp]);
    out.push_str(&new_ref);
    out.push_str(&xml[at + sp + q..]);
    out
}

/// 整本工作簿：每个 sheet 都按同一个上限截（只动超限的那些）。
/// `None` = 哪个都不用截。
pub fn slice_xlsx(src: &[u8], max_rows: usize, notice: &str) -> Result<Option<Vec<u8>>, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(src)).map_err(|e| format!("不是有效的 xlsx: {e}"))?;
    let mut replaced: Vec<(String, String)> = Vec::new();
    // 先给 styles.xml 加一条"居中 + 琥珀底"的单元格样式（与 docx 那条提示同款）。
    // 加不上就算了（`None`）——提示照样出现，只是不居中。
    let notice_style = {
        let mut cur = String::new();
        let mut ok = false;
        if let Ok(mut f) = zip.by_name("xl/styles.xml") {
            ok = f.read_to_string(&mut cur).is_ok();
        }
        if ok {
            if let Some((next, idx)) = add_notice_style(&cur) {
                replaced.push(("xl/styles.xml".to_string(), next));
                Some(idx)
            } else {
                None
            }
        } else {
            None
        }
    };
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| format!("读第 {i} 条失败: {e}"))?;
        let name = f.name().to_string();
        if !(name.starts_with("xl/worksheets/") && name.ends_with(".xml")) {
            continue;
        }
        let mut s = String::new();
        if f.read_to_string(&mut s).is_err() {
            continue;
        }
        drop(f);
        if let Some((sliced, _kept, _dropped)) = slice_sheet_xml(&s, max_rows, notice, notice_style) {
            replaced.push((name, sliced));
        }
    }
    if replaced.is_empty() {
        return Ok(None);
    }
    rebuild_zip(src, &replaced).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = r#"<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>甲</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>丙</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="11906"/></w:sectPr></w:body></w:document>"#;

    #[test]
    fn 段落计数不能把_pPr_也算进去() {
        assert_eq!(count_paragraphs(DOC, 0, DOC.len()), 3); // 甲 + 乙 + 丙（pPr 不算）
    }

    #[test]
    fn 上限内不截() {
        assert!(slice_document_xml(DOC, 10, "提示", true).is_none());
    }

    #[test]
    fn 超了就按顶层块截_且保住了_sectPr() {
        let (out, kept, dropped) = slice_document_xml(DOC, 1, "后面还有内容", true).unwrap();
        assert_eq!(kept, 1);
        assert_eq!(dropped, 2);
        assert!(out.contains("甲"), "保住的块要在");
        assert!(!out.contains("乙"), "被丢的块不该在");
        assert!(out.contains("<w:sectPr"), "**结尾的 sectPr 必须保住**——丢了会多出一张空白页（真机踩过）");
        assert!(out.contains("后面还有内容"), "提示要在");
        assert!(out.contains("</w:body></w:document>"), "结构要闭合");
    }

    #[test]
    fn 上限为_0_也至少留一块() {
        let (out, kept, _) = slice_document_xml(DOC, 0, "提示", true).unwrap();
        assert!(kept >= 1);
        assert!(out.contains("甲"));
    }

    #[test]
    fn 认不出结构就返回_None_交给调用方照常预览() {
        assert!(slice_document_xml("<html>不是 docx</html>", 1, "提示", true).is_none());
    }
}
