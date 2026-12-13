import { invoke } from '@tauri-apps/api/core';
import { IpcStore } from './lib/store';
import { ProjectsService } from './lib/project-service';
import { OfficeClient } from './lib/office-client';
import { RunService } from './lib/agent-runner';
import { setDshPython, setDshRuntimePaths, type DshRuntimePaths } from './lib/dsh';
import type { ProjectRecord, RunRecord, AiSession, StorageQuota } from '@gongweidazi/shared';

export interface Orchestration {
  runs: RunService;
  projects: ProjectsService;
  office: OfficeClient;
  dataDir: string;
  filesDir: string;
  sidecarPort: number;
}

let _instance: Promise<Orchestration> | undefined;

/** 装配编排层（单例）：等待 sidecar 健康 → 建 store/服务。UI 用此访问本地编排。 */
export function getOrchestration(): Promise<Orchestration> {
  if (!_instance) {
    const p = (async () => {
      const paths = await invoke<{
        data_dir: string;
        files_dir: string;
        sidecar_port: number;
        dsh?: DshRuntimePaths | null;
        python_bin?: string;
        path_env?: string;
      }>('paths');
      // 随包 dsh 运行时（装过才有）：喂给 dsh 那层。**同步**喂——`launchSpecFor` 是同步的。
      setDshRuntimePaths(paths.dsh ?? null);
      // 随包 Python → dsh 会话的 PATH 最前（不依赖系统 Python）
      setDshPython(paths.python_bin ?? '', paths.path_env ?? '');
      // 不等计算 sidecar：它是懒启动的（首次真正用到 office 时才起，见 ensureSidecar），
      // 装配期等它就绪会把整片首屏内容（项目列表等纯本地读）拖在 python 冷启动后面。
      // 真正用到时由 OfficeClient.revive → ensureSidecar 拉起并重试该请求。

      const stores = {
        runs: new IpcStore<RunRecord>('runs'),
        projects: new IpcStore<ProjectRecord>('projects'),
        conversations: new IpcStore<AiSession>('conversations'),
      };
      // 纯本地产品：不设账号配额，存储只受本机磁盘限制。
      const quotaSource = async (): Promise<StorageQuota | null> => null;
      const projects = new ProjectsService({ projects: stores.projects, runs: stores.runs }, paths.files_dir, quotaSource, () => false);
      const office = new OfficeClient(`http://127.0.0.1:${paths.sidecar_port}`, `${paths.data_dir}\\office-share`, {
        // 传输层连接失败（sidecar 崩/重启中）→ 先 ensureSidecar 自愈一次，再重试该请求一次
        revive: async () => {
          try {
            await ensureSidecar();
            return true;
          } catch {
            return false;
          }
        },
      });
      const runs = new RunService({
        stores,
        dataDir: paths.data_dir,
        filesDir: paths.files_dir,
        office,
        projects,
      });
      // 应用重启对账：上次会话遗留的「执行中/排队中」run 判为中断，避免永久「执行中」+ 占死并发
      await runs.reconcileStaleRuns();

      return { runs, projects, office, dataDir: paths.data_dir, filesDir: paths.files_dir, sidecarPort: paths.sidecar_port };
    })();
    // 单例 promise 失败即失效：装配中断后下次 getOrchestration 重建，
    // 否则一次失败会毒化整会话（_instance 恒为 rejected）
    _instance = p.catch((e) => {
      _instance = undefined;
      throw e;
    });
  }
  return _instance;
}

/** 确保计算 sidecar 健康——**懒启动的唯一入口**：不健康则 start + wait_healthy，退避重试（默认 3 次）；
 *  仍失败抛错由调用方兜底。冷启动 python 需数秒，3 次 × 8s 的等待窗口足够覆盖。 */
export async function ensureSidecar(): Promise<void> {
  let healthy = false;
  try {
    healthy = await invoke<boolean>('sidecar_healthy');
  } catch {
    healthy = false;
  }
  if (healthy) return;
  let lastErr: unknown = new Error('sidecar 不健康');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await invoke('sidecar_start');
      await invoke('sidecar_wait_healthy', { timeoutMs: 8_000 });
      return;
    } catch (e) {
      lastErr = e;
      // 退避：500ms / 1s / 1.5s（Rust watchdog 同时也在自动重启，最多等到其下一轮拉起）
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}
