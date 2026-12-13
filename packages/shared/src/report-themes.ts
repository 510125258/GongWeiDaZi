/**
 * **内置报表主题**（60 套）。
 *
 * 用途有两处，**同一份数据**：
 *  1. 选择块的**主题画廊**——每套画一条色板（`bg / card / accent / text` 四格），用户看图挑；
 *  2. 用户选定后，把这一套的 token **原样交给模型**（经 confirm 的工具结果），
 *     模型照着它渲染报表的 HTML。于是"看到的样子"和"产出的样子"是同一套色号，
 *     不是让模型自己理解"商务蓝"三个字。
 *
 * 为什么是**数据**而不是文案：色号不能进语言包（翻译它毫无意义，还会被翻坏），
 * 名字走双语字段（`name` / `nameEn`）——主题名是品牌式短名，不进 i18n 目录。
 *
 * 用户口径（2026-10-04）：**不选就让模型自己规划**（画廊里有「交给 AI 定」一格，也允许直接取消）。
 *
 * ⚠️ 加主题就往表里加一行——`THEME_COUNT` 与唯一性由 `report-themes.spec.ts` 钉住。
 */

/** 画廊里分段用的分组（顺序即展示顺序） */
export type ThemeGroup = '商务' | '极简' | '科技' | '教育' | '自然' | '活力' | '暗色' | '报刊'

export const THEME_GROUPS: ThemeGroup[] = ['商务', '极简', '科技', '教育', '自然', '活力', '暗色', '报刊']

export interface ReportTheme {
  id: string
  /** 中文名 */
  name: string
  /** 英文名（界面语言不是中文时用它） */
  nameEn: string
  group: ThemeGroup
  /** 画布底色 */
  bg: string
  /** 卡片 / 表格底色 */
  card: string
  /** 描边 · 分隔线 */
  border: string
  /** 正文 */
  text: string
  /** 次要文字（轴标签 / 脚注 / 表头） */
  muted: string
  /** 主色：标题强调、关键数字、图表主 series */
  accent: string
  /** 图表配色（直接给 ECharts 的 `color`，6 色起步） */
  chart: string[]
}

/** 主题表一行：`[id, 中文名, 英文名, 分组, bg, card, border, text, muted, accent, 图表色…]`
 *
 *  写成表而不是 60 个对象字面量：**一屏能对完**——配色是看着比的活，
 *  摊成 700 行对象反而看不出哪几套撞色。 */
type ThemeRow = [string, string, string, ThemeGroup, string, string, string, string, string, string, ...string[]]

const ROWS: ThemeRow[] = [
  // ── 商务：低饱和、深主色，正式场合不出错 ──
  ['biz-blue', '商务蓝', 'Business Blue', '商务', '#F5F7FA', '#FFFFFF', '#DCE3EC', '#1F2937', '#6B7280', '#1D4ED8', '#1D4ED8', '#0EA5E9', '#6366F1', '#0891B2', '#7C3AED', '#2563EB'],
  ['biz-graphite', '石墨灰', 'Graphite', '商务', '#F4F5F6', '#FFFFFF', '#DADDE1', '#22272E', '#6E7781', '#3F4650', '#3F4650', '#7D8590', '#57606A', '#8C959F', '#454C54', '#6E7781'],
  ['biz-navy-gold', '藏青金', 'Navy & Gold', '商务', '#F7F6F3', '#FFFFFF', '#E3DFD6', '#1B2434', '#6F6A5C', '#B4884B', '#1F2A44', '#B4884B', '#2E4057', '#C9A227', '#556B84', '#8C6D2F'],
  ['biz-brown', '深棕褐', 'Umber', '商务', '#F7F3EE', '#FFFFFF', '#E6DCCF', '#3A2E24', '#7A6A58', '#8B5E34', '#8B5E34', '#A9793F', '#5C4433', '#C08A4E', '#6E4B32', '#4A3728'],
  ['biz-wine', '酒红', 'Claret', '商务', '#FAF5F5', '#FFFFFF', '#EBD9DA', '#3B2024', '#7C6266', '#8E2B39', '#8E2B39', '#B14A57', '#5A2A33', '#C97C86', '#732B36', '#3F1E22'],
  ['biz-olive', '橄榄', 'Olive', '商务', '#F6F6F0', '#FFFFFF', '#E2E2CF', '#2E3223', '#6C7060', '#5F6B33', '#5F6B33', '#8A9550', '#3E4526', '#A7B26B', '#4E5830', '#2A2E1F'],
  ['biz-steel', '钢青', 'Steel Teal', '商务', '#F3F6F7', '#FFFFFF', '#D6E1E4', '#1E2A2E', '#65767C', '#1F6F78', '#1F6F78', '#3C9AA3', '#2B4C52', '#79BCC2', '#175A62', '#123B40'],

  ['biz-deepblue', '墨蓝', 'Ink Blue', '商务', '#F4F6F9', '#FFFFFF', '#DCE2EA', '#1A2432', '#6A7686', '#1E3A5F', '#1E3A5F', '#2E5C8A', '#4A7BA7', '#173047', '#6B93B8', '#0F2233'],
  ['biz-platinum', '铂金', 'Platinum', '商务', '#F6F7F8', '#FFFFFF', '#E0E3E6', '#26292D', '#71767C', '#6B7280', '#6B7280', '#9CA3AF', '#4B5563', '#D1D5DB', '#374151', '#B0B7C0'],
  ['biz-slate', '青灰', 'Slate', '商务', '#F4F6F7', '#FFFFFF', '#DAE1E4', '#1F2A2E', '#66757B', '#37545F', '#37545F', '#5D7C87', '#2A4149', '#8AA3AB', '#1E343B', '#476A75'],
  ['biz-ochre', '赭石', 'Ochre', '商务', '#F8F5F0', '#FFFFFF', '#E7DFD0', '#33291C', '#7D7261', '#9A6B1F', '#9A6B1F', '#C08A3E', '#6B5320', '#D8B26A', '#7A5A22', '#4A3A16'],
  ['biz-pine', '松绿', 'Pine', '商务', '#F4F7F5', '#FFFFFF', '#DCE5DF', '#1E2B24', '#66776D', '#2F5D4A', '#2F5D4A', '#4E8271', '#24483A', '#7FA893', '#1B3A2E', '#3D6B58'],
  // ── 极简：留白为主，颜色只做点缀 ──
  ['min-pure', '纯白', 'Pure White', '极简', '#FFFFFF', '#FFFFFF', '#EDEDED', '#111111', '#8A8A8A', '#111111', '#111111', '#4B4B4B', '#8A8A8A', '#BFBFBF', '#666666', '#2E2E2E'],
  ['min-cream', '米白', 'Cream', '极简', '#FBF9F4', '#FFFFFF', '#EDE8DC', '#2B2823', '#8B8579', '#B08968', '#B08968', '#C9A227', '#7F5539', '#DDB892', '#9C6644', '#582F0E'],
  ['min-gray', '浅灰', 'Light Gray', '极简', '#F7F8F8', '#FFFFFF', '#E6E8E8', '#1F2023', '#7B7F83', '#4A4E52', '#4A4E52', '#7B7F83', '#9AA0A6', '#B7BCC0', '#5F6368', '#3C4043'],
  ['min-paper', '纸感', 'Paper', '极简', '#FFFDF8', '#FFFFFF', '#EFEADF', '#332F28', '#8C8676', '#A67C52', '#A67C52', '#C4A484', '#7A6A53', '#D9C7A7', '#8C6A43', '#4F3F2C'],
  ['min-ink', '墨线', 'Ink Line', '极简', '#FFFFFF', '#FFFFFF', '#DADADA', '#0F0F0F', '#6E6E6E', '#0F0F0F', '#0F0F0F', '#5C5C5C', '#9E9E9E', '#CFCFCF', '#3D3D3D', '#000000'],
  ['min-airy', '留白', 'Airy', '极简', '#FCFCFD', '#FFFFFF', '#E9EBEF', '#232629', '#83898F', '#6B7280', '#6B7280', '#9AA1A9', '#C3C8CE', '#D7DBE0', '#868E96', '#495057'],
  ['min-plain', '素雅', 'Plain', '极简', '#F9F8F6', '#FFFFFF', '#E8E5E0', '#2A2724', '#7E786F', '#8A7E6B', '#8A7E6B', '#AFA595', '#6E6558', '#CDC3B4', '#948872', '#5A5145'],

  ['min-snow', '雪白', 'Snow', '极简', '#FDFDFD', '#FFFFFF', '#EFEFEF', '#151515', '#8E8E8E', '#2B7FFF', '#2B7FFF', '#9AA6B2', '#C6CDD4', '#E3E7EB', '#5B6672', '#3A424B'],
  ['min-ivory', '牙白', 'Ivory', '极简', '#FCFBF7', '#FFFFFF', '#EDEAE1', '#2C2A24', '#8A867C', '#A38B5F', '#A38B5F', '#C4B28E', '#7A6E58', '#DCD2BC', '#8C7F63', '#514A3A'],
  ['min-sand', '砂白', 'Sand', '极简', '#FAF8F4', '#FFFFFF', '#EBE6DD', '#2E2A23', '#847E72', '#8C7F6B', '#8C7F6B', '#B3A894', '#6E6555', '#D2C9B8', '#7C7260', '#4A4437'],
  ['min-hairline', '炭线', 'Hairline', '极简', '#FFFFFF', '#FFFFFF', '#E2E2E2', '#0D0D0D', '#6A6A6A', '#333333', '#333333', '#6A6A6A', '#A3A3A3', '#CCCCCC', '#4D4D4D', '#1A1A1A'],
  ['min-coolgray', '灰蓝', 'Cool Gray', '极简', '#F7F9FA', '#FFFFFF', '#E3E9EC', '#1E262B', '#6E7A80', '#48606B', '#48606B', '#7A919B', '#A8BAC2', '#C9D6DB', '#5E7480', '#33454E'],
  // ── 科技：深底 + 高饱和，适合屏幕看 ──
  ['tech-deepspace', '深空', 'Deep Space', '科技', '#0B1220', '#131C2E', '#1F2A44', '#E5EAF3', '#94A3B8', '#3B82F6', '#3B82F6', '#22D3EE', '#A78BFA', '#34D399', '#F59E0B', '#F472B6'],
  ['tech-terminal', '终端绿', 'Terminal', '科技', '#0A0F0A', '#121A12', '#1E2A1E', '#D7F5D7', '#7FA87F', '#3DDC84', '#3DDC84', '#7CFC00', '#00E5A0', '#B4FF6A', '#22C55E', '#86EFAC'],
  ['tech-cyber', '赛博紫', 'Cyber Violet', '科技', '#120B1F', '#1B1030', '#2C1B4D', '#EDE7FA', '#A695C6', '#A855F7', '#A855F7', '#22D3EE', '#F472B6', '#8B5CF6', '#FACC15', '#4ADE80'],
  ['tech-data', '数据蓝', 'Data Blue', '科技', '#0D1526', '#152036', '#22314F', '#E2E8F5', '#93A3C0', '#2E90FA', '#2E90FA', '#06B6D4', '#7C3AED', '#0EA5E9', '#F59E0B', '#10B981'],
  ['tech-neon', '霓虹青', 'Neon Cyan', '科技', '#071418', '#0E2027', '#173039', '#D6F7FA', '#82AEB6', '#22D3EE', '#22D3EE', '#5EEAD4', '#818CF8', '#FDE047', '#FB7185', '#4ADE80'],
  ['tech-matrix', '矩阵', 'Matrix', '科技', '#0A120C', '#101A12', '#1B2A1D', '#CDEFD3', '#6E9E78', '#22C55E', '#22C55E', '#A3E635', '#14B8A6', '#84CC16', '#FACC15', '#38BDF8'],
  ['tech-aurora', '极光', 'Aurora', '科技', '#0C1020', '#141A32', '#232C4C', '#E6E9F7', '#98A1C4', '#818CF8', '#818CF8', '#34D399', '#22D3EE', '#C084FC', '#FBBF24', '#FB7185'],
  ['tech-quantum', '量子', 'Quantum', '科技', '#0E0E1A', '#171728', '#272740', '#E8E8F5', '#9C9CBC', '#6366F1', '#6366F1', '#06B6D4', '#EC4899', '#F59E0B', '#22C55E', '#8B5CF6'],

  ['tech-circuit', '电路板', 'Circuit', '科技', '#0A1410', '#111E18', '#1B2E24', '#D8F3E4', '#7FA894', '#00E676', '#00E676', '#00B0FF', '#FFD600', '#FF3D71', '#00E5FF', '#76FF03'],
  ['tech-holo', '全息', 'Holographic', '科技', '#0B1020', '#141A30', '#232B4A', '#E9ECFB', '#9BA3CC', '#7C4DFF', '#7C4DFF', '#00E5FF', '#FF4081', '#FFD740', '#69F0AE', '#448AFF'],
  ['tech-nebula', '星云', 'Nebula', '科技', '#12081F', '#1B1030', '#2E1C4D', '#F0E9FA', '#AC9CC8', '#C026D3', '#C026D3', '#6366F1', '#22D3EE', '#F472B6', '#FACC15', '#34D399'],
  ['tech-abyss', '深海蓝', 'Abyss', '科技', '#06131C', '#0C1E2B', '#16303F', '#D5EAF5', '#7EA3B5', '#0091EA', '#0091EA', '#00BCD4', '#3D5AFE', '#18FFFF', '#FFAB00', '#64DD17'],
  // ── 教育：暖、正、字大，给老师和家长看 ──
  ['edu-blackboard', '黑板', 'Blackboard', '教育', '#123524', '#17452F', '#22634A', '#F1FAF4', '#A9D6BC', '#F2C14E', '#F2C14E', '#FFFFFF', '#A9D6BC', '#7FD1AE', '#F6E27A', '#C8E6C9'],
  ['edu-chalk', '粉笔', 'Chalk', '教育', '#F4F7F4', '#FFFFFF', '#DCE6DC', '#22322A', '#6B7F72', '#2E7D5B', '#2E7D5B', '#F2C14E', '#6FA98C', '#A3C9A8', '#E8A33D', '#4C7A5E'],
  ['edu-notebook', '笔记本', 'Notebook', '教育', '#FBFBF7', '#FFFFFF', '#E4E4DC', '#2B2F26', '#79806E', '#4C7A5E', '#4C7A5E', '#C0A15A', '#8AA37B', '#D6C48A', '#6B8E5A', '#3F5E4C'],
  ['edu-kids', '童趣', 'Playful', '教育', '#FFF9F0', '#FFFFFF', '#F3E2CE', '#3A2E22', '#8B7A66', '#F97316', '#F97316', '#22C55E', '#3B82F6', '#EC4899', '#FACC15', '#8B5CF6'],
  ['edu-campus', '校园蓝', 'Campus Blue', '教育', '#F4F8FC', '#FFFFFF', '#DCE7F2', '#1F2E42', '#6B7C93', '#2563EB', '#2563EB', '#0EA5E9', '#22C55E', '#F59E0B', '#8B5CF6', '#EF4444'],
  ['edu-grass', '青草', 'Grass', '教育', '#F5FAF4', '#FFFFFF', '#DDEBD8', '#26331F', '#728A64', '#4D7C0F', '#4D7C0F', '#65A30D', '#16A34A', '#84CC16', '#EAB308', '#0D9488'],
  ['edu-library', '图书馆', 'Library', '教育', '#F8F5EF', '#FFFFFF', '#E6DFD2', '#33291C', '#7E7260', '#7C5A2E', '#7C5A2E', '#A87F45', '#5C6B3C', '#C9A227', '#6B4226', '#94683A'],
  ['edu-exam', '试卷', 'Exam Sheet', '教育', '#FCFCFA', '#FFFFFF', '#E7E7E2', '#2A2A28', '#7C7C78', '#C0392B', '#C0392B', '#2C3E50', '#7F8C8D', '#E67E22', '#27AE60', '#8E44AD'],

  ['edu-workbook', '作业本', 'Workbook', '教育', '#F7FAFC', '#FFFFFF', '#DDE7EF', '#22303C', '#68798A', '#2D6CB5', '#2D6CB5', '#E5533D', '#5B8C5A', '#C9A227', '#7B5EA7', '#2E8B8B'],
  ['edu-timetable', '课表', 'Timetable', '教育', '#F6F9F7', '#FFFFFF', '#DCE8E1', '#22322B', '#6B7F75', '#3E8E7E', '#3E8E7E', '#E98A15', '#4A90D9', '#D96A8A', '#8FBF5A', '#7D5BA6'],
  ['edu-award', '奖状', 'Award', '教育', '#FFFBF2', '#FFFFFF', '#F0E2C8', '#3B2E1C', '#8A7859', '#C9A227', '#C9A227', '#B03A2E', '#2E6DA4', '#7D5BA6', '#1E8449', '#B9770E'],
  ['edu-lab', '实验', 'Lab', '教育', '#F4F8FA', '#FFFFFF', '#DCE7EC', '#1F2C33', '#67787F', '#0E7490', '#0E7490', '#7C3AED', '#16A34A', '#EA580C', '#CA8A04', '#DB2777'],
  // ── 自然：低饱和、材料感 ──
  ['nat-forest', '森林', 'Forest', '自然', '#F3F7F2', '#FFFFFF', '#D9E5D6', '#1F2E22', '#63776A', '#2F6B4F', '#2F6B4F', '#5A9367', '#87A96B', '#3E7C59', '#A3B18A', '#4F772D'],
  ['nat-ocean', '海洋', 'Ocean', '自然', '#F1F7FA', '#FFFFFF', '#D3E4EC', '#16303B', '#5E7B87', '#0E7490', '#0E7490', '#22A0C4', '#38BDF8', '#0891B2', '#7DD3FC', '#155E75'],
  ['nat-desert', '沙漠', 'Desert', '自然', '#FBF6EE', '#FFFFFF', '#EDDFC9', '#40311F', '#8C7860', '#C2872E', '#C2872E', '#E0A458', '#9C6644', '#DDB892', '#B08968', '#7F5539'],
  ['nat-tundra', '苔原', 'Tundra', '自然', '#F4F7F8', '#FFFFFF', '#DDE6E8', '#243036', '#6C7E85', '#4E7C8A', '#4E7C8A', '#7FA8B3', '#A8C0C7', '#5F8B96', '#C4D6DA', '#3A5A63'],
  ['nat-bamboo', '竹青', 'Bamboo', '自然', '#F6F9F2', '#FFFFFF', '#E0E9D6', '#26301F', '#72815F', '#6B8E23', '#6B8E23', '#9ACD32', '#556B2F', '#BDB76B', '#8FBC8F', '#33691E'],
  ['nat-dawn', '晨曦', 'Dawn', '自然', '#FFF8F3', '#FFFFFF', '#F6E3D5', '#3A2A22', '#8E7364', '#E07A5F', '#E07A5F', '#F2A65A', '#F4D06F', '#81B29A', '#C1666B', '#5C4742'],
  ['nat-rock', '岩石', 'Rock', '自然', '#F5F5F4', '#FFFFFF', '#E2E1DF', '#2A2A28', '#777673', '#57534E', '#57534E', '#78716C', '#A8A29E', '#44403C', '#D6D3D1', '#292524'],
  ['nat-rainforest', '雨林', 'Rainforest', '自然', '#F2F8F5', '#FFFFFF', '#D6E8DE', '#1B2E26', '#5F7D70', '#15803D', '#15803D', '#0D9488', '#65A30D', '#22C55E', '#84CC16', '#047857'],

  ['nat-lake', '湖泊', 'Lake', '自然', '#F2F8FA', '#FFFFFF', '#D6E7EC', '#173038', '#607C85', '#1F7A8C', '#1F7A8C', '#43A6B8', '#7FC7D3', '#2E8B9E', '#B2DDE5', '#14505C'],
  ['nat-meadow', '草甸', 'Meadow', '自然', '#F7FAF3', '#FFFFFF', '#E1EAD5', '#28331E', '#75835F', '#6C9A3A', '#6C9A3A', '#9BC05A', '#4E7A2E', '#C4D98C', '#88A84A', '#3B5E22'],
  ['nat-autumn', '秋叶', 'Autumn', '自然', '#FBF7F0', '#FFFFFF', '#EEE0CD', '#3A2C1E', '#8A7460', '#B5651D', '#B5651D', '#D98E3F', '#8C5A2B', '#E8B96A', '#A0522D', '#6B3E1D'],
  ['nat-snowfield', '雪原', 'Snowfield', '自然', '#F6F9FB', '#FFFFFF', '#DFE7EC', '#22303A', '#6C7C87', '#5B7C99', '#5B7C99', '#8FAFC7', '#B8CFDD', '#6E8FA8', '#D5E3EC', '#3E5568'],
  // ── 活力：高饱和，适合汇报和营销数据 ──
  ['vib-coral', '珊瑚', 'Coral', '活力', '#FFF7F5', '#FFFFFF', '#FADCD6', '#3A2622', '#8C6A63', '#F0644B', '#F0644B', '#FF8A65', '#FFB4A2', '#E5594A', '#FFD6C9', '#C1443A'],
  ['vib-lemon', '柠檬', 'Lemon', '活力', '#FFFDF2', '#FFFFFF', '#F5EDC8', '#3A3520', '#8A8258', '#EAB308', '#EAB308', '#A3E635', '#FACC15', '#FDE047', '#84CC16', '#CA8A04'],
  ['vib-berry', '莓果', 'Berry', '活力', '#FDF4F8', '#FFFFFF', '#F4D8E4', '#38202B', '#8A6474', '#DB2777', '#DB2777', '#F472B6', '#C026D3', '#A855F7', '#FB7185', '#9D174D'],
  ['vib-tangerine', '橘光', 'Tangerine', '活力', '#FFF8F0', '#FFFFFF', '#F7E0C8', '#3A2A18', '#8C7455', '#F97316', '#F97316', '#FBBF24', '#FB923C', '#FDBA74', '#EA580C', '#C2410C'],
  ['vib-mint', '薄荷', 'Mint', '活力', '#F2FCF9', '#FFFFFF', '#D2EFE6', '#183A32', '#5C887C', '#10B981', '#10B981', '#2DD4BF', '#34D399', '#6EE7B7', '#22D3EE', '#0F766E'],
  ['vib-peach', '蜜桃', 'Peach', '活力', '#FFF7F4', '#FFFFFF', '#F8DFD4', '#3B2A24', '#8C736A', '#FB923C', '#FB923C', '#FDA4AF', '#FCA5A5', '#FDBA74', '#F9A8D4', '#C2410C'],
  ['vib-grape', '葡萄', 'Grape', '活力', '#F8F5FE', '#FFFFFF', '#E4DAF7', '#2C2440', '#736A8C', '#7C3AED', '#7C3AED', '#A78BFA', '#C084FC', '#8B5CF6', '#E879F9', '#5B21B6'],

  ['vib-watermelon', '西瓜', 'Watermelon', '活力', '#FFF6F7', '#FFFFFF', '#FAD9DE', '#3A2328', '#8C6A70', '#E8425F', '#E8425F', '#2FBF71', '#FF7A8A', '#FFB3BE', '#20A05E', '#B02A45'],
  ['vib-lime', '青柠', 'Lime', '活力', '#FBFFF2', '#FFFFFF', '#E9F5C8', '#303520', '#79825A', '#8CC63F', '#8CC63F', '#C6E870', '#5FA82E', '#E3F2A8', '#7BAE1F', '#4A7019'],
  ['vib-dragon', '火龙果', 'Dragon Fruit', '活力', '#FFF5FA', '#FFFFFF', '#F7D6E8', '#3B2130', '#8C6678', '#E5399E', '#E5399E', '#7C4DFF', '#FF6F61', '#FFB3D9', '#C2185B', '#8E24AA'],
  ['vib-soda', '蓝莓苏打', 'Blue Soda', '活力', '#F4F9FF', '#FFFFFF', '#D8E8FA', '#1F2C3E', '#6A7C93', '#2E7CF6', '#2E7CF6', '#00C2D1', '#7C4DFF', '#FF7A45', '#38BDF8', '#0B5FD9'],
  ['vib-sakura', '樱粉', 'Sakura', '活力', '#FFF7FA', '#FFFFFF', '#F8DDE7', '#3A2830', '#8C7480', '#F06292', '#F06292', '#F8BBD0', '#BA68C8', '#FFB74D', '#4DB6AC', '#C2185B'],
  // ── 暗色：屏幕阅读、演示场景 ──
  ['dark-midnight', '午夜', 'Midnight', '暗色', '#111318', '#191C22', '#2A2F38', '#E8EAED', '#9AA0A6', '#8AB4F8', '#8AB4F8', '#81C995', '#FDD663', '#F28B82', '#C58AF9', '#78D9EC'],
  ['dark-charcoal', '炭黑', 'Charcoal', '暗色', '#141414', '#1E1E1E', '#2E2E2E', '#EDEDED', '#A0A0A0', '#E0E0E0', '#E0E0E0', '#9E9E9E', '#BDBDBD', '#757575', '#EEEEEE', '#616161'],
  ['dark-nightblue', '暗夜蓝', 'Night Blue', '暗色', '#0F172A', '#1E293B', '#334155', '#E2E8F0', '#94A3B8', '#38BDF8', '#38BDF8', '#818CF8', '#34D399', '#FBBF24', '#F472B6', '#22D3EE'],
  ['dark-violet', '深紫', 'Deep Violet', '暗色', '#140F1F', '#1F1730', '#322548', '#EDE8F7', '#A99BC4', '#A78BFA', '#A78BFA', '#F0ABFC', '#67E8F9', '#FDE68A', '#86EFAC', '#FB7185'],
  ['dark-forest', '暗绿', 'Dark Forest', '暗色', '#0F1712', '#172219', '#25332A', '#E3EFE7', '#9AB5A4', '#4ADE80', '#4ADE80', '#A3E635', '#2DD4BF', '#FACC15', '#38BDF8', '#FB923C'],
  ['dark-crimson', '暗红', 'Dark Crimson', '暗色', '#1A1012', '#241619', '#382326', '#F5E6E8', '#C4A0A5', '#F87171', '#F87171', '#FBBF24', '#FB923C', '#F472B6', '#FDA4AF', '#E11D48'],
  ['dark-amber', '暗橙', 'Dark Amber', '暗色', '#1A140C', '#241C12', '#382C1C', '#F7EDDD', '#C6AC8A', '#FBBF24', '#FBBF24', '#FB923C', '#F59E0B', '#FDE047', '#FCA5A5', '#D97706'],
  ['dark-onyx', '墨玉', 'Onyx', '暗色', '#0D0F12', '#15181D', '#242830', '#E6E9EE', '#98A1AC', '#60A5FA', '#60A5FA', '#34D399', '#A78BFA', '#FBBF24', '#F472B6', '#22D3EE'],

  ['dark-teal', '暗青', 'Dark Teal', '暗色', '#0A1414', '#121E1E', '#1E2E2E', '#DFF3F3', '#87A8A8', '#2DD4BF', '#2DD4BF', '#22D3EE', '#A3E635', '#FBBF24', '#F472B6', '#60A5FA'],
  ['dark-rose', '暗玫', 'Dark Rose', '暗色', '#180F14', '#22161D', '#382430', '#F7E8EF', '#C4A3B2', '#F472B6', '#F472B6', '#FB7185', '#C084FC', '#FBBF24', '#34D399', '#60A5FA'],
  ['dark-gold', '暗金', 'Dark Gold', '暗色', '#17130A', '#211B10', '#332A19', '#F7F1DF', '#C6B58C', '#EAB308', '#EAB308', '#FACC15', '#FB923C', '#A3E635', '#38BDF8', '#F472B6'],
  ['dark-indigo', '暗靛', 'Dark Indigo', '暗色', '#0E1024', '#171A33', '#262A47', '#E6E8F7', '#98A0C4', '#6366F1', '#6366F1', '#818CF8', '#22D3EE', '#F472B6', '#FBBF24', '#4ADE80'],
  // ── 报刊：纸媒感，衬线气质（用色块而非字体表达） ──
  ['news-paper', '报纸', 'Newsprint', '报刊', '#F8F7F4', '#FFFFFF', '#E3E1DA', '#1C1C1C', '#6E6E6A', '#1C1C1C', '#1C1C1C', '#4A4A46', '#8A8A85', '#B5B5B0', '#6E6E6A', '#2E2E2A'],
  ['news-magazine', '杂志', 'Magazine', '报刊', '#FBF8F5', '#FFFFFF', '#E8E0D8', '#241E19', '#7A6E63', '#C0392B', '#C0392B', '#E67E22', '#2C3E50', '#16A085', '#8E44AD', '#D35400'],
  ['news-headline', '头条', 'Headline', '报刊', '#FCFCFC', '#FFFFFF', '#E2E2E2', '#111111', '#6B6B6B', '#D0021B', '#D0021B', '#111111', '#4A4A4A', '#9B9B9B', '#D0021B', '#6B6B6B'],
  ['news-column', '专栏', 'Column', '报刊', '#F9F8F6', '#FFFFFF', '#E5E2DC', '#232120', '#75706B', '#2E5266', '#2E5266', '#5C8A9E', '#8C7B6B', '#B0A18F', '#3F6B7E', '#22333B'],
  ['news-finance', '财经', 'Finance', '报刊', '#F7F9F8', '#FFFFFF', '#DDE5E1', '#17251F', '#66786F', '#047857', '#047857', '#0F766E', '#B45309', '#1D4ED8', '#9333EA', '#DC2626'],
  ['news-academic', '学术', 'Academic', '报刊', '#FAFAF8', '#FFFFFF', '#E4E4DF', '#1F1F1D', '#6F6F69', '#334155', '#334155', '#64748B', '#0F766E', '#B45309', '#7C3AED', '#475569'],
  ['news-annual', '年报', 'Annual Report', '报刊', '#F6F7F9', '#FFFFFF', '#DCE0E6', '#1B2330', '#64707F', '#0F4C81', '#0F4C81', '#C9A227', '#5B7C99', '#8FA9BF', '#A67C00', '#2E4A62'],
  ['news-weekly', '周刊', 'Weekly', '报刊', '#FAFAF7', '#FFFFFF', '#E6E5DF', '#1E1E1C', '#6F6F6A', '#2F6F4F', '#2F6F4F', '#C0392B', '#2C3E50', '#8E44AD', '#D68910', '#1F618D'],
  ['news-editorial', '社论', 'Editorial', '报刊', '#FBF9F6', '#FFFFFF', '#E7E2D9', '#211E1A', '#7A736A', '#8C2B2B', '#8C2B2B', '#2C3E50', '#4A4A46', '#B7950B', '#1E6F5C', '#5B2C6F'],
  ['news-atlas', '图鉴', 'Atlas', '报刊', '#F8F9F5', '#FFFFFF', '#E3E6DA', '#1F241C', '#6E7566', '#4E6B3C', '#4E6B3C', '#7F8C3A', '#2E7D6B', '#A67C00', '#5D6D7E', '#8B5E3C'],
  ['news-notice', '公示', 'Notice', '报刊', '#FCFCFB', '#FFFFFF', '#E5E5E2', '#1B1B1A', '#6E6E6B', '#1B4F8A', '#1B4F8A', '#C0392B', '#2C3E50', '#1E8449', '#B7950B', '#6C3483'],
  ['news-almanac', '年鉴', 'Almanac', '报刊', '#F7F6F1', '#FFFFFF', '#E2DFD4', '#232019', '#736E60', '#7C5A2E', '#7C5A2E', '#3E5C76', '#5C6B3C', '#A67C00', '#8B4513', '#4A5D23'],
]

export const REPORT_THEMES: ReportTheme[] = ROWS.map(([id, name, nameEn, group, bg, card, border, text, muted, accent, ...chart]) => ({
  id,
  name,
  nameEn,
  group,
  bg,
  card,
  border,
  text,
  muted,
  accent,
  chart,
}))

/** 主题总数（改动数据时要一起改；单测钉住它与实际条数一致） */
export const THEME_COUNT = 96

/** 画廊里「交给 AI 定」那一格的 id（不是真主题；选中它＝用户不挑，由模型自己规划） */
export const THEME_AUTO = '__auto__'

/** 那一格在界面上显示、并被选中的文字（`picks` 存的是文字，所以它得是**用户看到的原话**）。
 *  模型收到这个字符串时 `themeByName` 查不到 → 它知道该自己定一套。 */
export const THEME_AUTO_LABEL = '让 AI 自己配'

export function themeByName(name: string): ReportTheme | undefined {
  return REPORT_THEMES.find((t) => t.name === name || t.nameEn === name)
}

export function themeById(id: string): ReportTheme | undefined {
  return REPORT_THEMES.find((t) => t.id === id)
}

/** 按分组切好、且顺序按 `THEME_GROUPS`——画廊直接照着渲染 */
export function themesByGroup(): { group: ThemeGroup; themes: ReportTheme[] }[] {
  return THEME_GROUPS.map((group) => ({ group, themes: REPORT_THEMES.filter((t) => t.group === group) }))
}
