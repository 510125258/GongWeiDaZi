/**
 * 粘贴表格文本 → CSV 解析。
 * 用户从 Excel / 网页表格复制的内容通常是 tab 分隔（Excel 复制默认），
 * 也可能是逗号/分号分隔。这里自动检测分隔符并输出 RFC 4180 逗号分隔 CSV。
 */

/** 候选分隔符（按优先级） */
const CANDIDATES = ['\t', ',', ';'] as const;

/** 按分隔符切一行，处理双引号包裹的字段（RFC 4180：字段内分隔符/引号用 `"` 包裹、`""` 转义） */
function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * 检测表格分隔符：优先 tab（Excel 复制默认）；候选分隔符以「首行字段数 > 1 且前几行字段数一致」为准。
 * 全为单列/空文本时回退 tab（无害：单列数据按 tab 切也得到单列）。
 */
export function detectDelimiter(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return '\t';
  for (const d of CANDIDATES) {
    const sample = lines.slice(0, Math.min(5, lines.length)).map((l) => splitLine(l, d).length);
    if (sample[0] > 1 && sample.every((c) => c === sample[0])) return d;
  }
  return '\t';
}

/** RFC 4180 字段转义：含逗号/引号/换行 → 引号包裹 + 双引号转义 */
function escapeField(v: string): string {
  return v.includes(',') || v.includes('"') || v.includes('\n') || v.includes('\r')
    ? `"${v.replace(/"/g, '""')}"`
    : v;
}

/** 表格文本 → 逗号分隔 CSV（跳过空行）。返回 csv 字符串 + 行/列数（列数=最大行字段数） */
export function parseToCsv(text: string): { csv: string; rows: number; cols: number } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const delim = detectDelimiter(text);
  const grid: string[][] = [];
  for (const raw of lines) {
    if (raw.trim() === '') continue;
    grid.push(splitLine(raw, delim));
  }
  const rows = grid.length;
  const cols = rows > 0 ? Math.max(...grid.map((r) => r.length)) : 0;
  const csv = grid.map((r) => r.map(escapeField).join(',')).join('\r\n') + (rows ? '\r\n' : '');
  return { csv, rows, cols };
}
