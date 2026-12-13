import { invoke } from '@tauri-apps/api/core'

export interface DataPathInfo {
  current: string
  default: string
}

/** 当前数据目录 + 默认目录（设置弹窗展示） */
export const getDataPath = (): Promise<DataPathInfo> => invoke('get_data_path')

/** 修改数据保存路径：校验 + 写配置 + 自动重启（新路径作为完整数据根，旧数据不迁移） */
export const setDataPath = (newPath: string): Promise<void> => invoke('set_data_path', { newPath })
