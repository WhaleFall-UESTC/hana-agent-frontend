import { useEffect, useState } from 'react'
import { api, errorMessage, type Auth } from './api'
import { isKnowledgeDisabled, type KnowledgeBase } from './knowledge'

type Loaded = { kbs: KnowledgeBase[] } | { notice: string; failed: boolean }

export function AgentKnowledge({ auth, agentId }: { auth: Auth; agentId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)

  useEffect(() => {
    void api<{ knowledgeBases: KnowledgeBase[] | null }>('/api/kbs', {}, auth).then(({ knowledgeBases }) => {
      if (!auth.signal.aborted) setLoaded({ kbs: knowledgeBases ?? [] })
    }).catch((error: unknown) => {
      if (auth.signal.aborted) return
      if (isKnowledgeDisabled(error)) setLoaded({ notice: '知识库服务未启用', failed: false })
      else setLoaded({ notice: `知识库加载失败：${errorMessage(error)}`, failed: true })
    })
  }, [auth])

  return <section className="kb-bar" aria-label="知识库">
    <span className="kb-bar-title">知识库</span>
    {loaded && ('kbs' in loaded
      ? (agentId
        ? <AgentBindings key={agentId} auth={auth} agentId={agentId} kbs={loaded.kbs} />
        : <span className="muted-meta">选择智能体后可为它绑定</span>)
      : (loaded.failed
        ? <p role="alert" className="error">{loaded.notice}</p>
        : <span className="muted-meta">{loaded.notice}</span>))}
    <a href="#/knowledge">管理知识库</a>
  </section>
}

// 每个智能体一个实例：绑定状态互不共享，保存途中切走也不会把结果带给下一个
function AgentBindings({ auth, agentId, kbs }: { auth: Auth; agentId: string; kbs: KnowledgeBase[] }) {
  const [bound, setBound] = useState<string[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    void api<{ agent: { kbIds: string[] | null } }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth).then(({ agent }) => {
      if (!auth.signal.aborted) setBound(agent.kbIds ?? [])
    }).catch((error: unknown) => {
      if (!auth.signal.aborted) setError(errorMessage(error))
    })
  }, [agentId, auth])

  async function toggle(kb: KnowledgeBase, checked: boolean) {
    const previous = bound ?? []
    const next = checked ? [...previous, kb.id] : previous.filter((id) => id !== kb.id)
    setBound(next)
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const { agent } = await api<{ agent: { kbIds: string[] | null } }>(`/api/agents/${encodeURIComponent(agentId)}`, {
        method: 'PUT', body: JSON.stringify({ kbIds: next }),
      }, auth)
      if (!auth.signal.aborted) setBound(agent.kbIds ?? [])
      if (!auth.signal.aborted) setNotice('已保存，下一轮对话生效')
    } catch (error) {
      if (auth.signal.aborted) return
      setBound(previous)
      setError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setSaving(false)
    }
  }

  if (bound === null) return error ? <p role="alert" className="error">{error}</p> : <span className="muted-meta" role="status">正在加载绑定…</span>

  return <>
    {kbs.length === 0 && <span className="muted-meta">还没有知识库</span>}
    <div className="kb-chips">
      {kbs.map((kb) => <label className="chip" key={kb.id}>
        <input type="checkbox" checked={bound.includes(kb.id)} disabled={saving} onChange={(event) => void toggle(kb, event.currentTarget.checked)} />
        {kb.name}
      </label>)}
    </div>
    {saving && <span className="muted-meta" role="status">正在保存…</span>}
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <span className="muted-meta" role="status">{notice}</span>}
  </>
}
