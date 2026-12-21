import { expect, type Page } from '@playwright/test'

type ChatBody = { message: string; mode?: string }

type Hub = {
  push: (index: number, event: object) => void
  fail: (index: number) => void
  idle: (id: string) => void
  offline: (value: boolean) => void
  streams: () => string[]
  bodies: () => ChatBody[]
  cancelled: () => boolean[]
  refused: () => number
}

declare global {
  interface Window { hub: Hub }
}

// installHub 接管对话与直播两个流式接口，返回由测试手动推进的 SSE 流。
// 流按创建顺序编号：push/fail 操作第 index 条流；streams 给出各自的标签
// （chat:<会话> 或 live:<会话>）；idle 指定的会话下一次直播立即回复
// idle；offline 期间会话相关的请求直接失败。
export async function installHub(page: Page, idle = '') {
  await page.addInitScript((idleSession: string) => {
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    const streams: { push(event: object): void; fail(): void }[] = []
    const labels: string[] = []
    const cancelled: boolean[] = []
    const bodies: ChatBody[] = []
    let nextIdle = idleSession
    let offline = false
    let refused = 0
    const sse = (label: string) => {
      const index = streams.length
      labels.push(label)
      cancelled.push(false)
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.push({
            push: (event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
            fail: () => controller.error(new TypeError('network error')),
          })
        },
        cancel() { cancelled[index] = true },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    window.fetch = async (input, options) => {
      const url = String(input)
      const chat = /^\/api\/sessions\/([^/]+)\/chat$/.exec(url)
      const live = /^\/api\/sessions\/([^/]+)\/stream$/.exec(url)
      if (offline && url.startsWith('/api/sessions')) {
        refused++
        throw new TypeError('Failed to fetch')
      }
      if (chat) {
        bodies.push(JSON.parse(String(options?.body)))
        return sse(`chat:${chat[1]}`)
      }
      if (live) {
        if (nextIdle === live[1]) {
          nextIdle = ''
          return new Response(JSON.stringify({ type: 'idle' }), { headers: { 'Content-Type': 'application/json' } })
        }
        return sse(`live:${live[1]}`)
      }
      return realFetch(input, options)
    }
    window.hub = {
      push: (index, event) => { if (!cancelled[index]) streams[index].push(event) },
      fail: (index) => streams[index].fail(),
      idle: (id) => { nextIdle = id },
      offline: (value) => { offline = value },
      streams: () => labels,
      bodies: () => bodies,
      cancelled: () => cancelled,
      refused: () => refused,
    }
  }, idle)
}

export const push = (page: Page, index: number, event: object) => page.evaluate(([i, ev]) => window.hub.push(i, ev), [index, event] as [number, object])

export const text = (page: Page, index: number, content: string) => push(page, index, { type: 'text_delta', content })

export const expectStreams = (page: Page, labels: string[]) => expect.poll(() => page.evaluate(() => window.hub.streams())).toEqual(labels)

export const expectBodies = (page: Page, bodies: ChatBody[]) => expect.poll(() => page.evaluate(() => window.hub.bodies())).toEqual(bodies)
