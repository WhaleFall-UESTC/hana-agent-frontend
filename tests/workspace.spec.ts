import { expect, test } from '@playwright/test'

test('创建、绑定和销毁工作区后刷新保持一致', async ({ page }) => {
  let binding = ''
  let items: { id: string; name: string }[] = []
  const user = { username: 'u', displayName: '用户' }
  await page.route('**/api/auth/login', route => route.fulfill({ json: { token: 'token', user } }))
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [{ id: 'a', name: '助手' }] } }))
  await page.route('**/api/agents/a', route => {
    if (route.request().method() === 'PUT') binding = route.request().postDataJSON().workspaceId
    return route.fulfill({ json: { agent: { modelID: 'm', workspaceId: binding } } })
  })
  await page.route('**/api/workspaces', route => {
    if (route.request().method() === 'POST') {
      items = [{ id: 'w1', name: route.request().postDataJSON().name }]
      return route.fulfill({ json: { workspace: items[0] } })
    }
    return route.fulfill({ json: { workspaces: items } })
  })
  await page.route('**/api/workspaces/w1', route => { items = []; return route.fulfill({ json: { deleted: true } }) })
  await page.goto('/preview/')
  await page.getByLabel('用户名').fill('u')
  await page.getByLabel('密码').fill('p')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a')
  page.once('dialog', dialog => dialog.accept('我的文件'))
  await page.getByRole('button', { name: '创建工作区' }).click()
  await page.getByRole('combobox', { name: '工作区' }).selectOption('w1')
  await expect.poll(() => binding).toBe('w1')
  await page.reload()
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a')
  await expect(page.getByRole('combobox', { name: '工作区' })).toHaveValue('w1')
  await page.getByRole('link', { name: '工作台', exact: true }).click()
  await expect(page.getByText('工作区：我的文件')).toBeVisible()
  await page.getByRole('link', { name: '对话', exact: true }).click()
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a')
  page.once('dialog', dialog => { expect(dialog.message()).toContain('文件将丢失'); void dialog.accept() })
  await page.getByRole('button', { name: '销毁工作区' }).click()
  await expect(page.getByRole('combobox', { name: '工作区' })).toHaveValue('')
  await expect(page.getByRole('option', { name: '我的文件' })).toHaveCount(0)
  expect(binding).toBe('')
})

test('部分上传失败并保留草稿，切换后忽略迟到的上传', async ({ page }) => {
  await page.route('**/api/auth/login', route => route.fulfill({ json: { token: 'token', user: { username: 'u', displayName: '用户' } } }))
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [{ id: 'a', name: '助手' }] } }))
  await page.route('**/api/agents/a', route => route.fulfill({ json: { agent: { modelID: 'm', workspaceId: 'w1' } } }))
  await page.route('**/api/workspaces', route => route.fulfill({ json: { workspaces: [{ id: 'w1', name: '一' }, { id: 'w2', name: '二' }] } }))
  await page.addInitScript(() => {
    const original = window.fetch.bind(window)
    let count = 0
    window.fetch = async (url, options) => {
      if (url === '/api/agents/a' && options?.method === 'PUT') {
        return new Promise(resolve => Object.assign(window, { finishBinding: () => resolve(new Response('{}')) }))
      }
      if (String(url).endsWith('/upload')) {
        count++
        if (count === 1) return new Response(JSON.stringify({ path: '/tmp/upload/中文 名.txt' }))
        if (count === 2) return new Response(JSON.stringify({ error: '上传失败' }), { status: 500 })
        return new Promise(resolve => Object.assign(window, { finishUpload: () => resolve(new Response(JSON.stringify({ path: '/tmp/upload/late.txt' }))) }))
      }
      return original(url, options)
    }
  })
  await page.goto('/preview/')
  await page.getByLabel('用户名').fill('u')
  await page.getByLabel('密码').fill('p')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a')
  await expect(page.getByRole('combobox', { name: '工作区' })).toHaveValue('w1')
  await page.getByRole('textbox', { name: '消息' }).fill('@file:‹未完成')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByRole('alert')).toContainText('文件引用格式不完整')
  await page.getByRole('textbox', { name: '消息' }).fill('原有草稿')
  const setFiles = (names: string[]) => page.locator('input[type=file]').evaluate((input, names) => {
    const files = new DataTransfer()
    names.forEach(name => files.items.add(new File(['data'], name)))
    ;(input as HTMLInputElement).files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, names)
  await setFiles(['中文 名.txt', '失败.txt'])
  await expect(page.getByRole('textbox', { name: '消息' })).toHaveValue(/原有草稿.*@file:‹中文 名.txt›/)
  await expect(page.getByRole('region', { name: '工作区管理' }).getByRole('alert')).toContainText('上传失败')
  await setFiles(['late.txt'])
  await page.waitForFunction(() => 'finishUpload' in window)
  await page.getByRole('combobox', { name: '工作区' }).selectOption('w2')
  await expect(page.locator('input[type=file]')).toBeDisabled()
  await page.evaluate(() => (window as unknown as { finishBinding: () => void }).finishBinding())
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.evaluate(() => (window as unknown as { finishUpload: () => void }).finishUpload())
  await expect(page.getByRole('textbox', { name: '消息' })).not.toHaveValue(/late.txt/)
})

test('终端断开可见，退出登录时关闭连接并清除终端', async ({ page }) => {
  await page.route('**/api/auth/login', route => route.fulfill({ json: { token: 'token', user: { username: 'u', displayName: '用户' } } }))
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [{ id: 'a', name: '助手' }] } }))
  await page.route('**/api/agents/a', route => route.fulfill({ json: { agent: { modelID: 'm', workspaceId: 'w1' } } }))
  await page.route('**/api/workspaces', route => route.fulfill({ json: { workspaces: [{ id: 'w1', name: '一' }] } }))
  await page.route('**/api/workspaces/w1/terminal/ticket', route => route.fulfill({ json: { ticket: 'once' } }))
  await page.addInitScript(() => {
    class Socket {
      static OPEN = 1
      readyState = 1
      binaryType = ''
      onopen?: () => void
      onclose?: () => void
      onmessage?: (event: { data: ArrayBuffer }) => void
      onerror?: () => void
      constructor(public url: string) {
        Object.assign(window, { testSocket: this })
        setTimeout(() => this.onopen?.(), 0)
      }
      send() {}
      close() { this.readyState = 3; Object.assign(window, { terminalClosed: true }); this.onclose?.() }
    }
    window.WebSocket = Socket as unknown as typeof WebSocket
  })
  await page.goto('/preview/')
  await page.getByLabel('用户名').fill('u')
  await page.getByLabel('密码').fill('p')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a')
  await page.getByRole('button', { name: '打开终端' }).click()
  await expect(page.getByText('终端已连接')).toBeVisible()
  await page.evaluate(() => (window as unknown as { testSocket: { close: () => void } }).testSocket.close())
  await expect(page.getByText('终端连接已断开')).toBeVisible()
  await page.getByRole('button', { name: '关闭终端' }).click()
  await page.getByRole('button', { name: '打开终端' }).click()
  await expect(page.getByText('终端已连接')).toBeVisible()
  await page.evaluate(() => Object.assign(window, { terminalClosed: false }))
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page.getByLabel('工作区终端')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { terminalClosed: boolean }).terminalClosed)).toBe(true)
})
