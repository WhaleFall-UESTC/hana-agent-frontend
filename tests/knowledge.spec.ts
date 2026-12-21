import { expect, test, type Page } from '@playwright/test'

declare const Buffer: { from(value: string): Uint8Array }

const user = { id: 1, username: 'admin', displayName: '初始管理员', avatarUrl: '', timezone: 'UTC', createdAt: '2026-01-01T00:00:00Z' }
const agents = [{ id: 'a1', name: '写作助手' }, { id: 'a2', name: '客服助手' }]
const stamp = '2026-12-20T10:00:00Z'

type KnowledgeBase = { id: string; name: string; description: string; createdAt: string; updatedAt: string }
type Document = { id: string; name: string; size: number; nodes: number; createdAt: string; updatedAt: string }
type ModelConfig = {
  embeddingBaseUrl: string
  embeddingModel: string
  hasEmbeddingKey: boolean
  rerankBaseUrl: string
  rerankModel: string
  rerankWeight: number
  hasRerankKey: boolean
  searchThreshold: number
  hasMineruKey: boolean
}
type Backend = {
  kbs: KnowledgeBase[]
  docs: Map<string, { doc: Document; text: string }[]>
  bindings: Record<string, string[]>
  config: ModelConfig
  // 列出要失败的上传文件名，每失败一次消耗一个
  uploadFailures: string[]
  uploads: string[]
  deletes: string[]
  agentPuts: { agent: string; kbIds: string[] }[]
  modelPuts: Record<string, unknown>[]
  queryError: string
  bindingError: string
  configError: string
  uploadGate: Promise<void> | null
  queryGate: Promise<void> | null
  bindingGate: Promise<void> | null
}

// 用内存状态模拟知识库与智能体绑定接口：检索时返回正文包含检索词的文档
async function mockBackend(page: Page, kbNames: string[] = [], disabled = false): Promise<Backend> {
  const state: Backend = {
    kbs: kbNames.map((name, index) => ({ id: `kb${index + 1}`, name, description: index === 0 ? '安装与排错' : '', createdAt: stamp, updatedAt: stamp })),
    docs: new Map(),
    bindings: { a1: [], a2: [] },
    config: {
      embeddingBaseUrl: '', embeddingModel: '', hasEmbeddingKey: false,
      rerankBaseUrl: '', rerankModel: '', rerankWeight: 1, hasRerankKey: false,
      searchThreshold: 0, hasMineruKey: false,
    },
    uploadFailures: [], uploads: [], deletes: [], agentPuts: [], modelPuts: [],
    queryError: '', bindingError: '', configError: '',
    uploadGate: null, queryGate: null, bindingGate: null,
  }
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user, token: 'token' } }))
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user } }))
  await page.route('**/api/agents', (route) => route.fulfill({ json: { agents } }))
  await page.route(/\/api\/agents\/[^/]+$/, async (route) => {
    const id = route.request().url().split('/').pop()!
    if (route.request().method() === 'PUT') {
      const { kbIds } = route.request().postDataJSON()
      state.agentPuts.push({ agent: id, kbIds })
      if (state.bindingError) return route.fulfill({ status: 500, json: { error: state.bindingError } })
      if (state.bindingGate) await state.bindingGate
      state.bindings[id] = kbIds
    }
    const name = agents.find((agent) => agent.id === id)?.name ?? ''
    return route.fulfill({ json: { agent: { id, name, modelID: 'model', kbIds: state.bindings[id] ?? [] } } })
  })
  await page.route(/\/api\/kbs(?:\/([^?]+))?$/, async (route) => {
    const [, rest] = route.request().url().match(/\/api\/kbs(?:\/([^?]+))?$/)!
    const method = route.request().method()
    if (disabled) return route.fulfill({ status: 404, body: '404 page not found' })
    if (!rest) {
      if (method === 'GET') return route.fulfill({ json: { knowledgeBases: state.kbs } })
      const { name, description } = route.request().postDataJSON()
      if (state.kbs.some((kb) => kb.name === name.trim())) {
        return route.fulfill({ status: 400, json: { error: 'knowledge base name already exists' } })
      }
      const kb = { id: `kb${state.kbs.length + 1}`, name: name.trim(), description: description.trim(), createdAt: stamp, updatedAt: stamp }
      state.kbs = [kb, ...state.kbs]
      return route.fulfill({ json: { knowledgeBase: kb } })
    }
    if (rest === 'models') {
      if (method === 'PUT') {
        const body = route.request().postDataJSON() as Record<string, unknown>
        state.modelPuts.push(body)
        if (state.configError) return route.fulfill({ status: 400, json: { error: state.configError } })
        state.config = {
          embeddingBaseUrl: String(body.embeddingBaseUrl), embeddingModel: String(body.embeddingModel),
          hasEmbeddingKey: state.config.hasEmbeddingKey || Boolean(body.embeddingApiKey),
          rerankBaseUrl: String(body.rerankBaseUrl), rerankModel: String(body.rerankModel),
          rerankWeight: Number(body.rerankWeight), hasRerankKey: state.config.hasRerankKey || Boolean(body.rerankApiKey),
          searchThreshold: Number(body.searchThreshold), hasMineruKey: state.config.hasMineruKey || Boolean(body.mineruApiKey),
        }
      }
      return route.fulfill({ json: { modelConfig: state.config } })
    }
    const [id, action, docId] = rest.split('/')
    const docs = state.docs.get(id) ?? []
    if (!action) {
      if (method === 'DELETE') {
        state.deletes.push(id)
        state.kbs = state.kbs.filter((kb) => kb.id !== id)
        return route.fulfill({ json: { deleted: id } })
      }
      return route.fulfill({ json: { knowledgeBase: state.kbs.find((kb) => kb.id === id), documents: docs.map((item) => item.doc) } })
    }
    if (action === 'documents') {
      if (method === 'DELETE') {
        state.docs.set(id, docs.filter((item) => item.doc.id !== docId))
        return route.fulfill({ json: { deleted: docId } })
      }
      const name = /filename="([^"]+)"/.exec(route.request().postData() ?? '')?.[1] ?? ''
      state.uploads.push(name)
      if (state.uploadGate) await state.uploadGate
      const failed = state.uploadFailures.indexOf(name)
      if (failed >= 0) {
        state.uploadFailures.splice(failed, 1)
        return route.fulfill({ status: 400, json: { error: 'mineru api token 未配置：请在知识库设置页填写自己的 MinerU token' } })
      }
      const doc = { id: `doc-${name}`, name, size: 24, nodes: 3, createdAt: stamp, updatedAt: stamp }
      state.docs.set(id, [{ doc, text: `${name} 的正文` }, ...docs.filter((item) => item.doc.name !== name)])
      return route.fulfill({ json: { document: doc } })
    }
    if (action === 'query') {
      if (state.queryError) return route.fulfill({ status: 500, json: { error: state.queryError } })
      const { query } = route.request().postDataJSON()
      if (state.queryGate) await state.queryGate
      const citations = docs.filter((item) => item.text.includes(query)).map((item, index) => ({
        position: index + 1, score: 0.9, node: { content: item.text, metadata: { source: { name: item.doc.name } } },
      }))
      return route.fulfill({ json: { result: { query, nodes: [], citations, context: '' } } })
    }
    return route.fulfill({ status: 404, body: '' })
  })
  return state
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function login(page: Page, path: string) {
  await page.goto(path)
  await page.getByLabel('用户名').fill(user.username)
  await page.getByLabel('密码').fill('password123')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.locator('.account-link')).toContainText(user.displayName)
}

const kbRow = (page: Page, name: string) => page.getByRole('list', { name: '知识库列表' }).locator('li', { hasText: name })
const docRow = (page: Page, name: string) => page.getByRole('list', { name: '文档列表' }).locator('li', { hasText: name })
const progressRow = (page: Page, name: string) => page.getByRole('list', { name: '处理进度' }).locator('li', { hasText: name })

async function openKnowledgeBase(page: Page, name: string) {
  await kbRow(page, name).getByRole('button', { name: '打开' }).click()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
}

test('知识库服务未启用时说明原因，对话照常可用', async ({ page }) => {
  await mockBackend(page, [], true)
  await login(page, '/preview/#/knowledge')
  await expect(page.getByText('知识库服务未启用：')).toBeVisible()
  await expect(page.getByRole('button', { name: '创建知识库' })).toHaveCount(0)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工作台' }).click()
  await expect(page.getByRole('region', { name: '知识库' }).getByRole('link', { name: '管理知识库' })).toHaveAttribute('href', '#/knowledge')

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '对话' }).click()
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a1')
  await expect(page.getByRole('textbox', { name: '消息' })).toBeEnabled()
  const bar = page.getByRole('region', { name: '知识库' })
  await expect(bar).toContainText('知识库服务未启用')
  await expect(bar.getByRole('link', { name: '管理知识库' })).toHaveAttribute('href', '#/knowledge')
  await expect(bar.getByRole('checkbox')).toHaveCount(0)
})

test('工作台和对话页进入同一套知识库管理，可创建与删除知识库', async ({ page }) => {
  const state = await mockBackend(page, ['产品手册'])
  await login(page, '/preview/#/workbench')
  await page.getByRole('region', { name: '知识库' }).getByRole('link', { name: '管理知识库' }).click()
  await expect(page.getByRole('heading', { name: '知识库', exact: true })).toBeVisible()
  await expect(kbRow(page, '产品手册')).toContainText('安装与排错')

  const create = page.getByRole('region', { name: '新建知识库' })
  await page.getByLabel('名称', { exact: true }).fill('  内部规范  ')
  await page.getByLabel('描述').fill('只限内部查阅')
  await page.getByRole('button', { name: '创建知识库' }).click()
  await expect(kbRow(page, '内部规范')).toContainText('只限内部查阅')
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('')

  await page.getByLabel('名称', { exact: true }).fill('产品手册')
  await page.getByRole('button', { name: '创建知识库' }).click()
  await expect(create.getByRole('alert')).toHaveText('knowledge base name already exists')
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('产品手册')

  await kbRow(page, '产品手册').getByRole('button', { name: '删除知识库 产品手册' }).click()
  await expect(kbRow(page, '产品手册')).toBeVisible()

  let message = ''
  page.once('dialog', (dialog) => { message = dialog.message(); return dialog.accept() })
  await kbRow(page, '产品手册').getByRole('button', { name: '删除知识库 产品手册' }).click()
  await expect(kbRow(page, '产品手册')).toHaveCount(0)
  expect(state.deletes).toEqual(['kb1'])
  expect(message).toContain('产品手册')

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '对话' }).click()
  await page.getByRole('region', { name: '知识库' }).getByRole('link', { name: '管理知识库' }).click()
  await expect(kbRow(page, '内部规范')).toBeVisible()
  await expect(kbRow(page, '产品手册')).toHaveCount(0)
})

test('上传文档显示处理状态和失败原因，失败可重试且不耽误后续文件', async ({ page }) => {
  const state = await mockBackend(page, ['产品手册'])
  state.uploadFailures.push('扫描件.pdf')
  const gate = deferred()
  state.uploadGate = gate.promise
  await login(page, '/preview/#/knowledge')
  await openKnowledgeBase(page, '产品手册')
  await expect(page.getByText('还没有文档')).toBeVisible()

  await page.locator('input[type="file"]').setInputFiles([
    { name: '扫描件.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Hana upload notes') },
  ])
  await expect(progressRow(page, '扫描件.pdf')).toContainText('正在处理')
  await expect(progressRow(page, 'notes.txt')).toContainText('正在处理')
  expect(state.uploads).toEqual(['扫描件.pdf'])

  gate.resolve()
  await expect(progressRow(page, '扫描件.pdf')).toContainText('处理失败：mineru api token 未配置')
  await expect(progressRow(page, 'notes.txt')).toContainText('已入库，切片 3 段')
  await expect(docRow(page, 'notes.txt')).toContainText('3 段')
  await expect(docRow(page, '扫描件.pdf')).toHaveCount(0)

  await progressRow(page, '扫描件.pdf').getByRole('button', { name: '重试' }).click()
  await expect(progressRow(page, '扫描件.pdf')).toContainText('已入库，切片 3 段')
  await expect(docRow(page, '扫描件.pdf')).toBeVisible()
  await expect(progressRow(page, '扫描件.pdf').getByRole('button', { name: '重试' })).toHaveCount(0)
  expect(state.uploads).toEqual(['扫描件.pdf', 'notes.txt', '扫描件.pdf'])
})

test('试搜区分命中、无结果和请求失败，删除文档后不再出现', async ({ page }) => {
  const state = await mockBackend(page, ['产品手册'])
  const doc = (id: string, name: string) => ({ id, name, size: 40, nodes: 2, createdAt: stamp, updatedAt: stamp })
  state.docs.set('kb1', [
    { doc: doc('d1', '电源.txt'), text: '备用电源编号是 ZX-4417，每季度检查一次。' },
    { doc: doc('d2', '食堂.txt'), text: '食堂周三供应牛肉面。' },
  ])
  await login(page, '/preview/#/knowledge')
  await openKnowledgeBase(page, '产品手册')
  const search = page.getByRole('region', { name: '试搜' })
  const input = search.getByRole('textbox', { name: '检索词' })
  const button = search.getByRole('button', { name: '试搜' })
  await expect(search).toContainText('未配置向量模型')
  await expect(input).toBeEnabled()

  const gate = deferred()
  state.queryGate = gate.promise
  await input.fill('备用电源')
  await button.click()
  await expect(search.getByRole('status')).toHaveText('正在检索…')
  await expect(button).toBeDisabled()
  gate.resolve()
  await expect(search).toContainText('电源.txt')
  await expect(search).toContainText('备用电源编号是 ZX-4417，每季度检查一次。')

  await input.fill('午餐吃什么')
  await button.click()
  await expect(search.getByRole('status')).toHaveText('没有找到相关内容。')
  await expect(search).not.toContainText('ZX-4417')

  state.queryError = 'internal error'
  await input.fill('食堂')
  await button.click()
  await expect(search.getByRole('alert')).toHaveText('internal error')
  state.queryError = ''
  await button.click()
  await expect(search).toContainText('食堂周三供应牛肉面。')

  page.once('dialog', (dialog) => dialog.accept())
  await docRow(page, '电源.txt').getByRole('button', { name: '删除文档 电源.txt' }).click()
  await expect(docRow(page, '电源.txt')).toHaveCount(0)
  await expect(search).not.toContainText('食堂周三供应牛肉面。')
  await input.fill('备用电源')
  await button.click()
  await expect(search.getByRole('status')).toHaveText('没有找到相关内容。')
})
