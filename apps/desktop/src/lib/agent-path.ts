/** 会话 id → 能当目录名/文件名使用的安全形式；哈希保唯一。 */
export function safeSessionName(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48)
  return `${safe}-${fnv1a(sessionId)}`
}

/** FNV-1a 的 32 位十六进制（8 位定长）。 */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
