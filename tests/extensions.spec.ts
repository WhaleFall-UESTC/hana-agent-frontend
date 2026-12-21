import { expect, test } from '@playwright/test'
import { chooseAgent, login, mockWorkspace, row } from './workspace'

const skill = { ID: 'skill-1', Name: 'summarize', Description: '总结', Scope: 'agent', Content: '只输出一段' }

test('导入失败保留技能，所选技能随原草稿发送', async ({ page }) => {
  await mockWorkspace(page, [row('s1', 'a1', '对话')])
  await page.route('**/api/agents/a1/skills', route => route.fulfill({ json: { skills: [skill] } }))
  await page.route('**/api/agents/a1/skills/upload-zip', route => route.fulfill({ status: 400, json: { error: 'ZIP 缺少 SKILL.md' } }))
  await page.route('**/api/sessions/s1/chat', route => route.fulfill({
    contentType: 'text/event-stream', body: 'data: {"type":"done"}\n\n',
  }))
  await login(page)
  await chooseAgent(page, 'a1')
  await page.getByRole('button', { name: '技能管理' }).click()
  await page.getByLabel('导入技能').evaluate((input: HTMLInputElement) => {
    const data = new DataTransfer()
    data.items.add(new File(['broken'], 'invalid.zip', { type: 'application/zip' }))
    input.files = data.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.getByRole('alert')).toHaveText('ZIP 缺少 SKILL.md')
  await expect(page.getByText('summarize', { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('请总结这段文字')
  await page.getByRole('button', { name: '插入技能' }).click()
  await page.getByLabel('选择技能').selectOption('summarize')
  const sent = page.waitForRequest('**/api/sessions/s1/chat')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  expect((await sent).postDataJSON().message).toBe('请总结这段文字 @skill:summarize')
})

test('MCP 工作区状态可见，切换智能体丢弃旧编辑并刷新技能', async ({ page }) => {
  await mockWorkspace(page, [row('s1', 'a1', '对话'), row('s2', 'a2', '对话')])
  await page.route('**/api/agents/a1/mcp', route => route.fulfill({ json: {
    servers: [{ id: 'm1', name: 'sandbox', type: 'stdio', command: 'node', args: [], env: { TOKEN: '********' } }],
    statuses: [{ name: 'sandbox', state: 'needs_workspace', hint: '请绑定工作区' }],
  } }))
  await page.route('**/api/agents/a2/mcp', route => route.fulfill({ json: { servers: [], statuses: [] } }))
  await page.route('**/api/agents/a1/skills', route => route.fulfill({ json: { skills: [skill] } }))
  await page.route('**/api/agents/a2/skills', route => route.fulfill({ json: { skills: [{ ...skill, Name: 'format' }] } }))
  await login(page)
  await chooseAgent(page, 'a1')
  await page.getByRole('button', { name: '插入技能' }).click()
  await expect(page.getByRole('option', { name: 'summarize' })).toBeAttached()
  await page.getByRole('button', { name: 'MCP 管理' }).click()
  await expect(page.getByText('缺少工作区')).toBeVisible()
  await expect(page.getByText('请绑定工作区')).toBeVisible()
  await page.getByRole('button', { name: '编辑 sandbox' }).click()
  await page.getByLabel('命令', { exact: true }).fill('未保存的命令')
  await chooseAgent(page, 'a2')
  await expect(page.getByLabel('命令', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '插入技能' }).click()
  await expect(page.getByRole('option', { name: 'format' })).toBeAttached()
  await expect(page.getByRole('option', { name: 'summarize' })).toHaveCount(0)
})

test('保存 MCP 配置时回传掩码，连接成功后展示工具', async ({ page }) => {
  await mockWorkspace(page, [row('s1', 'a1', '对话')])
  const server = { id: 'm1', name: 'echo', type: 'http', url: 'http://localhost:9010/mcp', headers: { Authorization: 'abc****' } }
  await page.route('**/api/agents/a1/mcp', route => route.fulfill({ json: {
    servers: [server],
    statuses: [{ name: 'echo', state: 'connected', tools: ['echo_echo'] }],
  } }))
  await page.route('**/api/agents/a1/mcp/m1', route => route.fulfill({ json: { server } }))
  await login(page)
  await chooseAgent(page, 'a1')
  await page.getByRole('button', { name: 'MCP 管理' }).click()
  await expect(page.getByText('已连接')).toBeVisible()
  await expect(page.getByText('echo_echo')).toBeVisible()
  await page.getByRole('button', { name: '编辑 echo' }).click()
  await expect(page.getByLabel('值', { exact: true })).toHaveAttribute('type', 'password')
  await page.getByLabel('URL').fill('http://localhost:9011/mcp')
  const updated = page.waitForRequest('**/api/agents/a1/mcp/m1')
  await page.getByRole('button', { name: '保存 MCP 配置' }).click()
  expect((await updated).postDataJSON()).toMatchObject({
    type: 'http', url: 'http://localhost:9011/mcp', headers: { Authorization: 'abc****' },
  })
  await expect(page.getByText('echo_echo')).toBeVisible()
})
