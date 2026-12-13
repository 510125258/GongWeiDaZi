import { save } from '@tauri-apps/plugin-dialog'
import { writeFileB64 } from './ipc-fs'
import { projectFileDownloadUrl, projectFilesBatchDownload, type ProjectFileItem } from '@gongweidazi/local-api'
import { downloadNameOf } from './project-service'
import { tr } from './error'

/** Blob → base64（FileReader.readAsDataURL，大文件不爆栈；供 fs_write_b64 落盘） */
function blobToB64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve((fr.result as string).split(',')[1] ?? '')
    fr.onerror = () => reject(fr.error ?? new Error(tr('preview.readFailed', { defaultValue: '读取文件失败' })))
    fr.readAsDataURL(blob)
  })
}

/** 下载项目文件：桌面端 WebView2 不支持 blob URL + `<a download>` 触发保存，
 *  改为「保存对话框选路径 + fs 写入」（浏览器端仍走原逻辑）。
 *  **保存框里的名字走 `downloadNameOf`**：报表快照（`.irt`）落成 `.html`，
 *  否则用户在资源管理器里拿到的是一个双击打不开的文件。 */
export async function downloadProjectFile(projectId: string, f: ProjectFileItem): Promise<void> {
  const res = await fetch(projectFileDownloadUrl(projectId, f.id))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const blob = await res.blob()
  const path = await save({ defaultPath: downloadNameOf(f.name), title: tr('ui.saveFile', { defaultValue: '保存文件' }) })
  if (!path) return // 用户取消
  await writeFileB64(path, await blobToB64(blob))
}

/** 批量打包下载（runId 取 AI 运行产出 / ids 指定文件 / groupId 分组子树）。桌面端同保存逻辑。 */
export async function downloadProjectFileBatch(
  projectId: string,
  opts: { ids?: string[]; groupId?: string; runId?: string; all?: boolean } = {},
): Promise<void> {
  const blob = await projectFilesBatchDownload(projectId, opts)
  const path = await save({ defaultPath: `工位搭子 ${tr('ui.archiveName', { defaultValue: '打包下载' })}.zip`, title: tr('ui.saveArchive', { defaultValue: '保存压缩包' }) })
  if (!path) return
  await writeFileB64(path, await blobToB64(blob))
}
