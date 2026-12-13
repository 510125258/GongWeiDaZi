/**
 * 工具箱里两处「另存为」（预览标题栏、左侧文件列表）共用的一支。
 *
 * 本地文件直接**复制**过去——走 Rust 那层的 `copyFile`，字节不经过 JS（大文件也不卡）。
 * ⚠️ 不覆盖确认交给系统保存框：`save()` 自己会问，用户取消就返回空。
 */
import { open as openDialog, save } from '@tauri-apps/plugin-dialog'
import { copyFile, exists, mkdir, writeFileB64 } from '../../lib/ipc-fs'
import { toolOutputDir } from '../../client-api'
import { i18n } from '../../i18n'

/** 拖进来的 `File` 要经 IPC 落盘，而那条路吃 base64：**分块**转码，别让大文件把参数栈顶爆。 */
async function toBase64(f: File): Promise<string> {
  const u8 = new Uint8Array(await f.arrayBuffer())
  let s = ''
  const CHUNK = 0x8000
  for (let i = 0; i < u8.length; i += CHUNK) s += String.fromCharCode(...u8.subarray(i, i + CHUNK))
  return btoa(s)
}

/** 落盘要**串行**：并发跑两次「重名让开」检查会撞名（`beforeUpload` 是一次一批地调）。 */
let stageQueue: Promise<unknown> = Promise.resolve()

/** 把一份「拖进来/在弹窗里选进来」的 `File` 落到 `<工具箱产出>/拖入/`，返回它的路径。
 *
 *  ⚠️ 页面上拿不到被拖文件的真实路径（WebView2 的 HTML5 拖放只在 `File` 上给名字与字节），
 *  所以只能复制一份再处理——产出也就落在那旁边。系统对话框那条路拿得到真实路径，不走这里。 */
export function stageDroppedFile(f: File): Promise<string> {
  const run = async (): Promise<string> => {
    const dir = (await toolOutputDir()) + '\\拖入'
    await mkdir(dir).catch(() => undefined)
    const stem = f.name.replace(/\.[^.]+$/, '')
    const ext = f.name.slice(stem.length)
    let p = dir + '\\' + f.name
    for (let i = 2; await exists(p); i += 1) p = `${dir}\\${stem} (${i})${ext}`
    await writeFileB64(p, await toBase64(f))
    return p
  }
  const next = stageQueue.then(run, run)
  stageQueue = next.catch(() => undefined)
  return next
}

/** 把一段文字落成 txt —— **概况类读数的去处**（用户口径：「概述类统一生成 txt 文件后走预览」）。
 *
 *  为什么由界面这侧写、而不是引擎写：读数要跟着**界面语言**（五种）出标签，语言包在客户端这侧。
 *
 *  落在**源文件旁边**（`票据_概况.txt`）；那儿写不进去（只读目录、网络盘之类）就退到
 *  `<工具箱产出>/概况/`——宁可换个地方，也别把读数丢了。撞名照老规矩让开成 `名字 (2).txt`。 */
export async function writeReadoutText(src: string, text: string): Promise<string> {
  const stem = (src.split(/[\\/]/).pop() ?? 'file').replace(/\.[^.]+$/, '')
  const suffix = String(i18n.t('tools.readoutSuffix', { defaultValue: '概况' }))
  const base = stem.endsWith(`_${suffix}`) ? stem : `${stem}_${suffix}`
  const pick = async (dir: string): Promise<string> => {
    let p = `${dir}\\${base}.txt`
    for (let i = 2; await exists(p); i += 1) p = `${dir}\\${base} (${i}).txt`
    return p
  }
  // 带 BOM：这份 txt 用户多半会用记事本/Excel 打开，BOM 能让中文不乱码
  const bytes = new TextEncoder().encode(`﻿${text}`)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const data = btoa(bin)
  try {
    const p = await pick(src.replace(/[\\/][^\\/]*$/, ''))
    await writeFileB64(p, data)
    return p
  } catch {
    const dir = (await toolOutputDir()) + '\\概况'
    await mkdir(dir).catch(() => undefined)
    const p = await pick(dir)
    await writeFileB64(p, data)
    return p
  }
}

/** 另存为一份副本；返回是否真存了（用户取消 = false）。 */
export async function saveAsCopy(src: string): Promise<boolean> {
  const name = src.split(/[\\/]/).pop() ?? 'file'
  const dst = await save({
    defaultPath: name,
    title: i18n.t('tools.saveAs', { defaultValue: '另存为' }),
  })
  if (!dst) return false
  await copyFile(src, dst)
  return true
}

/** 把这几份**拷进某个目录**（对话框之外的那半截，单独拎出来才验得动）。
 *  不覆盖同名：撞了就变成 `名字 (2).ext`，并把让开的那几条回报出来。 */
export async function copyAllInto(dir: string, paths: string[]): Promise<{ ok: number; renamed: string[] }> {
  let ok = 0
  const renamed: string[] = []
  for (const src of paths) {
    const name = src.split(/[\\/]/).pop() ?? 'file'
    const stem = name.replace(/\.[^.]+$/, '')
    const ext = name.slice(stem.length)
    let dst = dir + '\\' + name
    let n = 1
    for (let i = 2; await exists(dst); i += 1) {
      dst = `${dir}\\${stem} (${i})${ext}`
      n = i
    }
    await copyFile(src, dst)
    ok += 1
    if (n > 1) renamed.push(`${name} → ${dst.split(/[\\/]/).pop()}`)
  }
  return { ok, renamed }
}

/** 「一次另存全部到文件夹」：让用户挑一个目录，把这几份**原样拷**进去。
 *
 *  **不覆盖**同名文件（同名的自动让开成 `名字 (2).ext`）——一次拷一批，静默盖掉别人的东西
 *  是最难挽回的那种错。让开的那些会回报出来。
 */
export async function saveAllToFolder(paths: string[]): Promise<{ ok: number; renamed: string[] }> {
  if (!paths.length) return { ok: 0, renamed: [] }
  const dir = await openDialog({
    directory: true,
    multiple: false,
    title: i18n.t('tools.saveAllPick', { defaultValue: '选一个文件夹放这些产出' }),
  })
  if (!dir || typeof dir !== 'string') return { ok: 0, renamed: [] }
  return copyAllInto(dir, paths)
}
