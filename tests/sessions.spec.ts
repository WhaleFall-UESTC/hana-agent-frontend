import { expect, test } from '@playwright/test'
import { expectBodies, expectStreams, installHub, push, text } from './hub'
import { chooseAgent, generating, history, login, mockDelete, mockWorkspace, remove, row, say, send, session, settle } from './workspace'

test('会话列表只列当前智能体的会话；刷新恢复选择；确认后删除当前会话并切到可用会话', async ({ page }) => {
  const list = [row('s1', 'a1', '会话一'), row('s2', 'a1', '会话二'), row('s3', 'a2', '别家会话')]
  await mockWorkspace(page, list, {
    s1: () => history([say('user', '一的问题'), say('assistant', '一的回答')]),
    s2: () => history([say('user', '二的问题')]),
  })
  const dialogs: string[] = []
  let accept = false
  await mockDelete(page, list, dialogs, () => accept)
  await login(page)
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a1')
  await expect(session(page, '会话一')).toBeVisible()
  await expect(session(page, '会话二')).toBeVisible()
  await expect(page.getByText('别家会话')).toHaveCount(0)
  // 默认选中最近的会话
  await expect(page.getByText('一的问题')).toBeVisible()
  await session(page, '会话二').click()
  await expect(page.getByText('二的问题')).toBeVisible()
  await page.reload()
  await expect(page.getByText('二的问题')).toBeVisible()
  await expect(page.getByRole('combobox', { name: '智能体' })).toHaveValue('a1')

  await remove(page, '会话二').click()
  await expect.poll(() => dialogs).toHaveLength(1)
  await settle(page)
  expect(list.map((item) => item.id)).toEqual(['s1', 's2', 's3'])
  accept = true
  await remove(page, '会话二').click()
  await expect(session(page, '会话二')).toHaveCount(0)
  await expect(page.getByText('一的问题')).toBeVisible()
  await expect(page.getByText('二的问题')).toHaveCount(0)
})

test('记住的会话已删除时改选可用会话', async ({ page }) => {
  await page.addInitScript((value) => localStorage.setItem('hana_workspace', value), JSON.stringify({ agent: 'a1', sessions: { a1: 'gone' } }))
  await mockWorkspace(page, [row('s1', 'a1', '会话一')], { s1: () => history([say('user', '一的问题')]) })
  await login(page)
  await expect(page.getByText('一的问题')).toBeVisible()
})

test('停止会中断当前回答，之后还能继续发送', async ({ page }) => {
  await installHub(page)
  const stopped: string[] = []
  await page.route('**/api/sessions/*/stop', (route) => {
    stopped.push(route.request().url())
    return route.fulfill({ json: { stopped: true } })
  })
  await mockWorkspace(page, [])
  await login(page)
  await chooseAgent(page, 'a1')
  await send(page, '第一问')
  await expectStreams(page, ['chat:s1'])
  await text(page, 0, '第一答')
  await expect(generating(page)).toBeVisible()
  await expect(page.locator('.sessions li.active .running-dot')).toBeVisible()
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect.poll(() => stopped).toEqual([expect.stringContaining('/api/sessions/s1/stop')])
  await push(page, 0, { type: 'aborted' })
  await expect(page.getByText('已中断')).toBeVisible()
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  await send(page, '第二问')
  await expectStreams(page, ['chat:s1', 'chat:s1'])
  await expectBodies(page, [{ message: '第一问', mode: 'queue' }, { message: '第二问', mode: 'queue' }])
  await text(page, 1, '第二答')
  await push(page, 1, { type: 'done' })
  await expect(page.getByText('第二答')).toBeVisible()
  await expect(generating(page)).toHaveCount(0)
  await expect(page.getByText('第一问', { exact: true })).toHaveCount(1)
  await expect(page.getByText('第一答')).toBeVisible()
  await expect(page.locator('.running-dot')).toHaveCount(0)
})

test('生成中追问会打断当前回答，旧轮随后中止', async ({ page }) => {
  await installHub(page)
  await mockWorkspace(page, [])
  await login(page)
  await chooseAgent(page, 'a1')
  await send(page, '第一问')
  await expectStreams(page, ['chat:s1'])
  await text(page, 0, '第一答')
  await expect(generating(page)).toBeVisible()
  await send(page, '追问', '打断并发送')
  await expectStreams(page, ['chat:s1', 'chat:s1'])
  await expectBodies(page, [{ message: '第一问', mode: 'queue' }, { message: '追问', mode: 'preempt' }])
  // 旧轮迟到的正文与中止
  await text(page, 0, '的尾巴')
  await push(page, 0, { type: 'aborted' })
  await expect(page.getByText('已中断')).toBeVisible()
  await expect(page.getByText('第一答的尾巴')).toBeVisible()
  await expect(generating(page)).toBeVisible()
  await text(page, 1, '追问的回答')
  await expect(page.getByText('追问的回答')).toBeVisible()
  await push(page, 1, { type: 'done' })
  await expect(generating(page)).toHaveCount(0)
  await expect(page.getByText('追问', { exact: true })).toHaveCount(1)
  await expect(page.getByText('已中断')).toHaveCount(1)
})

test('插队后旧轮恰好正常结束，它的结束事件不会结束新回答', async ({ page }) => {
  await installHub(page)
  await mockWorkspace(page, [])
  await login(page)
  await chooseAgent(page, 'a1')
  await send(page, '第一问')
  await expectStreams(page, ['chat:s1'])
  await send(page, '追问', '打断并发送')
  await expectStreams(page, ['chat:s1', 'chat:s1'])
  await text(page, 0, '第一答写完了')
  await push(page, 0, { type: 'done' })
  await settle(page)
  await expect(page.getByText('已中断')).toHaveCount(0)
  await expect(generating(page)).toBeVisible()
  await text(page, 1, '追问的回答')
  await expect(page.getByText('追问的回答')).toBeVisible()
  await push(page, 1, { type: 'done' })
  await expect(generating(page)).toHaveCount(0)
  await expect(page.getByText('第一答写完了')).toBeVisible()
  await expect(page.getByText('追问', { exact: true })).toHaveCount(1)
})
