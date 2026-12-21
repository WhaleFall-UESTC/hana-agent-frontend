import { useEffect, useState } from 'react'
import { api, errorMessage, type Auth } from './api'
import { formatTaskTime, TaskEditor, type Task } from './task-editor'

const statusLabels: Record<string, string> = { running: '运行中', ok: '已完成', failed: '失败', timeout: '超时' }
type Run = { createdAt: string; status: string; error: string }

export function AgentTasks({ auth, agentId, timezone }: { auth: Auth; agentId: string; timezone: string }) {
  const path = `/api/agents/${encodeURIComponent(agentId)}/tasks`
  const [tasks, setTasks] = useState<Task[] | null>(null)
  const [editor, setEditor] = useState<{ task: Task | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [listError, setListError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const refresh = () => setRevision((value) => value + 1)

  useEffect(() => {
    if (busy) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const { tasks } = await api<{ tasks: Task[] }>(path, {}, auth)
        if (!current) return
        // 任务摘要在运行结束后才更新状态，运行中以最新的运行记录为准
        const latest = await Promise.all(tasks.map(async (task) => {
          if (!task.lastRunAt) return task
          const { runs } = await api<{ runs: Run[] }>(`${path}/${encodeURIComponent(task.id)}/runs?limit=1`, {}, auth)
          const run = runs[0]
          return run ? { ...task, lastRunAt: run.createdAt, lastStatus: run.status, lastError: run.error } : task
        }))
        if (!current) return
        setTasks(latest)
        setListError('')
        if (latest.some((task) => task.lastStatus === 'running')) timer = setTimeout(load, 2000)
      } catch (error) {
        if (current && !auth.signal.aborted) setListError(errorMessage(error))
      }
    }
    void load()
    return () => { current = false; clearTimeout(timer) }
  }, [path, auth, revision, busy])

  async function act(task: Task, action: 'toggle' | 'run' | 'delete') {
    if (action === 'delete' && !window.confirm(`删除「${task.name}」？运行记录也会删除。`)) return
    const url = `${path}/${encodeURIComponent(task.id)}`
    setBusy(true)
    setActionError('')
    setNotice('')
    try {
      if (action === 'toggle') await api(url, { method: 'PUT', body: JSON.stringify({ enabled: !task.enabled }) }, auth)
      if (action === 'delete') await api(url, { method: 'DELETE' }, auth)
      if (action === 'run') {
        await api(`${url}/run`, { method: 'POST' }, auth)
        setNotice('运行请求已受理')
      }
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setBusy(false)
      refresh()
    }
  }

  return <section className="panel" aria-label="定时任务">
    <div className="inline-row">
      <h2>定时任务</h2>
      <button type="button" className="quiet" disabled={busy || !!editor || !tasks} onClick={() => setEditor({ task: null })}>新建任务</button>
      <button type="button" className="quiet" disabled={busy} onClick={refresh}>刷新任务</button>
    </div>
    {listError && <p role="alert" className="error">{listError}</p>}
    {actionError && <p role="alert" className="error">{actionError}</p>}
    {notice && <p role="status">{notice}</p>}
    {!tasks && !listError && <p role="status">正在加载定时任务…</p>}
    {tasks?.length === 0 && <p>暂无定时任务</p>}
    {tasks?.map((task) => <article key={task.id} className="panel">
      <div className="inline-row">
        <strong className="item-title">{task.name}</strong>
        <span>{task.enabled ? '已启用' : '已停用'}</span>
      </div>
      <div className="inline-row muted-meta">
        <span>规则 <code>{task.schedule}</code></span>
        <span>时区 {task.timezone || '服务器时区'}</span>
        <span>下次运行 {task.nextRunAt ? <time dateTime={task.nextRunAt}>{formatTaskTime(task.nextRunAt, task.timezone)}</time> : '—'}</span>
      </div>
      <div className="inline-row muted-meta">
        <span>上次运行 {task.lastRunAt ? <time dateTime={task.lastRunAt}>{formatTaskTime(task.lastRunAt, task.timezone)}</time> : '—'}</span>
        <span>{statusLabels[task.lastStatus] ?? (task.lastStatus || '尚未运行')}</span>
      </div>
      {task.lastError && <p className="error">{task.lastError}</p>}
      <div className="form-actions">
        <button type="button" className="quiet" aria-label={`编辑 ${task.name}`} disabled={busy || !!editor} onClick={() => setEditor({ task })}>编辑</button>
        <button type="button" className="quiet" aria-label={`${task.enabled ? '停用' : '启用'} ${task.name}`} disabled={busy || !!editor} onClick={() => void act(task, 'toggle')}>{task.enabled ? '停用' : '启用'}</button>
        <button type="button" className="quiet" aria-label={`立即运行 ${task.name}`} disabled={busy || !!editor || task.lastStatus === 'running'} onClick={() => void act(task, 'run')}>立即运行</button>
        <button type="button" className="quiet" aria-label={`删除 ${task.name}`} disabled={busy || !!editor} onClick={() => void act(task, 'delete')}>删除</button>
      </div>
    </article>)}
    {editor && <TaskEditor auth={auth} path={path} task={editor.task} personalTimezone={timezone}
      onClose={() => setEditor(null)} onSaved={() => { setEditor(null); refresh() }} />}
  </section>
}
