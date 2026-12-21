import { expect, test, type Page } from '@playwright/test'

declare const Buffer: { from(value: string, encoding: 'base64'): Uint8Array }

type MockUser = {
  id: number
  username: string
  displayName: string
  avatarUrl: string
  timezone: string
  createdAt: string
}

const initialUser: MockUser = {
  id: 1,
  username: 'admin',
  displayName: '初始管理员',
  avatarUrl: '',
  timezone: 'UTC',
  createdAt: '2026-01-01T00:00:00Z',
}

const regularUser: MockUser = {
  id: 3,
  username: 'member',
  displayName: '普通成员',
  avatarUrl: '',
  timezone: 'Asia/Shanghai',
  createdAt: '2026-02-01T00:00:00Z',
}

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const accountLink = (page: Page) => page.locator('header').getByRole('link', { name: '个人资料' })

async function mockCommon(page: Page, agents = [{ id: 'a1', name: '写作助手' }]) {
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents } }))
  await page.route('**/api/agents/a1', (route) => route.fulfill({ json: { agent: { id: 'a1', name: '写作助手', modelID: 'model' } } }))
  await page.route('**/api/avatars/**', (route) => route.fulfill({ contentType: 'image/png', body: tinyPng }))
  await page.route('**/api/kbs', (route) => route.fulfill({ status: 404, body: '404 page not found' }))
}

async function loginAs(page: Page, user: MockUser, token: string, path = '/preview/') {
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user, token } }))
  await page.goto(path)
  await page.getByLabel('用户名').fill(user.username)
  await page.getByLabel('密码').fill('password123')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(accountLink(page)).toContainText(user.displayName)
}

test('头像、展示名和时区保存后在工作台与对话页一致，刷新后仍保留', async ({ page }) => {
  let current = { ...initialUser }
  await mockCommon(page)
  await page.route('**/api/auth/me', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { user: current } })
    }
    const body = route.request().postDataJSON() as { displayName: string; timezone: string }
    current = { ...current, displayName: body.displayName, timezone: body.timezone }
    return route.fulfill({ json: { user: current } })
  })
  await page.route('**/api/auth/avatar', (route) => {
    expect(route.request().headers()['content-type']).toContain('multipart/form-data')
    current = { ...current, avatarUrl: '/api/avatars/new-avatar.png' }
    return route.fulfill({ json: { avatarUrl: current.avatarUrl } })
  })

  await loginAs(page, current, 'init-token')
  await accountLink(page).click()
  await page.getByLabel('更换头像').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: tinyPng })
  await expect(page.locator('.profile-head img')).toHaveAttribute('src', '/api/avatars/new-avatar.png')
  await page.getByLabel('展示名称').fill('新的名字')
  await page.getByLabel('时区').fill('Asia/Shanghai')
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(page.getByText('资料已保存')).toBeVisible()

  await page.getByRole('link', { name: '工作台' }).click()
  await expect(page.getByRole('heading', { name: '工作台' })).toBeVisible()
  await expect(page.locator('.topbar img')).toHaveAttribute('src', '/api/avatars/new-avatar.png')
  await expect(page.getByRole('region', { name: '当前账号' })).toContainText('新的名字')
  await expect(page.getByRole('region', { name: '当前账号' })).toContainText('Asia/Shanghai')
  await expect(page.locator('.account-card img')).toHaveAttribute('src', '/api/avatars/new-avatar.png')

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '对话' }).click()
  await expect(page.getByRole('heading', { name: '对话预览' })).toBeVisible()
  await expect(page.locator('.topbar img')).toHaveAttribute('src', '/api/avatars/new-avatar.png')
  await expect(accountLink(page)).toContainText('新的名字')
  await expect(page.getByText('时区：Asia/Shanghai')).toBeVisible()

  await page.reload()
  await expect(accountLink(page)).toContainText('新的名字')
  await expect(page.locator('.topbar img')).toHaveAttribute('src', '/api/avatars/new-avatar.png')
  await expect(page.getByText('时区：Asia/Shanghai')).toBeVisible()
})

test('头像或资料保存失败时保留待修改内容并说明原因', async ({ page }) => {
  let avatarAttempts = 0
  await mockCommon(page)
  await page.route('**/api/auth/me', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { user: initialUser } })
    return route.fulfill({ status: 400, json: { error: 'invalid timezone (expect IANA name, e.g. Asia/Shanghai)' } })
  })
  await page.route('**/api/auth/avatar', (route) => {
    avatarAttempts++
    if (avatarAttempts === 1) return route.fulfill({ status: 500, json: { error: '存储空间已满' } })
    return route.fulfill({ json: { avatarUrl: '/api/avatars/retried.png' } })
  })

  await loginAs(page, initialUser, 'init-token', '/preview/#/profile')
  await page.getByLabel('更换头像').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: tinyPng })
  await expect(page.getByRole('region', { name: '头像' }).getByRole('alert')).toHaveText('存储空间已满')
  await expect(page.getByText('portrait.png')).toBeVisible()
  await page.getByRole('button', { name: '重试上传' }).click()
  await expect(page.locator('.profile-head img')).toHaveAttribute('src', '/api/avatars/retried.png')

  await page.getByLabel('展示名称').fill('待保存昵称')
  await page.getByLabel('时区').fill('Mars/Olympus')
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(page.getByRole('region', { name: '基本资料' }).getByRole('alert')).toContainText('invalid timezone')
  await expect(page.getByLabel('展示名称')).toHaveValue('待保存昵称')
  await expect(page.getByLabel('时区')).toHaveValue('Mars/Olympus')
  await expect(accountLink(page)).toContainText(initialUser.displayName)
})

test('改密失败保留原登录且不泄露密码；改密成功切换新凭证并忽略旧请求迟到响应', async ({ page }) => {
  const wrongSecret = 'WrongOldPass!99'
  const newSecret = 'NewStrongPass!88'
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents: [{ id: 'a1', name: '写作助手' }] } }))
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: initialUser } }))
  await page.route('**/api/auth/password', (route) => {
    const body = route.request().postDataJSON() as { oldPassword: string; newPassword: string }
    if (body.oldPassword === wrongSecret) {
      return route.fulfill({ status: 400, json: { error: '旧密码不正确' } })
    }
    return route.fulfill({
      json: { token: 'new-version-token', user: initialUser },
      headers: { 'X-New-Token': 'stale-header-token' },
    })
  })
  await page.addInitScript(() => {
    const fetchAPI = window.fetch.bind(window)
    const sentAuthHeaders: string[] = []
    Object.assign(window, { sentAuthHeaders })
    window.fetch = (url, options) => {
      if (url === '/api/agents') {
        const auth = new Headers(options?.headers).get('authorization') ?? ''
        sentAuthHeaders.push(auth)
        if (auth === 'Bearer old-version-token') {
          return new Promise((resolve) => {
            Object.assign(window, {
              lateAgents: (status: number, tokenHeader: string) => resolve(new Response(
                JSON.stringify(status === 401 ? { error: 'invalid or missing token' } : { agents: [{ id: 'a1', name: '写作助手' }] }),
                { status, headers: tokenHeader ? { 'X-New-Token': tokenHeader } : undefined },
              )),
            })
          })
        }
        return Promise.resolve(new Response(JSON.stringify({ agents: [{ id: 'a1', name: '写作助手' }] })))
      }
      if (url === '/api/users') {
        return new Promise((resolve) => {
          Object.assign(window, {
            lateUsers401: () => resolve(new Response(
              JSON.stringify({ error: 'invalid or missing token' }),
              { status: 401 },
            )),
          })
        })
      }
      return fetchAPI(url, options)
    }
  })

  await loginAs(page, initialUser, 'old-version-token', '/preview/#/profile')
  await page.getByLabel('旧密码').fill(wrongSecret)
  await page.getByLabel('新密码', { exact: true }).fill(newSecret)
  await page.getByLabel('确认新密码').fill('Mismatch!77')
  await page.getByRole('button', { name: '修改密码' }).click()
  await expect(page.getByRole('region', { name: '修改密码' }).getByRole('alert')).toHaveText('两次输入的新密码不一致')

  await page.getByLabel('确认新密码').fill(newSecret)
  await page.getByRole('button', { name: '修改密码' }).click()
  const wrongAlert = page.getByRole('region', { name: '修改密码' }).getByRole('alert')
  await expect(wrongAlert).toHaveText('旧密码不正确')
  const alertText = await wrongAlert.textContent()
  expect(alertText).not.toContain(wrongSecret)
  expect(alertText).not.toContain(newSecret)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBe('old-version-token')

  // 分别切到工作台和用户管理触发携带旧凭证的在途请求，再返回改密
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工作台' }).click()
  await page.waitForFunction(() => 'lateAgents' in window)
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理' }).click()
  await page.waitForFunction(() => 'lateUsers401' in window)
  await accountLink(page).click()

  await page.getByLabel('旧密码').fill('password123')
  await page.getByLabel('新密码', { exact: true }).fill(newSecret)
  await page.getByLabel('确认新密码').fill(newSecret)
  await page.getByRole('button', { name: '修改密码' }).click()
  await expect(page.getByText('密码已修改，其他旧登录凭证已失效')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBe('new-version-token')

  // 改密前的旧请求迟到返回旧 X-New-Token 或 401，不应覆盖新凭证也不应退出登录
  await page.evaluate(() => {
    const win = window as Window & { lateAgents?: (s: number, t: string) => void; lateUsers401?: () => void }
    win.lateAgents!(200, 'stale-late-token')
    win.lateUsers401!()
  })
  await page.waitForTimeout(50)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBe('new-version-token')
  await expect(accountLink(page)).toContainText(initialUser.displayName)

  // 改密后发起的新请求应携带新凭证
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工作台' }).click()
  await expect(page.getByText('写作助手')).toBeVisible()
  const sentHeaders = await page.evaluate(() => (window as Window & { sentAuthHeaders?: string[] }).sentAuthHeaders ?? [])
  expect(sentHeaders).toEqual(['Bearer old-version-token', 'Bearer new-version-token'])
})

test('初始用户可创建和查看普通账号，不切换登录人；新账号可独立登录', async ({ page }) => {
  const createdUsers: MockUser[] = []
  let activeToken = 'init-token'
  let userRequests = 0
  await mockCommon(page)
  await page.route('**/api/users', (route) => {
    userRequests++
    expect(route.request().headers().authorization).toBe('Bearer init-token')
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { users: createdUsers.length ? createdUsers : null } })
    }
    const body = route.request().postDataJSON() as { username: string; password: string }
    if (createdUsers.some((u) => u.username === body.username)) {
      return route.fulfill({ status: 409, json: { error: 'username already exists' } })
    }
    const created: MockUser = {
      id: 3 + createdUsers.length,
      username: body.username,
      displayName: '',
      avatarUrl: '',
      timezone: '',
      createdAt: '2026-12-20T00:00:00Z',
    }
    createdUsers.push(created)
    return route.fulfill({ status: 201, json: { user: created } })
  })

  await loginAs(page, initialUser, activeToken)
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理' }).click()
  await expect(page.getByText('暂无普通账号。')).toBeVisible()

  await page.getByLabel('用户名').fill('newbie')
  await page.getByLabel('密码').fill('NewUser!123')
  await page.getByRole('button', { name: '创建账号' }).click()
  await expect(page.getByText('已创建账号 newbie')).toBeVisible()
  await expect(page.getByRole('region', { name: '普通账号列表' })).toContainText('newbie')
  await expect(accountLink(page)).toContainText(initialUser.displayName)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBe('init-token')

  // 重名失败时保留待修改内容并说明原因
  await page.getByLabel('用户名').fill('newbie')
  await page.getByLabel('密码').fill('AnotherPass!1')
  await page.getByRole('button', { name: '创建账号' }).click()
  await expect(page.getByRole('region', { name: '创建普通账号' }).getByRole('alert')).toHaveText('username already exists')
  await expect(page.getByLabel('用户名')).toHaveValue('newbie')
  await expect(page.getByLabel('密码')).toHaveValue('AnotherPass!1')
  expect(userRequests).toBe(3)

  // 退出后新账号可独立登录
  await page.getByRole('button', { name: '退出登录' }).click()
  activeToken = 'newbie-token'
  await page.unroute('**/api/auth/login')
  await page.route('**/api/auth/login', (route) => {
    const body = route.request().postDataJSON() as { username: string; password: string }
    expect(body).toEqual({ username: 'newbie', password: 'NewUser!123' })
    return route.fulfill({ json: { user: createdUsers[0], token: activeToken } })
  })
  await page.getByLabel('用户名').fill('newbie')
  await page.getByLabel('密码').fill('NewUser!123')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(accountLink(page)).toContainText('newbie')
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理' })).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('无权访问用户管理')
})

test('普通用户没有用户管理入口，直接访问看不到列表且不开放自助注册', async ({ page }) => {
  let hitUsersApi = false
  await mockCommon(page)
  await page.route('**/api/users', (route) => {
    hitUsersApi = true
    return route.fulfill({ status: 403, json: { error: '仅初始用户可查看用户列表' } })
  })

  await page.goto('/preview/#/register')
  await expect(page.getByRole('heading', { name: '登录 Hana' })).toBeVisible()
  await expect(page.getByText(/注册/)).toHaveCount(0)

  await loginAs(page, regularUser, 'regular-token', '/preview/#/users')
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理' })).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('无权访问用户管理')
  await expect(page.getByRole('region', { name: '普通账号列表' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '创建普通账号' })).toHaveCount(0)
  expect(hitUsersApi).toBe(false)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工作台' }).click()
  await expect(page.getByRole('link', { name: '用户管理' })).toHaveCount(0)
})

test('切换账号或退出后，迟到的用户列表与资料修改响应不会污染新会话', async ({ page }) => {
  await mockCommon(page)
  await page.addInitScript(() => {
    const fetchAPI = window.fetch.bind(window)
    window.fetch = (url, options) => {
      if (url === '/api/users') {
        return new Promise((resolve) => {
          Object.assign(window, {
            finishUsers: () => resolve(new Response(
              JSON.stringify({ users: [{ id: 9, username: 'secret-user', displayName: '机密账号', avatarUrl: '', timezone: '' }] }),
              { headers: { 'X-New-Token': 'leaked-admin-token' } },
            )),
          })
        })
      }
      if (url === '/api/auth/password') {
        return new Promise((resolve) => {
          Object.assign(window, {
            finishPassword: () => resolve(new Response(
              JSON.stringify({ token: 'late-password-token', user: { id: 1, username: 'admin', displayName: '初始管理员', avatarUrl: '', timezone: '' } }),
            )),
          })
        })
      }
      return fetchAPI(url, options)
    }
  })

  await loginAs(page, initialUser, 'admin-token', '/preview/#/users')
  await page.waitForFunction(() => 'finishUsers' in window)
  await page.getByRole('button', { name: '退出登录' }).click()

  // 立即登录普通账号，然后放行旧账号的用户列表响应
  await page.unroute('**/api/auth/login')
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user: regularUser, token: 'member-token' } }))
  await page.getByLabel('用户名').fill(regularUser.username)
  await page.getByLabel('密码').fill('password123')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(accountLink(page)).toContainText(regularUser.displayName)
  await page.evaluate(() => (window as Window & { finishUsers?: () => void }).finishUsers!())
  await page.waitForTimeout(50)
  await expect(page.getByText('secret-user')).toHaveCount(0)
  await expect(page.getByText('机密账号')).toHaveCount(0)
  await expect(accountLink(page)).toContainText(regularUser.displayName)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBe('member-token')

  // 改密请求发出后立刻退出，迟到的改密响应不应写回 token
  await accountLink(page).click()
  await page.getByLabel('旧密码').fill('password123')
  await page.getByLabel('新密码', { exact: true }).fill('NewPass!1234')
  await page.getByLabel('确认新密码').fill('NewPass!1234')
  await page.getByRole('button', { name: '修改密码' }).click()
  await page.waitForFunction(() => 'finishPassword' in window)
  await page.getByRole('button', { name: '退出登录' }).click()
  await page.evaluate(() => (window as Window & { finishPassword?: () => void }).finishPassword!())
  await page.waitForTimeout(50)
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBeNull()
})

test('服务端对账号列表返回 403 时清除列表并提示无权访问', async ({ page }) => {
  await mockCommon(page)
  await page.route('**/api/users', (route) => route.fulfill({ status: 403, json: { error: '仅初始用户可查看用户列表' } }))

  await loginAs(page, initialUser, 'init-token', '/preview/#/users')
  await expect(page.getByRole('alert')).toContainText('仅初始用户可查看用户列表')
  await expect(page.getByRole('region', { name: '普通账号列表' })).toHaveCount(0)
})

test('手机宽度下工作台、个人资料与用户管理无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockCommon(page)
  await page.route('**/api/users', (route) => route.fulfill({ json: { users: [regularUser] } }))
  await loginAs(page, initialUser, 'init-token', '/preview/#/workbench')
  for (const link of ['工作台', '个人资料', '用户管理']) {
    if (link === '个人资料') {
      await accountLink(page).click()
    } else {
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: link }).click()
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow, `${link} 页面不应出现横向滚动`).toBe(false)
  }
})
