import { expect, test, type Page } from '@playwright/test'

const user = { username: 'tester', displayName: '测试账号' }
const agent = { id: 'a1', name: '写作助手' }

async function mockAccount(page: Page) {
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user, token: 'login-token' } }))
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user }, headers: { 'X-New-Token': 'renewed-token' } }))
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent] } }))
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: { workspaces: [] } }))
  await page.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: { ...agent, modelID: 'model' } } }))
  await page.route('**/api/sessions', (route) => route.fulfill({
    json: route.request().method() === 'POST' ? { session: { id: 's1', agentId: agent.id, title: '' } } : { sessions: [] },
  }))
  await page.route('**/api/sessions/s1/history', (route) => route.fulfill({ json: { messages: [], running: false } }))
  await page.route('**/api/kbs', (route) => route.fulfill({ status: 404, body: '404 page not found' }))
}

async function login(page: Page) {
  await page.goto('/preview/')
  await page.getByLabel('用户名').fill(user.username)
  await page.getByLabel('密码').fill('password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByText(user.displayName)).toBeVisible()
}

async function selectAgent(page: Page) {
  await page.getByRole('combobox', { name: '智能体' }).selectOption(agent.id)
  await expect(page.getByRole('textbox', { name: '消息' })).toBeEnabled()
}

test('临时模型和思考等级只用于当前一轮', async ({ page }) => {
  await mockAccount(page)
  await page.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: {
    ...agent, modelID: 'default', models: [
      { id: 'default', name: '默认模型', reasoning: false },
      { id: 'reasoning', name: '推理模型', reasoning: true },
    ],
  } } }))
  const requests: Record<string, string>[] = []
  await page.route('**/api/sessions/s1/chat', (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"done"}\n\n' })
  })
  await login(page)
  await selectAgent(page)
  await page.getByLabel('本轮模型').selectOption('reasoning')
  await page.getByLabel('思考等级').selectOption('high')
  await page.getByRole('textbox', { name: '消息' }).fill('第一轮')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByLabel('本轮模型')).toHaveValue('')
  await expect(page.getByLabel('思考等级')).toHaveCount(0)
  await page.getByRole('textbox', { name: '消息' }).fill('第二轮')
  await page.getByRole('button', { name: '发送' }).click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[0]).toEqual({ message: '第一轮', modelId: 'reasoning', thinkingLevel: 'high' })
  expect(requests[1]).toEqual({ message: '第二轮' })
})

test('保存智能体提示词、模型范围和默认模型', async ({ page }) => {
  await mockAccount(page)
  let saved: unknown
  await page.route('**/api/models', (route) => route.fulfill({ json: { models: [
    { id: 'model', name: '模型一', reasoning: false }, { id: 'other', name: '模型二', reasoning: true },
  ] } }))
  await page.route('**/api/agents/a1', (route) => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: { agent: { ...agent, modelID: 'other', models: [{ id: 'other', name: '模型二', reasoning: true }] } } })
    }
    return route.fulfill({ json: { agent: { ...agent, modelID: 'model', systemPrompt: '原提示词', modelIds: [], models: [{ id: 'model', name: '模型一', reasoning: false }] } } })
  })
  await login(page)
  await selectAgent(page)
  await page.getByRole('button', { name: '智能体设置' }).click()
  await page.getByLabel('系统提示词').fill('新提示词')
  await page.getByLabel('限制可用模型').check()
  await page.getByLabel('模型二').check()
  await page.getByRole('region', { name: '智能体设置' }).getByLabel('默认模型').selectOption('other')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect.poll(() => saved).toEqual({ systemPrompt: '新提示词', modelID: 'other', modelIds: ['other'] })
})

test('模型池加载失败时可以关闭设置且不会保存', async ({ page }) => {
  await mockAccount(page)
  let writes = 0
  await page.route('**/api/models', (route) => route.fulfill({ status: 503, json: { error: '模型池不可用' } }))
  await page.route('**/api/agents/a1', (route) => {
    if (route.request().method() === 'PUT') writes++
    return route.fulfill({ json: { agent: { ...agent, modelID: 'model' } } })
  })
  await login(page)
  await selectAgent(page)
  await page.getByRole('button', { name: '智能体设置' }).click()
  await expect(page.getByText('模型池不可用')).toBeVisible()
  await page.getByRole('button', { name: '取消' }).click()
  await expect(page.getByRole('region', { name: '智能体设置' })).toHaveCount(0)
  expect(writes).toBe(0)
})

test('连接拉取模型并留空密钥保存', async ({ page }) => {
  await mockAccount(page)
  const connection = { id: 'c1', name: 'DeepSeek', provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', hasApiKey: true, models: [{ id: 'internal', upstreamId: 'manual', name: '手动模型', reasoning: false, contextWindow: 1000 }] }
  let saved: Record<string, unknown> | undefined
  await page.route('**/api/model-connections', (route) => route.fulfill({ json: { connections: [connection] } }))
  await page.route('**/api/model-connections/c1/discover', (route) => route.fulfill({ json: { models: [{ id: 'new-model', name: '新模型' }] } }))
  await page.route('**/api/model-connections/catalog', (route) => route.fulfill({ json: { models: [{ id: 'new-model', reasoning: true, contextWindow: 32000 }] } }))
  await page.route('**/api/model-connections/c1', (route) => { saved = route.request().postDataJSON(); return route.fulfill({ json: { connection } }) })
  await login(page)
  await page.getByRole('button', { name: '模型池', exact: true }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(page.getByLabel('API Key')).toHaveValue('')
  await page.getByRole('button', { name: '拉取模型列表' }).click()
  await page.getByLabel('new-model').check()
  await page.getByRole('button', { name: '保存连接' }).click()
  await expect.poll(() => saved?.apiKey).toBe('')
  expect((saved?.models as { upstreamId: string }[]).map((m) => m.upstreamId)).toEqual(['manual', 'new-model'])
})

test('删除智能体前显示影响，取消不发删除请求', async ({ page }) => {
  await mockAccount(page)
  let deletes = 0
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent, { id: 'a2', name: '第二个', description: '' }] } }))
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { sessions: [{ agentId: 'a1' }] } }))
  await page.route('**/api/agents/a1/impact', (route) => route.fulfill({ json: { impact: { sessions: [{ id: 's1', title: '对话一' }], skills: [{ id: 's', name: '技能一' }], mcpServers: [{ id: 'm', name: '服务一' }], tasks: [{ id: 't', name: '任务一' }] } } }))
  await page.route('**/api/agents/a1', (route) => { if (route.request().method() === 'DELETE') deletes++; return route.fulfill({ json: {} }) })
  await login(page)
  await page.getByRole('button', { name: '智能体管理' }).click()
  await page.locator('article').filter({ hasText: '写作助手' }).getByRole('button', { name: '删除' }).click()
  await expect(page.getByText('会话：对话一')).toBeVisible()
  await expect(page.getByText('技能：技能一')).toBeVisible()
  await expect(page.getByText('MCP 配置：服务一')).toBeVisible()
  await expect(page.getByText('定时任务：任务一')).toBeVisible()
  await page.getByRole('button', { name: '取消删除' }).click()
  expect(deletes).toBe(0)
})

test('刷新恢复登录并保存续期；401 清空账号、对话和登录凭据', async ({ page }) => {
  await mockAccount(page)
  await login(page)
  await page.reload()
  await expect(page.getByText(user.displayName)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBe('renewed-token')
  await selectAgent(page)
  await page.route('**/api/sessions/s1/chat', (route) => {
    expect(route.request().headers().authorization).toBe('Bearer renewed-token')
    return route.fulfill({ status: 401, json: { error: 'invalid token' } })
  })
  await page.getByRole('textbox', { name: '消息' }).fill('这条消息需要清除')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByText('登录已过期，请重新登录')).toBeVisible()
  await expect(page.getByText(user.displayName)).toHaveCount(0)
  await expect(page.getByText('这条消息需要清除')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBeNull()
})

test('退出后，迟到的续期与智能体列表都不会恢复账号', async ({ page }) => {
  await mockAccount(page)
  await page.addInitScript(() => {
    const fetchAPI = window.fetch.bind(window)
    window.fetch = (url, options) => {
      if (url !== '/api/agents') return fetchAPI(url, options)
      return new Promise((resolve) => Object.assign(window, { finishAgents: () => resolve(new Response(
        JSON.stringify({ agents: [{ id: 'a1', name: '写作助手' }] }), { headers: { 'X-New-Token': 'late-token' } },
      )) }))
    }
  })
  await login(page)
  await page.waitForFunction(() => 'finishAgents' in window)
  await page.getByRole('button', { name: '退出登录' }).click()
  await page.evaluate(() => (window as Window & { finishAgents?: () => void }).finishAgents!())
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  await expect(page.getByText(agent.name)).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBeNull()
})

test('中文输入法选词不发送，中文回答分段显示并可继续追问', async ({ page }) => {
  await mockAccount(page)
  const sends: string[] = []
  await page.route('**/api/sessions/s1/chat', (route) => {
    sends.push(route.request().postDataJSON().message)
    return route.fulfill({ status: 204 })
  })
  await page.addInitScript(() => {
    const fetchAPI = window.fetch.bind(window)
    window.fetch = async (url, options) => {
      if (url !== '/api/sessions/s1/chat') return fetchAPI(url, options)
      await fetchAPI(url, options)
      const bytes = new TextEncoder().encode('data: {"type":"text_delta","content":"你好"}\r\n\r\n')
      return new Response(new ReadableStream({ start(controller) {
        const split = bytes.indexOf(0xe4) + 1
        controller.enqueue(bytes.slice(0, split))
        controller.enqueue(bytes.slice(split))
        Object.assign(window, { finishAnswer: () => {
          controller.enqueue(new TextEncoder().encode('data: {"type":"text_delta","content":"，世界！"}\n\ndata: {"type":"done"}\n\n'))
          controller.close()
        } })
      } }), { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
  await login(page)
  await selectAgent(page)
  const composer = page.getByRole('textbox', { name: '消息' })
  await composer.fill('请用中文问好')
  await composer.dispatchEvent('compositionstart')
  await composer.press('Enter')
  await composer.dispatchEvent('compositionend')
  expect(sends).toEqual([])
  await composer.press('Enter')
  await expect(page.getByText('你好', { exact: true })).toBeVisible()
  await expect(page.getByText('请用中文问好', { exact: true })).toHaveCount(1)
  // 生成中可以继续输入，用停止按钮结束
  await expect(composer).toBeEnabled()
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
  const finish = () => page.evaluate(() => (window as Window & { finishAnswer?: () => void }).finishAnswer!())
  await finish()
  await expect(page.getByText('你好，世界！')).toBeVisible()
  await composer.fill('再说一次')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByText('你好', { exact: true })).toBeVisible()
  await finish()
  expect(sends).toEqual(['请用中文问好', '再说一次'])
})

test('发送失败显示原因并保留草稿，等待用户再次发送', async ({ page }) => {
  await mockAccount(page)
  let sends = 0
  await page.route('**/api/sessions/s1/chat', (route) => {
    sends++
    return route.fulfill({ status: 502, json: { error: '模型暂时不可用' } })
  })
  await login(page)
  await selectAgent(page)
  const composer = page.getByRole('textbox', { name: '消息' })
  await composer.fill('还在吗？')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByRole('alert')).toHaveText('模型暂时不可用')
  await expect(composer).toBeEnabled()
  await expect(composer).toHaveValue('还在吗？')
  expect(sends).toBe(1)
})

test('没有智能体或模型时可打开对应管理入口', async ({ page }) => {
  await mockAccount(page)
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [] } }))
  await login(page)
  await expect(page.getByText('暂无智能体。')).toBeVisible()
  await expect(page.getByRole('button', { name: '智能体管理' })).toBeVisible()
  await page.unroute('**/api/agents')
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent] } }))
  await page.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: { ...agent, modelID: '' } } }))
  await page.reload()
  await page.getByRole('combobox', { name: '智能体' }).selectOption(agent.id)
  await expect(page.getByText('这个智能体没有可用模型。')).toBeVisible()
  await expect(page.getByRole('button', { name: '模型池' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '消息' })).toBeDisabled()
})
