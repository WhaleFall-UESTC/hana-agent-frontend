import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, chat, errorMessage, httpStatus, type Agent, type Auth, type History, type Session, type StreamEvent } from './api'

type Turn = {
  key: number
  prompt: string
  reply: string
  // state 只出现在本端看着结束的轮次上：interrupted 被停止或被插队中止，failed 出错
  state?: 'interrupted' | 'failed'
  note?: string
}

const selectionKey = 'hana_workspace'
type Selection = { agent: string; sessions: Record<string, string> }

const historyPath = (id: string) => `/api/sessions/${encodeURIComponent(id)}/history`

let nextKey = 0

// historyTurns 把保存的历史折成轮次：用户消息开一轮，其后的助手消息并进这一轮的回答
// 思考、工具与摘要等消息暂不展示
function historyTurns(messages: History['messages']): Turn[] {
  const turns: Turn[] = []
  for (const { role, content } of messages) {
    if (role === 'user') turns.push({ key: ++nextKey, prompt: content, reply: '' })
    else if (role === 'assistant' && content) {
      if (!turns.length) turns.push({ key: ++nextKey, prompt: '', reply: '' })
      const turn = turns.at(-1)!
      turn.reply += `${turn.reply ? '\n\n' : ''}${content}`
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

export function Workspace({ auth }: { auth: Auth }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [sessions, setSessions] = useState<Session[] | null>(null)
  const [agentId, setAgentId] = useState('')
  const [model, setModel] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState('')
  // turns 为 null 表示当前会话的历史还没加载出来
  const [turns, setTurns] = useState<Turn[] | null>(null)
  const [generating, setGenerating] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const composing = useRef(false)
  const picked = useRef<Selection>(loadSelection())
  const restored = useRef(false)
  // view 标识当前视图，每次切换 gen 递增：旧会话迟到的历史、流式事件和收尾全部作废
  const view = useRef({ agent: '', id: '', gen: 0 })
  // active 是当前视图在途的发送流，非空即生成中
  const active = useRef(new Set<symbol>())

  useEffect(() => {
    void api<{ agents: Agent[] }>('/api/agents', {}, auth).then(({ agents }) => {
      setAgents(agents ?? [])
    }).catch((error: unknown) => {
      if (!auth.signal.aborted) setError(errorMessage(error))
    })
  }, [auth])

  useEffect(() => {
    void api<{ sessions: Session[] }>('/api/sessions', {}, auth).then(({ sessions }) => {
      setSessions(sessions ?? [])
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
    void api<{ agent: { modelID: string } }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth).then(({ agent }) => {
      if (selected) setModel(agent.modelID)
    }).catch((error: unknown) => {
      if (selected && !auth.signal.aborted) setError(errorMessage(error))
    })
    return () => { selected = false }
  }, [agentId, auth])

  const current = (gen: number) => view.current.gen === gen

  const patch = (key: number, change: Partial<Turn>) => setTurns((all) => all?.map((turn) => turn.key === key ? { ...turn, ...change } : turn) ?? null)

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
      setSessions(sessions ?? [])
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
    active.current.clear()
    const gen = ++view.current.gen
    view.current.agent = agent
    view.current.id = id
    setSessionId(id)
    remember(agent, id)
    setTurns(id ? null : [])
    setGenerating(false)
    setError('')
    if (id) void load(gen)
  }

  function choose(id: string) {
    setAgentId(id)
    setModel(null)
    setError('')
    if (!sessions) return
    const mine = sessions.filter((item) => item.agentId === id)
    const wanted = picked.current.sessions[id]
    open(id, mine.some((item) => item.id === wanted) ? wanted : mine[0]?.id ?? '')
  }

  // load 取当前会话的历史
  async function load(gen: number) {
    const id = view.current.id
    const since = nextKey
    try {
      const data = await api<History>(historyPath(id), {}, auth)
      if (!current(gen)) return
      const base = historyTurns(data.messages)
      // 取历史期间新发出的消息接在后面
      setTurns((all) => [...base, ...(all?.filter((turn) => turn.key > since) ?? [])])
      markRunning(id, data.running)
    } catch (error) {
      if (current(gen)) setError(errorMessage(error))
    }
  }

  const markRunning = (id: string, running: boolean) => setSessions((all) => all?.map((item) => item.id === id ? { ...item, running } : item) ?? all)

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const prompt = draft.trim()
    if (!prompt || !model || turns === null || composing.current) return
    const { gen } = view.current
    const agent = agentId
    setDraft('')
    setError('')
    const key = ++nextKey
    const own = track(gen)
    setTurns((all) => [...all ?? [], { key, prompt, reply: '' }])
    let reply = ''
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
      const end = await chat(auth, id, { message: prompt, mode: generating ? 'preempt' : 'queue' }, auth.signal, (event) => {
        if (event.type !== 'text_delta') return
        reply += event.content ?? ''
        if (current(gen)) patch(key, { reply })
      })
      if (end.kind === 'detached') return
      if (!current(gen)) {
        void refresh()
        return
      }
      if (end.kind === 'error') {
        // 一个字都没回：当作没发出去，恢复输入
        if (!reply) {
          setTurns((all) => all?.filter((turn) => turn.key !== key) ?? null)
          setDraft(prompt)
        }
        setError(end.message)
        void refresh()
      } else if (end.kind === 'closed') {
        setError('回答中途断开')
        void refresh()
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
      if (httpStatus(error) !== 404) {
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
      <h1>对话预览</h1>
      {Boolean(agents?.length) && <label className="agent-picker">智能体
        <select value={agentId} onChange={(event) => choose(event.currentTarget.value)}>
          <option value="">请选择</option>
          {agents?.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>}
    </div>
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
        <section className="transcript" aria-label="对话消息">
          {!error && !agents && <p role="status">正在加载智能体…</p>}
          {agents?.length === 0 && <p>暂无智能体。请先在<a href="/">旧版工作台</a>创建一个。</p>}
          {Boolean(agents?.length) && !agentId && <p>选择一个智能体开始对话。</p>}
          {agentId && turns === null && !error && <p role="status">正在加载会话…</p>}
          {agentId && model === null && !error && <p role="status">正在检查模型…</p>}
          {model === '' && <p>这个智能体没有可用模型。请在<a href="/">旧版工作台</a>的模型池添加模型，然后在智能体设置中选用。</p>}
          {turns?.map(({ key, prompt, reply, state, note }) => <div className="turn" key={key}>
            {prompt && <p className="prompt">{prompt}</p>}
            {reply && <p className="reply">{reply}</p>}
            {state === 'interrupted' && <p className="note">已中断</p>}
            {state === 'failed' && <p className="note error">{note}</p>}
          </div>)}
        </section>
        <form className="composer" onSubmit={send}>
          {error && <p role="alert" className="error">{error}</p>}
          {generating && <div className="generating">
            <p role="status">正在回答…</p>
            {sessionId && <button type="button" className="quiet" disabled={stopping} onClick={() => void stop()}>停止</button>}
          </div>}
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
