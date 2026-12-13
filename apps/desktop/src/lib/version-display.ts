/** 版本行的展示辅助：文件版本弹窗与我的报表页共用同一套格式，避免两处各写一遍后走样。
 *  纯函数，无 i18n 依赖（`t` 由调用方注入），可被 vitest 直接测。 */
import type { VersionSource } from './file-versions';
import type { VersionProvenance } from './version-provenance';

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

export function fmtBytes(n: number): string {
  if (n >= GB) return `${(n / GB).toFixed(1)}GB`;
  if (n >= MB) return `${(n / MB).toFixed(1)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${n}B`;
}

export function fmtTime(ts: string): string {
  return new Date(ts).toLocaleString('zh-CN', {
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 版本来源 → 展示标签（色 + 文案 key） */
export function sourceMeta(source: VersionSource): { color: string; key: string } {
  switch (source) {
    case 'ai-companion':
    case 'ai-main':
      return { color: 'blue', key: 'preview.version.source.ai' };
    case 'restore':
      // 回滚前留的那一版：内容是你回滚掉的那份，说「手动保存」会指错
      return { color: 'orange', key: 'preview.version.source.restore' };
    default:
      return { color: 'default', key: 'preview.version.source.manual' };
  }
}

/** 版本出处 → 一行文字：种类 + 细节（细节可能缺，比如源表已被删）。
 *  没有 prov 时返回空串——调用方退回来源 Tag，不要在这里编「首次生成」之类的话：
 *  手工保存的快照同样没有 prov，编了就是撒谎。
 *
 *  `theme` 的 detail 是主题名（`business`/`vivid`/`muted`）而不是译好的字，所以在这里现译：
 *  主题名是**闭集**，什么时候译、界面是哪种语言都译得回来；另两种出处的 detail 是用户文本
 *  （源表名、那句指令），存下来就是终稿，没有回译的可能。 */
const PROV_KEY: Record<VersionProvenance['kind'], string> = {
  refresh: 'preview.version.provRefresh',
  revise: 'preview.version.provRevise',
  theme: 'preview.version.provTheme',
  regenerate: 'preview.version.provRegenerate',
  layout: 'preview.version.provLayout',
  design: 'preview.version.provDesign',
};

export function provLabel(t: (key: string, opts?: Record<string, unknown>) => string, prov?: VersionProvenance): string {
  if (!prov) return '';
  if (prov.kind === 'theme') {
    return [t('preview.version.provTheme'), prov.detail ? t(`ai.report.theme.${prov.detail}`) : '']
      .filter(Boolean)
      .join(' · ');
  }
  // 走全量映射表而不是双向三元：`kind` 是联合类型，表写全了「新加 kind 忘了加分支」就是编译期错误，
  // 否则会静默落到「后被 AI 修订替换」——版本行上的一句错话，比缺一行更难发现。
  return [t(PROV_KEY[prov.kind]), prov.detail].filter(Boolean).join(' · ');
}
