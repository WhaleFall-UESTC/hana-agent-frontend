import { useEffect, useRef, useState, type FormEvent } from 'react'
import { answer, api, errorMessage, type Agent, type Auth, type User } from './api'
import { timezoneLabel } from './avatar'

type Turn = { prompt: string; reply: string }

export function Workspace({ auth, user }: { auth: Auth; user: User }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [agentId, setAgentId] = useState('')
  const [model, setModel] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const composing = useRef(false)

  useEffect(() => {
    void api<{ agents: Agent[] }>('/api/agents', {}, auth).then(({ agents }) => {
      setAgents(agents ?? [])
    }).catch((error: unknown) => {
      if (!auth.signal.aborted) setError(errorMessage(error))
    })
  }, [auth])

  useEffect(() => {
    if (!agentId) return
    let selected = true
    void api<{ agent: { modelID: string } }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth).then(({ agent }) => {
      if (selected) setModel(agent.modelID)
    }).catch((error: unknown) => {
      if (selected && !auth.signal.aborted) setError(errorMessage(error))
    })
    return () => { selected = false }
  }, [agentId, auth])

  function choose(id: string) {
    setAgentId(id)
    setModel(null)
    setTurns([])
    setSessionId('')
    setError('')
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const prompt = draft.trim()
    if (!prompt || !model || sending || composing.current) return
    setSending(true)
    setDraft('')
    setError('')
    let reply = ''
    setTurns([...turns, { prompt, reply }])
    try {
      let id = sessionId
      if (!id) {
        const { session } = await api<{ session: { id: string } }>('/api/sessions', {
          method: 'POST', body: JSON.stringify({ agentId }),
        }, auth)
        id = session.id
        setSessionId(id)
      }
      await answer(auth, id, prompt, (text) => {
        reply += text
        setTurns([...turns, { prompt, reply }])
      })
    } catch (error) {
      if (auth.signal.aborted) return
      if (!reply) setTurns(turns)
      setDraft(draft)
      setError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setSending(false)
    }
  }

  return <main className="workspace">
    <div className="workspace-header">
      <div>
        <h1>对话预览</h1>
        <p className="muted-meta">时区：{timezoneLabel(user)}</p>
      </div>
      {/* 新开页查看本会话调用链路，不打断当前对话 */}
      {sessionId && <a className="button-like quiet" target="_blank" rel="noopener"
        href={`#/observability?session=${encodeURIComponent(sessionId)}`}>调用链路</a>}
      {Boolean(agents?.length) && <label className="agent-picker">智能体
        <select value={agentId} onChange={(event) => choose(event.currentTarget.value)} disabled={sending}>
          <option value="">请选择</option>
          {agents?.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>}
    </div>
    <section className="transcript" aria-label="对话消息">
      {!error && !agents && <p role="status">正在加载智能体…</p>}
      {agents?.length === 0 && <p>暂无智能体。请先在<a href="/">旧版工作台</a>创建一个。</p>}
      {Boolean(agents?.length) && !agentId && <p>选择一个智能体开始对话。</p>}
      {agentId && model === null && !error && <p role="status">正在检查模型…</p>}
      {model === '' && <p>这个智能体没有可用模型。请在<a href="/">旧版工作台</a>的模型池添加模型，然后在智能体设置中选用。</p>}
      {turns.map(({ prompt, reply }, index) => <div className="turn" key={index}>
        <p className="prompt">{prompt}</p>
        {reply && <p className="reply">{reply}</p>}
      </div>)}
    </section>
    <form className="composer" onSubmit={send}>
      {error && <p role="alert" className="error">{error}</p>}
      {sending && <p role="status">正在回答…</p>}
      <label htmlFor="message">消息</label>
      <div className="composer-row">
        <textarea id="message" rows={2} value={draft} disabled={!model || sending}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }} />
        <button type="submit" disabled={!model || sending || !draft.trim()}>发送</button>
      </div>
    </form>
  </main>
}
