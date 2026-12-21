import { expect, test, type Page } from '@playwright/test'

const user = { username: 'tester', displayName: '测试账号' }
const agent = { id: 'a1', name: '写作助手' }

async function mockAccount(page: Page) {
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user, token: 'login-token' } }))
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user }, headers: { 'X-New-Token': 'renewed-token' } }))
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent] } }))
  await page.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: { ...agent, modelID: 'model' } } }))
  await page.route('**/api/sessions', (route) => route.fulfill({
    json: route.request().method() === 'POST' ? { session: { id: 's1', agentId: agent.id, title: '' } } : { sessions: [] },
  }))
  await page.route('**/api/sessions/s1/history', (route) => route.fulfill({ json: { messages: [], running: false } }))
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

test('没有智能体或模型时可返回旧版工作台配置', async ({ page }) => {
  await mockAccount(page)
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [] } }))
  await login(page)
  await expect(page.getByText('暂无智能体。')).toBeVisible()
  await expect(page.getByRole('link', { name: '旧版工作台' })).toHaveAttribute('href', '/')
  await page.unroute('**/api/agents')
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [agent] } }))
  await page.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: { ...agent, modelID: '' } } }))
  await page.reload()
  await page.getByRole('combobox', { name: '智能体' }).selectOption(agent.id)
  await expect(page.getByText('这个智能体没有可用模型。')).toBeVisible()
  await expect(page.getByRole('textbox', { name: '消息' })).toBeDisabled()
})
