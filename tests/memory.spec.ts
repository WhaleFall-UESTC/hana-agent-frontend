import { expect, test, type Page } from '@playwright/test'

const user = { id: 3, username: 'member', displayName: '普通成员', avatarUrl: '', timezone: '', createdAt: '2026-02-01T00:00:00Z' }

type Entry = { id: number; content: string }
type Target = 'memory' | 'user'
type RecallSettings = { prefetchEnabled: boolean; prefetchMinScore: number; recallMinScore: number; heatBoost: number }
type RecallModels = { baseUrl: string; model: string; hasApiKey: boolean; configured: boolean; recall: RecallSettings }
type Topic = {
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
type Override = Record<string, boolean | number | null>
type AgentDetail = {
  id: string
  name: string
  modelID: string
  models: { id: string; name: string }[]
  memoryEnabled: boolean
  contextSummaryModelId: string
  recallOverride: Override
}

// 可变的假后端：用例按需改状态，或置错误文案模拟失败
type Backend = {
  facts: Record<Target, { entries: Entry[]; limit: number }>
  factError: string
  models: RecallModels
  modelsStatus: number
  modelPuts: Record<string, unknown>[]
  topics: Topic[]
  topicsStatus: number
  forgetStatus: number
  agents: Record<string, AgentDetail>
  agentPuts: { id: string; body: Record<string, unknown> }[]
  agentPutError: string
}

const defaults: RecallSettings = { prefetchEnabled: true, prefetchMinScore: 0.75, recallMinScore: 0.6, heatBoost: 0.1 }
const glmModels = [{ id: 'm1', name: 'GLM-5.3' }, { id: 'm2', name: 'GLM-5.3-Flash' }]

function newBackend(): Backend {
  return {
    facts: {
      memory: { entries: [], limit: 2000 },
      user: { entries: [{ id: 7, content: '习惯用中文交流' }], limit: 2000 },
    },
    factError: '',
    models: { baseUrl: '', model: '', hasApiKey: false, configured: false, recall: defaults },
    modelsStatus: 200,
    modelPuts: [],
    topics: [],
    topicsStatus: 200,
    forgetStatus: 200,
    agents: {
      a1: { id: 'a1', name: '写作助手', modelID: 'm1', models: glmModels, memoryEnabled: true, contextSummaryModelId: '', recallOverride: {} },
      a2: { id: 'a2', name: '翻译助手', modelID: 'm1', models: glmModels.slice(0, 1), memoryEnabled: false, contextSummaryModelId: 'm1', recallOverride: { prefetchMinScore: 0.5 } },
    },
    agentPuts: [],
    agentPutError: '',
  }
}

const topic = (id: number, summary: string, extra: Partial<Topic> = {}): Topic => ({
  id,
  agentId: 'a1',
  summary,
  keywords: ['徒步'],
  pageCount: 3,
  nVisit: 2,
  createdAt: '2026-12-18 09:30',
  forgotten: false,
  heat: 0.42,
  ...extra,
})

async function installBackend(page: Page, backend: Backend) {
  const json = (body: unknown, status = 200) => ({ status, json: body })
  await page.route('**/api/**', (route) => route.fulfill(json({ error: 'unexpected request' }, 500)))
  await page.route('**/api/auth/login', (route) => route.fulfill(json({ user, token: 'member-token' })))
  await page.route('**/api/auth/me', (route) => route.fulfill(json({ user })))
  await page.route('**/api/agents', (route) => route.fulfill(json({
    agents: Object.values(backend.agents).map(({ id, name }) => ({ id, name })),
  })))
  await page.route('**/api/workspaces', (route) => route.fulfill(json({ workspaces: [] })))
  await page.route('**/api/sessions', (route) => route.fulfill(json({ sessions: [] })))
  for (const id of Object.keys(backend.agents)) {
    await page.route(`**/api/agents/${id}`, (route) => {
      const agent = backend.agents[id]
      if (route.request().method() === 'GET') return route.fulfill(json({ agent }))
      const body = route.request().postDataJSON() as Record<string, unknown>
      backend.agentPuts.push({ id, body })
      if (backend.agentPutError) return route.fulfill(json({ error: backend.agentPutError }, 500))
      // 与服务端一致：出现的字段才更新；recallOverride 整体替换，空值即清除覆盖
      if ('memoryEnabled' in body) agent.memoryEnabled = body.memoryEnabled as boolean
      if ('contextSummaryModelId' in body) agent.contextSummaryModelId = body.contextSummaryModelId as string
      if ('recallOverride' in body) {
        agent.recallOverride = Object.fromEntries(Object.entries(body.recallOverride as Override).filter(([, value]) => value !== null))
      }
      return route.fulfill(json({ agent }))
    })
  }
  const factState = (target: Target) => {
    const { entries, limit } = backend.facts[target]
    return { entries, limit, chars: entries.map((entry) => entry.content).join('\n§\n').length }
  }
  await page.route('**/api/memory', (route) => route.fulfill(json({ memory: factState('memory'), user: factState('user') })))
  await page.route(/\/api\/memory\/(memory|user)(\/\d+)?$/, (route) => {
    const [, target, idText] = route.request().url().match(/\/api\/memory\/(memory|user)(?:\/(\d+))?$/)!
    const { entries } = backend.facts[target as Target]
    if (backend.factError) return route.fulfill(json({ error: backend.factError }, 400))
    if (route.request().method() === 'DELETE') {
      backend.facts[target as Target].entries = entries.filter((entry) => entry.id !== Number(idText))
      return route.fulfill(json({ deleted: true }))
    }
    const content = (route.request().postDataJSON() as { content: string }).content
    if (idText) {
      entries.find((entry) => entry.id === Number(idText))!.content = content
      return route.fulfill(json({ entry: { id: Number(idText), content } }))
    }
    const entry = { id: Math.max(0, ...entries.map((item) => item.id)) + 1, content }
    entries.push(entry)
    return route.fulfill(json({ entry }))
  })
  await page.route('**/api/memory/models', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill(json(backend.modelsStatus === 200 ? { models: backend.models } : { error: 'internal error' }, backend.modelsStatus))
    }
    const body = route.request().postDataJSON() as { model: string; baseUrl: string; apiKey: string }
    backend.modelPuts.push(body)
    // 与服务端一致：密钥留空保留原值，地址换到别的主机则清空
    const keepsKey = body.apiKey !== '' || (backend.models.hasApiKey && body.baseUrl === backend.models.baseUrl)
    backend.models = { ...backend.models, model: body.model, baseUrl: body.baseUrl, configured: body.model !== '', hasApiKey: keepsKey }
    return route.fulfill(json({ models: backend.models }))
  })
  await page.route('**/api/memory/episodic/topics', (route) => route.fulfill(
    backend.topicsStatus === 200 ? json({ topics: backend.topics }) : json({ error: 'internal error' }, backend.topicsStatus)))
  await page.route(/\/api\/memory\/episodic\/topics\/\d+$/, (route) => {
    if (backend.forgetStatus !== 200) return route.fulfill(json({ error: 'internal error' }, backend.forgetStatus))
    backend.topics.find((item) => item.id === Number(route.request().url().split('/').at(-1)))!.forgotten = true
    return route.fulfill(json({ forgotten: true }))
  })
}

async function loginAs(page: Page, path = '/preview/') {
  await page.goto(path)
  await page.getByLabel('用户名').fill(user.username)
  await page.getByLabel('密码').fill('password123')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.locator('header').getByRole('link', { name: '个人资料' })).toContainText(user.displayName)
}

async function selectAgent(page: Page, id: string) {
  await page.getByRole('combobox', { name: '智能体' }).selectOption(id)
  await expect(page.getByRole('textbox', { name: '消息' })).toBeEnabled()
}

async function openMemory(page: Page) {
  await page.getByRole('button', { name: '记忆', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

// confirm 弹窗的接受/取消完成后再继续，避免下一次点击撞上仍打开的弹窗
function confirmNext(page: Page, accept: boolean) {
  return page.waitForEvent('dialog').then((dialog) => (accept ? dialog.accept() : dialog.dismiss()))
}

test('笔记与画像支持增改删，工作台与对话页显示一致', async ({ page }) => {
  const backend = newBackend()
  await installBackend(page, backend)
  await loginAs(page, '/preview/#/workbench')
  const notes = page.getByRole('region', { name: '智能体笔记' })
  const profile = page.getByRole('region', { name: '用户画像' })

  await notes.getByRole('textbox', { name: '新条目' }).fill('项目用 Go 写后端')
  await notes.getByRole('button', { name: '添加条目' }).click()
  await expect(notes.getByText('项目用 Go 写后端')).toBeVisible()
  await expect(notes.getByText('已用 10 / 2000 字符')).toBeVisible()

  await profile.getByRole('button', { name: '编辑' }).click()
  await expect(profile.getByRole('textbox', { name: '修改条目' })).toHaveValue('习惯用中文交流')
  await profile.getByRole('textbox', { name: '修改条目' }).fill('习惯中英混排')
  await profile.getByRole('button', { name: '保存修改' }).click()
  await expect(profile.getByText('习惯中英混排')).toBeVisible()
  await expect(profile.getByText('习惯用中文交流')).toHaveCount(0)
  await expect(profile.getByRole('button', { name: '添加条目' })).toBeVisible()

  backend.factError = 'content exceeds the character limit (2000)'
  await notes.getByRole('textbox', { name: '新条目' }).fill('放不下的条目')
  await notes.getByRole('button', { name: '添加条目' }).click()
  await expect(notes.getByRole('alert')).toHaveText('content exceeds the character limit (2000)')
  await expect(notes.getByRole('textbox', { name: '新条目' })).toHaveValue('放不下的条目')
  await expect(notes.getByText('已用 10 / 2000 字符')).toBeVisible()
  backend.factError = ''

  const added = notes.getByRole('listitem').filter({ hasText: '项目用 Go 写后端' })
  const cancelled = confirmNext(page, false)
  await added.getByRole('button', { name: '删除' }).click()
  await cancelled
  await expect(added).toBeVisible()
  const confirmed = confirmNext(page, true)
  await added.getByRole('button', { name: '删除' }).click()
  await confirmed
  await expect(added).toHaveCount(0)
  await expect(notes.getByText('暂无条目。')).toBeVisible()
  await expect(notes.getByText('已用 0 / 2000 字符')).toBeVisible()

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '对话' }).click()
  await selectAgent(page, 'a1')
  const dialog = await openMemory(page)
  await expect(dialog.getByRole('region', { name: '智能体笔记' }).getByText('暂无条目。')).toBeVisible()
  const chatProfile = dialog.getByRole('region', { name: '用户画像' })
  await expect(chatProfile.getByText('习惯中英混排')).toBeVisible()
  const chatDelete = confirmNext(page, true)
  await chatProfile.getByRole('button', { name: '删除' }).click()
  await chatDelete
  await expect(chatProfile.getByText('暂无条目。')).toBeVisible()
  await page.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toHaveCount(0)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工作台' }).click()
  await expect(profile.getByText('暂无条目。')).toBeVisible()
})

test('召回配置区分未配置、加载失败与没有话题，密钥不回显，清空模型即关闭', async ({ page }) => {
  const backend = newBackend()
  await installBackend(page, backend)
  await loginAs(page, '/preview/#/workbench')
  const memory = page.getByRole('region', { name: '记忆', exact: true })
  const recall = memory.getByRole('region', { name: '往日对话召回' })
  const topics = memory.getByRole('region', { name: '往日话题' })

  await expect(recall.getByLabel('Embedding 模型')).toHaveValue('')
  await expect(topics.getByText('尚未配置召回模型')).toBeVisible()
  await expect(topics.getByText('暂无话题。')).toHaveCount(0)

  await recall.getByLabel('Embedding 模型').fill('BAAI/bge-m3')
  await recall.getByLabel('Base URL').fill('https://api.siliconflow.cn/v1')
  await recall.getByLabel('API Key').fill('sk-secret-key-123')
  await recall.getByRole('button', { name: '保存召回配置' }).click()
  await expect(recall.getByRole('status')).toHaveText('召回配置已保存')
  expect(backend.modelPuts).toEqual([{ model: 'BAAI/bge-m3', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'sk-secret-key-123' }])
  await expect(recall.getByLabel('API Key')).toHaveValue('')
  await expect(recall.getByLabel('API Key')).toHaveAttribute('placeholder', '已保存，留空保持不变')
  expect(await page.content()).not.toContain('sk-secret-key-123')
  expect(await page.locator('input').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).not.toContain('sk-secret-key-123')
  await expect(topics.getByText('尚未配置召回模型')).toHaveCount(0)
  await expect(topics.getByText('暂无话题。')).toBeVisible()

  // 刷新后表单回填已保存的地址与模型，密钥输入保持为空
  await page.reload()
  await expect(recall.getByLabel('Embedding 模型')).toHaveValue('BAAI/bge-m3')
  await expect(recall.getByLabel('Base URL')).toHaveValue('https://api.siliconflow.cn/v1')
  await expect(recall.getByLabel('API Key')).toHaveValue('')

  await recall.getByLabel('Embedding 模型').fill('other-model')
  await recall.getByRole('button', { name: '保存召回配置' }).click()
  await expect(recall.getByRole('status')).toHaveText('召回配置已保存')
  expect(backend.modelPuts.at(-1)).toEqual({ model: 'other-model', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: '' })

  await recall.getByLabel('Embedding 模型').fill('')
  await recall.getByRole('button', { name: '保存召回配置' }).click()
  await expect(recall.getByRole('status')).toHaveText('召回已关闭')
  await expect(topics.getByText('尚未配置召回模型')).toBeVisible()

  backend.topicsStatus = 500
  await page.reload()
  await expect(topics.getByRole('alert')).toContainText('无法加载话题：internal error')
  await expect(topics.getByText('尚未配置召回模型')).toHaveCount(0)
  backend.topicsStatus = 200
  await topics.getByRole('button', { name: '重试' }).click()
  await expect(topics.getByText('尚未配置召回模型')).toBeVisible()

  backend.modelsStatus = 500
  await page.reload()
  await expect(recall.getByRole('alert')).toContainText('internal error')
  await expect(recall.getByLabel('Embedding 模型')).toHaveCount(0)
  backend.modelsStatus = 200
  await recall.getByRole('button', { name: '重试' }).click()
  await expect(recall.getByLabel('Embedding 模型')).toHaveValue('')
})

test('查看话题摘要，确认后遗忘所选话题；刷新后不再出现，其余话题保留', async ({ page }) => {
  const backend = newBackend()
  backend.models = { ...backend.models, model: 'BAAI/bge-m3', baseUrl: 'https://api.siliconflow.cn/v1', hasApiKey: true, configured: true }
  backend.topics = [
    topic(1, '讨论过 Go 的错误处理约定', { lastVisitAt: '2026-12-19 20:10', keywords: null }),
    topic(2, '周末去爬山'),
    topic(3, '早就聊完的旧话题', { forgotten: true }),
  ]
  await installBackend(page, backend)
  await loginAs(page, '/preview/#/workbench')
  const topics = page.getByRole('region', { name: '往日话题' })
  const hiking = topics.getByRole('listitem').filter({ hasText: '周末去爬山' })
  const goTopic = topics.getByRole('listitem').filter({ hasText: '讨论过 Go 的错误处理约定' })

  await expect(topics.getByRole('listitem')).toHaveCount(2)
  await expect(topics.getByText('早就聊完的旧话题')).toHaveCount(0)
  await expect(topics.getByText('暂无话题。')).toHaveCount(0)
  await expect(hiking).toContainText('3 轮 · 想起 2 次 · 热度 0.42 · 始于 2026-12-18 09:30 · 徒步')
  await expect(goTopic).toContainText('上次想起 2026-12-19 20:10')

  const cancelled = confirmNext(page, false)
  await hiking.getByRole('button', { name: '遗忘' }).click()
  await cancelled
  await expect(hiking).toBeVisible()

  backend.forgetStatus = 500
  const failed = confirmNext(page, true)
  await hiking.getByRole('button', { name: '遗忘' }).click()
  await failed
  await expect(topics.getByRole('alert')).toHaveText('internal error')
  await expect(hiking).toBeVisible()

  backend.forgetStatus = 200
  const confirmed = confirmNext(page, true)
  await hiking.getByRole('button', { name: '遗忘' }).click()
  await confirmed
  await expect(topics.getByRole('alert')).toHaveCount(0)
  await expect(topics.getByRole('status')).toHaveText('话题已遗忘')
  await expect(hiking).toHaveCount(0)
  await expect(goTopic).toBeVisible()
  expect(backend.topics.map(({ id, forgotten }) => [id, forgotten])).toEqual([[1, false], [2, true], [3, true]])

  await page.reload()
  await expect(goTopic).toBeVisible()
  await expect(topics.getByText('周末去爬山')).toHaveCount(0)
  await expect(topics.getByRole('listitem')).toHaveCount(1)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '对话' }).click()
  await selectAgent(page, 'a1')
  const dialog = await openMemory(page)
  const chatTopics = dialog.getByRole('region', { name: '往日话题' })
  await expect(chatTopics.getByText('讨论过 Go 的错误处理约定')).toBeVisible()
  const forgetFromChat = confirmNext(page, true)
  await chatTopics.getByRole('button', { name: '遗忘' }).click()
  await forgetFromChat
  await expect(chatTopics.getByText('暂无话题。')).toBeVisible()
})

test('当前智能体可设置记忆开关、召回覆盖与摘要模型；清除覆盖后跟随默认，其他智能体不受影响', async ({ page }) => {
  const backend = newBackend()
  await installBackend(page, backend)
  await loginAs(page)
  await selectAgent(page, 'a1')
  const dialog = await openMemory(page)
  const current = dialog.getByRole('region', { name: '当前智能体' })
  await expect(current.getByRole('heading')).toHaveText('当前智能体：写作助手')

  await expect(current.getByLabel('接入记忆系统')).toBeChecked()
  await expect(current.getByRole('combobox', { name: '自动召回' })).toHaveValue('follow')
  await expect(current.getByLabel('自动召回门槛')).toHaveValue('')
  await expect(current.getByLabel('自动召回门槛')).toHaveAttribute('placeholder', '跟随默认 0.75')
  await expect(current.getByLabel('recall 工具门槛')).toHaveAttribute('placeholder', '跟随默认 0.6')
  await expect(current.getByLabel('热度权重')).toHaveAttribute('placeholder', '跟随默认 0.1')
  await expect(current.getByRole('combobox', { name: '摘要模型' })).toHaveValue('')

  backend.agentPutError = 'internal error'
  await current.getByLabel('接入记忆系统').uncheck()
  await expect(current.getByRole('alert')).toHaveText('internal error')
  await expect(current.getByLabel('接入记忆系统')).toBeChecked()
  backend.agentPutError = ''
  await current.getByLabel('接入记忆系统').uncheck()
  await expect(current.getByRole('alert')).toHaveCount(0)
  await expect(current.getByRole('status')).toHaveText('已断开记忆系统，下一轮生效')
  // 两次都只提交记忆开关这一个字段
  expect(backend.agentPuts).toEqual([
    { id: 'a1', body: { memoryEnabled: false } },
    { id: 'a1', body: { memoryEnabled: false } },
  ])

  await current.getByRole('combobox', { name: '自动召回' }).selectOption('off')
  await current.getByLabel('自动召回门槛').fill('0.9')
  await current.getByLabel('recall 工具门槛').fill('0.7')
  await current.getByLabel('热度权重').fill('0.2')
  await current.getByRole('button', { name: '保存调优' }).click()
  await expect(current.getByRole('status')).toHaveText('召回调优已保存')
  expect(backend.agentPuts.at(-1)).toEqual({
    id: 'a1',
    body: { recallOverride: { prefetchEnabled: false, prefetchMinScore: 0.9, recallMinScore: 0.7, heatBoost: 0.2 } },
  })

  await current.getByRole('combobox', { name: '摘要模型' }).selectOption('m2')
  await expect(current.getByRole('status')).toHaveText('摘要模型已保存')
  expect(backend.agentPuts.at(-1)).toEqual({ id: 'a1', body: { contextSummaryModelId: 'm2' } })

  await page.getByRole('button', { name: '关闭' }).click()
  await selectAgent(page, 'a2')
  await openMemory(page)
  await expect(current.getByRole('heading')).toHaveText('当前智能体：翻译助手')
  await expect(current.getByLabel('接入记忆系统')).not.toBeChecked()
  await expect(current.getByRole('combobox', { name: '自动召回' })).toHaveValue('follow')
  await expect(current.getByLabel('自动召回门槛')).toHaveValue('0.5')
  await expect(current.getByLabel('recall 工具门槛')).toHaveValue('')
  await expect(current.getByLabel('热度权重')).toHaveValue('')
  await expect(current.getByRole('combobox', { name: '摘要模型' })).toHaveValue('m1')
  await page.getByRole('button', { name: '关闭' }).click()

  await selectAgent(page, 'a1')
  await openMemory(page)
  await expect(current.getByLabel('接入记忆系统')).not.toBeChecked()
  await expect(current.getByRole('combobox', { name: '自动召回' })).toHaveValue('off')
  await expect(current.getByLabel('自动召回门槛')).toHaveValue('0.9')
  await expect(current.getByLabel('recall 工具门槛')).toHaveValue('0.7')
  await expect(current.getByLabel('热度权重')).toHaveValue('0.2')
  await expect(current.getByRole('combobox', { name: '摘要模型' })).toHaveValue('m2')

  // 留空并选回“跟随默认”即清除该两项覆盖，其余覆盖保留
  await current.getByLabel('自动召回门槛').fill('')
  await current.getByRole('combobox', { name: '自动召回' }).selectOption('follow')
  await current.getByRole('button', { name: '保存调优' }).click()
  await expect(current.getByRole('status')).toHaveText('召回调优已保存')
  expect(backend.agentPuts.at(-1)?.body).toEqual({
    recallOverride: { prefetchEnabled: null, prefetchMinScore: null, recallMinScore: 0.7, heatBoost: 0.2 },
  })
  await expect(current.getByLabel('自动召回门槛')).toHaveAttribute('placeholder', '跟随默认 0.75')
  await expect(current.getByRole('combobox', { name: '自动召回' })).toHaveValue('follow')

  await page.getByRole('button', { name: '关闭' }).click()
  await selectAgent(page, 'a2')
  await openMemory(page)
  await expect(current.getByLabel('接入记忆系统')).not.toBeChecked()
  await expect(current.getByLabel('自动召回门槛')).toHaveValue('0.5')
  await expect(current.getByRole('combobox', { name: '摘要模型' })).toHaveValue('m1')
  expect(backend.agentPuts.filter((put) => put.id === 'a2')).toEqual([])
})

test('对话中收到召回事件时显示本轮命中数量，召回原文不进入用户消息', async ({ page }) => {
  const backend = newBackend()
  await installBackend(page, backend)
  const sse = (events: string[]) => events.map((event) => `data: ${event}\n\n`).join('')
  const replies = [
    sse(['{"type":"memory_recall","count":3}', '{"type":"text_delta","content":"你上次说过周末去爬山。"}', '{"type":"done"}']),
    sse(['{"type":"text_delta","content":"好的。"}', '{"type":"done"}']),
  ]
  const sends: string[] = []
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { session: { id: 's1' } } }))
  await page.route('**/api/sessions/s1/chat', (route) => {
    sends.push(route.request().postDataJSON().message)
    return route.fulfill({ contentType: 'text/event-stream', body: replies[sends.length - 1] })
  })
  await loginAs(page)
  await selectAgent(page, 'a1')
  const composer = page.getByRole('textbox', { name: '消息' })

  await composer.fill('我周末适合做什么？')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByText('想起了 3 条往日对话')).toBeVisible()
  await expect(page.getByText('你上次说过周末去爬山。')).toBeVisible()
  await expect(page.locator('.prompt')).toHaveText(['我周末适合做什么？'])
  await expect(page.getByText('<past_conversations>')).toHaveCount(0)

  await composer.fill('换个建议')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByText('好的。')).toBeVisible()
  await expect(page.getByText('想起了 3 条往日对话')).toHaveCount(1)
  await expect(page.locator('.turn').last().getByText(/想起了/)).toHaveCount(0)
  await expect(page.locator('.prompt')).toHaveText(['我周末适合做什么？', '换个建议'])
  expect(sends).toEqual(['我周末适合做什么？', '换个建议'])
})

test('记忆接口返回 401 时结束登录，弹窗与记忆内容一并清除', async ({ page }) => {
  const backend = newBackend()
  backend.topics = [topic(1, '只有登录后可见的话题')]
  await installBackend(page, backend)
  await loginAs(page)
  await selectAgent(page, 'a1')
  const dialog = await openMemory(page)
  await expect(dialog.getByText('只有登录后可见的话题')).toBeVisible()
  await page.getByRole('button', { name: '关闭' }).click()

  backend.topicsStatus = 401
  await page.getByRole('button', { name: '记忆', exact: true }).click()
  await expect(page.getByText('登录已过期，请重新登录')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('只有登录后可见的话题')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('hana_token'))).toBeNull()
})

test('手机宽度下工作台记忆面板与记忆弹窗无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const backend = newBackend()
  backend.facts.memory.entries.push({ id: 1, content: '这是一条很长很长很长很长很长很长很长很长很长很长很长很长很长的智能体笔记WithoutAnySpacesToWrap' })
  backend.models = { ...backend.models, model: 'BAAI/bge-m3', configured: true, hasApiKey: true }
  backend.topics = [topic(1, '一篇没有空格的超长英文摘要'.repeat(12) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(8))]
  await installBackend(page, backend)
  await loginAs(page, '/preview/#/workbench')
  await expect(page.getByRole('region', { name: '往日话题' }).getByRole('listitem')).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), '工作台不应出现横向滚动').toBe(false)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '对话' }).click()
  await selectAgent(page, 'a1')
  const dialog = await openMemory(page)
  await expect(dialog.getByRole('region', { name: '往日话题' }).getByRole('listitem')).toHaveCount(1)
  const overflow = await dialog.evaluate((element) => element.scrollWidth > element.clientWidth)
  expect(overflow, '记忆弹窗不应出现横向滚动').toBe(false)
})
