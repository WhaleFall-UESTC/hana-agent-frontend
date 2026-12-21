import { expect, test } from '@playwright/test'
import { chooseAgent, login, mockWorkspace, row, user } from './workspace'

const task = {
  id: 't1', name: '晨间简报', prompt: '汇总今日待办', schedule: '0 9 * * *',
  timezone: 'Asia/Tokyo', enabled: true, nextRunAt: '2026-12-22T00:00:00Z',
  lastRunAt: null as string | null, lastStatus: '', lastError: '',
}
const next = [22, 23, 24].map((day) => `2026-12-${day}T09:00:00+09:00`)

test('预览使用有效时区，修改留空保留原值，非法规则无法保存', async ({ page }) => {
  await mockWorkspace(page, [])
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: { ...user, timezone: 'Asia/Tokyo' } } }))
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { user: { ...user, timezone: 'Asia/Tokyo' }, token: 'token' } }))
  let tasks: (typeof task)[] = []
  await page.route('**/api/agents/a1/tasks', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { tasks } })
    expect(route.request().postDataJSON()).toEqual({ name: task.name, prompt: task.prompt, schedule: task.schedule })
    tasks = [task]
    return route.fulfill({ json: { task } })
  })
  await page.route('**/api/agents/a1/tasks/preview', (route) => {
    const body = route.request().postDataJSON()
    expect(body.timezone).toBe('Asia/Tokyo')
    return body.schedule === 'invalid'
      ? route.fulfill({ status: 400, json: { error: '调度表达式无效' } })
      : route.fulfill({ json: { next } })
  })
  await page.route('**/api/agents/a1/tasks/t1', (route) => {
    expect(route.request().postDataJSON()).not.toHaveProperty('timezone')
    return route.fulfill({ json: { task } })
  })
  await login(page)
  await chooseAgent(page, 'a1')
  await page.getByRole('button', { name: '定时任务', exact: true }).click()
  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByLabel('任务名称').fill(task.name)
  await page.getByLabel('运行指令').fill(task.prompt)
  await page.getByLabel('时间规则').fill('invalid')
  const preview = page.getByRole('button', { name: '预览触发时间' })
  const save = page.getByRole('button', { name: '保存任务' })
  await preview.click()
  await expect(page.getByRole('alert')).toHaveText('调度表达式无效')
  await expect(save).toBeDisabled()
  await page.getByLabel('时间规则').fill(task.schedule)
  await preview.click()
  await expect(page.getByRole('list', { name: '接下来三次触发时间' }).getByRole('listitem')).toHaveCount(3)
  await save.click()
  await page.getByRole('button', { name: '编辑 晨间简报' }).click()
  await page.getByLabel('时区', { exact: true }).clear()
  await preview.click()
  await save.click()
  await expect(save).toHaveCount(0)
})

test('手动运行显示受理与失败，切换智能体重置编辑，删除需要确认', async ({ page }) => {
  await mockWorkspace(page, [row('chat', 'a1', '普通对话')])
  let current: typeof task | null = task
  let run = { status: 'running', error: '', createdAt: task.nextRunAt }
  let accepted = false
  await page.route('**/api/agents/a1/tasks', (route) => route.fulfill({ json: { tasks: current ? [current] : [] } }))
  await page.route('**/api/agents/a2/tasks', (route) => route.fulfill({ json: { tasks: [] } }))
  await page.route('**/api/agents/a1/tasks/t1/run', (route) => {
    current = { ...task, lastRunAt: task.nextRunAt }
    return route.fulfill({ json: { run: { sessionId: 'run-1', status: 'running' } } })
  })
  await page.route('**/api/agents/a1/tasks/t1/runs?limit=1', (route) => route.fulfill({ json: { runs: [run] } }))
  await page.route('**/api/agents/a1/tasks/t1', (route) => {
    if (route.request().method() === 'DELETE') {
      current = null
      return route.fulfill({ json: { deleted: true } })
    }
    current = { ...current!, ...route.request().postDataJSON() }
    return route.fulfill({ json: { task: current } })
  })
  page.on('dialog', (dialog) => {
    expect(dialog.message()).toContain('运行记录也会删除')
    return accepted ? dialog.accept() : dialog.dismiss()
  })
  await login(page)
  await chooseAgent(page, 'a1')
  const open = page.getByRole('button', { name: '定时任务', exact: true })
  await open.click()
  await page.getByRole('button', { name: '立即运行 晨间简报' }).click()
  await expect(page.getByText('运行请求已受理')).toBeVisible()
  await expect(page.getByText('运行中', { exact: true })).toBeVisible()
  current = { ...task, lastStatus: 'failed', lastRunAt: task.nextRunAt, lastError: '模型不可用' }
  run = { ...run, status: 'failed', error: '模型不可用' }
  await page.reload()
  await open.click()
  await expect(page.getByText('失败', { exact: true })).toBeVisible()
  await expect(page.getByText('模型不可用')).toBeVisible()
  await expect(page.getByRole('complementary', { name: '会话列表' }).getByRole('listitem')).toHaveCount(1)
  await page.getByRole('button', { name: '编辑 晨间简报' }).click()
  await chooseAgent(page, 'a2')
  await expect(page.getByText('暂无定时任务')).toBeVisible()
  await expect(page.getByLabel('任务名称')).toHaveCount(0)
  await chooseAgent(page, 'a1')
  await page.getByRole('button', { name: '停用 晨间简报' }).click()
  await expect(page.getByRole('button', { name: '启用 晨间简报' })).toBeEnabled()
  await page.getByRole('button', { name: '启用 晨间简报' }).click()
  const remove = page.getByRole('button', { name: '删除 晨间简报' })
  await remove.click()
  await expect(remove).toBeVisible()
  accepted = true
  await remove.click()
  await expect(page.getByText('暂无定时任务')).toBeVisible()
})
