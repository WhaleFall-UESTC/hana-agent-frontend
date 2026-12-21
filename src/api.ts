import { EventSourceParserStream } from 'eventsource-parser/stream'

export const tokenKey = 'hana_token'

export type User = { username: string; displayName: string }
export type Agent = { id: string; name: string }
export type Auth = { token: string; signal: AbortSignal; expire: (token: string) => void }
export type Session = { id: string; agentId: string; title: string; running?: boolean }
export type History = { messages: { role: string; content: string }[]; running: boolean }

export type StreamEvent = { type: string; content?: string }

// 流的收尾：done 正常结束；aborted 被停止或被插队中止；idle 订阅时已没有进行中的轮次；
// closed 没收到终结事件连接就断了，轮次还在后台；detached 本端断开；error 带失败原因
export type StreamEnd =
  | { kind: 'done' | 'aborted' | 'idle' | 'closed' | 'detached' }
  | { kind: 'error'; message: string }

async function request(path: string, options: RequestInit, auth?: Auth): Promise<Response> {
  auth?.signal.throwIfAborted()
  const headers = new Headers(options.headers)
  if (options.body) headers.set('Content-Type', 'application/json')
  if (auth) headers.set('Authorization', `Bearer ${auth.token}`)
  const response = await fetch(path, { ...options, headers, signal: auth?.signal ?? options.signal })
  auth?.signal.throwIfAborted()
  if (auth && response.status === 401) {
    auth.expire(auth.token)
    auth.signal.throwIfAborted()
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw Object.assign(new Error(data?.error || `请求失败（${response.status}）`), { status: response.status })
  }
  const renewed = response.headers.get('X-New-Token')
  if (auth && renewed) {
    if (localStorage.getItem(tokenKey) === auth.token) localStorage.setItem(tokenKey, renewed)
    auth.token = renewed
  }
  return response
}

export async function api<T>(path: string, options: RequestInit = {}, auth?: Auth): Promise<T> {
  const response = await request(path, options, auth)
  const data: T = await response.json()
  const signal = auth?.signal ?? options.signal
  signal?.throwIfAborted()
  return data
}

// httpStatus 取请求失败时的状态码；网络错误没有状态码
export function httpStatus(error: unknown) {
  return (error as { status?: number } | null)?.status
}

// stream 读完一条 SSE 流，把非终结事件交给 onEvent，返回收尾方式。
// 直播接口在没有进行中的轮次时回一段 JSON（idle）；对话接口这样回就是服务异常
async function stream(path: string, options: RequestInit, auth: Auth, signal: AbortSignal, idleIsNormal: boolean, onEvent: (event: StreamEvent) => void): Promise<StreamEnd> {
  let response: Response
  try {
    response = await request(path, options, { ...auth, signal })
  } catch (error) {
    return signal.aborted ? { kind: 'detached' } : { kind: 'error', message: errorMessage(error) }
  }
  if (!response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    await response.body?.cancel()
    return idleIsNormal ? { kind: 'idle' } : { kind: 'error', message: '服务未返回流式回答' }
  }
  try {
    const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
    for await (const event of events) {
      signal.throwIfAborted()
      const data = JSON.parse(event.data)
      if (data.type === 'done') return { kind: 'done' }
      if (data.type === 'aborted') return { kind: 'aborted' }
      if (data.type === 'error') return { kind: 'error', message: data.message || '回答失败' }
      onEvent(data)
    }
  } catch {
    // 连接中途断开，或本端取消；下面的 signal 区分两者
  }
  return signal.aborted ? { kind: 'detached' } : { kind: 'closed' }
}

// chat 发送一条消息并读完这一轮的流。mode 为 preempt 时打断正在进行的轮次
export function chat(auth: Auth, sessionId: string, body: { message: string; mode: 'queue' | 'preempt' }, signal: AbortSignal, onEvent: (event: StreamEvent) => void) {
  return stream(`/api/sessions/${encodeURIComponent(sessionId)}/chat`, {
    method: 'POST', body: JSON.stringify(body), headers: { Accept: 'text/event-stream' },
  }, auth, signal, false, onEvent)
}

// live 订阅会话里正在进行的轮次：先重放这一轮已产生的事件，再直播到它结束
export function live(auth: Auth, sessionId: string, signal: AbortSignal, onEvent: (event: StreamEvent) => void) {
  return stream(`/api/sessions/${encodeURIComponent(sessionId)}/stream`, { headers: { Accept: 'text/event-stream' } }, auth, signal, true, onEvent)
}

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return '无法连接服务，请稍后再试'
  return error instanceof Error ? error.message : '请求失败，请稍后再试'
}
