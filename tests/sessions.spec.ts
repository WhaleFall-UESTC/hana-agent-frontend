import { expect, test } from '@playwright/test'
import { history, login, mockDelete, mockWorkspace, remove, row, say, session, settle } from './workspace'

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
