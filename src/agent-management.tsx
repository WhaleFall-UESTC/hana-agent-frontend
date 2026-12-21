import { useEffect, useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'

type Agent = { id: string; name: string; description: string }
type Named = { id: string; name: string }
type Impact = { sessions: { id: string; title: string }[]; skills: Named[]; mcpServers: Named[]; tasks: Named[] }

export function AgentManagement({ auth, onClose, onEnter, onRemoved }: { auth: Auth; onClose: () => void; onEnter: (id: string) => void; onRemoved: (id: string) => void }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [sessions, setSessions] = useState<{ agentId: string }[]>([])
  const [editing, setEditing] = useState<{ id?: string; name: string; description: string } | null>(null)
  const [removing, setRemoving] = useState<{ agent: Agent; impact: Impact } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function load() {
    const [a, s] = await Promise.all([api<{ agents: Agent[] }>('/api/agents', {}, auth), api<{ sessions: { agentId: string }[] }>('/api/sessions', {}, auth)])
    setAgents(a.agents); setSessions(s.sessions)
  }
  useEffect(() => { void load().catch((reason: unknown) => { if (!auth.signal.aborted) setError(errorMessage(reason)) }) }, [auth])
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!editing) return
    setBusy(true); setError('')
    try {
      const { agent } = await api<{ agent: Agent }>(`/api/agents${editing.id ? `/${encodeURIComponent(editing.id)}` : ''}`, { method: editing.id ? 'PUT' : 'POST', body: JSON.stringify({ name: editing.name, description: editing.description }) }, auth)
      await load(); setEditing(null)
      if (!editing.id) onEnter(agent.id)
    } catch (reason) { if (!auth.signal.aborted) setError(errorMessage(reason)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }
  async function prepare(agent: Agent) {
    setBusy(true); setError('')
    try { const { impact } = await api<{ impact: Impact }>(`/api/agents/${encodeURIComponent(agent.id)}/impact`, {}, auth); setRemoving({ agent, impact }) }
    catch (reason) { if (!auth.signal.aborted) setError(errorMessage(reason)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }
  async function remove() {
    if (!removing) return
    setBusy(true); setError('')
    try { await api(`/api/agents/${encodeURIComponent(removing.agent.id)}`, { method: 'DELETE' }, auth); onRemoved(removing.agent.id); await load(); setRemoving(null) }
    catch (reason) { if (!auth.signal.aborted) setError(errorMessage(reason)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }
  return <section className="settings" aria-label="智能体管理">
    <h2>智能体管理</h2>
    {error && <p role="alert" className="error">{error}</p>}
    {!agents && !error && <p>正在加载智能体…</p>}
    {agents?.map((agent) => <article key={agent.id} className="agent-card"><h3>{agent.name}</h3><p>{agent.description || '暂无描述'}</p><p>会话 {sessions.filter((s) => s.agentId === agent.id).length} 个</p><div className="settings-actions"><button type="button" onClick={() => onEnter(agent.id)}>进入对话</button><button type="button" className="quiet" onClick={() => setEditing(agent)}>编辑</button><button type="button" className="quiet" disabled={busy || agents.length <= 1} onClick={() => void prepare(agent)}>删除</button></div></article>)}
    {agents && !editing && <button type="button" onClick={() => setEditing({ name: '', description: '' })}>创建智能体</button>}
    {editing && <form onSubmit={save}><label>智能体名称<input required maxLength={64} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.currentTarget.value })} /></label><label>描述<textarea maxLength={255} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.currentTarget.value })} /></label><div className="settings-actions"><button type="submit" disabled={busy}>保存智能体</button><button type="button" className="quiet" onClick={() => setEditing(null)}>取消编辑</button></div></form>}
    {removing && <div role="alert"><h3>删除 {removing.agent.name}？</h3><p>会话：{removing.impact.sessions.map((x) => x.title || x.id).join('、') || '无'}</p><p>技能：{removing.impact.skills.map((x) => x.name).join('、') || '无'}</p><p>MCP 配置：{removing.impact.mcpServers.map((x) => x.name).join('、') || '无'}</p><p>定时任务：{removing.impact.tasks.map((x) => x.name).join('、') || '无'}</p><button type="button" disabled={busy} onClick={() => void remove()}>确认删除</button><button type="button" className="quiet" onClick={() => setRemoving(null)}>取消删除</button></div>}
    <button type="button" className="quiet" onClick={onClose}>返回对话</button>
  </section>
}
