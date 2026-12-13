import { readFileB64 } from './ipc-fs';

/**
 * Minimal ZIP 生成器（浏览器版，STORE-only 不压缩）：CRC32 表 + 本地头 + 中央目录 + EOCD。
 * 零第三方依赖（无 zlib / node:fs）；字节用 Uint8Array。port 自 api/src/modules/projects/zip.ts。
 */
export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function putU16(out: Uint8Array, off: number, v: number): void {
  out[off] = v & 0xff;
  out[off + 1] = (v >>> 8) & 0xff;
}

function putU32(out: Uint8Array, off: number, v: number): void {
  out[off] = v & 0xff;
  out[off + 1] = (v >>> 8) & 0xff;
  out[off + 2] = (v >>> 16) & 0xff;
  out[off + 3] = (v >>> 24) & 0xff;
}

function zipNameBytes(name: string): { bytes: Uint8Array; flags: number } {
  const bytes = new TextEncoder().encode(name);
  // 纯 ASCII 名不设 UTF-8 flag（与 Node 版一致）；非 ASCII 置 0x800
  const flags = /^[\x20-\x7e]+$/.test(name) ? 0 : 0x800;
  return { bytes, flags };
}

function dosDateTime(d: Date): number {
  const year = d.getFullYear() >= 1980 ? d.getFullYear() - 1980 : 0;
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = (year << 9) | (month << 5) | day;
  return time | (date << 16);
}

/** 构建 ZIP 归档字节（STORE，不压缩） */
export function buildZip(entries: ZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const { bytes: nameBytes, flags } = zipNameBytes(e.name);
    const data = e.data;
    const crc = crc32(data);
    const size = data.length;
    const time = dosDateTime(new Date());

    // 本地文件头（30 字节；method=0 STORE，csize=size）
    const local = new Uint8Array(30);
    putU32(local, 0, 0x04034b50);
    putU16(local, 4, 20);
    putU16(local, 6, flags);
    putU16(local, 8, 0);
    putU16(local, 10, time & 0xffff);
    putU16(local, 12, time >> 16);
    putU32(local, 14, crc);
    putU32(local, 18, size);
    putU32(local, 22, size);
    putU16(local, 26, nameBytes.length);
    putU16(local, 28, 0);
    localParts.push(local, nameBytes, data);

    // 中央目录头（46 字节）
    const cen = new Uint8Array(46);
    putU32(cen, 0, 0x02014b50);
    putU16(cen, 4, 20);
    putU16(cen, 6, 20);
    putU16(cen, 8, flags);
    putU16(cen, 10, 0);
    putU16(cen, 12, time & 0xffff);
    putU16(cen, 14, time >> 16);
    putU32(cen, 16, crc);
    putU32(cen, 20, size);
    putU32(cen, 24, size);
    putU16(cen, 28, nameBytes.length);
    putU16(cen, 30, 0);
    putU16(cen, 32, 0);
    putU16(cen, 34, 0);
    putU16(cen, 36, 0);
    putU32(cen, 38, 0);
    putU32(cen, 42, offset);
    centralParts.push(cen, nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }

  const localSize = localParts.reduce((s, b) => s + b.length, 0);
  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);

  // EOCD（22 字节）
  const eocd = new Uint8Array(22);
  putU32(eocd, 0, 0x06054b50);
  putU16(eocd, 4, 0);
  putU16(eocd, 6, 0);
  putU16(eocd, 8, entries.length);
  putU16(eocd, 10, entries.length);
  putU32(eocd, 12, centralSize);
  putU32(eocd, 16, localSize);
  putU16(eocd, 20, 0);

  const out = new Uint8Array(localSize + centralSize + eocd.length);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** 从磁盘读文件（base64，经 ipc-fs）→ ZipEntry（STORE，docx/xlsx 等已压缩格式无需二次压缩） */
export async function fileEntry(name: string, absPath: string): Promise<ZipEntry> {
  return { name, data: b64ToBytes(await readFileB64(absPath)) };
}
