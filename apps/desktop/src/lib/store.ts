import { invoke } from '@tauri-apps/api/core';

/** 与 API PgStore 同款接口；SQLite 在 Rust 侧（rusqlite），JS 经 IPC 访问 */
export interface Store<T extends { id: string }> {
  create(record: Omit<T, 'id'> & { id?: string }): Promise<T>;
  get(id: string): Promise<T | undefined>;
  update(record: T): Promise<void>;
  delete(id: string): Promise<void>;
  list(): Promise<T[]>;
  incrementNumber(id: string, field: string, delta: number): Promise<number>;
}

export class IpcStore<T extends { id: string }> implements Store<T> {
  constructor(private readonly entity: string) {}

  async create(record: Omit<T, 'id'> & { id?: string }): Promise<T> {
    const id = record.id ?? crypto.randomUUID();
    const full = { ...record, id } as T;
    await invoke('db_create', { entity: this.entity, id, data: JSON.stringify(full) });
    return full;
  }

  async get(id: string): Promise<T | undefined> {
    const data = await invoke<string | null>('db_get', { entity: this.entity, id });
    return data ? (JSON.parse(data) as T) : undefined;
  }

  async update(record: T): Promise<void> {
    await invoke('db_update', { entity: this.entity, id: record.id, data: JSON.stringify(record) });
  }

  async delete(id: string): Promise<void> {
    await invoke('db_delete', { entity: this.entity, id });
  }

  async list(): Promise<T[]> {
    const rows = await invoke<string[]>('db_list', { entity: this.entity });
    return rows.map((r) => JSON.parse(r) as T);
  }

  async incrementNumber(id: string, field: string, delta: number): Promise<number> {
    return invoke<number>('db_increment', { entity: this.entity, id, field, delta });
  }
}
