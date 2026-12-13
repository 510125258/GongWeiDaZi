/** 产物落点判据（`overwriteTargetOf`）：这一轮产出的那份东西，到底该覆盖谁。
 *
 *  用户口径一句：「当前选择了文件后，不论是什么操作都会生成新的文件…如果只是编辑就不要重新
 *  生成文件」。落地层本来就会「同名更新」（旧版进版本历史、不生成 (n) 副本）——所以现象不在
 *  落地那段，而在**同名是谁的同名**：从前只在会话分组里找，而用户自己上传的原件通常不在那个
 *  分组里（AI 产出住在会话名分组下）。于是「改这份」退化成「在 AI 产出分组里另起一份同名副本」，
 *  原件岿然不动——屏幕上就是「又多了一个文件」。
 *
 *  这里守的是三件事，每一件错了都会**静默**变成用户看见的那个现象：
 *  1. 产出名 = 某个输入文件的名字 → 认那一份（**跨分组**）。
 *  2. 输入文件优先于会话分组里的同名产出（两处都命中时，用户要改的是他选的那份）。
 *  3. **不在输入清单里的文件一概不认**——模板是参考件，产出与它同名时绝不能被覆盖成模板本体。
 */
import { describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { RunService, overwriteTargetOf, sessionGroupKeyOf, type RunServiceDeps } from './agent-runner'
import { join } from './path'
import type { ProjectFileItem, ProjectRecord, RunRecord } from '@gongweidazi/shared'

// `ipc-fs` 是 Tauri 的 invoke 桥，node 环境里没有 window —— 落地那条通路要真写盘，
// 用 node:fs 顶上（其余用得到的几格一并给全，免得 import 时缺方法）。
vi.mock('./ipc-fs', async () => {
  const fsp = await import('node:fs/promises')
  const fs = await import('node:fs')
  return {
    exists: async (p: string) => fs.existsSync(p),
    stat: async (p: string) => {
      const s = await fsp.stat(p)
      return [s.size, s.mtimeMs]
    },
    mkdir: async (p: string) => {
      await fsp.mkdir(p, { recursive: true })
    },
    copyFile: async (a: string, b: string) => {
      await fsp.copyFile(a, b)
    },
    writeText: async (p: string, t: string) => {
      await fsp.writeFile(p, t, 'utf8')
    },
    readText: async (p: string) => fsp.readFile(p, 'utf8'),
    readFileB64: async () => '',
    writeFileB64: async () => {},
    moveFile: async (a: string, b: string) => {
      await fsp.rename(a, b)
    },
    deleteFile: async (p: string) => {
      await fsp.rm(p, { force: true })
    },
    listDir: async (p: string) => fsp.readdir(p),
  }
})

function file(id: string, name: string, group?: string): ProjectFileItem {
  return { id, name, kind: 'excel', size: 1, status: 'ready', path: `/p/${id}/${name}`, group, createdAt: '2026-01-01T00:00:00.000Z' }
}

/** 一份典型项目：用户自己上传的原件在**根级**，上一轮的 AI 产出在会话分组 `ai` 里。 */
const FILES = [
  file('src', '销售数据.xlsx'),
  file('prev', '销售数据-清洗后.xlsx', 'ai'),
  file('tpl', '模板.xlsx'),
]

describe('产出该覆盖谁：输入文件优先，且跨分组', () => {
  it('产出名 = 输入文件的名字 → 认那一份（原件在根级也照样认）', () => {
    const t = overwriteTargetOf(FILES, ['src'], 'ai', '销售数据.xlsx')
    expect(t?.id).toBe('src')
  })

  it('输入文件优先于会话分组里的同名产出（用户要改的是他勾选的那份）', () => {
    const files = [file('src', '同名.xlsx'), file('mine', '同名.xlsx', 'ai')]
    // 两处都命中：输入清单里的是 `src`，分组里的是 `mine`——取输入那份
    expect(overwriteTargetOf(files, ['src'], 'ai', '同名.xlsx')?.id).toBe('src')
  })

  it('没命中输入文件 → 退回会话分组里的同名产出（再次执行 / 换主题重渲染）', () => {
    expect(overwriteTargetOf(FILES, ['src'], 'ai', '销售数据-清洗后.xlsx')?.id).toBe('prev')
  })

  it('哪儿都没命中 → undefined = 本轮新增（要新名字时才该走到这里）', () => {
    expect(overwriteTargetOf(FILES, ['src'], 'ai', '汇总表.xlsx')).toBeUndefined()
  })

  it('**不在输入清单里的文件一概不认**：产出与模板同名时不许覆盖模板', () => {
    // `tpl` 是模板（不在 inputFileIds 里），而它是根级、也不在会话分组里 → 两处都不该命中
    expect(overwriteTargetOf(FILES, ['src'], 'ai', '模板.xlsx')).toBeUndefined()
  })

  it('名字差一个字就不算同名（这正是「改完另存一个新名字」的那条路）', () => {
    expect(overwriteTargetOf(FILES, ['src'], 'ai', '销售数据(1).xlsx')).toBeUndefined()
  })

  it('输入清单里同名多份（不同文件夹）时取靠前的那一份', () => {
    const files = [file('a', '数据.xlsx', 'g1'), file('b', '数据.xlsx', 'g2')]
    expect(overwriteTargetOf(files, ['a', 'b'], 'ai', '数据.xlsx')?.id).toBe('a')
    expect(overwriteTargetOf(files, ['b', 'a'], 'ai', '数据.xlsx')?.id).toBe('b')
  })

  it('输入清单为空（如「手工新建空报表」那种 run）时只剩分组那一格', () => {
    expect(overwriteTargetOf(FILES, [], 'ai', '销售数据.xlsx')).toBeUndefined()
    expect(overwriteTargetOf(FILES, undefined, 'ai', '销售数据-清洗后.xlsx')?.id).toBe('prev')
  })

  it('输入清单里有个已经不存在的 id（文件被删）时跳过，不炸', () => {
    expect(overwriteTargetOf(FILES, ['gone', 'src'], 'ai', '销售数据.xlsx')?.id).toBe('src')
  })
})


/** 收工挑「会话名分组」时拿哪个 id 去查会话名。
 *
 *  这一格**错得完全无声**（2026-10-02）：拿 dsh 形式的 `sessionId` 去查 `conversations` 恒 miss，
 *  于是每轮产出都落进「AI 产出」，会话名文件夹从来没建出来过——屏幕上只表现为
 *  “文件跑到公共文件夹里去了”，没有任何报错。
 *  两个字段长得像、用途完全不同，所以在这里钉死「查名字要用哪一个」。 */
describe('收工挑分组：查会话名要用裸会话 id', () => {
  const AI = '9ef31c6b-3fc0-4cd8-8e57-6b6b03a438fd'
  const DSH = `${AI}-987cd00b@mupt4nu1niul`

  it('新 run 同时有两个 id 时用 aiSessionId（不是 dsh 形式的那个）', () => {
    expect(sessionGroupKeyOf({ sessionId: DSH, aiSessionId: AI })).toBe(AI)
  })

  it('老 run 没有 aiSessionId → 回落到 sessionId（那时它本来就是裸会话 id）', () => {
    expect(sessionGroupKeyOf({ sessionId: AI })).toBe(AI)
  })

  it('伴随小窗那种（只有 dsh 形式、没有会话记录）→ 拿到 dsh 形式，查不到就落「AI 产出」', () => {
    expect(sessionGroupKeyOf({ sessionId: DSH })).toBe(DSH)
  })

  it('两个都没有（手工 run）→ undefined，调用方落默认分组', () => {
    expect(sessionGroupKeyOf({})).toBeUndefined()
  })
})

/** 「会话名分组」的**出生时刻**：一轮会话没产出东西，就不许在项目里留下一个空文件夹。
 *
 *  用户口径 2026-10-08：「目录树也不要显示小面板相关的内容」。从前这个分组在**建句柄时**就建，
 *  于是画布底部那张小卡片每聊一句，树上就多一个「未命名-6.ick · 画布助手」空文件夹。
 *  现在改成第一次真要落文件时才建 —— 这两格守的就是"什么时候才建"，
 *  错了不会报错，只会静默地：要么空文件夹又回来，要么产出落到根目录去。
 */
/** 只够跑通 `createScriptRegistrar` 的那点 deps（只有落地那条路会被走到）。
 *  ⚠️ 放在**模块级**：下面两组用例都要用它（分组按需建 / 落盘归一化）。 */
const SESSION = '9ef31c6b-3fc0-4cd8-8e57-6b6b03a438fd'

/** 攒一个只够跑通 `createScriptRegistrar` 的 deps（只有落地那条路会被走到） */
function harness() {
  const project = { id: 'p1', name: '项目', userId: 'u1', files: [], groups: [] } as unknown as ProjectRecord
  const run = { id: 'r1', aiSessionId: SESSION, inputFileIds: [] } as unknown as RunRecord
  const svc = new RunService({
    dataDir: join(tmpdir(), 'sp-agent-runner-spec'),
    filesDir: join(tmpdir(), 'sp-agent-runner-spec'),
    office: { shareDir: join(tmpdir(), 'sp-agent-runner-spec', 'share') },
    stores: {
      conversations: { get: async () => ({ id: SESSION, name: '会话 1' }) },
      runs: { update: async () => undefined },
    },
    projects: {
      assertQuota: async () => undefined,
      // 取项目：`createBlankReportDraft` 的落点校验要用（只有那一条路会走到）
      getOwned: async () => project,
      // ⚠️ `path` 用**真实落点**（不是假的）：下面那几条要按它读盘核对落地的字节
      makeFileItem: async (path: string, name: string, groupId?: string) => ({ ...file(name, name, groupId), path }),
      addFile: async (p: ProjectRecord, f: ProjectFileItem) => {
        ;(p.files ??= []).push(f)
      },
      updateFiles: async (p: ProjectRecord) => p,
    },
  } as unknown as RunServiceDeps)
  return { svc, project, run }
}

/** 直接抠私有的 `createScriptRegistrar`（这一层没有别的入口，落盘全从它出） */
const registrarOf = async (
  svc: RunService,
  project: ProjectRecord,
  run: RunRecord,
  opts?: { groupId?: string; atRoot?: boolean },
) =>
  (svc as unknown as {
    createScriptRegistrar: (
      p: ProjectRecord,
      r: RunRecord,
      s: ReadonlySet<string>,
      o?: { groupId?: string; atRoot?: boolean },
    ) => Promise<{ place: (n: string, c: string) => Promise<ProjectFileItem> }>;
  }).createScriptRegistrar(project, run, new Set(), opts);

describe('会话名分组按需建（没产出就不建）', () => {
  it('光建句柄（这一轮还没落任何东西）→ 项目里一个分组都不多', async () => {
    const { svc, project, run } = harness()
    await (svc as unknown as { createScriptRegistrar: (p: ProjectRecord, r: RunRecord, s: ReadonlySet<string>) => Promise<unknown> }).createScriptRegistrar(project, run, new Set())
    expect(project.groups).toEqual([])
  })

  it('第一份产出落地 → 分组此刻才建，且产物落在它里面', async () => {
    const { svc, project, run } = harness()
    const reg = (await (svc as unknown as {
      createScriptRegistrar: (p: ProjectRecord, r: RunRecord, s: ReadonlySet<string>) => Promise<{ place: (n: string, c: string) => Promise<ProjectFileItem> }>
    }).createScriptRegistrar(project, run, new Set()))
    const item = await reg.place('说明.txt', 'hello')
    expect(project.groups?.map((g) => g.name)).toEqual(['会话 1'])
    expect(item.group).toBe(project.groups?.[0].id)
    expect(project.files?.map((f) => f.name)).toEqual(['说明.txt'])
  })
})

/** **根目录**：点名落根就落根（用户口径 2026-10-12：「根目录新建报表不显示文件」）。
 *
 *  从前报表**必须**落在一个文件夹里：`createBlankReportDraft` 拿 `groupId` 去校验，＋ 菜单只好
 *  自己挑一个（回落 `groups[0]`）。于是「在根上新建」的报表全被塞进树里第一个文件夹，而那个
 *  文件夹多半是**收起**的 ⇒ 建完树上一动不动，看着像没建（实测那份报表好好躺在里面，一连四份）。
 *
 *  这四格守的是「落到哪」本身 —— 它错了**既不报错也不上控制台**，只在树上一个文件都不多。
 *  ⚠️ 判「算过了没有」也只能认 `usedNames`（根目录那一档的 `groupId` 就是 `undefined`）。
 */
describe('根目录：点名落根就落根，别被会话分组接走', () => {
  it('atRoot ⇒ 落在根目录，且**一个分组都不建**', async () => {
    const { svc, project, run } = harness()
    const reg = await registrarOf(svc, project, run, { atRoot: true })
    const item = await reg.place('新建报表.json', '{}')
    expect(item.group).toBeUndefined()
    expect(project.groups).toEqual([])
    expect(project.files?.map((f) => f.name)).toEqual(['新建报表.json'])
  })

  it('阴性对照：同一份 deps、同一个 run，**不传** atRoot ⇒ 照旧落「会话 1」', async () => {
    const { svc, project, run } = harness()
    const reg = await registrarOf(svc, project, run)
    const item = await reg.place('新建报表.json', '{}')
    expect(project.groups?.map((g) => g.name)).toEqual(['会话 1'])
    expect(item.group).toBe(project.groups?.[0].id)
  })

  it('根目录那一档的撞名索引**只数根目录**：同名在不相关的分组里不算撞', async () => {
    const { svc, project, run } = harness()
    project.groups = [{ id: '别的分组', name: '别的分组' }]
    project.files = [file('g1', '报表.json', '别的分组')]
    const reg = await registrarOf(svc, project, run, { atRoot: true })
    const item = await reg.place('报表.json', '{}')
    expect(item.name).toBe('报表.json')
    expect(item.group).toBeUndefined()
  })

  it('🔴 `reportPath` 指向**根目录**那份 ⇒ 保存时留在根目录（不许另起一个「手工报表」）', async () => {
    const { svc, project, run } = harness()
    project.files = [{ ...file('def', '新建报表.json'), path: '/p/新建报表.json' }]
    run.reportPath = '/p/新建报表.json'
    // 保存那条路**没有** atRoot：它靠「那份定义本来就在根目录」这件事自己认出来
    const reg = await registrarOf(svc, project, run)
    const item = await reg.place('新建报表.irt', '<html>')
    expect(item.group).toBeUndefined()
    expect(project.groups).toEqual([])
  })

  it('阴性对照：`reportPath` 指向**分组里**那份 ⇒ 跟着那份走，atRoot 也越不了权', async () => {
    const { svc, project, run } = harness()
    project.groups = [{ id: '手工报表', name: '手工报表' }]
    project.files = [{ ...file('def', '新建报表.json', '手工报表'), path: '/p/新建报表.json' }]
    run.reportPath = '/p/新建报表.json'
    const reg = await registrarOf(svc, project, run, { atRoot: true })
    const item = await reg.place('新建报表.irt', '<html>')
    expect(item.group).toBe('手工报表')
  })

  /* 🔴 这一格是**「不给文件夹」那一半的判据**，写法有点绕，说清楚：
   * 这份 deps 里没有 `conversations.list`（校验的**下一步**），于是「走过了校验」与「被校验拦下」
   * 分得干干净净 —— 被拦下 code 就是 `RUN.REPORT_DESIGN_NO_GROUP`，走过去了则是别的错（TypeError）。
   * 直接断言「不抛」是不行的：后面那半条链在这份 deps 里跑不完。 */
  it('🔴 **不给文件夹** = 落根目录：不再被「必须选一个文件夹」那句拦下（走到下一步了）', async () => {
    const { svc, project } = harness()
    project.groups = [{ id: '真的', name: '真的' }]
    const e = (await svc
      .createBlankReportDraft('p1', { pageTitle: '页', placeholder: '字' })
      .catch((x: unknown) => x)) as { code?: string }
    expect(e.code).not.toBe('RUN.REPORT_DESIGN_NO_GROUP')
  })

  it('阴性对照：**点名的文件夹不存在**照旧要拦（静默落根会让人以为「放对了文件夹」）', async () => {
    const { svc, project } = harness()
    project.groups = [{ id: '真的', name: '真的' }]
    await expect(
      svc.createBlankReportDraft('p1', { groupId: '假的', pageTitle: '页', placeholder: '字' }),
    ).rejects.toMatchObject({ code: 'RUN.REPORT_DESIGN_NO_GROUP' })
  })
})

/** **画布落盘前按岛重画正文**（用户口径 2026-10-08：「开始实施」）。
 *
 *  这份文件是「两个读者」：岛给编辑器、正文给预览/分享/导出。模型（或任何在编辑器之外写它的人）
 *  常常只改半边 —— 只改岛 ⇒ 预览是旧的；只改正文 ⇒ 用户存一次盘就把它抹了。落地这一条路上
 *  按岛重画一遍，两边就再也漂不开。这三格守的就是"归一化真的挂在落地那条路上"。
 */
describe('画布落盘前按岛重画正文', () => {
  const island = (text: string) =>
    `<script type="application/json" id="gongweidazi-canvas-model">{"version":1,"setup":{},"pages":1,` +
    `"elements":[{"id":"e1","kind":"text","page":0,"x":10,"y":20,"w":100,"h":21,"text":"${text}","tier":"body"}]}</script>`;
  const doc = (body: string, isl: string) =>
    '<!doctype html><html><head><title>卷子.ick</title></head><body>' +
    `<div class="page" style="width:794px;height:1123px"><div class="cel blk txt" data-el-id="e1" tabindex="0" ` +
    `style="position:absolute;left:10px;top:20px;width:100px;height:21px;font-size:14px">${body}</div></div>` +
    `${isl}</body></html>`;

  it('🔴 岛是新的、正文是旧的 ⇒ 落盘那份按岛重画（预览/分享/导出读的就是它）', async () => {
    const { svc, project, run } = harness();
    const reg = await registrarOf(svc, project, run);
    const item = await reg.place('卷子.ick', doc('旧', island('新')));
    const landed = await readFile(item.path, 'utf8');
    expect(landed).toContain('新');
    expect(landed).not.toContain('>旧<');
  });

  it('没有岛的老画布**一个字节都不动**（识别转出来的那种不进编辑器，重画等于毁掉它）', async () => {
    const { svc, project, run } = harness();
    const reg = await registrarOf(svc, project, run);
    const old = doc('甲', '');
    const item = await reg.place('老卷.ick', old);
    expect(await readFile(item.path, 'utf8')).toBe(old);
  });

  it('不是画布的文件一律不碰（归一化只认这三个后缀）', async () => {
    const { svc, project, run } = harness();
    const reg = await registrarOf(svc, project, run);
    // 阴性对照：这份 .docx 里**故意塞一个能读出来的岛 + 一段对不上的正文** ——
    // 后缀那道闸要是漏了，它就会被按岛重画（那正是这条用例要逮的）
    const docx = doc('旧', island('新'));
    const item = await reg.place('说明.docx', docx);
    expect(await readFile(item.path, 'utf8')).toBe(docx);
  });
});
