/** 页眉页脚里那一格：**TipTap**（开源富文本，headless 的 ProseMirror）。
 *
 *  ## 为什么用库而不是自己写
 *
 *  用户口径：「换成富文本输入框」「使用一个富文本开源库」——自己拿 `contenteditable` +
 *  `execCommand` 拼一个，光「光标/选区/输入法/composition」这三样就够踩一个月，而那些都
 *  **只在真机上才炸**。TipTap 把这块包好了，而且是 **headless** 的：不带自己的样式，
 *  进出的就是 HTML —— 正好接住 `i-canvas-hf.ts` 那层**白名单清洗**（渲染层）与 `hfRunsOf`（导出）。
 *
 *  ## 三条自己定的规矩
 *
 *  1. **扁平行内**：页眉页脚是**一行字**（多行靠 `<br>`），而 TipTap 天然用 `<p>` 分段 ⇒
 *     进出各转一道（`flatOf` / `tiptapOf`，**住在 `lib/i-canvas-hf.ts`** —— 那一对是模型契约，
 *     渲染与导出都建在它上面）。这样模型里存的还是那套扁平 HTML，渲染与导出的代码一行不用改。
 *  2. **不跟着外部值重写**：受控重写会把光标顶掉（与画布那套就地改字同一个坑）⇒
 *     只有「外部值与编辑器里那份**不一样**」时才 `setContent`（可能来自换槽、翻页、点常用）。
 *  3. **工具条里那几样都是「往字上做的事」**（粗/斜/下划线/颜色/字号/常用），
 *     ⚠️ **对齐不在这儿** —— 它是**槽**的属性（`slot.align`，两栏卷「左栏靠左右栏靠右」靠它），
 *     在面板上跟着那一栏，样式上也就不该跟着光标跑。
 *
 *  ## 「常用」是**插到光标处**，不是覆盖
 *
 *  用户口径：「常用的分布改成下拉模式，**要插入光标处，不能覆盖内容**」。
 *  以前那一排按钮写的是 `setHFSlot(整段 = 模板)` —— 点一下就**把这一格清了重写**。
 *  现在走 `insertContent`：光标在哪就插在哪（点下拉时编辑器会失焦，但 ProseMirror
 *  **记着选区**，`chain().focus()` 回来接着插）。插进去的是**纯文本节点**（模板里带
 *  `{page}` 这种花括号，走 HTML 会去解析它）。
 *
 *  ⚠️ **`shouldRerenderOnTransaction: true` 不能省**：TipTap 3 的缺省是**不重渲染**，
 *  于是 B/I/U 那几颗「当前是不是开着」的高亮**永远不更新** —— 看起来就是「点了没反应」。
 */

import { useEffect } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Button, Dropdown } from 'antd';
import { useTranslation } from 'react-i18next';
import { HF_PRESETS, I_CANVAS_HF_COLORS, I_CANVAS_HF_FONTS, I_CANVAS_HF_SIZES, flatOf, tiptapOf } from '../lib/i-canvas-hf';

export function HFRichField({
  value,
  onChange,
  placeholder,
  size = 12,
  onSize,
  font,
  onFont,
  color,
  onColor,
  disabled = false,
}: {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  /** **字号**（px，整格）。用户口径：「富文本要添加字体字号设置」 */
  size?: number;
  onSize?: (px: number) => void;
  /** **字体**（键，整格，见 `I_CANVAS_HF_FONTS`） */
  font?: string;
  onFont?: (key: string) => void;
  /** **颜色**（整格，`#rrggbb`）。⚠️ 不做成行内 mark：光标收起来时行内 mark 只对「接下来打的字」
   *  生效（用户报的「颜色设置后在画布上不生效」就是它）—— 见 `ICanvasHFSlot.color`。 */
  color?: string;
  onColor?: (c: string) => void;
  /** **只读**（预览态：用户口径「预览模式只把编辑状态置为不可用就行」）。
   *  ⚠️ 必须**显式**传下来：它不是 antd 控件，外面那层 `ConfigProvider componentDisabled`
   *  管不到它（而它恰恰是这一格唯一能打字的地方）。 */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const editor = useEditor({
    extensions: [StarterKit, TextStyle, Color],
    content: tiptapOf(value),
    editable: !disabled,
    // ⚠️ 不重渲染的话，工具条上「现在开着什么」永远不会变（见文件头最后一条）
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor: e }) => onChange(flatOf(e.getHTML())),
    editorProps: { attributes: { class: 'hf-rich-body' } },
  });

  // 外部值变了才同步回来（见文件头第 2 条）
  useEffect(() => {
    if (!editor) return;
    if (flatOf(editor.getHTML()) !== value) editor.commands.setContent(tiptapOf(value), { emitUpdate: false });
  }, [value, editor]);

  // 预览 ⇄ 编辑切换：`editable` 是创建时那一格，切模式得**显式同步**（否则切回来还是打不了字）
  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  if (!editor) return null;
  const fontItem = I_CANVAS_HF_FONTS.find((f) => f.key === font);
  /** 整格那几个下拉的通式：**菜单项点了就写槽**（不是行内 mark） */
  const menuProps = <K extends string | number>(items: { key: K; label: React.ReactNode }[], cur: K | undefined, pick: (k: K) => void) => ({
    selectable: true,
    selectedKeys: cur === undefined ? [] : [String(cur)],
    items: items.map((x) => ({ key: String(x.key), label: x.label })),
    onClick: ({ key }: { key: string }) => pick((typeof items[0]?.key === 'number' ? Number(key) : key) as K),
  });
  /** **插到光标处**（不是覆盖整格）—— 见文件头。插的是纯文本节点，模板里的花括号不会被当 HTML */
  const insertAtCursor = (text: string) => {
    editor.chain().focus().insertContent([{ type: 'text', text }]).run();
  };

  return (
    <div className="hf-rich" style={{ '--hf-fs': `${size}px` } as React.CSSProperties}>
      <div className="hf-rich-tools">
        <Button
          size="small"
          type={editor.isActive('bold') ? 'primary' : 'text'}
          title={t('icanvas.hf.bold', { defaultValue: '加粗' })}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <b>B</b>
        </Button>
        <Button
          size="small"
          type={editor.isActive('italic') ? 'primary' : 'text'}
          title={t('icanvas.hf.italic', { defaultValue: '倾斜' })}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <i>I</i>
        </Button>
        <Button
          size="small"
          type={editor.isActive('underline') ? 'primary' : 'text'}
          title={t('icanvas.hf.underline', { defaultValue: '下划线' })}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        >
          <u>U</u>
        </Button>
        <span className="hf-rich-sep" />
        {/* **字体 / 字号 / 颜色**：整格生效（见 props 上的注释）。
            用户口径：「富文本要添加字体字号设置」「颜色设置后在画布上不生效」。 */}
        <Dropdown
          trigger={['click']}
          /* ⚠️ 头一项是**默认**（空键 = 清掉这一格设过的字体）—— 没有它的话字体一旦选了就回不去，
             只能去改模型（用户口径「清除用删空字段」那条同理）。 */
          menu={menuProps(
            [{ key: '', label: t('icanvas.hf.fontDefault', { defaultValue: '默认' }) }, ...I_CANVAS_HF_FONTS.map((f) => ({ key: f.key, label: f.label }))],
            font ?? '',
            (k) => onFont?.(k),
          )}
        >
          <Button size="small" title={t('icanvas.hf.font', { defaultValue: '字体' })}>
            {fontItem?.label ?? t('icanvas.hf.font', { defaultValue: '字体' })}
          </Button>
        </Dropdown>
        <Dropdown
          trigger={['click']}
          menu={menuProps(
            I_CANVAS_HF_SIZES.map((n) => ({ key: n, label: `${n}px` })),
            size,
            (n) => onSize?.(n),
          )}
        >
          <Button size="small" title={t('icanvas.hf.tier', { defaultValue: '字号' })}>
            {`${size}px`}
          </Button>
        </Dropdown>
        <Dropdown
          trigger={['click']}
          menu={{
            selectable: true,
            selectedKeys: [color ?? '#333333'],
            items: I_CANVAS_HF_COLORS.map((c) => ({
              key: c,
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="hf-swatch" style={{ background: c }} />
                  {c}
                </span>
              ),
            })),
            onClick: ({ key }) => onColor?.(key),
          }}
        >
          <Button size="small" title={t('icanvas.hf.color', { defaultValue: '颜色' })}>
            <span className="hf-swatch" style={{ background: color ?? '#333333', marginInlineEnd: 4 }} />
            A
          </Button>
        </Dropdown>
        <span className="hf-rich-sep" />
        {/* **常用**：下拉 + **插到光标处**（用户口径：「常用的分布改成下拉模式，要插入光标处，
            不能覆盖内容」）。以前那排按钮是**整格重写** */}
        <Dropdown
          trigger={['click']}
          menu={{ items: HF_PRESETS.map((p) => ({ key: p, label: p })), onClick: ({ key }) => insertAtCursor(key) }}
        >
          <Button size="small" title={t('icanvas.hf.quickHint', { defaultValue: '插到光标处' })}>
            {t('icanvas.hf.quick', { defaultValue: '常用' })}
          </Button>
        </Dropdown>
      </div>
      <div className="hf-rich-body-wrap">
        <EditorContent editor={editor} />
        {editor.isEmpty && placeholder ? <span className="hf-rich-ph">{placeholder}</span> : null}
      </div>
    </div>
  );
}
