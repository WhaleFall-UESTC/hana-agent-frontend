import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, chat, errorMessage, live, type Agent, type Auth, type History, type Session, type StreamEvent, type User } from './api'
import { AgentSettingsForm } from './agent-settings'
import { AgentManagement } from './agent-management'
import { AgentSkills, SkillPicker } from './agent-skills'
import { AgentMcp } from './agent-mcp'
import { ModelConnections } from './model-connections'
import { timezoneLabel } from './avatar'
import { AgentKnowledge } from './agent-knowledge'
import { AgentTasks } from './agent-tasks'
import { Terminal } from './terminal'
import { MemoryDialog } from './memory'
import { appendEvent, historyMessages, MessageView, type Message } from './messages'

type Turn = {
  key: number
  prompt: string
  messages: Message[]
  // state 只出现在本端看着结束的轮次上：interrupted 被停止或被插队中止，failed 出错
  state?: 'interrupted' | 'failed'
  note?: string
}

type Sandbox = { id: string; name: string }
type Model = { id: string; name: string; reasoning: boolean; connectionName?: string }

const selectionKey = 'hana_workspace'
type Selection = { agent: string; sessions: Record<string, string> }

const historyPath = (id: string) => `/api/sessions/${encodeURIComponent(id)}/history`

let nextKey = 0

function historyTurns(messages: History['messages']): Turn[] {
  const turns: Turn[] = []
  for (const entry of messages) {
    if (entry.role === 'user') turns.push({ key: ++nextKey, prompt: entry.content, messages: [] })
    else {
      if (!turns.length) turns.push({ key: ++nextKey, prompt: '', messages: [] })
      const turn = turns.at(-1)!
      turn.messages = historyMessages(turn.messages, entry)
    }
  }
  return turns
}

function loadSelection(): Selection {
  try {
    return { agent: '', sessions: {}, ...JSON.parse(localStorage.getItem(selectionKey) ?? '{}') }
  } catch {
    return { agent: '', sessions: {} }
  }
}

function uploadError(error: unknown) {
  if (error instanceof ApiError && (error.status === 413 || error.message.includes('不能超过'))) return '文件超过上传限制'
  if (error instanceof ApiError && (error.message.includes('disabled') || error.status === 404)) return '工作区服务未启用或工作区已失效'
  return errorMessage(error)
}

export function Workspace({ auth, user }: { auth: Auth; user: User }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [sessions, setSessions] = useState<Session[] | null>(null)
  const [agentId, setAgentId] = useState('')
  const [model, setModel] = useState<string | null>(null)
  const [models, setModels] = useState<Model[]>([])
  const [modelOverride, setModelOverride] = useState('')
  const [thinking, setThinking] = useState('')
  const [settings, setSettings] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [panel, setPanel] = useState<'agents' | 'models' | 'tasks' | null>(null)
  const [revision, setRevision] = useState(0)
  const [extension, setExtension] = useState<'skills' | 'mcp' | null>(null)
  const [skillRevision, setSkillRevision] = useState(0)
  const [sessionId, setSessionId] = useState('')
  // turns 为 null 表示当前会话的历史还没加载出来
  const [turns, setTurns] = useState<Turn[] | null>(null)
  const [generating, setGenerating] = useState(false)
  // stale：当前会话可能有本端没看到的收尾（连接断过，或回答在后台完成），等轮询对齐
  const [stale, setStale] = useState(false)
  const [draft, setDraft] = useState('')
  const drafts = useRef(new Map<string, string>())
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const composing = useRef(false)
  const [workspaces, setWorkspaces] = useState<Sandbox[]>([])
  const [workspaceId, setWorkspaceId] = useState('')
  const [workspaceError, setWorkspaceError] = useState('')
  const [busy, setBusy] = useState(false)
  const [terminal, setTerminal] = useState(false)
  const selection = useRef(0)
  const mounted = workspaces.some(item => item.id === workspaceId)
  const picked = useRef<Selection>(loadSelection())
  const restored = useRef(false)
  // view 标识当前视图。每次切换 gen 递增：旧会话迟到的历史、流式事件和收尾全部作废
  const view = useRef({ agent: '', id: '', gen: 0 })
  const attach = useRef<AbortController | null>(null)
  // active 是当前视图在途的流（发送与重新附着），非空即生成中
  const active = useRef(new Set<symbol>())
  // seen 是服务端列表里出现过的会话。刚在本端建好的会话要等它上过列表，才相信“它不在列表里”
  const seen = useRef(new Set<string>())
  // loading 为真表示正在取当前会话的历史：取完会自己接着附着，对齐逻辑不必抢着出手
  const loading = useRef(false)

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
    void api<{ sessions: Session[] }>('/api/sessions', {}, auth).then(({ sessions }) => {
      takeSessions(sessions ?? [])
    }).catch((error: unknown) => {
      if (!auth.signal.aborted) setError(errorMessage(error))
    })
  }, [auth])

  // 智能体和会话列表都到了再恢复上次的选择
  useEffect(() => {
    if (!agents || !sessions || restored.current) return
    restored.current = true
    const stored = picked.current.agent
    choose(agentId || (agents.some((item) => item.id === stored) ? stored : ''))
  }, [agents, sessions])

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

  // 有会话在生成时每 2 秒刷新列表：后台会话的生成状态靠它同步，断掉的附着也靠它重试
  const watching = Boolean(sessions?.some((item) => item.running))
  useEffect(() => {
    if (!watching) return
    const timer = setInterval(() => void refresh(), 2000)
    return () => clearInterval(timer)
  }, [watching])

  // 列表变化后对齐当前会话：在别处被删了就换一个；服务端在生成而本端没在看就重新附着；
  // 可能漏看了收尾而回答已结束就重取历史
  useEffect(() => {
    const { agent, id, gen } = view.current
    if (!id || !sessions || turns === null || loading.current) return
    const info = sessions.find((item) => item.id === id)
    if (!info) {
      if (seen.current.has(id)) open(agent, sessions.find((item) => item.agentId === agent)?.id ?? '')
    } else if (!active.current.size && (info.running || stale)) {
      if (info.running) void attachLive(gen, turns)
      else void load(gen)
    }
  }, [sessions])

  const current = (gen: number) => view.current.gen === gen

  const patch = (key: number, change: Partial<Turn>) => setTurns((all) => all?.map((turn) => turn.key === key ? { ...turn, ...change } : turn) ?? null)

  function takeSessions(list: Session[]) {
    list.forEach((item) => seen.current.add(item.id))
    setSessions(list)
  }

  function remember(agent: string, id: string) {
    const sessions = { ...picked.current.sessions }
    if (id) sessions[agent] = id
    else delete sessions[agent]
    picked.current = { agent, sessions }
    localStorage.setItem(selectionKey, JSON.stringify(picked.current))
  }

  function track(gen: number) {
    const own = Symbol()
    active.current.add(own)
    if (current(gen)) setGenerating(true)
    return own
  }

  function untrack(gen: number, own: symbol) {
    active.current.delete(own)
    if (current(gen)) setGenerating(active.current.size > 0)
  }

  async function refresh() {
    try {
      const { sessions } = await api<{ sessions: Session[] }>('/api/sessions', {}, auth)
      takeSessions(sessions ?? [])
    } catch {
      // 刷新失败不打扰，下一次轮询再试
    }
  }

  // open 切到某个智能体下的会话；id 为空是新对话。show 无条件重置视图
  function open(agent: string, id: string) {
    if (agent === view.current.agent && id === view.current.id && turns !== null) return
    show(agent, id)
  }

  function show(agent: string, id: string) {
    attach.current?.abort()
    active.current.clear()
    const gen = ++view.current.gen
    view.current.agent = agent
    view.current.id = id
    setSessionId(id)
    remember(agent, id)
    setTurns(id ? null : [])
    setGenerating(false)
    setStale(false)
    setError('')
    loading.current = false
    if (id) void load(gen)
  }

  function choose(id: string) {
    if (id !== agentId) {
      drafts.current.set(agentId, draft)
      setDraft(drafts.current.get(id) ?? '')
      setExtension(null)
    }
    selection.current++
    setWorkspaceId('')
    setTerminal(false)
    setMemoryOpen(false)
    setAgentId(id)
    setModel(null)
    setModels([])
    setModelOverride('')
    setThinking('')
    setSettings(false)
    setError('')
    if (!sessions) {
      open(id, '')
      return
    }
    const mine = sessions.filter((item) => item.agentId === id)
    const wanted = picked.current.sessions[id]
    open(id, mine.some((item) => item.id === wanted) ? wanted : mine[0]?.id ?? '')
  }

  // load 取当前会话的历史；服务端还在生成就接着重新附着
  async function load(gen: number) {
    const id = view.current.id
    const since = nextKey
    loading.current = true
    try {
      const data = await api<History>(historyPath(id), {}, auth)
      if (!current(gen)) return
      const base = historyTurns(data.messages)
      // 取历史期间新发出的消息接在后面
      setTurns((all) => [...base, ...(all?.filter((turn) => turn.key > since) ?? [])])
      setStale(data.running)
      markRunning(id, data.running)
      if (data.running) void attachLive(gen, base)
    } catch (error) {
      if (current(gen)) setError(errorMessage(error))
    } finally {
      if (current(gen)) loading.current = false
    }
  }

  const markRunning = (id: string, running: boolean) => setSessions((all) => all?.map((item) => item.id === id ? { ...item, running } : item) ?? all)

  // attachLive 重新附着会话里正在进行的轮次：服务端先重放这一轮已产生的事件，再直播到它结束。
  // 重放属于哪一轮要等首个事件到了再取一次历史才能确定：轮次开始到提问写进历史之间有间隔，
  // 这期间取到的历史里还没有这一轮的提问
  async function attachLive(gen: number, fallback: Turn[]) {
    const id = view.current.id
    attach.current?.abort()
    const controller = new AbortController()
    attach.current = controller
    const own = track(gen)
    const since = nextKey
    let based = false
    let rebasing = false
    let ended = false
    let key = 0
    let messages: Message[] = []
    const buffered: StreamEvent[] = []
    const apply = (event: StreamEvent) => {
      const next = appendEvent(messages, event)
      if (next === messages) return
      messages = next
      patch(key, { messages })
    }
    const rebase = async () => {
      let base = fallback
      try {
        base = historyTurns((await api<History>(historyPath(id), {}, auth)).messages)
      } catch {
        // 取不到就沿用切换时的历史
      }
      if (ended || !current(gen)) return
      based = true
      if (!base.length) base = [...base, { key: ++nextKey, prompt: '', messages: [] }]
      key = base.at(-1)!.key
      // 本轮回答由重放重建；附着之后才发出的消息接在后面
      setTurns((all) => [...base, ...(all?.filter((turn) => turn.key > since) ?? [])])
      patch(key, { messages: [] })
      buffered.forEach(apply)
    }
    const end = await live(auth, id, AbortSignal.any([auth.signal, controller.signal]), (event) => {
      if (!current(gen)) return
      if (based) apply(event)
      else {
        buffered.push(event)
        // memory_recall 在提问写进历史之前就会发出，不能拿它定轮次
        if (!rebasing && event.type !== 'memory_recall') {
          rebasing = true
          void rebase()
        }
      }
    })
    ended = true
    untrack(gen, own)
    if (end.kind === 'detached' || !current(gen)) return
    // 连接断了：stale 保持，轮询负责重新附着
    if (end.kind === 'closed') return
    setStale(false)
    if (based) {
      if (end.kind === 'aborted') patch(key, { state: 'interrupted' })
      else if (end.kind === 'error') patch(key, { state: 'failed', note: end.message })
      else patch(key, { state: undefined, note: undefined })
    } else if (end.kind === 'error') setError(end.message)
    void refresh()
    // 正常走完的轮次以保存的历史为准；没看到内容的出错轮次也重取一次，确认它有没有留下提问
    const finished = end.kind === 'done' || end.kind === 'idle' || (end.kind === 'error' && !based)
    if (finished && !active.current.size) void load(gen)
  }

  async function bind(id: string) {
    selection.current++
    setTerminal(false)
    setBusy(true)
    setWorkspaceError('')
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}`, { method: 'PUT', body: JSON.stringify({ workspaceId: id }) }, auth)
      setWorkspaceId(id)
      show(agentId, '')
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
      show(agentId, '')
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
    if (!prompt || !model || turns === null || composing.current) return
    if (/@file:/.test(prompt.replace(/@file:‹[^‹›]+›/g, ''))) { setError('文件引用格式不完整，请修正为 @file:‹文件名›'); return }
    const { gen } = view.current
    const agent = agentId
    setDraft('')
    setError('')
    const key = ++nextKey
    const own = track(gen)
    setTurns((all) => [...all ?? [], { key, prompt, messages: [] }])
    let messages: Message[] = []
    const options = { ...(modelOverride && { modelId: modelOverride }), ...(thinking && { thinkingLevel: thinking }) }
    setModelOverride('')
    setThinking('')
    try {
      let id = sessionId
      if (!id) {
        const { session } = await api<{ session: Session }>('/api/sessions', { method: 'POST', body: JSON.stringify({ agentId: agent }) }, auth)
        id = session.id
        if (current(gen)) {
          view.current.id = id
          setSessionId(id)
          remember(agent, id)
          setSessions((all) => [...all ?? [], { ...session, running: true }])
        }
      } else if (current(gen)) markRunning(id, true)
      const end = await chat(auth, id, { message: prompt, ...(generating && { mode: 'preempt' as const }), ...options }, auth.signal, (event) => {
        if (!current(gen)) return
        const next = appendEvent(messages, event)
        if (next === messages) return
        messages = next
        patch(key, { messages })
      })
      if (end.kind === 'detached') return
      if (!current(gen)) {
        void refresh()
        return
      }
      if (end.kind === 'error') {
        // 一个字都没回（召回徽标不算内容）：当作没发出去，恢复输入
        if (!messages.some(message => message.type === 'tool' || (message.type !== 'recall' && message.content))) {
          setTurns((all) => all?.filter((turn) => turn.key !== key) ?? null)
          setDraft(prompt)
        }
        setError(end.message)
        void refresh()
      } else if (end.kind === 'closed') {
        // 轮次在后台继续，轮询负责重新附着
        setStale(true)
      } else {
        if (end.kind === 'aborted') patch(key, { state: 'interrupted' })
        void refresh()
      }
    } finally {
      untrack(gen, own)
    }
  }

  async function stop() {
    if (!sessionId) return
    setStopping(true)
    try {
      await api(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST' }, auth)
    } catch (error) {
      if (!auth.signal.aborted) setError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setStopping(false)
    }
  }

  async function remove(target: Session) {
    const title = target.title || '新对话'
    const impact = target.running ? '它正在生成，回答会被停止。' : ''
    if (!confirm(`删除会话「${title}」？历史记录会一并删除，无法恢复。${impact}`)) return
    const mine = sessions?.filter((item) => item.agentId === agentId) ?? []
    const selected = view.current.id === target.id
    // 删除会中止这个会话的轮次，这些流的收尾不能再改写视图
    const gen = selected ? ++view.current.gen : view.current.gen
    try {
      await api(`/api/sessions/${encodeURIComponent(target.id)}`, { method: 'DELETE' }, auth)
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        if (!auth.signal.aborted) setError(errorMessage(error))
        if (selected && !auth.signal.aborted) void load(gen)
        return
      }
    }
    setSessions((all) => all?.filter((item) => item.id !== target.id) ?? all)
    if (selected) show(agentId, mine.find((item) => item.id !== target.id)?.id ?? '')
  }

  const mine = sessions?.filter((item) => item.agentId === agentId) ?? []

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
        <select value={agentId} onChange={(event) => choose(event.currentTarget.value)} disabled={busy || settings || panel === 'agents' || panel === 'models'}>
          <option value="">请选择</option>
          {agents?.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>}
      {agentId && <button type="button" className="quiet" disabled={generating} onClick={() => { setPanel(null); setSettings(true) }}>智能体设置</button>}
      {agentId && <button type="button" className="quiet" disabled={generating} onClick={() => { setPanel(null); setSettings(false); setMemoryOpen(true) }}>记忆</button>}
      {agentId && <button type="button" className="quiet" aria-pressed={panel === 'tasks'} onClick={() => { setSettings(false); setPanel(panel === 'tasks' ? null : 'tasks') }}>定时任务</button>}
      <button type="button" className="quiet" disabled={generating} onClick={() => { setSettings(false); setPanel('models') }}>模型池</button>
      <button type="button" className="quiet" disabled={generating} onClick={() => { setSettings(false); setPanel('agents') }}>智能体管理</button>
      {agentId && <div className="inline-row">
        <button type="button" className="quiet" aria-expanded={extension === 'skills'}
          onClick={() => setExtension(extension === 'skills' ? null : 'skills')}>技能管理</button>
        <button type="button" className="quiet" aria-expanded={extension === 'mcp'}
          onClick={() => setExtension(extension === 'mcp' ? null : 'mcp')}>MCP 管理</button>
      </div>}
    </div>
    {panel === 'tasks' && agentId && <AgentTasks key={agentId} auth={auth} agentId={agentId} timezone={user.timezone ?? ''} />}
    {panel === 'models' && <ModelConnections auth={auth} onClose={() => { setPanel(null); setRevision((n) => n + 1) }} />}
    {panel === 'agents' && <AgentManagement auth={auth} onClose={() => { setPanel(null); setRevision((n) => n + 1) }} onRemoved={(id) => { if (id === agentId) choose('') }} onEnter={(id) => { setPanel(null); choose(id); setRevision((n) => n + 1) }} />}
    {settings && <AgentSettingsForm auth={auth} agentId={agentId} onClose={() => setSettings(false)} onSaved={(agent) => {
      setModel(agent.modelID); setModels(agent.models); setModelOverride(''); setThinking(''); setSettings(false)
    }} />}
    {agentId && memoryOpen && <MemoryDialog auth={auth} agentId={agentId} onClose={() => setMemoryOpen(false)} />}
    {agentId && extension === 'skills' && <AgentSkills key={agentId} auth={auth} agentId={agentId}
      onClose={() => setExtension(null)} onChanged={() => { if (view.current.agent === agentId) setSkillRevision(n => n + 1) }} />}
    {agentId && extension === 'mcp' && <AgentMcp key={agentId} auth={auth} agentId={agentId}
      workspaceId={workspaceId} onClose={() => setExtension(null)} />}
    <div className="workspace-body">
      {agentId && <aside className="sessions" aria-label="会话列表">
        <button type="button" className="quiet" onClick={() => open(agentId, '')}>新建对话</button>
        <ul>
          {mine.map((item) => <li key={item.id} className={item.id === sessionId ? 'active' : ''}>
            <button type="button" className="session-open" title={item.running ? '生成中' : undefined} onClick={() => open(agentId, item.id)}>
              {item.running && <span className="running-dot" aria-hidden="true" />}
              <span>{item.title || '新对话'}</span>
            </button>
            <button type="button" className="session-delete" aria-label={`删除 ${item.title || '新对话'}`} onClick={() => void remove(item)}>×</button>
          </li>)}
        </ul>
      </aside>}
      <div className="conversation">
        <AgentKnowledge auth={auth} agentId={agentId} />
        <section className="transcript" aria-label="对话消息">
          {!error && !agents && <p role="status">正在加载智能体…</p>}
          {agents?.length === 0 && <p>暂无智能体。请在智能体管理中创建一个。</p>}
          {Boolean(agents?.length) && !agentId && <p>选择一个智能体开始对话。</p>}
          {agentId && turns === null && !error && <p role="status">正在加载会话…</p>}
          {agentId && model === null && !error && <p role="status">正在检查模型…</p>}
          {model === '' && <p>这个智能体没有可用模型。请在模型池添加模型，然后在智能体设置中选用。</p>}
          {turns?.map(({ key, prompt, messages, state, note }) => <div className="turn" key={key}>
            {prompt && <p className="prompt">{prompt}</p>}
            {messages.map((message, index) => <MessageView key={index} message={message} running={generating && !state} />)}
            {state === 'interrupted' && <p className="note">已中断</p>}
            {state === 'failed' && <p className="note error">{note}</p>}
          </div>)}
        </section>
        {agentId && <section className="panel" aria-label="工作区管理">
          <div className="inline-row">
            <label>工作区 <select value={workspaceId} disabled={busy || generating || model === null} onChange={event => void bind(event.currentTarget.value)}>
              <option value="">未挂载</option>
              {workspaceId && !mounted && <option value={workspaceId} disabled>工作区不可用</option>}
              {workspaces.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select></label>
            <button type="button" disabled={busy || generating} onClick={() => void createWorkspace()}>创建工作区</button>
            <button type="button" disabled={!mounted || busy || generating} onClick={() => void destroyWorkspace()}>销毁工作区</button>
            <button type="button" disabled={!mounted || busy} onClick={() => setTerminal(true)}>打开终端</button>
            <label>上传文件 <input type="file" multiple disabled={busy} onChange={event => { void upload(event.currentTarget.files); event.currentTarget.value = '' }} /></label>
          </div>
          {workspaceError && <p role="alert" className="error">{workspaceError}</p>}
        </section>}
        {terminal && workspaceId && <Terminal auth={auth} workspaceId={workspaceId} close={() => setTerminal(false)} />}
        <form className="composer" onSubmit={send}>
          {error && <p role="alert" className="error">{error}</p>}
          {(generating || stale) && <div className="generating">
            <p role="status">{generating ? '正在回答…' : '连接中断，正在重连…'}</p>
            {sessionId && <button type="button" className="quiet" disabled={stopping} onClick={() => void stop()}>停止</button>}
          </div>}
          {Boolean(models.length) && <label>本轮模型<select value={modelOverride} disabled={generating} onChange={(event) => {
            setModelOverride(event.currentTarget.value)
            setThinking('')
          }}><option value="">默认模型</option>{models.map((item) => <option key={item.id} value={item.id}>{item.connectionName ? `${item.name || item.id}（${item.connectionName}）` : item.name || item.id}</option>)}</select></label>}
          {models.find((item) => item.id === (modelOverride || model))?.reasoning && <label>思考等级<select value={thinking} disabled={generating} onChange={(event) => setThinking(event.currentTarget.value)}>
            <option value="">默认</option>{['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => <option key={level} value={level}>{level}</option>)}
          </select></label>}
          {agentId && <SkillPicker key={JSON.stringify([agentId, skillRevision])} auth={auth} agentId={agentId}
            disabled={!model || turns === null}
            onInsert={name => setDraft(current => `${current}${current && !/\s$/.test(current) ? ' ' : ''}@skill:${name} `)} />}
          <label htmlFor="message">消息</label>
          <div className="composer-row">
            <textarea id="message" rows={2} value={draft} disabled={!model || turns === null}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onCompositionStart={() => { composing.current = true }}
              onCompositionEnd={() => { composing.current = false }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }} />
            <button type="submit" disabled={!model || turns === null || !draft.trim()}>{generating ? '打断并发送' : '发送'}</button>
          </div>
        </form>
      </div>
    </div>
  </main>
}
