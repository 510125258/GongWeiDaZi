/** AI 方案文本清洗：一处改动同时管主窗方案卡与伴生窗完成气泡，用真实模型输出格式钉住行为 */
import { describe, expect, it } from 'vitest'
import { cleanAiContent, countCheckboxSteps, stripChecklist, withStepNumbers } from './plan-view'

/** 模型实际吐出来的形态（提示词禁过标签，仍会漏） */
const RAW = `方案内容：将「商品清单」工作表中的数据按「类别」列拆分成多个独立工作表，每个类别对应一个工作表，工作表名称即类别名称，并保留原表头。

执行步骤清单：
- [ ] 读取「商品清单」的数据
- [ ] 按「类别」列拆分
- [ ] 生成多个工作表

\`\`\`python
ws = wb.Sheets(1)
\`\`\``

const PROSE = '将「商品清单」工作表中的数据按「类别」列拆分成多个独立工作表，每个类别对应一个工作表，工作表名称即类别名称，并保留原表头。'

describe('cleanAiContent', () => {
  it('剥掉「方案内容：」「执行步骤清单：」标签与代码块，步骤清单留下', () => {
    const plan = cleanAiContent(RAW)
    expect(plan).not.toContain('方案内容：')
    expect(plan).not.toContain('执行步骤清单：')
    expect(plan).not.toContain('ws = wb.Sheets(1)')
    expect(plan.startsWith(PROSE)).toBe(true)
    expect(countCheckboxSteps(plan)).toBe(3)
  })
})

describe('stripChecklist（伴生窗完成气泡正文）', () => {
  it('只剩一句方案正文——没有标签、没有步骤清单', () => {
    expect(stripChecklist(cleanAiContent(RAW))).toBe(PROSE)
  })

  it('只有步骤清单（没有正文）时给空串，由调用方回落兜底文案', () => {
    expect(stripChecklist(cleanAiContent('- [ ] 第一步\n- [ ] 第二步'))).toBe('')
  })
})

describe('withStepNumbers（确认卡的步骤用**编号**，不是复选框——用户口径 2026-10-02）', () => {
  it('待办清单行 → 有序列表，编号从 1 起', () => {
    expect(withStepNumbers('- [ ] 第一步\n- [ ] 第二步')).toBe('1. 第一步\n2. 第二步')
  })

  it('frontier 那一步加粗（"正在做这一步"）', () => {
    expect(withStepNumbers('- [ ] 甲\n- [ ] 乙\n- [ ] 丙', 1)).toBe('1. 甲\n2. **乙**\n3. 丙')
  })

  it('已勾选的行也照样编号——不再有勾、也不再有空方框', () => {
    const out = withStepNumbers('- [x] 甲\n- [ ] 乙', 1)
    expect(out).toBe('1. 甲\n2. **乙**')
    expect(out).not.toContain('[')
  })

  it('非清单行一个字不动（正文/空行都碰）', () => {
    expect(withStepNumbers('正文一句\n\n- [ ] 甲\n结尾')).toBe('正文一句\n\n1. 甲\n结尾')
  })
})
