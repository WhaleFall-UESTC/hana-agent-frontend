import { useEffect, useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'

type Server = {
  id: string; name: string; type: string; command: string; url: string
  args: string[] | null; env: Record<string, string> | null; headers: Record<string, string> | null
}
type Status = { name: string; state: string; tools?: string[]; error?: string; hint?: string }
type Listing = { servers: Server[]; statuses: Status[] | null }
type Secret = { key: string; value: string }

const empty: Server = { id: '', name: '', type: 'http', command: '', url: '', args: [], env: {}, headers: {} }

function statusLabel(state?: string) {
  switch (state) {
    case 'connected': return '已连接'
    case 'failed': return '连接失败'
    case 'needs_workspace': return '缺少工作区'
    default: return '连接状态未知'
  }
}

function SecretFields({ label, entries, onChange }: {
  label: string; entries: Secret[]; onChange: (entries: Secret[]) => void
}) {
  function update(index: number, change: Partial<Secret>) {
    onChange(entries.map((entry, i) => i === index ? { ...entry, ...change } : entry))
  }

  return <fieldset className="stack-form">
    <legend>{label}</legend>
    {entries.map((entry, i) => <div className="inline-row" key={i}>
      <label>键<input value={entry.key} required onChange={event => update(i, { key: event.currentTarget.value })} /></label>
      <label>值<input type="password" autoComplete="off" value={entry.value}
        onChange={event => update(i, { value: event.currentTarget.value })} /></label>
      <button type="button" onClick={() => onChange(entries.filter((_, index) => index !== i))}>移除</button>
    </div>)}
    <button type="button" onClick={() => onChange([...entries, { key: '', value: '' }])}>添加{label}</button>
  </fieldset>
}

function McpForm({ server, busy, onSave, onCancel }: {
  server: Server; busy: boolean; onSave: (server: Server) => void; onCancel: () => void
}) {
  const [type, setType] = useState(server.type)
  const [env, setEnv] = useState(() => Object.entries(server.env ?? {}).map(([key, value]) => ({ key, value })))
  const [headers, setHeaders] = useState(() => Object.entries(server.headers ?? {}).map(([key, value]) => ({ key, value })))
  const [error, setError] = useState('')
  const stdio = type === 'stdio' || (type === '' && Boolean(server.command))

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const entries = stdio ? env : headers
    const values = Object.fromEntries(entries.map(({ key, value }) => [key, value]))
    if (entries.some(({ key }) => !key.trim()) || Object.keys(values).length !== entries.length) {
      setError('键不能为空或重复')
      return
    }
    const input = String(fields.get('args') ?? '').replaceAll('\r\n', '\n')
    const args = input === (server.args ?? []).join('\n') ? server.args : input ? input.split('\n') : []
    setError('')
    onSave({
      id: server.id, type, name: String(fields.get('name')).trim(),
      command: String(fields.get('command') ?? '').trim(), url: String(fields.get('url') ?? '').trim(),
      args: stdio ? args : server.args, env: stdio ? values : server.env, headers: stdio ? server.headers : values,
    })
  }

  return <form className="stack-form" onSubmit={save}>
    <fieldset className="stack-form" disabled={busy}>
      <label>名称<input name="name" defaultValue={server.name} readOnly={Boolean(server.id)} required /></label>
      <label>传输方式<select value={type} onChange={event => setType(event.currentTarget.value)}>
        {server.type === '' && <option value="">自动（{server.command ? 'stdio' : 'SSE'}）</option>}
        <option value="stdio">stdio</option>
        <option value="sse">SSE</option>
        <option value="http">Streamable HTTP</option>
      </select></label>
      <div hidden={!stdio}>
        <label>命令<input name="command" defaultValue={server.command} required={stdio} disabled={!stdio} /></label>
        <label>参数（每行一项）<textarea name="args" defaultValue={server.args?.join('\n')} disabled={!stdio} /></label>
      </div>
      {!stdio && <label>URL<input name="url" type="url" defaultValue={server.url} required /></label>}
      {stdio
        ? <SecretFields label="环境变量" entries={env} onChange={setEnv} />
        : <SecretFields label="请求头" entries={headers} onChange={setHeaders} />}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="form-actions">
        <button type="submit">保存 MCP 配置</button>
        <button type="button" className="quiet" onClick={onCancel}>取消</button>
      </div>
    </fieldset>
  </form>
}

export function AgentMcp({ auth, agentId, workspaceId, onClose }: {
  auth: Auth; agentId: string; workspaceId: string; onClose: () => void
}) {
  const path = '/api/agents/' + encodeURIComponent(agentId) + '/mcp'
  const [data, setData] = useState<Listing | null>(null)
  const [editing, setEditing] = useState<Server | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    void api<Listing>(path, {}, auth).then(result => {
      if (current) setData(result)
    }).catch(err => { if (current) setError(errorMessage(err)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [path, auth, workspaceId, revision])

  async function change(method: string, id: string, body?: Server) {
    setSaving(true)
    setError('')
    try {
      await api(id ? path + '/' + encodeURIComponent(id) : path, {
        method, body: body ? JSON.stringify(body) : undefined,
      }, auth)
      setEditing(null)
      setLoading(true)
      setRevision(value => value + 1)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const busy = loading || saving
  return <section className="panel" aria-label="MCP 管理">
    <div className="section-header">
      <h2>MCP 管理</h2>
      <button type="button" className="quiet" onClick={onClose}>关闭 MCP 管理</button>
    </div>
    <div className="inline-row">
      <button type="button" disabled={busy} onClick={() => setEditing(empty)}>新增 MCP 服务器</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => setRevision(value => value + 1)}>刷新连接状态</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {loading && <p role="status">连接中…</p>}
    {!loading && data?.servers.length === 0 && <p>暂无 MCP 服务器</p>}
    <ul className="item-list">
      {data?.servers.map(server => {
        const status = loading ? undefined : data.statuses?.find(item => item.name === server.name)
        return <li className="item-row" key={server.id}>
          <div className="item-body">
            <div className="item-title">{server.name}</div>
            {!loading && <div>{statusLabel(status?.state)}</div>}
            {status?.error && <div className="error">{status.error}</div>}
            {status?.hint && <div>{status.hint}</div>}
            {status?.state === 'connected' && <div>{status.tools?.join('、') || '没有可用工具'}</div>}
          </div>
          <button type="button" disabled={busy} aria-label={'编辑 ' + server.name} onClick={() => setEditing(server)}>编辑</button>
          <button type="button" disabled={busy} aria-label={'删除 ' + server.name} onClick={() => {
            if (window.confirm('删除 MCP 服务器 ' + server.name + '？')) void change('DELETE', server.id)
          }}>删除</button>
        </li>
      })}
    </ul>
    {editing && <McpForm key={editing.id} server={editing} busy={busy}
      onSave={server => void change(server.id ? 'PUT' : 'POST', server.id, server)}
      onCancel={() => setEditing(null)} />}
  </section>
}
