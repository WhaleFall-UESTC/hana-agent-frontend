import { EventSourceParserStream } from 'eventsource-parser/stream'

export const tokenKey = 'hana_token'

export type User = {
  id?: number
  username: string
  displayName: string
  avatarUrl?: string
  timezone?: string
  createdAt?: string
}
export type Agent = { id: string; name: string }
export type Auth = {
  token: string
  epoch: number
  signal: AbortSignal
  expire: (token: string) => void
  replaceToken: (newToken: string) => void
}
export type RequestOptions = RequestInit & { skipRenew?: boolean }
export type Session = { id: string; agentId: string; title: string; running?: boolean }
export type MessagePart = { type: string; content?: string; name?: string; toolCallId?: string }
export type HistoryMessage = Omit<MessagePart, 'type'> & {
  role: string
  content: string
  thinking?: string
  parts?: MessagePart[]
  details?: unknown
  isError?: boolean
}
export type History = { messages: HistoryMessage[]; running: boolean }
export type StreamEvent = MessagePart & { details?: unknown; isError?: boolean; count?: number }
export type MemoryEntry = { id: number; content: string }
export type MemoryState = { entries: MemoryEntry[]; chars: number; limit: number }
export type RecallSettings = { prefetchEnabled: boolean; prefetchMinScore: number; recallMinScore: number; heatBoost: number }
export type RecallModels = { baseUrl: string; model: string; hasApiKey: boolean; configured: boolean; recall: RecallSettings }
export type Topic = {
  id: number
  agentId: string
  summary: string
  keywords: string[] | null
  pageCount: number
  nVisit: number
  lastVisitAt?: string
  createdAt: string
  forgotten: boolean
  heat: number
}
export type AgentDetail = Agent & {
  modelID: string
  models: { id: string; name: string }[]
  memoryEnabled: boolean
  contextSummaryModelId: string
  // 缺省的键表示没有覆盖，跟随账号默认值
  recallOverride: Partial<Record<keyof RecallSettings, boolean | number>>
}

// 流的收尾：done 正常结束；aborted 被停止或被插队中止；idle 订阅时已没有进行中的轮次；
// closed 没收到终结事件连接就断了，轮次还在后台；detached 本端断开；error 带失败原因
export type StreamEnd =
  | { kind: 'done' | 'aborted' | 'idle' | 'closed' | 'detached' }
  | { kind: 'error'; message: string }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export function isInitialUser(user: User | null | undefined): boolean {
  return typeof user?.id === 'number' && user.id > 0 && user.id <= 2
}

async function request(path: string, options: RequestOptions, auth?: Auth): Promise<Response> {
  const { skipRenew, ...init } = options
  const sentEpoch = auth?.epoch
  auth?.signal.throwIfAborted()
  const headers = new Headers(init.headers)
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  if (auth) headers.set('Authorization', `Bearer ${auth.token}`)
  const response = await fetch(path, { ...init, headers, signal: auth?.signal ?? init.signal })
  auth?.signal.throwIfAborted()
  if (auth && response.status === 401) {
    // 改密前发出的旧请求返回 401 时，凭证代次已推进，不能把新会话踢下线
    if (auth.epoch === sentEpoch) {
      auth.expire(auth.token)
      auth.signal.throwIfAborted()
    }
    throw new ApiError('登录凭证已更新，请重试', 401)
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new ApiError(data?.error || `请求失败（${response.status}）`, response.status)
  }
  const renewed = response.headers.get('X-New-Token')
  if (auth && !skipRenew && renewed && auth.epoch === sentEpoch) {
    if (localStorage.getItem(tokenKey) === auth.token) localStorage.setItem(tokenKey, renewed)
    auth.token = renewed
  }
  return response
}

export async function api<T>(path: string, options: RequestOptions = {}, auth?: Auth): Promise<T> {
  const response = await request(path, options, auth)
  const data: T = await response.json()
  const signal = auth?.signal ?? options.signal
  signal?.throwIfAborted()
  return data
}

// stream 读完一条 SSE 流，把非终结事件交给 onEvent，返回收尾方式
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
export function chat(auth: Auth, sessionId: string, body: { message: string; mode?: 'preempt'; modelId?: string; thinkingLevel?: string }, signal: AbortSignal, onEvent: (event: StreamEvent) => void) {
  return stream(`/api/sessions/${encodeURIComponent(sessionId)}/chat`, {
    method: 'POST', body: JSON.stringify(body), headers: { Accept: 'text/event-stream' },
  }, auth, signal, false, onEvent)
}

// live 订阅会话里正在进行的轮次：先重放这一轮已产生的事件，再直播到它结束
export function live(auth: Auth, sessionId: string, signal: AbortSignal, onEvent: (event: StreamEvent) => void) {
  return stream(`/api/sessions/${encodeURIComponent(sessionId)}/stream`, { headers: { Accept: 'text/event-stream' } }, auth, signal, true, onEvent)
}

export type ObsSession = { id: string; title: string; updatedAt: string }

export type ObsTokens = { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }

export type TraceSummary = {
  id: string
  sessionId: string
  startedAt: string
  endedAt: string
  durationMs: number
  running: boolean
  turns: number
  llmCalls: number
  toolCalls: number
  hasError: boolean
  models: string[]
  tokens: ObsTokens
}

export type TraceSpan = {
  id: string
  parentId?: string
  type: string
  name: string
  startTime: string
  endTime: string
  inputs?: unknown
  outputs?: unknown
  error?: string
  isError?: boolean
  children?: TraceSpan[]
}

export type TraceDetail = {
  trace: { id: string; sessionId: string; startedAt: string; root: TraceSpan }
  summary: TraceSummary
}

export type TracePage = { traces: TraceSummary[] }

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return '无法连接服务，请稍后再试'
  return error instanceof Error ? error.message : '请求失败，请稍后再试'
}
