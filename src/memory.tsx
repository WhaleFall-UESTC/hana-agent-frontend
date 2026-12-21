import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  api, errorMessage,
  type AgentDetail, type Auth, type MemoryEntry, type MemoryState, type RecallModels, type RecallSettings, type Topic,
} from './api'

type Target = 'memory' | 'user'

const targetInfo = {
  memory: { title: '智能体笔记', hint: '环境事实、项目约定、工具心得，智能体自己的笔记。' },
  user: { title: '用户画像', hint: '偏好、沟通风格与工作习惯，智能体对你的了解。' },
} as const

// MemoryManager 是账号级的记忆管理：事实条目、召回配置与话题；传入 agent
// 时置顶当前智能体的记忆设置。工作台与对话页共用，各自挂载时现读。
export function MemoryManager({ auth, agent, onAgentChange }: {
  auth: Auth
  agent?: AgentDetail
  onAgentChange?: (agent: AgentDetail) => void
}) {
  const [models, setModels] = useState<RecallModels | null>(null)
  const [facts, setFacts] = useState<Record<Target, MemoryState> | null>(null)
  const [factsError, setFactsError] = useState('')

  async function loadFacts() {
    setFactsError('')
    try {
      const data = await api<Record<Target, MemoryState>>('/api/memory', {}, auth)
      if (!auth.signal.aborted) setFacts(data)
    } catch (error) {
      if (!auth.signal.aborted) setFactsError(errorMessage(error))
    }
  }

  useEffect(() => { void loadFacts() }, [auth])

  return <>
    {agent && onAgentChange && <AgentMemorySettings auth={auth} agent={agent} defaults={models?.recall} onAgentChange={onAgentChange} />}
    {factsError && <LoadError what="记忆" message={factsError} onRetry={loadFacts} />}
    {facts && (Object.keys(targetInfo) as Target[]).map((target) => (
      <FactsEditor key={target} auth={auth} target={target} state={facts[target]} onReload={loadFacts} />
    ))}
    <RecallSetup auth={auth} onLoaded={setModels} />
    <TopicList auth={auth} configured={models ? models.configured : null} />
  </>
}

// MemoryDialog 是对话页的记忆弹窗：挂载即打开并现读账号记忆与当前
// 智能体设置，关闭即卸载。
export function MemoryDialog({ auth, agentId, onClose }: {
  auth: Auth
  agentId: string
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [agent, setAgent] = useState<AgentDetail | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    ref.current?.showModal()
    return () => ref.current?.close()
  }, [])

  useEffect(() => {
    let active = true
    void api<{ agent: AgentDetail }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth).then(({ agent }) => {
      if (active && !auth.signal.aborted) setAgent(agent)
    }).catch((err: unknown) => {
      if (active && !auth.signal.aborted) setError(errorMessage(err))
    })
    return () => { active = false }
  }, [agentId, auth])

  async function reload() {
    setError('')
    try {
      const { agent } = await api<{ agent: AgentDetail }>(`/api/agents/${encodeURIComponent(agentId)}`, {}, auth)
      if (!auth.signal.aborted) setAgent(agent)
    } catch (err) {
      if (!auth.signal.aborted) setError(errorMessage(err))
    }
  }

  return <dialog ref={ref} className="memory-dialog" aria-labelledby="memory-dialog-title" onClose={onClose}>
    <div className="section-header">
      <h2 id="memory-dialog-title">记忆</h2>
      <button type="button" className="quiet" onClick={onClose}>关闭</button>
    </div>
    {error && <LoadError what="智能体设置" message={error} onRetry={reload} />}
    <MemoryManager auth={auth} agent={agent ?? undefined} onAgentChange={setAgent} />
  </dialog>
}

function LoadError({ what, message, onRetry }: { what: string; message: string; onRetry: () => Promise<void> }) {
  return <div className="inline-row">
    <p role="alert" className="error">无法加载{what}：{message}</p>
    <button type="button" className="quiet" onClick={() => void onRetry()}>重试</button>
  </div>
}

// FactsEditor 维护一类事实条目（笔记或画像）：新增、修改、删除；写入后
// 重新读取，字符用量与服务端保持一致。
function FactsEditor({ auth, target, state, onReload }: {
  auth: Auth
  target: Target
  state: MemoryState
  onReload: () => Promise<void>
}) {
  const { title, hint } = targetInfo[target]
  const [draft, setDraft] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function resetForm() {
    setDraft('')
    setEditingId(null)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = draft.trim()
    if (!content || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const path = `/api/memory/${target}`
      await api(editingId === null ? path : `${path}/${editingId}`, {
        method: editingId === null ? 'POST' : 'PUT', body: JSON.stringify({ content }),
      }, auth)
      resetForm()
      await onReload()
      setNotice('已保存')
    } catch (err) {
      if (!auth.signal.aborted) setError(errorMessage(err))
    } finally {
      if (!auth.signal.aborted) setBusy(false)
    }
  }

  async function remove(entry: MemoryEntry) {
    if (!window.confirm('删除这条记忆？')) return
    setError('')
    setNotice('')
    try {
      await api(`/api/memory/${target}/${entry.id}`, { method: 'DELETE' }, auth)
      if (editingId === entry.id) resetForm()
      await onReload()
      setNotice('已删除')
    } catch (err) {
      if (!auth.signal.aborted) setError(errorMessage(err))
    }
  }

  return <section className="memory-section" aria-label={title}>
    <h3>{title}</h3>
    <p className="muted-meta">{hint}新会话读到编辑后的内容。</p>
    <p className="muted-meta">已用 {state.chars} / {state.limit} 字符</p>
    <ul className="item-list">
      {state.entries.map((entry) => <li className="item-row" key={entry.id}>
        <div className="item-body entry-text">{entry.content}</div>
        <div className="inline-row">
          <button type="button" className="quiet" onClick={() => { setEditingId(entry.id); setDraft(entry.content); setNotice('') }}>编辑</button>
          <button type="button" className="quiet" onClick={() => void remove(entry)}>删除</button>
        </div>
      </li>)}
      {state.entries.length === 0 && <li className="muted-meta">暂无条目。</li>}
    </ul>
    <form className="stack-form" onSubmit={save}>
      <label>{editingId === null ? '新条目' : '修改条目'}
        <textarea name="content" rows={3} value={draft} placeholder="输入记忆内容…" onChange={(event) => setDraft(event.currentTarget.value)} />
      </label>
      <div className="form-actions">
        <button type="submit" disabled={busy || !draft.trim()}>{busy ? '正在保存…' : editingId === null ? '添加条目' : '保存修改'}</button>
        {editingId !== null && <button type="button" className="quiet" onClick={resetForm}>取消编辑</button>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="success">{notice}</p>}
    </form>
  </section>
}

// RecallSetup 配置账号的往日对话召回：embedding 模型非空即启用，清空即
// 关闭。服务端不回传密钥，输入框只在提交时携带，保存后清空。
function RecallSetup({ auth, onLoaded }: { auth: Auth; onLoaded: (models: RecallModels) => void }) {
  const [models, setModels] = useState<RecallModels | null>(null)
  const [loadError, setLoadError] = useState('')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function load() {
    setLoadError('')
    try {
      const { models } = await api<{ models: RecallModels }>('/api/memory/models', {}, auth)
      if (auth.signal.aborted) return
      setModels(models)
      setModel(models.model)
      setBaseUrl(models.baseUrl)
      onLoaded(models)
    } catch (err) {
      if (!auth.signal.aborted) setLoadError(errorMessage(err))
    }
  }

  useEffect(() => { void load() }, [auth])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { models: saved } = await api<{ models: RecallModels }>('/api/memory/models', {
        method: 'PUT', body: JSON.stringify({ model: model.trim(), baseUrl: baseUrl.trim(), apiKey }),
      }, auth)
      setModels(saved)
      setModel(saved.model)
      setBaseUrl(saved.baseUrl)
      setApiKey('')
      onLoaded(saved)
      setNotice(saved.configured ? '召回配置已保存' : '召回已关闭')
    } catch (err) {
      if (!auth.signal.aborted) setError(errorMessage(err))
    } finally {
      if (!auth.signal.aborted) setBusy(false)
    }
  }

  return <section className="memory-section" aria-label="往日对话召回">
    <h3>往日对话召回</h3>
    <p className="muted-meta">按账号保存。填写 embedding 模型后，智能体会记住过往对话，并在新会话里自动想起相关内容；清空模型即关闭。需要 OpenAI 兼容的 /embeddings 端点。</p>
    {loadError && <LoadError what="召回配置" message={loadError} onRetry={load} />}
    {models && <form className="stack-form" onSubmit={save}>
      <label>Embedding 模型
        <input name="embeddingModel" placeholder="如 BAAI/bge-m3" value={model} onChange={(event) => setModel(event.currentTarget.value)} />
      </label>
      <label>Base URL
        <input name="embeddingBaseUrl" placeholder="如 https://api.siliconflow.cn/v1" value={baseUrl} onChange={(event) => setBaseUrl(event.currentTarget.value)} />
      </label>
      <label>API Key
        <input name="embeddingApiKey" type="password" autoComplete="new-password"
          placeholder={models.hasApiKey ? '已保存，留空保持不变' : '未保存'}
          value={apiKey} onChange={(event) => setApiKey(event.currentTarget.value)} />
      </label>
      <div className="form-actions">
        <button type="submit" disabled={busy}>{busy ? '正在保存…' : '保存召回配置'}</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="success">{notice}</p>}
    </form>}
  </section>
}

// TopicList 列出仍可召回的话题；已遗忘的话题不再展示。configured 未知
// （召回配置尚未读到或读取失败）时不给结论性提示。
function TopicList({ auth, configured }: { auth: Auth; configured: boolean | null }) {
  const [topics, setTopics] = useState<Topic[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function load() {
    setLoadError('')
    try {
      const { topics } = await api<{ topics: Topic[] | null }>('/api/memory/episodic/topics', {}, auth)
      if (!auth.signal.aborted) setTopics(topics ?? [])
    } catch (err) {
      if (!auth.signal.aborted) setLoadError(errorMessage(err))
    }
  }

  useEffect(() => { void load() }, [auth])

  async function forget(topic: Topic) {
    if (!window.confirm('遗忘这个话题？其全部对话将退出召回。')) return
    setError('')
    setNotice('')
    try {
      await api(`/api/memory/episodic/topics/${topic.id}`, { method: 'DELETE' }, auth)
      setTopics((prev) => (prev ?? []).filter((item) => item.id !== topic.id))
      setNotice('话题已遗忘')
    } catch (err) {
      if (!auth.signal.aborted) setError(errorMessage(err))
    }
  }

  const active = (topics ?? []).filter((topic) => !topic.forgotten)
  return <section className="memory-section" aria-label="往日话题">
    <h3>往日话题</h3>
    <p className="muted-meta">对话停歇后自动归档成话题。每次被想起会更牢固，长期无人提起会淡忘；手动遗忘后立即退出一切召回。</p>
    {loadError && <LoadError what="话题" message={loadError} onRetry={load} />}
    {!loadError && topics && configured === false && <p className="muted-meta">尚未配置召回模型，智能体不会记录往日对话。</p>}
    {!loadError && topics && configured === true && active.length === 0 && <p className="muted-meta">暂无话题。有过对话并停歇一段时间后自动归档。</p>}
    {!loadError && <ul className="item-list">
      {active.map((topic) => <li className="item-row" key={topic.id}>
        <div className="item-body">
          <div className="item-title">{topic.summary}</div>
          <div className="muted-meta">{[
            `${topic.pageCount} 轮`,
            `想起 ${topic.nVisit} 次`,
            `热度 ${topic.heat.toFixed(2)}`,
            topic.lastVisitAt ? `上次想起 ${topic.lastVisitAt}` : `始于 ${topic.createdAt}`,
            (topic.keywords ?? []).join(' / '),
          ].filter(Boolean).join(' · ')}</div>
        </div>
        <button type="button" className="quiet" onClick={() => void forget(topic)}>遗忘</button>
      </li>)}
    </ul>}
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="success">{notice}</p>}
  </section>
}

// 文本转覆盖值：留空即不覆盖
function overrideOf(text: string): number | null {
  return text.trim() === '' ? null : Number(text)
}

// AgentMemorySettings 是当前智能体的记忆设置：记忆开关即时保存；召回
// 调优与摘要模型只提交改动的字段。覆盖项留空即跟随账号默认值。
function AgentMemorySettings({ auth, agent, defaults, onAgentChange }: {
  auth: Auth
  agent: AgentDetail
  defaults?: RecallSettings
  onAgentChange: (agent: AgentDetail) => void
}) {
  const [memoryEnabled, setMemoryEnabled] = useState(agent.memoryEnabled)
  const [prefetch, setPrefetch] = useState<'follow' | 'on' | 'off'>(
    agent.recallOverride.prefetchEnabled === undefined ? 'follow' : agent.recallOverride.prefetchEnabled ? 'on' : 'off')
  const [minPrefetch, setMinPrefetch] = useState(String(agent.recallOverride.prefetchMinScore ?? ''))
  const [minRecall, setMinRecall] = useState(String(agent.recallOverride.recallMinScore ?? ''))
  const [heatBoost, setHeatBoost] = useState(String(agent.recallOverride.heatBoost ?? ''))
  const [summaryModel, setSummaryModel] = useState(agent.contextSummaryModelId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const placeholder = (value?: number) => value === undefined ? '跟随默认' : `跟随默认 ${value}`

  // 保存成功返回 true；失败时界面由调用方回滚
  async function patch(body: Record<string, unknown>, message: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { agent: saved } = await api<{ agent: AgentDetail }>(`/api/agents/${encodeURIComponent(agent.id)}`, {
        method: 'PUT', body: JSON.stringify(body),
      }, auth)
      onAgentChange(saved)
      setNotice(message)
      return true
    } catch (err) {
      if (!auth.signal.aborted) setError(errorMessage(err))
      return false
    } finally {
      if (!auth.signal.aborted) setBusy(false)
    }
  }

  async function toggleMemory(next: boolean) {
    setMemoryEnabled(next)
    const saved = await patch({ memoryEnabled: next }, next ? '已接入记忆系统，下一轮生效' : '已断开记忆系统，下一轮生效')
    if (!saved) setMemoryEnabled(!next)
  }

  async function saveSummaryModel(next: string) {
    setSummaryModel(next)
    const saved = await patch({ contextSummaryModelId: next }, '摘要模型已保存')
    if (!saved) setSummaryModel(agent.contextSummaryModelId)
  }

  function saveOverrides(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void patch({ recallOverride: {
      prefetchEnabled: prefetch === 'follow' ? null : prefetch === 'on',
      prefetchMinScore: overrideOf(minPrefetch),
      recallMinScore: overrideOf(minRecall),
      heatBoost: overrideOf(heatBoost),
    } }, '召回调优已保存')
  }

  return <section className="memory-section" aria-label="当前智能体">
    <h3>当前智能体：{agent.name}</h3>
    <label className="check-row">
      <input type="checkbox" checked={memoryEnabled} disabled={busy} onChange={(event) => void toggleMemory(event.currentTarget.checked)} />
      接入记忆系统
    </label>
    <form className="stack-form" onSubmit={saveOverrides}>
      <p className="muted-meta">本智能体的往日对话检索行为，留空跟随账号默认值。</p>
      <label>自动召回
        <select value={prefetch} disabled={busy} onChange={(event) => setPrefetch(event.currentTarget.value as typeof prefetch)}>
          <option value="follow">跟随默认</option>
          <option value="on">始终开启</option>
          <option value="off">始终关闭</option>
        </select>
      </label>
      <label>自动召回门槛
        <input type="number" step="any" value={minPrefetch} placeholder={placeholder(defaults?.prefetchMinScore)} onChange={(event) => setMinPrefetch(event.currentTarget.value)} />
      </label>
      <label>recall 工具门槛
        <input type="number" step="any" value={minRecall} placeholder={placeholder(defaults?.recallMinScore)} onChange={(event) => setMinRecall(event.currentTarget.value)} />
      </label>
      <label>热度权重
        <input type="number" step="any" value={heatBoost} placeholder={placeholder(defaults?.heatBoost)} onChange={(event) => setHeatBoost(event.currentTarget.value)} />
      </label>
      <div className="form-actions">
        <button type="submit" disabled={busy}>保存调优</button>
      </div>
    </form>
    {agent.models.length > 0 && <label>摘要模型
      <select value={summaryModel} disabled={busy} onChange={(event) => void saveSummaryModel(event.currentTarget.value)}>
        <option value="">跟随默认</option>
        {agent.models.map((model) => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}
      </select>
    </label>}
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="success">{notice}</p>}
  </section>
}
