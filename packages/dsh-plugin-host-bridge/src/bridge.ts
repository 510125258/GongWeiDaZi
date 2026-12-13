/**
 * 与宿主（Rust 桥）的通道：`127.0.0.1` 上一条**裸 TCP**，换行分隔 JSON。
 *
 * 为什么不用 HTTP：这条线两端都是我们自己，省掉整套 HTTP 解析；宿主那侧当前 tokio 也没开 `net` feature，
 * 裸 TCP 不引入新 crate。
 *
 * 帧形状（每行一个 JSON）：
 *   → {"t":"hello","token","sessionId","entry"}      握手（首行，token 不对宿主直接断开）
 *   → {"t":"req","id":1,"m":"tool","name":"confirm","args":{...}}   请求
 *   ← {"t":"res","id":1,"ok":true,"data":{...}}                     应答
 *   → {"t":"ev","k":"stream","frame":{...}}          单向事件（不等应答）
 *   ← {"t":"cmd","c":"cancel","sessionId":"..."}     宿主下发的命令
 *
 * ⚠️ confirm 这类工具是**挂起不返回**的：它的 `res` 可能在几分钟后才来——所以请求没有默认超时。
 * ⚠️ 诊断一律走 stderr：stdout 是 dsh 的 JSON-RPC 协议独占。
 */
import { connect, type Socket } from 'node:net'

export interface BridgeEndpoint {
  host: string
  port: number
  token: string
  sessionId: string
  entry: string
}

export interface BridgeHost {
  /** 收到宿主下发的命令；返回 Promise 表示处理完成（仅用于日志顺序，不影响协议）。 */
  onCommand(cmd: { c: string; [k: string]: unknown }): void
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer?: NodeJS.Timeout
}

/** 单条到宿主的连接。断了会自动重连（退避），重连期间请求直接失败——不排队，避免 confirm 悬空。 */
export class Bridge {
  private socket?: Socket
  private buffer = ''
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private closed = false
  private retry = 0
  private retryTimer?: NodeJS.Timeout

  constructor(
    private readonly endpoint: BridgeEndpoint,
    private readonly host: BridgeHost,
  ) {}

  connect(): void {
    if (this.closed) return
    const socket = connect({ host: this.endpoint.host, port: this.endpoint.port })
    socket.setNoDelay(true)
    socket.on('connect', () => {
      this.retry = 0
      this.socket = socket
      this.send({
        t: 'hello',
        token: this.endpoint.token,
        sessionId: this.endpoint.sessionId,
        entry: this.endpoint.entry,
      })
      process.stderr.write(`[host-bridge] bridge connected ${this.endpoint.host}:${this.endpoint.port}\n`)
    })
    socket.on('data', (chunk) => this.onData(chunk))
    socket.on('error', (e) => process.stderr.write(`[host-bridge] bridge error: ${e.message}\n`))
    socket.on('close', () => {
      if (this.socket === socket) this.socket = undefined
      this.failAll(new Error('bridge 连接已断开'))
      this.scheduleReconnect()
    })
  }

  close(): void {
    this.closed = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.socket?.end()
    this.failAll(new Error('bridge 已关闭'))
  }

  /** 请求-应答。`timeoutMs` 省略 = 无限等（confirm 就靠这个）。 */
  async request(payload: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    const socket = this.socket
    if (!socket) throw new Error('bridge 未连接（宿主可能还没起来）')
    const id = this.nextId++
    return await new Promise<unknown>((resolve, reject) => {
      const entry: Pending = { resolve, reject }
      if (timeoutMs !== undefined) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`bridge 请求超时（${timeoutMs}ms）`))
        }, timeoutMs)
      }
      this.pending.set(id, entry)
      this.send({ t: 'req', id, ...payload })
    })
  }

  /** 单向事件：token 级流这类高频、丢了也不致命的东西走这里，不等应答。 */
  emit(kind: string, data: Record<string, unknown>): void {
    this.send({ t: 'ev', k: kind, ...data })
  }

  private send(obj: Record<string, unknown>): void {
    const socket = this.socket
    if (!socket) return // 未连接时静默丢弃（事件流允许丢；请求那条路会明确报错）
    socket.write(`${JSON.stringify(obj)}\n`)
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8')
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      } catch {
        process.stderr.write(`[host-bridge] bridge 收到非 JSON 帧: ${line.slice(0, 120)}\n`)
        continue
      }
      this.dispatch(msg)
    }
  }

  private dispatch(msg: Record<string, unknown>): void {
    if (msg.t === 'res') {
      const id = Number(msg.id)
      const entry = this.pending.get(id)
      if (!entry) return
      this.pending.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      if (msg.ok === false) entry.reject(new Error(String(msg.message ?? 'bridge 返回失败')))
      else entry.resolve(msg.data)
      return
    }
    if (msg.t === 'cmd') {
      this.host.onCommand(msg as { c: string })
      return
    }
  }

  private failAll(error: Error): void {
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer) return
    const delay = Math.min(500 * 2 ** this.retry, 30_000)
    this.retry += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.connect()
    }, delay)
  }
}
