/** 画布产物后缀表的钉子——**「后缀 × 识别面」逐格遍历**。
 *
 *  第 0 期（识别面收敛）的核心判据。为什么是**逐面遍历**而不是逐函数抽查：这类 bug 的形态就是
 *  「某个面自己抄了一份后缀表」，改后缀时漏掉它——而那一处**不报错**，只是行为悄悄错：
 *  预览区空白（blob 成了 octet-stream，iframe 不渲染也不报错）、分享页拿到旧后缀、
 *  树上类型标签印错、三件套散架各占一行。逐函数抽查永远抽不到那个「没想到的面」；
 *  只有把「每个家族的每个后缀」铺开、逐个面对过去，才漏不了。
 *
 *  这里钉的是 shared 自己这几个面。client / api / web 那几处（`kindOf`、`mimeFor`、
 *  `downloadPresentationOf`、分享页分流…）在各自的 spec 里用同一套铺法再走一遍——
 *  那些面才是真的散，也是真出过事的地方。 */

import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_FAMILIES,
  I_CANVAS_EXTS,
  ARTIFACT_KINDS,
  HTML_DOC_EXTS,
  KIND_NAMES,
  SHAREABLE_EXTS,
  artifactFamilyOf,
  artifactFamilyOfExt,
  familyOfDoc,
  familyOfKind,
  isHtmlDocKind,
  isHtmlDocName,
  isShareableName,
  presentationNameOf,
  snapshotExtsOf,
  withKind,
  type ArtifactFamily,
} from '../src/artifact-kinds.js';
// i 族（`.idoc`/`.ixls`/`.ippt`）的后缀表**住在 `i-canvas.ts`**，`HTML_DOC_EXTS` 是从它取的
// （见 `artifact-kinds.ts` 里那段「依赖是单向的」）。所以这里也从它取，不绕经 `artifact-kinds`。
import { I_CANVAS_EXTS } from '../src/i-canvas.js';

/** 全部后缀，族与代次都标出来——后面每个面都按它铺。 */
const ALL_EXTS: {
  family: ArtifactFamily;
  ext: string;
  /** 是不是这个族**现在写出来**的那个后缀 */
  current: boolean;
  /** 能不能**认出身份**。唯一的 false 是报表存量的 `.html`：它与用户自己放进去的网页同形，
   *  认得出「是一份 HTML 文档」，但认不出「是报表产物」——见文件头的表注释 */
  identity: boolean;
  /** 交出去时该还原成什么名（`undefined` = 原名原样） */
  presentAs: string | undefined;
}[] = ARTIFACT_FAMILIES.flatMap((family) => {
  const k = ARTIFACT_KINDS[family];
  return snapshotExtsOf(family).map((ext) => ({
    family,
    ext,
    current: ext === k.ext,
    identity: k.exts.includes(ext),
    presentAs: k.exts.includes(ext) ? k.presentAs : undefined,
  }));
});

describe('后缀表本身', () => {
  it('每个家族的键、family 字段、ext 三者一致，且 ext 在自己的 exts 里', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const k = ARTIFACT_KINDS[family];
      expect(k.family).toBe(family);
      expect(k.exts).toContain(k.ext);
      expect(k.presentAs).not.toBe(k.ext); // 还原成自己 = 等于没还原，写这一条就是没想清楚
    }
  });

  it('一个后缀只属于一个家族（两边都认 = 树下归类随遍历顺序漂）', () => {
    const seen = new Map<string, ArtifactFamily>();
    for (const family of ARTIFACT_FAMILIES) {
      for (const ext of ARTIFACT_KINDS[family].exts) {
        expect(seen.has(ext), `${ext} 同时属于 ${seen.get(ext)} 与 ${family}`).toBe(false);
        seen.set(ext, family);
      }
    }
  });

  it('pairExts 与 exts 不重叠（重叠说明这后缀既认身份又不认，规则自相矛盾）', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const k = ARTIFACT_KINDS[family];
      for (const ext of k.pairExts) expect(k.exts).not.toContain(ext);
    }
  });

  it('后缀一律小写、不带点（大写 / 带点的写法会让下面每一个面都静默漏判）', () => {
    for (const { ext } of ALL_EXTS) {
      expect(ext).toBe(ext.toLowerCase());
      expect(ext.startsWith('.')).toBe(false);
      expect(ext).not.toBe('');
    }
  });

  it('snapshotExtsOf：当前写出来的那个后缀排最前，其余一个不少', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const exts = snapshotExtsOf(family);
      const k = ARTIFACT_KINDS[family];
      expect(exts[0]).toBe(k.ext); // 配对 / 排序取「现在那一份」，取错 = 静默显示上一版内容
      expect(new Set(exts)).toEqual(new Set([...k.exts, ...k.pairExts]));
      expect(exts.length).toBe(new Set(exts).size);
    }
  });
});

// ── 逐后缀 × 逐面 ────────────────────────────────────────────────────────────
for (const { family, ext, current, identity, presentAs } of ALL_EXTS) {
  const file = `2025年销售分析.${ext}`;

  describe(`.${ext}（${family} 族${current ? '，当前写入' : identity ? '，存量' : '，存量且认不出身份'}）`, () => {
    it('① 认得出家族：树上类型标签、三件套配对都靠它', () => {
      expect(artifactFamilyOf(file)).toBe(identity ? family : undefined);
      // 带点 / 大写两种写法都要认（后缀表里存的是不带点的小写）
      expect(artifactFamilyOfExt(ext.toUpperCase())).toBe(identity ? family : undefined);
      expect(artifactFamilyOfExt(`.${ext}`)).toBe(identity ? family : undefined);
    });

    it('② 算一份完整 HTML 文档：漏一个 = 那批文件在预览区恒空白', () => {
      expect(isHtmlDocName(file)).toBe(true);
      expect(HTML_DOC_EXTS).toContain(ext);
    });

    it('③ 能生成分享链接', () => {
      expect(isShareableName(file)).toBe(true);
      expect(SHAREABLE_EXTS).toContain(ext);
    });

    it('④ 在 snapshotExtsOf 名单里（三件套配对 / 版本序取「现在那一份」）', () => {
      expect(snapshotExtsOf(family)).toContain(ext);
    });

    it('⑤ 交出去时还原成 presentAs；认不出身份的原名原样', () => {
      expect(presentationNameOf(file)).toBe(presentAs ? `2025年销售分析.${presentAs}` : file);
    });
  });
}

// ── 边界与阴性 ───────────────────────────────────────────────────────────────

describe('presentationNameOf 的边界', () => {
  it('大小写不敏感，且**只**改后缀那一段（中文名 / 空格 / 多个点全不动）', () => {
    expect(presentationNameOf('2025.09.28 报表.IRT')).toBe('2025.09.28 报表.html');
    expect(presentationNameOf('2025.09.28 报表.Irt')).toBe('2025.09.28 报表.html');
  });

  it('🔴 2026-10-09 删掉的那四个后缀**一律不再还原**（用户口径：「直接删除」）', () => {
    // 它们同时也不再是「产物」、不再进 HTML 文档名单、不再能分享——见下面那条同名 describe
    for (const n of ['2025.09.28 报表.rptw', '2025.09.28 报表.rpt', '说明 草稿.docw', '演示 草稿.pptw']) {
      expect(presentationNameOf(n), n).toBe(n);
    }
  });

  it('非产物原名原样（树上的行、分享页顶栏认的都是原名）', () => {
    for (const n of ['销售.xlsx', '报表.json', '报表.dataset', '说明.html', 'Makefile', '.gitignore']) {
      expect(presentationNameOf(n)).toBe(n);
    }
  });

  it('首点前缀不算扩展名（`.html` 这个文件名不是 HTML 文档）', () => {
    expect(artifactFamilyOf('.rptw')).toBeUndefined();
    expect(isHtmlDocName('.html')).toBe(false);
    expect(isShareableName('.xlsx')).toBe(false);
  });

  it('没有扩展名 / 空串不炸', () => {
    expect(artifactFamilyOf('Makefile')).toBeUndefined();
    expect(artifactFamilyOf('')).toBeUndefined();
    expect(isHtmlDocName('')).toBe(false);
  });
});

describe('不是画布产物的一律不认', () => {
  const OTHERS = [
    '合同.docx', // 尤其是这两个：`.docx`/`.pptx` 是真 Office 文件，绝不能被当成产物
    '讲稿.pptx',
    '旧表.doc',
    '旧片.ppt',
    '宏表.xlsm',
    '销售.xlsx',
    '数据.json',
    '报表.dataset',
    '报表.irtx', // 近似但多一个字母（当前后缀的前缀匹配）
    '报表.rptwx', // 同名近似
    'Makefile',
  ];

  it('artifactFamilyOf 全 undefined（那几个近似后缀专防前缀匹配）', () => {
    for (const n of OTHERS) expect(artifactFamilyOf(n)).toBeUndefined();
  });

  it('都不走 HTML 渲染那条路', () => {
    for (const n of OTHERS) expect(isHtmlDocName(n)).toBe(false);
  });

  it('分享白名单：Office 四族放行；旧二进制与宏表仍不放行', () => {
    // 2026-10-01：接收方换成 `@silurus/ooxml` 之后能渲 docx/xlsx/pptx/csv/tsv（用户口径
    // 「PPT/WORD/EXCEL/CSV 都支持分享」），白名单跟着放宽到这一档。
    // `.doc`/`.ppt`（旧二进制）与 `.xlsm`（宏表）**刻意仍不放行**——上游解析器对它们没把握。
    for (const n of ['合同.docx', '讲稿.pptx', '销售.xlsx']) {
      expect(isShareableName(n), n).toBe(true);
    }
    for (const n of ['旧表.doc', '旧片.ppt', '宏表.xlsm', '数据.json', '报表.dataset', '报表.irtx', '报表.rptwx', 'Makefile']) {
      expect(isShareableName(n), n).toBe(false);
    }
  });
});

/** 🔴 **2026-10-09 删掉的两族与四个后缀**（用户口径：「`'rptw','rpt','docw','pptw'` 这些要直接删除」）。
 *
 *  这一组是那次删除的**判据本身**：四个后缀在三张名单里都**不得出现**，
 *  而且**后果是明知的**——存量文件在四个面上一起失效（认不出族 / 不当 HTML 文档 / 不能分享 /
 *  不还原成 `.html`）。写得这么具体是为了让「哪天想恢复」也得先过这一关。 */
describe('已删的两族（.docw/.pptw）与存量两代（.rptw/.rpt）：一律不认', () => {
  const DELETED = ['报表.rptw', '报表.rpt', '产品说明.docw', '季度汇报.pptw'];

  it('① 认不出族（树上印「其他」、也不再参加三件套配对）', () => {
    for (const n of DELETED) {
      expect(artifactFamilyOf(n), n).toBeUndefined();
      expect(artifactFamilyOfExt(n.split('.').pop()!), n).toBeUndefined();
    }
  });

  it('② 不在 HTML 文档名单里（预览区不再当网页渲染，blob 落 octet-stream）', () => {
    for (const n of DELETED) expect(isHtmlDocName(n), n).toBe(false);
    for (const e of ['rptw', 'rpt', 'docw', 'pptw']) expect(HTML_DOC_EXTS, e).not.toContain(e);
  });

  it('③ 不能分享', () => {
    for (const n of DELETED) expect(isShareableName(n), n).toBe(false);
    for (const e of ['rptw', 'rpt', 'docw', 'pptw']) expect(SHAREABLE_EXTS, e).not.toContain(e);
  });

  it('④ 不在任何族的后缀表 / 配对表里', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const k = ARTIFACT_KINDS[family];
      for (const e of ['rptw', 'rpt', 'docw', 'pptw']) {
        expect(k.exts, `${family}.exts 里还有 ${e}`).not.toContain(e);
        expect(k.pairExts, `${family}.pairExts 里还有 ${e}`).not.toContain(e);
        expect(snapshotExtsOf(family), `${family} 的 snapshotExtsOf 里还有 ${e}`).not.toContain(e);
      }
    }
  });

  it('⑤ 判别位取值也一并删了：`doc`/`deck`/`rptw` 都不再是「族」的取值，一律回落报表', () => {
    // 族只剩报表一族 ⇒ 这三个值与随便一个垃圾值走同一条兜底。
    // ⚠️ 这不是「靠兜底活着」：它们所属的文件（上面那四个后缀）同时也不再被认作产物，
    //    没有任何一条路会拿这些定义来问 `familyOfKind`。
    expect(ARTIFACT_FAMILIES).toEqual(['report']);
    expect(Object.values(KIND_NAMES)).toEqual(['irt']);
    for (const k of ['doc', 'deck', 'rptw', 'docw', 'pptw']) expect(familyOfKind(k), k).toBe('report');
  });
});

describe('isHtmlDocKind：认存下来的 kind', () => {
  it('普通网页 + 报表那一族都是', () => {
    expect(isHtmlDocKind('html')).toBe(true);
    for (const family of ARTIFACT_FAMILIES) expect(isHtmlDocKind(family)).toBe(true);
  });

  it('其余 kind 都不是（`word`/`ppt` 是真 Office 文件，别与产物家族混）', () => {
    for (const kind of ['excel', 'csv', 'tsv', 'json', 'markdown', 'text', 'image', 'pdf', 'zip', 'word', 'ppt', 'other']) {
      expect(isHtmlDocKind(kind)).toBe(false);
    }
  });

  it('🔴 库里存量的 `doc`/`deck` 也返回 false —— 那两族已删，界面按「其他」兜底', () => {
    // `ProjectFileKind` 里已经没有这两个成员了，但 DB 的 files[].kind 里还躺着它们
    for (const kind of ['doc', 'deck']) expect(isHtmlDocKind(kind), kind).toBe(false);
  });

  it('大小写敏感、不认空串（kind 是内部枚举，不是用户输入）', () => {
    expect(isHtmlDocKind('RPT')).toBe(false);
    expect(isHtmlDocKind('')).toBe(false);
  });
});

describe('HTML_DOC_EXTS / SHAREABLE_EXTS 的构成', () => {
  it('HTML_DOC_EXTS = 普通网页 + 三族全部快照后缀（含报表存量的 .html）+ i 族，去重', () => {
    expect(new Set(HTML_DOC_EXTS)).toEqual(
      new Set(['html', 'htm', ...ARTIFACT_FAMILIES.flatMap((f) => snapshotExtsOf(f)), ...I_CANVAS_EXTS]),
    );
    expect(HTML_DOC_EXTS.length).toBe(new Set(HTML_DOC_EXTS).size);
  });

  it('SHAREABLE_EXTS = Office 四族 + html/htm + i 族 + 三族**身份**后缀', () => {
    expect(new Set(SHAREABLE_EXTS)).toEqual(
      new Set([
        // 接收方（`web/SharePreviewPage`）能渲的那一档，与它**同进同出**
        'docx',
        'xlsx',
        'pptx',
        'csv',
        'tsv',
        'html',
        'htm',
        // i 族（`.ick`，iCook）：2026-10-09 放开 —— 它与三种快照同性质（一份自包含 HTML 文档），
        // 接收方那条 iframe 分支本来就渲得了，于是按「先确认接收方渲得了、再进名单」的顺序加了进来
        ...I_CANVAS_EXTS,
        ...ARTIFACT_FAMILIES.flatMap((f) => ARTIFACT_KINDS[f].exts),
      ]),
    );
  });

  it('定义与数据那两件不在任何白名单里（分享出去 = 对方点开就报错）', () => {
    for (const ext of ['json', 'dataset']) {
      expect(HTML_DOC_EXTS).not.toContain(ext);
      expect(SHAREABLE_EXTS).not.toContain(ext);
    }
  });
});

describe('判别位：取值 = 本族快照的后缀名（`docs/ARTIFACT-KIND-PLAN.md`）', () => {
  it('取值逐个对上后缀——**钉住字面量**，将来改后缀必须有人主动来改这一条', () => {
    expect(ARTIFACT_FAMILIES.map((f) => KIND_NAMES[f])).toEqual(['irt']);
    // 与后缀表同源（表里 `ext` / `exts` 首项引用的就是它），这一句是那条设计的运行期判据
    for (const f of ARTIFACT_FAMILIES) expect(KIND_NAMES[f], f).toBe(ARTIFACT_KINDS[f].ext);
  });

  it('当前值读回本族', () => {
    for (const f of ARTIFACT_FAMILIES) expect(familyOfKind(KIND_NAMES[f]), f).toBe(f);
    for (const f of ARTIFACT_FAMILIES) expect(familyOfDoc({ kind: KIND_NAMES[f] }), f).toBe(f);
  });

  it('🔴 2026-10-09 起**没有「存量别名」这一档**：改名前的 `rptw` 与已删两族的 `doc`/`deck` 都不再单列', () => {
    // 族只剩报表一族 ⇒ 这三个值与垃圾值走同一条兜底（见下面那条）。判据就钉「它们读回来是报表」——
    // 与「别名表里有它」在结果上不可分，所以这一条的意义是**记账**：这里曾经有一张别名表，现在没了。
    for (const k of ['rptw', 'doc', 'deck']) expect(familyOfKind(k), k).toBe('report');
  });

  it('没写 kind 的定义一律是报表——存量定义一个字节都没改，这里就得是报表', () => {
    expect(familyOfDoc({})).toBe('report');
    // 显式 `undefined`（JSON 里给不出来的那种）也走同一条缺省
    expect(familyOfDoc({ kind: undefined })).toBe('report');
    expect(familyOfKind(undefined)).toBe('report');
  });

  it('认不出的值**回落报表**而不是抛——与「缺省」同一条口径，不为这个键新开一种失败方式', () => {
    for (const bad of ['', 'report', 'pptx', 'DOCW', 'docw', 'pptw', 1, null, true, {}, ['docw']]) {
      expect(familyOfKind(bad), String(bad)).toBe('report');
    }
  });

  it('返回值恒是 `ARTIFACT_FAMILIES` 的成员（家族表加了成员，这里不用改也跟着对）', () => {
    const inputs = [...ARTIFACT_FAMILIES.map((f) => KIND_NAMES[f]), 'doc', 'deck', 'rptw', undefined, 'x'];
    for (const k of inputs) expect(ARTIFACT_FAMILIES).toContain(familyOfKind(k));
  });
});

describe('withKind：把判别位盖进一份定义（写点用）', () => {
  it('键序是 `version` 之后紧跟 `kind`，其余键的先后照旧', () => {
    const doc = { version: '1.0', report: { name: '销售' }, pages: [] };
    expect(Object.keys(withKind(doc, 'report'))).toEqual(['version', 'kind', 'report', 'pages']);
  });

  it('没有 version 的定义盖完是 `kind` 打头（不凭空造一个 version 出来）', () => {
    expect(Object.keys(withKind({ pages: [] }, 'report'))).toEqual(['kind', 'pages']);
  });

  it('报表原本一个字都不写它，盖完就带上了——这正是那次改动的题中之义', () => {
    const report = { version: '1.0', report: { name: '销售月报' }, pages: [] };
    expect('kind' in report).toBe(false);
    expect(withKind(report, 'report').kind).toBe('irt');
  });

  it('盖的是**传进来的那一族**，不看定义里原本写着什么', () => {
    // 一份被模型写坏了判别位的报表定义：顺着它盖下去就会顺着谎话走（写点声明族就是为了堵这个）。
    // 这里用改名前的 `rptw` 当那个坏值——它现在既不是当前值、也不在别名表里。
    const hijacked = { version: '1.0', kind: 'rptw', report: { name: '销售月报' }, pages: [] };
    expect(withKind(hijacked, 'report').kind).toBe('irt');
  });

  it('存量取值被就地改成当前值（下一次保存即完成迁移），元信息那一层不动', () => {
    // `rptw` 是改名前的报表取值：文件本身还在，改一次名就把定义里的判别位顺手迁到 `irt`
    const legacy = { version: '1.0', kind: 'rptw', report: { name: '销售月报' }, pages: ['p1'] };
    const out = withKind(legacy, 'report');
    expect(out.kind).toBe('irt');
    expect(out.report).toEqual({ name: '销售月报' });
    expect(Object.keys(out)).toEqual(['version', 'kind', 'report', 'pages']);
  });

  it('幂等：对一份已经是当前值的定义再盖一次，逐字节相同（写点因此可以无脑盖）', () => {
    const once = withKind({ version: '1.0', kind: 'irt', pages: [{ id: 'p_1' }] }, 'report');
    expect(JSON.stringify(withKind(once, 'report'))).toBe(JSON.stringify(once));
  });
});
