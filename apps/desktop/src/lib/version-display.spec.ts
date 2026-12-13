/** 版本行文案的单测。`t` 由调用方注入，这里给一个把 key 映射成中文的小桩，
 *  钉的是「哪个 kind 取哪个 key」以及**缺 prov 时必须是空串**——
 *  版本快照也可能来自手工保存，那种情况没有出处，编一句「首次生成」就是撒谎。 */
import { describe, expect, it } from 'vitest';
import { provLabel } from './version-display';

const ZH: Record<string, string> = {
  'preview.version.provRefresh': '后被刷新替换',
  'preview.version.provRevise': '后被 AI 修订替换',
  'preview.version.provTheme': '后被主题切换替换',
  'preview.version.provRegenerate': '后被重新生成替换',
  'preview.version.provLayout': '后被布局调整替换',
  'ai.report.theme.business': '商务',
  'ai.report.theme.vivid': '鲜明',
  'ai.report.theme.muted': '素雅',
};
const t = (key: string) => ZH[key] ?? key;

describe('provLabel', () => {
  it('五种出处各取各的 key，细节用 · 缀在后面', () => {
    expect(provLabel(t, { kind: 'refresh', detail: '职工信息_v3.xlsx' })).toBe('后被刷新替换 · 职工信息_v3.xlsx');
    expect(provLabel(t, { kind: 'revise', detail: '概览换成折线图' })).toBe('后被 AI 修订替换 · 概览换成折线图');
    expect(provLabel(t, { kind: 'theme', detail: 'muted' })).toBe('后被主题切换替换 · 素雅');
    // 按 JSON 重新生成没有 detail（定义来自哪份 JSON 用户自己知道），且**不能**落到「修订」上
    expect(provLabel(t, { kind: 'regenerate' })).toBe('后被重新生成替换');
    // 拖布局同样没有 detail，也不能落到「重新生成」上（那会让人以为重新问过模型）
    expect(provLabel(t, { kind: 'layout' })).toBe('后被布局调整替换');
  });

  it('主题名是存下来的机器名、展示时才译：换界面语言不用改历史记录', () => {
    expect(provLabel(t, { kind: 'theme', detail: 'vivid' })).toBe('后被主题切换替换 · 鲜明');
  });

  it('细节缺了（源表已删）只留种类，不留一个孤零零的分隔符', () => {
    expect(provLabel(t, { kind: 'refresh' })).toBe('后被刷新替换');
    expect(provLabel(t, { kind: 'theme' })).toBe('后被主题切换替换');
  });

  it('没有 prov 就是空串——手工保存的快照不该被安一个出处', () => {
    expect(provLabel(t, undefined)).toBe('');
  });
});
