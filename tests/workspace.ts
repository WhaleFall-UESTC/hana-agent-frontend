import { expect, type Page } from '@playwright/test'

export const user = { username: 'tester', displayName: '测试账号' }
export const agents = [{ id: 'a1', name: '写作助手' }, { id: 'a2', name: '代码助手' }]

export type Message = { role: string; content: string }
export type SessionRow = { id: string; agentId: string; title: string; running?: boolean }
export type HistoryData = { messages: Message[]; running: boolean }

export const say = (role: string, content: string): Message => ({ role, content })
export const row = (id: string, agentId: string, title: string, running = false): SessionRow => ({ id, agentId, title, running })
export const history = (messages: Message[], running = false): HistoryData => ({ messages, running })

// mockWorkspace 路由账号、智能体、会话列表与历史。列表直接读传入的数组，
// 删除后改数组即可；histories 按会话 id 给出第几次请求的响应（从 1 数起）。
export async function mockWorkspace(page: Page, sessions: SessionRow[], histories: Record<string, (call: number) => HistoryData | Promise<HistoryData>> = {}) {
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user, token: 'token' } }))
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user } }))
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents } }))
  await page.route('**/api/agents/*', (route) => route.fulfill({ json: { agent: { modelID: 'model' } } }))
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: { workspaces: [] } }))
  await page.route('**/api/sessions', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { sessions } })
    const created = row('s1', 'a1', '')
    if (!sessions.some((item) => item.id === created.id)) sessions.unshift(created)
    return route.fulfill({ json: { session: created } })
  })
  const calls: Record<string, number> = {}
  await page.route('**/api/sessions/*/history', async (route) => {
    const id = route.request().url().split('/').at(-2)!
    const reply = histories[id]
    if (!reply) return route.fulfill({ json: history([]) })
    calls[id] = (calls[id] ?? 0) + 1
    const data = await reply(calls[id])
    // 这一轮结束了，列表也不再标生成中
    const item = sessions.find((session) => session.id === id)
    if (item && !data.running) item.running = false
    await route.fulfill({ json: data })
  })
}

// mockDelete 记录删除请求并从列表移除；确认框先取消，accept 为真才确认
export async function mockDelete(page: Page, list: SessionRow[], dialogs: string[], accept: () => boolean) {
  await page.route('**/api/sessions/*', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    const id = route.request().url().split('/').at(-1)!
    list.splice(list.findIndex((item) => item.id === id), 1)
    return route.fulfill({ json: { deleted: true } })
  })
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    return accept() ? dialog.accept() : dialog.dismiss()
  })
}

export async function login(page: Page) {
  await page.goto('/preview/')
  await page.getByLabel('用户名').fill(user.username)
  await page.getByLabel('密码').fill('password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByText(user.displayName)).toBeVisible()
}

export async function chooseAgent(page: Page, id: string) {
  await page.getByRole('combobox', { name: '智能体' }).selectOption(id)
  await expect(page.getByRole('textbox', { name: '消息' })).toBeEnabled()
}

export async function send(page: Page, message: string, button = '发送') {
  await page.getByRole('textbox', { name: '消息' }).fill(message)
  await page.getByRole('button', { name: button, exact: true }).click()
}

export const session = (page: Page, title: string) => page.getByRole('button', { name: title, exact: true })
export const remove = (page: Page, title: string) => page.getByRole('button', { name: `删除 ${title}`, exact: true })
export const generating = (page: Page) => page.getByText('正在回答…', { exact: true })

// settle 等两帧，让刚推进的事件被页面处理完再断言
export const settle = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
