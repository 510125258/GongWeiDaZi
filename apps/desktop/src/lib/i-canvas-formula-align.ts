/** **公式按等号对齐**（用户口径 2026-10-19：「试卷的各种对齐」里的公式那一项）。
 *
 *  多行公式常写成 `a = b \\ c = d`。Temml 的 `aligned` 环境会把每行的 `&` 当成对齐点，
 *  于是「每行第一个等号」就是最自然的基线。这一层只做**源码变换**，不碰几何：
 *  · 已经是 `\begin{aligned}` ⇒ 原样返回 `null`（别套第二层）；
 *  · 少于两行 / 一行里没有等号 ⇒ `null`；
 *  · 行内 `==` / `<=` / `>=` / `\=` 不是对齐点，只认**第一个裸等号**。
 */
export function alignFormulaAtEquals(tex: string): string | null {
  const src = String(tex ?? '').trim();
  if (!src || /\\begin\s*\{\s*aligned\s*\}/.test(src)) return null;
  const rows = src.split(/\\\\/).map((s) => s.trim());
  if (rows.length < 2) return null;
  let aligned = 0;
  const out = rows.map((row) => {
    // 第一个「不是比较运算符、也不是转义」的等号
    const m = /(^|[^<>=!\\])=/.exec(row);
    if (!m) return row;
    aligned += 1;
    const at = (m.index ?? 0) + m[1].length;
    return `${row.slice(0, at)}&=${row.slice(at + 1)}`;
  });
  if (!aligned) return null;
  return `\\begin{aligned}${out.join(' \\\\ ')}\\end{aligned}`;
}
