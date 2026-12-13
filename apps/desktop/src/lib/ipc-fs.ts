import { invoke } from '@tauri-apps/api/core';

/** 文件系统 IPC 桥（Rust 侧实现；字节一律 base64） */
export function readFileB64(path: string): Promise<string> {
  return invoke('fs_read_b64', { path });
}
export function writeFileB64(path: string, data: string): Promise<void> {
  return invoke('fs_write_b64', { path, data });
}
export function writeText(path: string, content: string): Promise<void> {
  return invoke('fs_write_text', { path, content });
}
export function readText(path: string): Promise<string> {
  return invoke('fs_read_text', { path });
}
export function moveFile(src: string, dst: string): Promise<void> {
  return invoke('fs_move', { src, dst });
}
export function copyFile(src: string, dst: string): Promise<void> {
  return invoke('fs_copy', { src, dst });
}
export function deleteFile(path: string): Promise<void> {
  return invoke('fs_delete', { path });
}
export function mkdir(path: string): Promise<void> {
  return invoke('fs_mkdir', { path });
}
export function exists(path: string): Promise<boolean> {
  return invoke('fs_exists', { path });
}
export function stat(path: string): Promise<[number, number]> {
  return invoke('fs_stat', { path });
}
export function listDir(path: string): Promise<string[]> {
  return invoke('fs_list_dir', { path });
}
