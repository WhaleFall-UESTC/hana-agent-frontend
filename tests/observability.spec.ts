import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const userA = { id: 3, username: 'tester-a', displayName: '甲用户', avatarUrl: '', timezone: 'UTC', createdAt: '2026-01-01T00:00:00Z' }
const userB = { id: 4, username: 'tester-b', displayName: '乙用户', avatarUrl: '', timezone: 'UTC', createdAt: '2026-01-02T00:00:00Z' }
const agent = { id: 'a1', name: '写作助手' }

const tokens = { input: 120, output: 30, cacheRead: 40, cacheWrite: 10, total: 200 }
const zeroTime = '0001-01-01T00:00:00Z'

const sessionWriting = { id: 'sess-writing', agentId: 'a1', kind: 'chat', title: '写作会话', createdAt: '2026-12-20T08:00:00Z', updatedAt: '2026-12-20T09:00:00Z' }
const sessionQa = { id: 'sess-qa', agentId: 'a1', kind: 'chat', title: '问答会话', createdAt: '2026-12-20T07:00:00Z', updatedAt: '2026-12-20T08:30:00Z' }
const sessionDebug = { id: 'sess-debug', agentId: 'a1', kind: 'chat', title: '排查会话', createdAt: '2026-12-20T06:00:00Z', updatedAt: '2026-12-20T07:30:00Z' }
const sessionB = { id: 'sess-b', agentId: 'a1', kind: 'chat', title: '乙的会话', createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:30:00Z' }

function summary(id: string, sessionId: string, extra: Record<string, unknown> = {}) {
  return {
    id, sessionId,
    startedAt: '2026-12-20T09:00:00Z', endedAt: '2026-12-20T09:00:05Z', durationMs: 5000,
    running: false, turns: 1, llmCalls: 1, toolCalls: 0, hasError: false,
    models: ['glm-5.3'], tokens, ...extra,
  }
}

const summaryT1 = summary('trace-t1-complete', 'sess-writing', { toolCalls: 1 })
const summaryT2Running = summary('trace-t2-running', 'sess-qa', { startedAt: '2026-12-20T09:05:00Z', endedAt: zeroTime, durationMs: 0, running: true })
const summaryT2Done = summary('trace-t2-running', 'sess-qa', { startedAt: '2026-12-20T09:05:00Z', endedAt: '2026-12-20T09:05:08Z', durationMs: 8000 })
const summaryT3 = summary('trace-t3-errored', 'sess-debug', { startedAt: '2026-12-20T08:40:00Z', endedAt: '2026-12-20T08:40:02Z', durationMs: 2000, hasError: true, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } })
const summaryTB = summary('trace-tb-done', 'sess-b')

const traceT1 = {
  id: 'trace-t1-complete', sessionId: 'sess-writing',
  startedAt: '2026-12-20T09:00:00Z', endedAt: '2026-12-20T09:00:05Z',
  root: {
    id: 'span-t1-root', traceId: 'trace-t1-complete', type: 'agent', name: 'agent',
    startTime: '2026-12-20T09:00:00Z', endTime: '2026-12-20T09:00:05Z',
    children: [{
      id: 'span-t1-turn', traceId: 'trace-t1-complete', parentId: 'span-t1-root', type: 'turn', name: 'Turn 1',
      startTime: '2026-12-20T09:00:00Z', endTime: '2026-12-20T09:00:05Z',
      children: [
        {
          id: 'span-t1-llm', traceId: 'trace-t1-complete', parentId: 'span-t1-turn', type: 'llm', name: 'llm: glm-5.3',
          startTime: '2026-12-20T09:00:01Z', endTime: '2026-12-20T09:00:03Z',
          inputs: {
            systemPrompt: '你是写作助手',
            messages: [{ role: 'user', content: [{ type: 'text', text: '帮我写一段开场白' }] }],
            tools: [{ name: 'search', parameters: { type: 'object', properties: {} } }],
          },
          outputs: { role: 'assistant', content: [{ type: 'text', text: '好的，开场白如下' }], usage: tokens, stopReason: 'end_turn' },
        },
        {
          id: 'span-t1-tool', traceId: 'trace-t1-complete', parentId: 'span-t1-turn', type: 'tool', name: 'tool: search',
          startTime: '2026-12-20T09:00:03Z', endTime: '2026-12-20T09:00:04Z',
          inputs: { query: '开场白范例' },
          outputs: { Content: [{ type: 'text', text: '找到 3 条范例' }] },
        },
      ],
    }],
  },
}

const traceT2Root = {
  id: 'span-t2-root', traceId: 'trace-t2-running', type: 'agent', name: 'agent',
  startTime: '2026-12-20T09:05:00Z',
  children: [{
    id: 'span-t2-llm', traceId: 'trace-t2-running', parentId: 'span-t2-root', type: 'llm', name: 'llm: glm-5.3',
    startTime: '2026-12-20T09:05:01Z', inputs: { messages: [{ role: 'user', content: [{ type: 'text', text: '正在回答的问题' }] }] },
  }],
}
const traceT2Running = { id: 'trace-t2-running', sessionId: 'sess-qa', startedAt: '2026-12-20T09:05:00Z', endedAt: zeroTime, root: traceT2Root }
const traceT2Done = {
  ...traceT2Running,
  endedAt: '2026-12-20T09:05:08Z',
  root: { ...traceT2Root, endTime: '2026-12-20T09:05:08Z', children: [{ ...traceT2Root.children[0], endTime: '2026-12-20T09:05:06Z', outputs: { role: 'assistant', content: [{ type: 'text', text: '回答完成了' }], usage: tokens, stopReason: 'end_turn' } }] },
}

const traceT3 = {
  id: 'trace-t3-errored', sessionId: 'sess-debug', startedAt: '2026-12-20T08:40:00Z', endedAt: '2026-12-20T08:40:02Z',
  root: {
    id: 'span-t3-root', traceId: 'trace-t3-errored', type: 'agent', name: 'agent',
    startTime: '2026-12-20T08:40:00Z', endTime: '2026-12-20T08:40:02Z',
    children: [{
      id: 'span-t3-llm', traceId: 'trace-t3-errored', parentId: 'span-t3-root', type: 'llm', name: 'llm: glm-5.3',
      startTime: '2026-12-20T08:40:01Z', endTime: '2026-12-20T08:40:02Z',
      isError: true, error: '模型连接超时',
      inputs: { messages: [] },
      outputs: { role: 'assistant', content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }, stopReason: 'error', errorMessage: '模型连接超时' },
    }],
  },
}

type Fixture = { listCalls: () => number; t2Calls: () => number }

// 按 URL 里的 sessionId 过滤的完整默认 mock；t2 详情首次返回进行中，第二次起返回完成
async function mockObservability(page: Page): Promise<Fixture> {
  let listCalls = 0
  let t2Calls = 0
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: userA } }))
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user: userB, token: 'b-token' } }))
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent] } }))
  await page.route('**/api/observability/sessions', (route) => {
    const mine = route.request().headers().authorization === 'Bearer b-token'
    return route.fulfill({ json: { sessions: mine ? [sessionB] : [sessionWriting, sessionQa, sessionDebug] } })
  })
  await page.route('**/api/observability/traces*', (route) => {
    listCalls++
    const mine = route.request().headers().authorization === 'Bearer b-token'
    const all = mine ? [summaryTB] : [summaryT1, t2Calls > 1 ? summaryT2Done : summaryT2Running, summaryT3]
    const session = new URL(route.request().url()).searchParams.get('sessionId')
    return route.fulfill({ json: { traces: session ? all.filter((t) => t.sessionId === session) : all } })
  })
  await page.route('**/api/observability/traces/trace-t2-running', (route) => {
    t2Calls++
    const done = t2Calls > 1
    return route.fulfill({ json: { trace: done ? traceT2Done : traceT2Running, summary: done ? summaryT2Done : summaryT2Running } })
  })
  await page.route('**/api/observability/traces/trace-t1-complete', (route) =>
    route.fulfill({ json: { trace: traceT1, summary: summaryT1 } }))
  await page.route('**/api/observability/traces/trace-t3-errored', (route) =>
    route.fulfill({ json: { trace: traceT3, summary: summaryT3 } }))
  return { listCalls: () => listCalls, t2Calls: () => t2Calls }
}

async function seedLogin(page: Page, token = 'a-token') {
  await page.addInitScript((t) => window.localStorage.setItem('hana_token', t), token)
}

const rowOf = (page: Page, text: string) => page.locator('.trace-row', { hasText: text })

test('带会话参数直达自动筛选该会话，原对话保持可用', async ({ context }) => {
  let filteredCalls = 0
  await context.route('**/api/auth/login', (route) => route.fulfill({ json: { user: userA, token: 'login-token' } }))
  await context.route('**/api/auth/me', (route) => route.fulfill({ json: { user: userA } }))
  await context.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent] } }))
  await context.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: { ...agent, modelID: 'model' } } }))
  await context.route('**/api/sessions', (route) => route.fulfill({ json: { session: { id: 'sess-writing' } } }))
  let chatCalls = 0
  await context.route('**/api/sessions/sess-writing/chat', (route) => {
    chatCalls++
    const reply = chatCalls === 1 ? '开场白写好了' : '结尾也写好了'
    return route.fulfill({
      status: 200, headers: { 'Content-Type': 'text/event-stream' },
      body: `data: {"type":"text_delta","content":"${reply}"}\n\ndata: {"type":"done"}\n\n`,
    })
  })
  await context.route('**/api/observability/sessions', (route) =>
    route.fulfill({ json: { sessions: [sessionWriting, sessionQa] } }))
  await context.route('**/api/observability/traces*', (route) => {
    const session = new URL(route.request().url()).searchParams.get('sessionId')
    if (session === 'sess-writing') filteredCalls++
    const all = [summaryT1, summaryT2Running]
    return route.fulfill({ json: { traces: session ? all.filter((t) => t.sessionId === session) : all } })
  })
  await context.route('**/api/observability/traces/trace-t1-complete', (route) =>
    route.fulfill({ json: { trace: traceT1, summary: summaryT1 } }))

  const page = await context.newPage()
  await page.goto('/preview/')
  await page.getByLabel('用户名').fill(userA.username)
  await page.getByLabel('密码').fill('password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('combobox', { name: '智能体' }).selectOption(agent.id)
  const composer = page.getByRole('textbox', { name: '消息' })
  await composer.fill('帮我写开场白')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByText('开场白写好了')).toBeVisible()

  const obsPagePromise = context.waitForEvent('page')
  await page.getByRole('link', { name: '调用链路' }).click()
  const obsPage = await obsPagePromise
  await expect(obsPage).toHaveURL(/#\/observability\?session=sess-writing$/)
  // 筛选视图下列表只显示该会话的 trace，行内不再重复会话标题
  await expect(obsPage.getByRole('heading', { name: '写作会话' })).toBeVisible()
  await expect(obsPage.locator('.trace-row')).toHaveCount(1)
  await expect(obsPage.locator('.trace-row').first()).toContainText('5.00s')
  expect(filteredCalls).toBeGreaterThan(0)

  // 原对话页保持可用：继续追问不受影响
  await composer.fill('再来一段结尾')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByText('结尾也写好了')).toBeVisible()
  await expect(page.getByRole('textbox', { name: '消息' })).toBeEnabled()
})

test('区分尚无记录、筛选无结果与加载失败', async ({ page }) => {
  let empty = true
  let broken = false
  await seedLogin(page)
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: userA } }))
  await page.route('**/api/observability/sessions', (route) =>
    route.fulfill({ json: { sessions: empty ? [] : [sessionWriting] } }))
  await page.route('**/api/observability/traces*', (route) => {
    if (broken) return route.fulfill({ status: 500, json: { error: '数据库开小差了' } })
    return route.fulfill({ json: { traces: empty ? [] : [summaryT1] } })
  })

  await page.goto('/preview/#/observability')
  await expect(page.getByText('还没有会话。')).toBeVisible()
  await expect(page.locator('.trace-row')).toHaveCount(0)

  empty = false
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(rowOf(page, '写作会话')).toBeVisible()
  await page.getByLabel('搜索').fill('zzz不存在')
  await expect(page.getByText('没有匹配的调用记录。')).toBeVisible()
  await expect(rowOf(page, '写作会话')).toHaveCount(0)
  await page.getByLabel('搜索').fill('trace-t1')
  await expect(rowOf(page, '写作会话')).toBeVisible()

  broken = true
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('数据库开小差了')
})

test('支持按标题与链路编号搜索，手动与自动刷新', async ({ page }) => {
  const fixture = await mockObservability(page)
  await seedLogin(page)
  await page.goto('/preview/#/observability')
  await expect(rowOf(page, '写作会话')).toBeVisible()

  await page.getByLabel('搜索').fill('问答')
  await expect(rowOf(page, '问答会话')).toBeVisible()
  await expect(rowOf(page, '写作会话')).toHaveCount(0)
  await page.getByLabel('搜索').fill('')

  const beforeManual = fixture.listCalls()
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => fixture.listCalls()).toBeGreaterThan(beforeManual)

  const beforeAuto = fixture.listCalls()
  await page.getByLabel('自动刷新').check()
  await expect.poll(() => fixture.listCalls(), { timeout: 8000 }).toBeGreaterThan(beforeAuto)
  await page.getByLabel('自动刷新').uncheck()
  await page.waitForTimeout(300)
  const frozen = fixture.listCalls()
  await page.waitForTimeout(2600)
  expect(fixture.listCalls()).toBe(frozen)
})

test('详情展示时间线层级、输入输出与分开的 token 用量和错误', async ({ page }) => {
  await mockObservability(page)
  await seedLogin(page)
  await page.goto('/preview/#/observability')
  await expect(rowOf(page, '排查会话')).toContainText('有错误')

  await rowOf(page, '写作会话').click()
  const detail = page.getByRole('region', { name: '链路详情' })
  await expect(detail).toContainText('tokens 200')
  await expect(detail).toContainText('输入 120 · 输出 30')
  await expect(detail).toContainText('缓存读 40 · 缓存写 10')
  await expect(detail).toContainText('turn × 1')
  await expect(detail).toContainText('tool × 1')

  const timeline = detail.locator('.timeline')
  await expect(timeline.locator('.tl-row')).toHaveText([
    /agent/, /Turn 1/, /llm: glm-5.3/, /tool: search/,
  ])
  const paddings: string[] = []
  for (let i = 0; i < 4; i++) paddings.push(await timeline.locator('.tl-row').nth(i).evaluate((el) => el.style.paddingLeft))
  expect(paddings).toEqual(['4px', '20px', '36px', '36px'])

  const spanDetail = detail.locator('.span-detail')
  await expect(spanDetail).toContainText('llm: glm-5.3')
  await expect(spanDetail).toContainText('帮我写一段开场白')
  await expect(spanDetail).toContainText('好的，开场白如下')

  await timeline.locator('.tl-row', { hasText: 'tool: search' }).click()
  await expect(spanDetail).toContainText('开场白范例')
  await expect(spanDetail).toContainText('找到 3 条范例')

  await rowOf(page, '排查会话').click()
  await expect(detail).toContainText('✗ 失败')
  await expect(detail).toContainText('模型连接超时')
})

test('进行中的详情更新到结束，列表同步去掉进行中标记', async ({ page }) => {
  await mockObservability(page)
  await seedLogin(page)
  await page.goto('/preview/#/observability')

  await rowOf(page, '问答会话').click()
  const detail = page.getByRole('region', { name: '链路详情' })
  await expect(detail).toContainText('● 进行中')
  await expect(detail.getByText('耗时 8.00s')).toBeVisible({ timeout: 10000 })
  await expect(detail).toContainText('回答完成了')
  await expect(rowOf(page, '问答会话')).not.toContainText('进行中')
  await expect(rowOf(page, '问答会话')).toContainText('8.00s')
})

test('快速切换记录时，迟到的结果不会覆盖新选择', async ({ page }) => {
  await mockObservability(page)
  let releaseT1: (() => void) | null = null
  const gate = new Promise<void>((resolve) => { releaseT1 = resolve })
  await page.route('**/api/observability/traces/trace-t1-complete', async (route) => {
    await gate
    return route.fulfill({ json: { trace: traceT1, summary: summaryT1 } })
  })
  await seedLogin(page)
  await page.goto('/preview/#/observability')

  await rowOf(page, '写作会话').click()
  const detail = page.getByRole('region', { name: '链路详情' })
  await rowOf(page, '问答会话').click()
  await expect(detail).toContainText('Trace trace-t2')

  await releaseT1!()
  await page.waitForTimeout(400)
  await expect(detail).toContainText('Trace trace-t2')
  await expect(detail).toContainText('回答完成了')
  await expect(detail).not.toContainText('好的，开场白如下')
})

test('关闭详情或退出后停止刷新并清空数据，账号之间互不可见', async ({ page }) => {
  const fixture = await mockObservability(page)
  await seedLogin(page)
  await page.goto('/preview/#/observability')

  await rowOf(page, '问答会话').click()
  const detail = page.getByRole('region', { name: '链路详情' })
  await expect(detail).toBeVisible()
  await expect.poll(() => fixture.t2Calls(), { timeout: 8000 }).toBeGreaterThan(1)

  await page.getByRole('button', { name: '关闭详情' }).click()
  await expect(detail).toHaveCount(0)
  await page.waitForTimeout(300)
  const frozenT2 = fixture.t2Calls()
  await page.getByLabel('自动刷新').check()
  await expect.poll(() => fixture.listCalls(), { timeout: 8000 }).toBeGreaterThan(1)

  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  await page.waitForTimeout(300)
  const frozenList = fixture.listCalls()
  await page.waitForTimeout(2600)
  expect(fixture.t2Calls()).toBe(frozenT2)
  expect(fixture.listCalls()).toBe(frozenList)

  await page.getByLabel('用户名').fill(userB.username)
  await page.getByLabel('密码').fill('password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByText('乙用户')).toBeVisible()
  await expect(rowOf(page, '乙的会话')).toBeVisible()
  await expect(rowOf(page, '写作会话')).toHaveCount(0)
  await expect(page.getByLabel('自动刷新')).not.toBeChecked()
})

test('工作台入口默认显示全部会话的调用', async ({ page }) => {
  await mockObservability(page)
  await seedLogin(page)
  await page.goto('/preview/#/workbench')
  await expect(page.getByRole('heading', { name: '工作台' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '可观测' })).toBeVisible()

  await page.getByRole('link', { name: '调用链路' }).click()
  await expect(page).toHaveURL(/#\/observability$/)
  await expect(rowOf(page, '写作会话')).toBeVisible()
  await expect(rowOf(page, '问答会话')).toBeVisible()
  await expect(rowOf(page, '排查会话')).toBeVisible()
})
