import { EventSourceParserStream } from 'eventsource-parser/stream'

export const tokenKey = 'hana_token'

export type User = { username: string; displayName: string }
export type Agent = { id: string; name: string }
export type Auth = { token: string; signal: AbortSignal; expire: (token: string) => void }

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
    throw new Error(data?.error || `请求失败（${response.status}）`)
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

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return '无法连接服务，请稍后再试'
  return error instanceof Error ? error.message : '请求失败，请稍后再试'
}
