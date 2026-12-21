import { useEffect, useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'

type Model = { id: string; name: string; reasoning: boolean; connectionName?: string }
type AgentSettings = { systemPrompt: string; modelID: string; modelIds: string[]; models: Model[] }

export function AgentSettingsForm({ auth, agentId, onClose, onSaved }: {
  auth: Auth; agentId: string; onClose: () => void; onSaved: (agent: AgentSettings) => void
}) {
  const [pool, setPool] = useState<Model[] | null>(null)
  const [prompt, setPrompt] = useState('')
  const [modelId, setModelId] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [limited, setLimited] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    void Promise.all([
      api<{ agent: AgentSettings }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth),
      api<{ models: Model[] }>('/api/models', {}, auth),
    ]).then(([{ agent }, { models }]) => {
      if (!active) return
      setPrompt(agent.systemPrompt || '')
      setModelId(agent.modelID || '')
      setSelected(agent.modelIds || [])
      setLimited(Boolean(agent.modelIds?.length))
      setPool(models || [])
    }).catch((reason: unknown) => { if (active && !auth.signal.aborted) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [agentId, auth])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!pool || (limited && selected.length === 0)) return
    setSaving(true)
    setError('')
    try {
      const { agent } = await api<{ agent: AgentSettings }>(`/api/agents/${encodeURIComponent(agentId)}`, {
        method: 'PUT', body: JSON.stringify({ systemPrompt: prompt, modelID: modelId, modelIds: limited ? selected : [] }),
      }, auth)
      onSaved(agent)
    } catch (reason) {
      if (!auth.signal.aborted) setError(errorMessage(reason))
    } finally { if (!auth.signal.aborted) setSaving(false) }
  }

  const available = pool?.filter((item) => !limited || selected.includes(item.id)) ?? []
  return <section aria-label="智能体设置" className="settings">
    <h2>智能体设置</h2>
    {error && <p role="alert" className="error">{error}</p>}
    {!pool && <button type="button" className="quiet" onClick={onClose}>取消</button>}
    {pool && <form onSubmit={save}>
      <label>系统提示词<textarea value={prompt} maxLength={4000} onChange={(event) => setPrompt(event.currentTarget.value)} /></label>
      <label className="check"><input type="checkbox" checked={limited} onChange={(event) => setLimited(event.currentTarget.checked)} />限制可用模型</label>
      {limited && pool.map((item) => <label className="check" key={item.id}><input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => {
        setSelected(event.currentTarget.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))
      }} />{item.connectionName ? `${item.name || item.id}（${item.connectionName}）` : item.name || item.id}</label>)}
      <label>默认模型<select value={modelId} onChange={(event) => setModelId(event.currentTarget.value)}>
        <option value="">请选择</option>{available.map((item) => <option key={item.id} value={item.id}>{item.connectionName ? `${item.name || item.id}（${item.connectionName}）` : item.name || item.id}</option>)}
      </select></label>
      {limited && selected.length === 0 && <p>请至少选择一个模型，或关闭范围限制。</p>}
      <div className="settings-actions"><button type="submit" disabled={saving || (limited && selected.length === 0) || (available.length > 0 && !available.some((item) => item.id === modelId))}>保存设置</button><button type="button" className="quiet" disabled={saving} onClick={onClose}>取消</button></div>
    </form>}
  </section>
}
