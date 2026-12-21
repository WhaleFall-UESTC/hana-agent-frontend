import { expect, test } from '@playwright/test'
import { expectStreams, installHub, push, text } from './hub'
import { chooseAgent, generating, history, login, mockDelete, mockWorkspace, remove, row, say, session, settle } from './workspace'

test('连续切换两个会话，迟到的历史和流式事件不会写进另一个会话', async ({ page }) => {
  await installHub(page)
  const list = [row('s1', 'a1', '会话一', true), row('s2', 'a1', '会话二')]
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let slow = true
  await mockWorkspace(page, list, {
    s1: () => {
      if (!slow) return history([say('user', '一的问题')], true)
      slow = false
      return gate.then(() => history([say('user', '一的问题')], true))
    },
    s2: () => history([say('user', '二的问题')]),
  })
  await login(page)
  await page.getByRole('combobox', { name: '智能体' }).selectOption('a1')
  await session(page, '会话二').click()
  await expect(page.getByText('二的问题')).toBeVisible()
  // 第一个会话的历史现在才到
  const late = page.waitForResponse((response) => response.url().endsWith('/api/sessions/s1/history'))
  release()
  await late
  await settle(page)
  await expect(page.getByText('一的问题')).toHaveCount(0)
  await expect(page.getByText('二的问题')).toBeVisible()
  await expect(generating(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.hub.streams())).toEqual([])

  await session(page, '会话一').click()
  await expectStreams(page, ['live:s1'])
  await text(page, 0, '一的回答')
  await expect(page.getByText('一的回答')).toBeVisible()
  // 流式事件和切换同时发生
  await page.evaluate(() => {
    window.hub.push(0, { type: 'text_delta', content: '的尾巴' })
    ;([...document.querySelectorAll('button')].find((button) => button.textContent === '会话二') as HTMLButtonElement).click()
  })
  await expect(page.getByText('二的问题')).toBeVisible()
  await settle(page)
  await expect(page.getByText('一的回答')).toHaveCount(0)
  await expect(generating(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.hub.cancelled())).toEqual([true])

  // 切回后重新附着，重放的内容接得上
  await session(page, '会话一').click()
  await expectStreams(page, ['live:s1', 'live:s1'])
  await text(page, 1, '一的回答')
  await text(page, 1, '，继续')
  await expect(page.getByText('一的回答，继续')).toBeVisible()
  await expect(page.getByText('二的问题')).toHaveCount(0)
})

test('回到会话时回答刚好结束，以保存的历史为准', async ({ page }) => {
  await installHub(page, 's1')
  await page.addInitScript((value) => localStorage.setItem('hana_workspace', value), JSON.stringify({ agent: 'a1', sessions: { a1: 's1' } }))
  let loads = 0
  await mockWorkspace(page, [row('s1', 'a1', '会话一')], {
    s1: () => (++loads === 1
      ? history([say('user', '一的问题')], true)
      : history([say('user', '一的问题'), say('assistant', '一的回答')])),
  })
  await login(page)
  await expect(page.getByText('一的回答')).toBeVisible()
  await expect(page.getByText('一的问题', { exact: true })).toHaveCount(1)
  await expect(page.locator('.reply')).toHaveCount(1)
  await expect(generating(page)).toHaveCount(0)
  await expect(page.locator('.running-dot')).toHaveCount(0)
  expect(await page.evaluate(() => window.hub.bodies())).toEqual([])
})

test('刷新或切回生成中的会话，先重放已生成的内容再续播', async ({ page }) => {
  await installHub(page)
  const previous = [say('user', '上一个问题'), say('assistant', '上一个回答')]
  let loads = 0
  let running = true
  await mockWorkspace(page, [row('s1', 'a1', '会话一', true), row('s2', 'a1', '会话二')], {
    // 第一次取历史时，本轮的提问还没写进去
    s1: () => history(++loads === 1 ? previous : [...previous, say('user', '一的问题')], running),
    s2: () => history([say('user', '二的问题')]),
  })
  await login(page)
  await chooseAgent(page, 'a1')
  await expectStreams(page, ['live:s1'])
  await text(page, 0, '重放的前半')
  await text(page, 0, '，然后续播')
  await expect(page.getByText('重放的前半，然后续播')).toBeVisible()
  await expect(page.getByText('一的问题')).toBeVisible()
  await expect(page.locator('.turn', { hasText: '一的问题' })).toHaveText(/一的问题\s*重放的前半，然后续播/)
  await expect(page.locator('.turn', { hasText: '上一个问题' })).toHaveText(/上一个问题\s*上一个回答/)
  await expect(generating(page)).toBeVisible()

  await page.reload()
  await expectStreams(page, ['live:s1'])
  await text(page, 0, '重放的前半')
  await expect(page.getByText('重放的前半')).toBeVisible()
  await expect(page.getByText('上一个回答', { exact: true })).toBeVisible()

  await session(page, '会话二').click()
  await expect(page.getByText('二的问题')).toBeVisible()
  await session(page, '会话一').click()
  await expectStreams(page, ['live:s1', 'live:s1'])
  await text(page, 1, '重放的前半')
  await expect(page.getByText('重放的前半')).toBeVisible()
  await expect(page.getByText('二的问题')).toHaveCount(0)
  running = false
  await push(page, 1, { type: 'done' })
  await expect(generating(page)).toHaveCount(0)
})

test('连接中断后自动重连，仍在生成的会话先重放再续播', async ({ page }) => {
  await installHub(page)
  let running = true
  await mockWorkspace(page, [row('s1', 'a1', '会话一', true)], { s1: () => history([say('user', '一的问题')], running) })
  await login(page)
  await chooseAgent(page, 'a1')
  await expectStreams(page, ['live:s1'])
  await text(page, 0, '已经生成')
  await expect(page.getByText('已经生成')).toBeVisible()
  // 断网：直播连接断开，轮询也失败
  await page.evaluate(() => { window.hub.offline(true); window.hub.fail(0) })
  await expect(page.getByText('连接中断，正在重连…')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.hub.refused()), { timeout: 8000 }).toBeGreaterThan(0)
  await page.evaluate(() => window.hub.offline(false))
  await expectStreams(page, ['live:s1', 'live:s1'])
  await expect(page.getByText('连接中断，正在重连…')).toHaveCount(0)
  await text(page, 1, '已经生成')
  await text(page, 1, '，接着续播')
  await expect(page.getByText('已经生成，接着续播')).toBeVisible()
  await expect(page.getByText('已经生成', { exact: true })).toHaveCount(0)
  await expect(page.getByText('一的问题', { exact: true })).toHaveCount(1)
  running = false
  await push(page, 1, { type: 'done' })
  await expect(generating(page)).toHaveCount(0)
})

test('删除生成中的会话前说明影响；删除后列表与当前选择同步', async ({ page }) => {
  await installHub(page)
  const list = [row('s1', 'a1', '会话一', true), row('s2', 'a1', '会话二')]
  await mockWorkspace(page, list, {
    s1: () => history([say('user', '一的问题')], true),
    s2: () => history([say('user', '二的问题')]),
  })
  const dialogs: string[] = []
  let accept = false
  await mockDelete(page, list, dialogs, () => accept)
  await login(page)
  await chooseAgent(page, 'a1')
  await expectStreams(page, ['live:s1'])
  await text(page, 0, '一半的回答')
  await expect(generating(page)).toBeVisible()
  await remove(page, '会话一').click()
  await expect.poll(() => dialogs).toEqual(['删除会话「会话一」？历史记录会一并删除，无法恢复。它正在生成，回答会被停止。'])
  await settle(page)
  await expect(generating(page)).toBeVisible()
  accept = true
  await remove(page, '会话一').click()
  await expect(session(page, '会话一')).toHaveCount(0)
  await expect(page.getByText('二的问题')).toBeVisible()
  await expect(page.getByText('一的问题')).toHaveCount(0)
  await expect(generating(page)).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
