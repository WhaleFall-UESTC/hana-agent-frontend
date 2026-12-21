import { useEffect, useRef, useState, type FormEvent } from 'react'
import { answer, api, errorMessage, type Agent, type Auth } from './api'
import { AgentSettingsForm } from './agent-settings'
import { AgentManagement } from './agent-management'
import { ModelConnections } from './model-connections'

type Turn = { prompt: string; reply: string }
type Model = { id: string; name: string; reasoning: boolean; connectionName?: string }

export function Workspace({ auth }: { auth: Auth }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [agentId, setAgentId] = useState('')
  const [model, setModel] = useState<string | null>(null)
  const [models, setModels] = useState<Model[]>([])
  const [modelOverride, setModelOverride] = useState('')
  const [thinking, setThinking] = useState('')
  const [settings, setSettings] = useState(false)
  const [panel, setPanel] = useState<'agents' | 'models' | null>(null)
  const [revision, setRevision] = useState(0)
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
  }, [auth, revision])

  useEffect(() => {
    if (!agentId) return
    let selected = true
    void api<{ agent: { modelID: string; models?: Model[] } }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth).then(({ agent }) => {
      if (selected) { setModel(agent.modelID); setModels(agent.models ?? []) }
    }).catch((error: unknown) => {
      if (selected && !auth.signal.aborted) setError(errorMessage(error))
    })
    return () => { selected = false }
  }, [agentId, auth, revision])

  function choose(id: string) {
    setAgentId(id)
    setModel(null)
    setModels([])
    setModelOverride('')
    setThinking('')
    setSettings(false)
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
      const options = { ...(modelOverride && { modelId: modelOverride }), ...(thinking && { thinkingLevel: thinking }) }
      setModelOverride('')
      setThinking('')
      await answer(auth, id, prompt, (text) => {
        reply += text
        setTurns([...turns, { prompt, reply }])
      }, options)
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
      <h1>对话预览</h1>
      {Boolean(agents?.length) && <label className="agent-picker">智能体
        <select value={agentId} onChange={(event) => choose(event.currentTarget.value)} disabled={sending || settings || Boolean(panel)}>
          <option value="">请选择</option>
          {agents?.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>}
      {agentId && <button type="button" className="quiet" disabled={sending} onClick={() => { setPanel(null); setSettings(true) }}>智能体设置</button>}
      <button type="button" className="quiet" disabled={sending} onClick={() => { setSettings(false); setPanel('models') }}>模型池</button>
      <button type="button" className="quiet" disabled={sending} onClick={() => { setSettings(false); setPanel('agents') }}>智能体管理</button>
    </div>
    {panel === 'models' && <ModelConnections auth={auth} onClose={() => { setPanel(null); setRevision((n) => n + 1) }} />}
    {panel === 'agents' && <AgentManagement auth={auth} onClose={() => { setPanel(null); setRevision((n) => n + 1) }} onRemoved={(id) => { if (id === agentId) choose('') }} onEnter={(id) => { setPanel(null); choose(id); setRevision((n) => n + 1) }} />}
    {settings && <AgentSettingsForm auth={auth} agentId={agentId} onClose={() => setSettings(false)} onSaved={(agent) => {
      setModel(agent.modelID); setModels(agent.models); setModelOverride(''); setThinking(''); setSettings(false)
    }} />}
    <section className="transcript" aria-label="对话消息">
      {!error && !agents && <p role="status">正在加载智能体…</p>}
      {agents?.length === 0 && <p>暂无智能体。请在智能体管理中创建一个。</p>}
      {Boolean(agents?.length) && !agentId && <p>选择一个智能体开始对话。</p>}
      {agentId && model === null && !error && <p role="status">正在检查模型…</p>}
      {model === '' && <p>这个智能体没有可用模型。请在模型池添加模型，然后在智能体设置中选用。</p>}
      {turns.map(({ prompt, reply }, index) => <div className="turn" key={index}>
        <p className="prompt">{prompt}</p>
        {reply && <p className="reply">{reply}</p>}
      </div>)}
    </section>
    <form className="composer" onSubmit={send}>
      {error && <p role="alert" className="error">{error}</p>}
      {sending && <p role="status">正在回答…</p>}
      {Boolean(models.length) && <label>本轮模型<select value={modelOverride} disabled={sending} onChange={(event) => {
        setModelOverride(event.currentTarget.value)
        setThinking('')
      }}><option value="">默认模型</option>{models.map((item) => <option key={item.id} value={item.id}>{item.connectionName ? `${item.name || item.id}（${item.connectionName}）` : item.name || item.id}</option>)}</select></label>}
      {models.find((item) => item.id === (modelOverride || model))?.reasoning && <label>思考等级<select value={thinking} disabled={sending} onChange={(event) => setThinking(event.currentTarget.value)}>
        <option value="">默认</option>{['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => <option key={level} value={level}>{level}</option>)}
      </select></label>}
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
