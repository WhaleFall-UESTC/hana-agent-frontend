import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, errorMessage, type Auth, type ObsSession, type TracePage, type TraceSummary } from './api'
import { fmtDur, fmtTime, TraceDetailPanel } from './trace-detail'

const AUTO_REFRESH_MS = 2000

// 会话筛选取自入口链接的 ?session= 参数（对话页跳转与旧书签同款格式）
function sessionFilterFromHash(): string {
  return new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('session') ?? ''
}

function titleOf(sessionId: string, sessions: ObsSession[] | null) {
  const found = sessions?.find((session) => session.id === sessionId)
  if (found) return found.title || '未命名对话'
  return sessionId ? sessionId.slice(0, 8) : '未知会话'
}

function matches(trace: TraceSummary, query: string, sessions: ObsSession[] | null) {
  if (!query) return true
  return trace.sessionId.toLowerCase().includes(query)
    || trace.id.toLowerCase().includes(query)
    || titleOf(trace.sessionId, sessions).toLowerCase().includes(query)
}

export function ObsView({ auth }: { auth: Auth }) {
  const [sessions, setSessions] = useState<ObsSession[] | null>(null)
  const [traces, setTraces] = useState<TraceSummary[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [sessionFilter, setSessionFilter] = useState(sessionFilterFromHash)
  const [search, setSearch] = useState('')
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [selectedTraceId, setSelectedTraceId] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)

  const refresh = useCallback(() => setReloadSeq((n) => n + 1), [])

  useEffect(() => {
    // active 守卫：筛选或刷新切换后，迟到的响应不得写回旧数据
    let active = true
    setLoadError('')
    void api<{ sessions: ObsSession[] | null }>('/api/observability/sessions', {}, auth).then((data) => {
      if (active) setSessions(data.sessions ?? [])
    }).catch((err: unknown) => {
      if (active && !auth.signal.aborted) setLoadError(errorMessage(err))
    })
    const query = sessionFilter ? `?sessionId=${encodeURIComponent(sessionFilter)}` : ''
    void api<TracePage>(`/api/observability/traces${query}`, {}, auth).then((data) => {
      if (active) setTraces(data.traces ?? [])
    }).catch((err: unknown) => {
      if (active && !auth.signal.aborted) setLoadError(errorMessage(err))
    })
    return () => { active = false }
  }, [auth, sessionFilter, reloadSeq])

  useEffect(() => {
    if (!autoRefresh) return
    const timer = window.setInterval(refresh, AUTO_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [autoRefresh, refresh])

  const shown = useMemo(() => {
    const query = search.trim().toLowerCase()
    return (traces ?? []).filter((trace) => matches(trace, query, sessions))
  }, [traces, sessions, search])

  const emptyText = sessions !== null && sessions.length === 0
    ? '还没有会话。先到对话页发起一次对话，再来查看调用链路。'
    : (traces?.length ?? 0) === 0
      ? (sessionFilter ? '这个会话还没有调用记录。' : '暂无调用记录，进行一次对话后会自动出现。')
      : '没有匹配的调用记录。换个会话或搜索词试试。'

  return <main className="obs-page">
    <div className="page-header">
      <div>
        <h1>调用链路</h1>
        <p className="muted-meta">查看会话的模型与工具调用记录</p>
      </div>
    </div>
    <div className="obs-layout">
      <nav className="panel obs-sessions" aria-label="会话筛选">
        <button type="button" className={`sess-item${sessionFilter === '' ? ' active' : ''}`} onClick={() => setSessionFilter('')}>
          <span className="item-title">全部对话</span>
        </button>
        {sessions?.map((session) => <button type="button" key={session.id}
          className={`sess-item${sessionFilter === session.id ? ' active' : ''}`} onClick={() => setSessionFilter(session.id)}>
          <span className="item-title">{session.title || '未命名对话'}</span>
          <span className="muted-meta">{fmtTime(session.updatedAt)}</span>
        </button>)}
        {sessionFilter && !sessions?.some((session) => session.id === sessionFilter) &&
          <p className="muted-meta">会话 {sessionFilter.slice(0, 8)}</p>}
      </nav>
      <div className="obs-main">
        <section className="panel" aria-label="调用记录">
          <div className="obs-toolbar">
            <h2>{sessionFilter === '' ? '全部对话' : titleOf(sessionFilter, sessions)}</h2>
            <label className="obs-search">搜索
              <input value={search} onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder="会话 ID / 标题 / 链路编号" />
            </label>
            <label className="obs-auto">自动刷新
              <input type="checkbox" checked={autoRefresh} onChange={(event) => setAutoRefresh(event.currentTarget.checked)} />
            </label>
            <button type="button" className="quiet" onClick={refresh}>刷新</button>
          </div>
          <p className="muted-meta" aria-live="polite">{traces !== null && !loadError && `${shown.length} 条`}</p>
          {loadError && <p role="alert" className="error">{loadError}</p>}
          {!loadError && traces === null && <p role="status">正在加载调用记录…</p>}
          {traces !== null && !loadError && shown.length === 0 && <p role="status">{emptyText}</p>}
          {shown.map((trace) => <button type="button" key={trace.id}
            className={`trace-row${trace.id === selectedTraceId ? ' selected' : ''}`} onClick={() => setSelectedTraceId(trace.id)}>
            <span className="row-head">
              <span className="muted-meta">{fmtTime(trace.startedAt)}</span>
              {trace.running
                ? <span className="tag running">● 进行中</span>
                : <span className="tag">{fmtDur(trace.durationMs)}</span>}
              {sessionFilter === '' && <span className="tag">{titleOf(trace.sessionId, sessions)}</span>}
            </span>
            <span className="row-tags">
              {trace.tokens.total > 0 && <span className="tag tokens">tokens {trace.tokens.total}</span>}
              <span className="tag">turn × {trace.turns}</span>
              <span className="tag">llm × {trace.llmCalls}</span>
              {trace.toolCalls > 0 && <span className="tag">tool × {trace.toolCalls}</span>}
              {trace.models.map((model) => <span className="tag model" key={model}>{model}</span>)}
              {trace.hasError && <span className="tag err">有错误</span>}
            </span>
          </button>)}
        </section>
        {selectedTraceId && <TraceDetailPanel auth={auth} traceId={selectedTraceId}
          onClose={() => setSelectedTraceId('')} onCompleted={refresh} />}
      </div>
    </div>
  </main>
}
