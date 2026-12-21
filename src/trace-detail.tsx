import { useEffect, useState } from 'react'
import { ApiError, api, errorMessage, type Auth, type TraceDetail, type TraceSpan } from './api'

const RUNNING_POLL_MS = 2000

type Block = { type: string; text?: string; thinking?: string; mimeType?: string; name?: string; arguments?: unknown }
type MessageLike = { role?: string; content?: Block[]; toolName?: string; summary?: string }
type UsageLike = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number; cost?: { total?: number } }

export function fmtTime(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function fmtDur(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`
}

// 时间值是否未定稿（Go 零值时间，进行中的 span 还没有结束时刻）
export function isZeroTime(iso: string) {
  const year = new Date(iso).getFullYear()
  return Number.isNaN(year) || year < 2000
}

function spanStart(span: TraceSpan) {
  return isZeroTime(span.startTime) ? null : new Date(span.startTime).getTime()
}
function spanEnd(span: TraceSpan) {
  return isZeroTime(span.endTime) ? null : new Date(span.endTime).getTime()
}
function isRunningSpan(span: TraceSpan) {
  return spanEnd(span) === null
}

function usageOf(span: TraceSpan): UsageLike | null {
  const usage = (span.outputs as { usage?: UsageLike } | null)?.usage
  if (!usage) return null
  const total = usage.totalTokens ?? 0
  if (!total && !usage.input && !usage.output) return null
  return usage
}

function usageTotal(usage: UsageLike) {
  return usage.totalTokens ?? (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
}

type SpanRow = { span: TraceSpan; depth: number; tokens: number }

// 深度优先摊平 span 树；tokens 是该行自身与其子树的 LLM 用量合计
function flattenSpans(root: TraceSpan | undefined): SpanRow[] {
  if (!root) return []
  const rows: SpanRow[] = []
  const walk = (span: TraceSpan, depth: number): number => {
    const row: SpanRow = { span, depth, tokens: 0 }
    rows.push(row)
    const usage = span.type === 'llm' ? usageOf(span) : null
    let tokens = usage ? usageTotal(usage) : 0
    for (const child of span.children ?? []) tokens += walk(child, depth + 1)
    row.tokens = tokens
    return tokens
  }
  walk(root, 0)
  return rows.sort((a, b) => (spanStart(a.span) ?? 0) - (spanStart(b.span) ?? 0))
}

function renderBlock(block: Block, key: number) {
  switch (block.type) {
    case 'text':
      return <div className="blk" key={key}>{block.text}</div>
    case 'thinking':
      return <details className="blk think-box" key={key} open={(block.thinking ?? '').length < 4000}>
        <summary>思考（{(block.thinking ?? '').length} 字）</summary>
        <div className="pre-wrap">{block.thinking}</div>
      </details>
    case 'image':
      return <div className="blk" key={key}>[图片 {block.mimeType ?? ''}]</div>
    case 'toolCall':
      return <details className="blk toolcall" key={key}>
        <summary>调用 {block.name}</summary>
        <pre>{JSON.stringify(block.arguments ?? null, null, 2)}</pre>
      </details>
    default:
      return <div className="blk" key={key}>{JSON.stringify(block)}</div>
  }
}

function roleLabel(message: MessageLike) {
  if (message.role === 'toolResult') return `tool 结果 · ${message.toolName ?? ''}`
  if (message.role === 'compactionSummary') return '上下文摘要'
  return message.role ?? ''
}

function messageBody(message: MessageLike) {
  if (message.role === 'compactionSummary') return <div className="blk">{message.summary}</div>
  return (message.content ?? []).map(renderBlock)
}

function ContextView({ inputs }: { inputs: unknown }) {
  const context = inputs as { systemPrompt?: string; messages?: MessageLike[]; tools?: { name: string; parameters?: unknown; rawSchema?: unknown }[] } | null
  if (!context) return <em>（无）</em>
  const messages = context.messages ?? []
  const tools = context.tools ?? []
  return <>
    {context.systemPrompt && <details className="sec">
      <summary>系统提示词</summary>
      <pre>{context.systemPrompt}</pre>
    </details>}
    <details className="sec" open>
      <summary>消息 × {messages.length}</summary>
      {messages.map((message, index) => <div className={`msg ${message.role ?? ''}`} key={index}>
        <div className="role">{roleLabel(message)}</div>
        {messageBody(message)}
      </div>)}
    </details>
    {tools.length > 0 && <details className="sec">
      <summary>工具 × {tools.length}</summary>
      {tools.map((tool) => <details className="sec tool-schema" key={tool.name}>
        <summary>{tool.name}</summary>
        <pre>{JSON.stringify(tool.parameters ?? tool.rawSchema ?? {}, null, 2)}</pre>
      </details>)}
    </details>}
  </>
}

function AssistantView({ span, running }: { span: TraceSpan; running: boolean }) {
  const message = span.outputs as (MessageLike & { stopReason?: string; errorMessage?: string }) | null
  if (!message) return <em>{running ? '（流式输出完成后显示）' : '（无）'}</em>
  return <>
    {(message.content ?? []).map(renderBlock)}
    {(message.stopReason || message.errorMessage) && <div className="meta">
      {message.stopReason}
      {message.errorMessage && <span className="error"> {message.errorMessage}</span>}
    </div>}
  </>
}

function ToolResultView({ span, running }: { span: TraceSpan; running: boolean }) {
  const out = span.outputs as { Content?: Block[]; content?: Block[]; Details?: unknown; details?: unknown; text?: string } | null
  if (!out) return <em>{running ? '（执行完成后显示）' : '（无）'}</em>
  const blocks = out.Content ?? out.content
  const details = out.Details ?? out.details
  return <>
    {Array.isArray(blocks) ? blocks.map(renderBlock) : out.text ? <div className="blk">{out.text}</div> : null}
    {details != null && details !== '' && <details className="sec">
      <summary>Details</summary>
      <pre>{JSON.stringify(details, null, 2)}</pre>
    </details>}
  </>
}

function SpanDetail({ span }: { span: TraceSpan }) {
  const [inputTab, setInputTab] = useState<'visual' | 'raw'>('visual')
  const running = isRunningSpan(span)
  const start = spanStart(span)
  const end = spanEnd(span)
  const usage = span.type === 'llm' ? usageOf(span) : null
  const turnStats = span.type === 'turn'
    ? flattenSpans(span).reduce(({ llms, tools }, { span: s }) => ({
        llms: llms + (s.type === 'llm' ? 1 : 0),
        tools: tools + (s.type === 'tool' ? 1 : 0),
      }), { llms: 0, tools: 0 })
    : null

  return <div className="span-detail">
    <div className="sd-head">
      <span className={`badge ${span.type}`}>{span.type}</span>
      <span className="sd-title">{span.name}</span>
      {running ? <span className="sd-status running">● 进行中</span>
        : span.isError ? <span className="sd-status err">✗ 失败</span>
        : <span className="sd-status ok">✓</span>}
      <span className="muted-meta">{running && start ? `已运行 ${fmtDur(Date.now() - start)}` : fmtDur((end ?? 0) - (start ?? 0))}</span>
      {start && <span className="muted-meta">{fmtTime(span.startTime)}</span>}
    </div>
    {span.isError && span.error && <div className="msg"><div className="role">错误</div><div className="blk error">{span.error}</div></div>}
    {usage && <div className="sd-head">
      <span className="tag tokens">tokens {usageTotal(usage)}</span>
      <span className="tag tokens">输入 {usage.input ?? 0} · 输出 {usage.output ?? 0}</span>
      <span className="tag tokens">缓存读 {usage.cacheRead ?? 0} · 缓存写 {usage.cacheWrite ?? 0}</span>
      {usage.cost?.total != null && usage.cost.total !== 0 && <span className="tag tokens">${usage.cost.total}</span>}
    </div>}
    {span.type === 'llm' && <>
      <details className="sec" open>
        <summary>输入快照（完整请求 · {(span.inputs as { messages?: unknown[] } | null)?.messages?.length ?? 0} 条消息）</summary>
        <div className="tabs" role="tablist">
          <button type="button" className={inputTab === 'visual' ? 'tab active' : 'tab'} onClick={() => setInputTab('visual')}>可视化</button>
          <button type="button" className={inputTab === 'raw' ? 'tab active' : 'tab'} onClick={() => setInputTab('raw')}>原始 JSON</button>
        </div>
        {inputTab === 'visual'
          ? <ContextView inputs={span.inputs} />
          : <pre className="raw-pre">{span.inputs ? JSON.stringify(span.inputs, null, 2) : '（无）'}</pre>}
      </details>
      <details className="sec" open>
        <summary>输出{running ? '（流式输出完成后显示）' : ''}</summary>
        <AssistantView span={span} running={running} />
      </details>
    </>}
    {span.type === 'tool' && <>
      <details className="sec" open>
        <summary>参数</summary>
        <pre className="raw-pre">{span.inputs != null ? JSON.stringify(span.inputs, null, 2) : '（无）'}</pre>
      </details>
      <details className="sec" open>
        <summary>结果{running ? '（执行完成后显示）' : ''}</summary>
        <ToolResultView span={span} running={running} />
      </details>
    </>}
    {span.type === 'turn' && turnStats && <p className="muted-meta">包含 {turnStats.llms} 次 LLM 调用 · {turnStats.tools} 次工具执行</p>}
    {span.type === 'compaction' && span.outputs != null && <pre className="raw-pre">{JSON.stringify(span.outputs, null, 2)}</pre>}
  </div>
}

// 选中的 span 不在当前树里（新一轮轮询后结构变化）时回退到第一个 LLM
function pickSpanRow(rows: SpanRow[], selectedId: string) {
  return rows.find((row) => row.span.id === selectedId)
    ?? rows.find((row) => row.span.type === 'llm')
    ?? rows[0]
}

function Timeline({ rows, selectedId, onSelect }: { rows: SpanRow[]; selectedId: string; onSelect: (id: string) => void }) {
  const now = Date.now()
  let t0 = Infinity
  let tEnd = 0
  for (const { span } of rows) {
    const s = spanStart(span)
    if (s != null && s < t0) t0 = s
    const e = spanEnd(span) ?? now
    if (e > tEnd) tEnd = e
  }
  if (!Number.isFinite(t0)) t0 = now
  const total = Math.max(tEnd - t0, 1)
  const selected = pickSpanRow(rows, selectedId)

  return <div className="timeline" aria-label="时间线">
    {rows.map(({ span, depth, tokens }) => {
      const start = spanStart(span) ?? t0
      const running = isRunningSpan(span)
      const end = spanEnd(span) ?? now
      const left = Math.min(((start - t0) / total) * 100, 99)
      const width = Math.min(Math.max(((end - start) / total) * 100, 0.6), 100 - left)
      const usage = span.type === 'llm' ? usageOf(span) : null
      return <button type="button" className={`tl-row${span.id === selected?.span.id ? ' selected' : ''}${running ? ' running-row' : ''}`}
        key={span.id} style={{ paddingLeft: 4 + depth * 16 }} onClick={() => onSelect(span.id)}>
        <span className="tl-offset">+{fmtDur(start - t0)}</span>
        <span className={`badge ${span.type}`}>{span.type}</span>
        <span className="tl-name">{span.name}</span>
        <span className="tl-dur">{running ? '…' : fmtDur(end - start)}</span>
        {usage && <span className="tl-tokens">⬡ {usageTotal(usage)}</span>}
        {span.type !== 'llm' && tokens > 0 && <span className="tl-tokens">⬡ {tokens}</span>}
        {span.isError && <span className="sd-status err">✗</span>}
        <span className="tl-lane"><span className="tl-bar" style={{ left: `${left}%`, width: `${width}%` }} /></span>
      </button>
    })}
  </div>
}

export function TraceDetailPanel({ auth, traceId, onClose, onCompleted }: {
  auth: Auth
  traceId: string
  onClose: () => void
  onCompleted: () => void
}) {
  const [detail, setDetail] = useState<TraceDetail | null>(null)
  const [error, setError] = useState('')
  const [selectedSpanId, setSelectedSpanId] = useState('')

  useEffect(() => {
    // active 守卫：切到别的记录或关闭后，迟到的响应不得覆盖新状态
    let active = true
    let timer: number | undefined
    let sawRunning = false
    const load = async () => {
      try {
        const data = await api<TraceDetail>(`/api/observability/traces/${encodeURIComponent(traceId)}`, {}, auth)
        if (!active) return
        setDetail(data)
        setError('')
        if (data.summary.running) {
          sawRunning = true
          timer = window.setTimeout(load, RUNNING_POLL_MS)
          return
        }
        // 只有见过进行中再转完成的才刷列表；打开已是完成的记录无需刷
        if (sawRunning) onCompleted()
      } catch (err) {
        if (!active || auth.signal.aborted) return
        setError(errorMessage(err))
        // 记录已不存在时不再轮询；其余失败按周期重试直至完成
        if (!(err instanceof ApiError) || err.status !== 404) timer = window.setTimeout(load, RUNNING_POLL_MS)
      }
    }
    void load()
    return () => {
      active = false
      if (timer) window.clearTimeout(timer)
    }
  }, [auth, traceId, onCompleted])

  const summary = detail?.summary
  const tokens = summary?.tokens

  return <section className="panel obs-detail" aria-label="链路详情">
    <div className="section-header">
      <h2>Trace {traceId.slice(0, 8)}</h2>
      <button type="button" className="quiet" onClick={onClose}>关闭详情</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {summary && tokens && <div className="sd-head">
      {summary.running
        ? <span className="tag running">● 进行中</span>
        : <span className="tag">耗时 {fmtDur(summary.durationMs)}</span>}
      {tokens.total > 0 && <>
        <span className="tag tokens">tokens {tokens.total}</span>
        <span className="tag tokens">输入 {tokens.input} · 输出 {tokens.output}</span>
        <span className="tag tokens">缓存读 {tokens.cacheRead} · 缓存写 {tokens.cacheWrite}</span>
      </>}
      <span className="tag">turn × {summary.turns}</span>
      <span className="tag">llm × {summary.llmCalls}</span>
      {summary.toolCalls > 0 && <span className="tag">tool × {summary.toolCalls}</span>}
      {summary.models.map((model) => <span className="tag model" key={model}>{model}</span>)}
      {summary.hasError && <span className="tag err">有错误</span>}
      <span className="muted-meta">session {summary.sessionId.slice(0, 8)} · {fmtTime(detail!.trace.startedAt)}</span>
    </div>}
    {detail && (() => {
      const rows = flattenSpans(detail.trace.root)
      const selected = pickSpanRow(rows, selectedSpanId)
      return <>
        <Timeline rows={rows} selectedId={selectedSpanId} onSelect={setSelectedSpanId} />
        {selected ? <SpanDetail span={selected.span} /> : <p className="muted-meta">无数据</p>}
      </>
    })()}
  </section>
}
