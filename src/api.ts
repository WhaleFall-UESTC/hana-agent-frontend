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

export async function answer(auth: Auth, sessionId: string, message: string, append: (text: string) => void, options: { modelId?: string; thinkingLevel?: string } = {}) {
  const response = await request(`/api/sessions/${encodeURIComponent(sessionId)}/chat`, {
    method: 'POST',
    body: JSON.stringify({ message, ...options }),
    headers: { Accept: 'text/event-stream' },
  }, auth)
  if (!response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    throw new Error('服务未返回流式回答')
  }
  const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  for await (const event of events) {
    auth.signal.throwIfAborted()
    const data = JSON.parse(event.data)
    switch (data.type) {
      case 'text_delta': append(data.content); break
      case 'done': return
      case 'error': throw new Error(data.message || '回答失败')
      case 'aborted': throw new Error('回答已中止')
    }
  }
  throw new Error('回答中途断开')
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
