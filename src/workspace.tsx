import { useEffect, useRef, useState, type FormEvent } from 'react'
import { answer, api, ApiError, errorMessage, type Agent, type Auth, type User } from './api'
import { AgentSettingsForm } from './agent-settings'
import { AgentManagement } from './agent-management'
import { ModelConnections } from './model-connections'
import { timezoneLabel } from './avatar'
import { AgentKnowledge } from './agent-knowledge'
import { Terminal } from './terminal'

type Turn = { prompt: string; reply: string }
type Sandbox = { id: string; name: string }
type Model = { id: string; name: string; reasoning: boolean; connectionName?: string }

function uploadError(error: unknown) {
  if (error instanceof ApiError && (error.status === 413 || error.message.includes('不能超过'))) return '文件超过上传限制'
  if (error instanceof ApiError && (error.message.includes('disabled') || error.status === 404)) return '工作区服务未启用或工作区已失效'
  return errorMessage(error)
}

export function Workspace({ auth, user }: { auth: Auth; user: User }) {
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
  const [workspaces, setWorkspaces] = useState<Sandbox[]>([])
  const [workspaceId, setWorkspaceId] = useState('')
  const [workspaceError, setWorkspaceError] = useState('')
  const [busy, setBusy] = useState(false)
  const [terminal, setTerminal] = useState(false)
  const selection = useRef(0)
  const mounted = workspaces.some(item => item.id === workspaceId)

  useEffect(() => {
    void api<{ workspaces: Sandbox[] }>('/api/workspaces', {}, auth).then(({ workspaces }) => setWorkspaces(workspaces ?? []))
      .catch((err: unknown) => { if (!auth.signal.aborted) setWorkspaceError(`工作区服务不可用：${errorMessage(err)}`) })
  }, [auth])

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
    void api<{ agent: { modelID: string; models?: Model[]; workspaceId?: string } }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth).then(({ agent }) => {
      if (selected) { setModel(agent.modelID); setModels(agent.models ?? []); setWorkspaceId(agent.workspaceId ?? '') }
    }).catch((error: unknown) => {
      if (selected && !auth.signal.aborted) setError(errorMessage(error))
    })
    return () => { selected = false }
  }, [agentId, auth, revision])

  function choose(id: string) {
    selection.current++
    setWorkspaceId('')
    setTerminal(false)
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

  async function bind(id: string) {
    selection.current++
    setTerminal(false)
    setBusy(true)
    setWorkspaceError('')
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}`, { method: 'PUT', body: JSON.stringify({ workspaceId: id }) }, auth)
      setWorkspaceId(id)
      setSessionId('')
      setTurns([])
    } catch (err) { if (!auth.signal.aborted) setWorkspaceError(errorMessage(err)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }

  async function createWorkspace() {
    const name = window.prompt('工作区名称')
    if (name === null) return
    setBusy(true)
    try {
      const result = await api<{ workspace: Sandbox }>('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: name.trim() }) }, auth)
      setWorkspaces(current => [...current, result.workspace])
      setWorkspaceError('')
    } catch (err) { if (!auth.signal.aborted) setWorkspaceError(`创建工作区失败：${errorMessage(err)}`) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }

  async function destroyWorkspace() {
    if (!workspaceId || !window.confirm('销毁工作区后文件将丢失，确定继续吗？')) return
    const id = workspaceId
    selection.current++
    setTerminal(false)
    setBusy(true)
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}`, { method: 'PUT', body: JSON.stringify({ workspaceId: '' }) }, auth)
      setWorkspaceId('')
      setSessionId('')
      setTurns([])
      await api(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' }, auth)
      setWorkspaces(current => current.filter(item => item.id !== id))
      setWorkspaceError('')
    } catch (err) { if (!auth.signal.aborted) setWorkspaceError(`销毁工作区失败：${errorMessage(err)}`) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return
    if (!workspaceId) { setWorkspaceError('请先挂载工作区'); return }
    if (!mounted) { setWorkspaceError('工作区已失效，请重新选择'); return }
    const version = selection.current
    const id = workspaceId
    const errors: string[] = []
    for (const file of Array.from(files)) {
      const form = new FormData()
      form.append('file', file)
      try {
        const result = await api<{ path: string }>(`/api/workspaces/${encodeURIComponent(id)}/upload`, { method: 'POST', body: form }, auth)
        if (version !== selection.current || auth.signal.aborted) return
        const name = result.path.slice(result.path.lastIndexOf('/') + 1)
        setDraft(current => `${current}${current && !/\s$/.test(current) ? ' ' : ''}@file:‹${name}› `)
      } catch (err) {
        if (version !== selection.current || auth.signal.aborted) return
        errors.push(`${file.name}：${uploadError(err)}`)
      }
    }
    setWorkspaceError(errors.length ? `上传失败：${errors.join('；')}` : '')
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const prompt = draft.trim()
    if (!prompt || !model || sending || composing.current) return
    if (/@file:/.test(prompt.replace(/@file:‹[^‹›]+›/g, ''))) { setError('文件引用格式不完整，请修正为 @file:‹文件名›'); return }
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
      <div>
        <h1>对话预览</h1>
        <p className="muted-meta">时区：{timezoneLabel(user)}</p>
      </div>
      {/* 新开页查看本会话调用链路，不打断当前对话 */}
      {sessionId && <a className="button-like quiet" target="_blank" rel="noopener"
        href={`#/observability?session=${encodeURIComponent(sessionId)}`}>调用链路</a>}
      {Boolean(agents?.length) && <label className="agent-picker">智能体
        <select value={agentId} onChange={(event) => choose(event.currentTarget.value)} disabled={sending || busy || settings || Boolean(panel)}>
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
    <AgentKnowledge auth={auth} agentId={agentId} />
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
    {agentId && <section className="panel" aria-label="工作区管理">
      <div className="inline-row">
        <label>工作区 <select value={workspaceId} disabled={busy || sending || model === null} onChange={event => void bind(event.currentTarget.value)}>
          <option value="">未挂载</option>
          {workspaceId && !mounted && <option value={workspaceId} disabled>工作区不可用</option>}
          {workspaces.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label>
        <button type="button" disabled={busy || sending} onClick={() => void createWorkspace()}>创建工作区</button>
        <button type="button" disabled={!mounted || busy || sending} onClick={() => void destroyWorkspace()}>销毁工作区</button>
        <button type="button" disabled={!mounted || busy} onClick={() => setTerminal(true)}>打开终端</button>
        <label>上传文件 <input type="file" multiple disabled={busy} onChange={event => { void upload(event.currentTarget.files); event.currentTarget.value = '' }} /></label>
      </div>
      {workspaceError && <p role="alert" className="error">{workspaceError}</p>}
    </section>}
    {terminal && workspaceId && <Terminal auth={auth} workspaceId={workspaceId} close={() => setTerminal(false)} />}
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
