import { useState } from 'react'
import { api, errorMessage, type Auth } from './api'

export type Task = {
  id: string
  name: string
  prompt: string
  schedule: string
  timezone: string
  enabled: boolean
  nextRunAt: string | null
  lastRunAt: string | null
  lastStatus: string
  lastError: string
}

type Props = {
  auth: Auth
  path: string
  task: Task | null
  personalTimezone: string
  onClose: () => void
  onSaved: () => void
}

export function formatTaskTime(time: string, timezone: string) {
  if (timezone && timezone !== 'Local') {
    try {
      return new Date(time).toLocaleString('zh-CN', { timeZone: timezone, hour12: false })
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
    }
  }
  return time.replace('T', ' ')
}

export function TaskEditor({ auth, path, task, personalTimezone, onClose, onSaved }: Props) {
  const [name, setName] = useState(task?.name ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [schedule, setSchedule] = useState(task?.schedule ?? '')
  const [timezone, setTimezone] = useState(task?.timezone ?? '')
  const [next, setNext] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fallbackTimezone = task ? task.timezone : personalTimezone
  const effectiveTimezone = timezone.trim() || fallbackTimezone

  async function preview() {
    setBusy(true)
    setError('')
    setNext([])
    try {
      const result = await api<{ next: string[] }>(`${path}/preview`, {
        method: 'POST',
        body: JSON.stringify({ schedule: schedule.trim(), timezone: effectiveTimezone }),
      }, auth)
      if (result.next.length !== 3 || result.next.some((time) => time.startsWith('0001-'))) {
        throw new Error('时间规则没有接下来的三次触发时间')
      }
      setNext(result.next)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (busy || next.length !== 3) return
    setBusy(true)
    setError('')
    try {
      await api(task ? `${path}/${encodeURIComponent(task.id)}` : path, {
        method: task ? 'PUT' : 'POST',
        body: JSON.stringify({
          name: name.trim(), prompt: prompt.trim(), schedule: schedule.trim(),
          timezone: timezone.trim() || undefined,
        }),
      }, auth)
      onSaved()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <form className="stack-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
    <h3>{task ? '编辑任务' : '新建任务'}</h3>
    <label>任务名称
      <input required maxLength={64} value={name} disabled={busy} onChange={(event) => setName(event.currentTarget.value)} />
    </label>
    <label>运行指令
      <textarea required rows={3} maxLength={8000} value={prompt} disabled={busy} onChange={(event) => setPrompt(event.currentTarget.value)} />
    </label>
    <label>时间规则
      <input required maxLength={128} placeholder="如 0 9 * * * 或 @daily" value={schedule} disabled={busy} onChange={(event) => {
        setSchedule(event.currentTarget.value)
        setNext([])
        setError('')
      }} />
    </label>
    <label>时区
      <input maxLength={64} placeholder={fallbackTimezone || '留空使用服务器时区'} value={timezone} disabled={busy} onChange={(event) => {
        setTimezone(event.currentTarget.value)
        setNext([])
        setError('')
      }} />
    </label>
    {next.length > 0 && <div>
      <div>接下来三次触发时间（{effectiveTimezone || '服务器时区'}）</div>
      <ol aria-label="接下来三次触发时间">
        {next.map((time) => <li key={time}><time dateTime={time}>{formatTaskTime(time, effectiveTimezone)}</time></li>)}
      </ol>
    </div>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="form-actions">
      <button type="button" className="quiet" disabled={busy || !schedule.trim()} onClick={() => void preview()}>预览触发时间</button>
      <button type="submit" disabled={busy || next.length !== 3 || !name.trim() || !prompt.trim()}>保存任务</button>
      <button type="button" className="quiet" disabled={busy} onClick={onClose}>取消编辑</button>
    </div>
  </form>
}
