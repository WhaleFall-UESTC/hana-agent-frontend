import { expect, test } from '@playwright/test'
import { expectStreams, installHub, push, text } from './hub'
import { chooseAgent, history, login, mockWorkspace, row, say, send, settle } from './workspace'

const file = { name: 'report.txt', size: 12, url: '/api/shares/token/report.txt' }
const details = { type: 'share', files: [file] }
const saved = [
  say('user', '生成报告'),
  { ...say('assistant', '先读取再分享'), parts: [
    { type: 'text', content: '先读取' },
    { type: 'thinking', content: '检查来源' },
    { type: 'tool', name: 'read', toolCallId: 'read-1' },
    { type: 'text', content: '再分享' },
    { type: 'tool', name: 'share_files', toolCallId: 'share-1' },
  ] },
  { ...say('tool', '已读取'), name: 'read', toolCallId: 'read-1' },
  { ...say('tool', '已分享'), name: 'share_files', toolCallId: 'share-1', details },
  say('assistant', '报告完成'),
  say('summary', '已生成报告'),
  say('developer', '工作区已更新'),
]

test('正文、思考、工具和下载在直播及历史中的顺序一致', async ({ page }) => {
  await installHub(page)
  let finished = false
  await mockWorkspace(page, [row('s1', 'a1', '报告')], { s1: () => history(finished ? saved : []) })
  await page.route('**/api/shares/token/report.txt', route => route.fulfill({
    body: 'report bytes', headers: { 'Content-Disposition': 'attachment; filename=report.txt' },
  }))
  await login(page)
  await chooseAgent(page, 'a1')
  await send(page, '生成报告')
  await expectStreams(page, ['chat:s1'])
  await text(page, 0, '先读取')
  await push(page, 0, { type: 'thinking_delta', content: '检查来源' })
  await push(page, 0, { type: 'tool_start', name: 'read', toolCallId: 'read-1' })
  await expect(page.getByText('read · 执行中', { exact: true })).toBeVisible()
  await text(page, 0, '再分享')
  await push(page, 0, { type: 'tool_start', name: 'share_files', toolCallId: 'share-1' })
  await push(page, 0, { type: 'tool_end', name: 'share_files', toolCallId: 'share-1', content: '已分享', details })
  await push(page, 0, { type: 'tool_end', name: 'read', toolCallId: 'read-1', content: '已读取' })
  await text(page, 0, '报告完成')
  await push(page, 0, { type: 'summary', content: '已生成报告' })
  await push(page, 0, { type: 'developer', content: '工作区已更新' })
  const check = async () => {
    await expect(page.locator('.turn').first()).toContainText(/先读取.*思考过程.*read · 已完成.*再分享.*share_files · 已完成.*报告完成.*已生成报告.*工作区已更新/s)
    await page.getByText('思考过程', { exact: true }).click()
    await expect(page.getByText('检查来源')).toBeVisible()
    await page.getByText('read · 已完成', { exact: true }).click()
    await expect(page.getByText('已读取', { exact: true })).toBeVisible()
    const link = page.getByRole('link', { name: 'report.txt' })
    await expect(page.getByText('12 B')).toBeVisible()
    const download = page.waitForEvent('download')
    await link.click()
    expect((await download).suggestedFilename()).toBe('report.txt')
  }
  await check()
  finished = true
  await push(page, 0, { type: 'done' })
  await page.reload()
  await check()
})

test('纯图片和不可信 Markdown 在实时与历史中使用同一处理', async ({ page }) => {
  await installHub(page)
  const image = '![图表](/preview/chart.svg)'
  const markdown = '- 条目\n\n```js\nconst answer = 42\n```\n\n[文档](https://example.com) [危险](javascript:alert%281%29)\n\n<script>alert(1)</script><img src=x onerror=alert(1)>'
  await page.route('**/preview/chart.svg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>',
  }))
  await mockWorkspace(page, [row('s1', 'a1', 'Markdown')], {
    s1: call => history(call === 1 ? [] : [say('user', '图片'), say('assistant', image), say('user', '格式'), say('assistant', markdown)]),
  })
  await login(page)
  await chooseAgent(page, 'a1')
  await send(page, '图片')
  await expectStreams(page, ['chat:s1'])
  await text(page, 0, image)
  await expect(page.getByRole('img', { name: '图表' })).toBeVisible()
  await push(page, 0, { type: 'done' })
  await send(page, '格式')
  await expectStreams(page, ['chat:s1', 'chat:s1'])
  await text(page, 1, markdown)
  const check = async () => {
    await expect(page.getByRole('img', { name: '图表' })).toBeVisible()
    await expect(page.locator('.reply li')).toHaveText('条目')
    await expect(page.locator('.reply pre code')).toHaveText('const answer = 42')
    await expect(page.getByRole('link', { name: '文档' })).toHaveAttribute('href', 'https://example.com')
    await expect(page.locator('.reply a').filter({ hasText: '危险' })).toHaveCount(0)
    await expect(page.locator('.reply script, .reply [onerror]')).toHaveCount(0)
  }
  await check()
  await push(page, 1, { type: 'done' })
  await page.reload()
  await check()
})

test('窄屏代码块独立横向滚动，向上查看时增量不拉回底部', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await installHub(page)
  const previous = Array.from({ length: 20 }, (_, i) => [say('user', `问题 ${i}`), say('assistant', `回答 ${i}`)]).flat()
  await mockWorkspace(page, [row('s1', 'a1', '长会话')], { s1: () => history(previous) })
  await login(page)
  await chooseAgent(page, 'a1')
  await send(page, '长代码')
  await expectStreams(page, ['chat:s1'])
  await page.evaluate(() => window.scrollTo(0, 200))
  await settle(page)
  const before = await page.evaluate(() => window.scrollY)
  await text(page, 0, `\`\`\`text\n${'x'.repeat(500)}\n\`\`\``)
  const code = page.locator('.reply pre')
  await expect(code).toHaveCount(1)
  expect(await code.evaluate(node => node.scrollWidth)).toBeGreaterThan(await code.evaluate(node => node.clientWidth))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
})
