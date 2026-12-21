import { useEffect, useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'

type Model = { id?: string; upstreamId: string; name: string; reasoning?: boolean; contextWindow?: number; selected: boolean; contextUnknown?: boolean }
type Connection = { id: string; name: string; provider: string; baseUrl: string; hasApiKey: boolean; models: Model[] }
type Draft = { id?: string; name: string; provider: string; baseUrl: string; apiKey: string; hasApiKey: boolean; models: Model[] }
type Impact = { agents: { id: string; name: string }[]; tasks: { id: string; name: string }[] }
type Discovery = { id: string; name: string; reasoning?: boolean; contextWindow?: number }

const empty = (): Draft => ({ name: '', provider: 'openai', baseUrl: '', apiKey: '', hasApiKey: false, models: [] })
const presets = [
  { name: '自定义', baseUrl: '' },
  { name: 'GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1' },
]

export function ModelConnections({ auth, onClose }: { auth: Auth; onClose: () => void }) {
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [manual, setManual] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{ kind: 'save' | 'delete'; impact: Impact; removed: Model[] } | null>(null)

  async function load() {
    const result = await api<{ connections: Connection[] }>('/api/model-connections', {}, auth)
    setConnections(result.connections)
  }
  useEffect(() => { void load().catch((reason: unknown) => { if (!auth.signal.aborted) setError(errorMessage(reason)) }) }, [auth])
  function edit(connection?: Connection) {
    setDraft(connection ? { ...connection, apiKey: '', models: connection.models.map((m) => ({ ...m, selected: true, contextUnknown: !m.contextWindow })) } : empty())
    setPending(null); setError(''); setNotice(''); setManual('')
  }
  function changeModel(index: number, values: Partial<Model>) {
    setDraft((current) => current && ({ ...current, models: current.models.map((m, i) => i === index ? { ...m, ...values } : m) }))
  }
  async function discover() {
    if (!draft) return
    setBusy(true); setError(''); setNotice('')
    try {
      const suffix = draft.id ? `/${encodeURIComponent(draft.id)}` : ''
      const { models } = await api<{ models: Discovery[] }>(`/api/model-connections${suffix}/discover`, {
        method: 'POST', body: JSON.stringify({ provider: draft.provider, baseUrl: draft.baseUrl, apiKey: draft.apiKey }),
      }, auth)
      let catalog: Discovery[] = []
      try { catalog = (await api<{ models: Discovery[] }>('/api/model-connections/catalog', { method: 'POST', body: JSON.stringify({ ids: models.map((m) => m.id) }) }, auth)).models }
      catch { setNotice('公开模型目录不可用，请手动确认模型能力。') }
      const additions = models.filter((m) => !draft.models.some((old) => old.upstreamId === m.id)).map((m) => {
        const info = catalog.find((item) => item.id === m.id)
        return { upstreamId: m.id, name: m.name || m.id, reasoning: m.reasoning ?? info?.reasoning, contextWindow: m.contextWindow ?? info?.contextWindow, selected: false }
      })
      setDraft({ ...draft, models: [...draft.models, ...additions] })
    } catch (reason) { if (!auth.signal.aborted) setError(errorMessage(reason)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }
  async function prepare(kind: 'save' | 'delete') {
    if (!draft) return
    const removed = draft.models.filter((m) => m.id && (kind === 'delete' || !m.selected))
    if (!removed.length && kind === 'save') { await commit(kind); return }
    if (!removed.length) { setPending({ kind, impact: { agents: [], tasks: [] }, removed }); return }
    setBusy(true); setError('')
    try {
      const { impact } = await api<{ impact: Impact }>('/api/model-connections/impact', { method: 'POST', body: JSON.stringify({ ids: removed.map((m) => m.id) }) }, auth)
      setPending({ kind, impact, removed })
    } catch (reason) { if (!auth.signal.aborted) setError(errorMessage(reason)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }
  async function commit(kind: 'save' | 'delete') {
    if (!draft) return
    setBusy(true); setError('')
    try {
      const path = `/api/model-connections${draft.id ? `/${encodeURIComponent(draft.id)}` : ''}`
      await api(path, kind === 'delete' ? { method: 'DELETE' } : {
        method: draft.id ? 'PUT' : 'POST', body: JSON.stringify({ ...draft, models: draft.models.filter((m) => m.selected).map((m) => ({ ...m, contextWindow: m.contextWindow || 0 })) }),
      }, auth)
      await load(); setDraft(null); setPending(null)
    } catch (reason) { if (!auth.signal.aborted) setError(errorMessage(reason)) }
    finally { if (!auth.signal.aborted) setBusy(false) }
  }
  const invalid = draft?.models.some((m) => m.selected && (m.reasoning === undefined || (!m.contextWindow && !m.contextUnknown)))
  function submit(event: FormEvent) { event.preventDefault(); void prepare('save') }
  return <section className="settings" aria-label="模型池">
    <h2>模型池</h2>
    {error && <p role="alert" className="error">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!draft && <>
      {!connections && !error && <p>正在加载模型池…</p>}
      {connections?.map((connection) => <p key={connection.id}>{connection.name}（{connection.models.length} 个模型） <button type="button" className="quiet" onClick={() => edit(connection)}>编辑</button></p>)}
      {connections && <button type="button" onClick={() => edit()}>添加连接</button>}
      <button type="button" className="quiet" onClick={onClose}>返回</button>
    </>}
    {draft && <form onSubmit={submit}><fieldset disabled={busy}>
      <label>服务商预设<select defaultValue="" onChange={(event) => { const preset = presets.find((p) => p.name === event.currentTarget.value); if (preset) setDraft({ ...draft, name: preset.name === '自定义' ? '' : preset.name, baseUrl: preset.baseUrl, provider: 'openai' }) }}><option value="">请选择</option>{presets.map((p) => <option key={p.name}>{p.name}</option>)}</select></label>
      <label>连接名称<input required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} /></label>
      <label>协议<select value={draft.provider} onChange={(e) => setDraft({ ...draft, provider: e.currentTarget.value })}><option value="openai">OpenAI 兼容</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic">Anthropic</option><option value="pi-messages">Pi Messages</option></select></label>
      <label>API 地址<input required type="url" value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.currentTarget.value })} /></label>
      <label>API Key<input type="password" autoComplete="off" placeholder={draft.hasApiKey ? '留空保留已有密钥' : ''} value={draft.apiKey} onChange={(e) => setDraft({ ...draft, apiKey: e.currentTarget.value })} /></label>
      <button type="button" className="quiet" disabled={busy || !draft.baseUrl} onClick={() => void discover()}>拉取模型列表</button>
      <label>手动添加模型 ID<input value={manual} onChange={(e) => setManual(e.currentTarget.value)} /></label>
      <button type="button" className="quiet" disabled={!manual.trim() || draft.models.some((m) => m.upstreamId === manual.trim())} onClick={() => { setDraft({ ...draft, models: [...draft.models, { upstreamId: manual.trim(), name: manual.trim(), selected: true }] }); setManual('') }}>添加模型</button>
      {draft.models.map((m, i) => <fieldset key={m.upstreamId}>
        <label className="check"><input type="checkbox" checked={m.selected} onChange={(e) => changeModel(i, { selected: e.currentTarget.checked })} />{m.upstreamId}</label>
        {m.selected && <>
          <label>显示名称<input value={m.name} onChange={(e) => changeModel(i, { name: e.currentTarget.value })} /></label>
          <label>推理能力<select value={m.reasoning === undefined ? '' : String(m.reasoning)} onChange={(e) => changeModel(i, { reasoning: e.currentTarget.value === '' ? undefined : e.currentTarget.value === 'true' })}><option value="">请选择</option><option value="true">支持</option><option value="false">不支持</option></select></label>
          <label>上下文窗口<input type="number" min="1" value={m.contextWindow || ''} onChange={(e) => changeModel(i, { contextWindow: Number(e.currentTarget.value) || undefined, contextUnknown: false })} /></label>
          <label className="check"><input type="checkbox" checked={Boolean(m.contextUnknown)} onChange={(e) => changeModel(i, { contextUnknown: e.currentTarget.checked, contextWindow: undefined })} />未知，使用默认窗口</label>
        </>}
      </fieldset>)}
      {invalid && <p>请确认已选择模型的推理能力和上下文窗口。</p>}
      {pending && <div role="alert"><p>将移除模型：{pending.removed.map((m) => m.name || m.upstreamId).join('、') || '无'}</p><p>受影响的智能体：{pending.impact.agents.map((a) => a.name).join('、') || '无'}</p><p>受影响的定时任务：{pending.impact.tasks.map((a) => a.name).join('、') || '无'}</p><button type="button" disabled={busy} onClick={() => void commit(pending.kind)}>确认移除</button><button type="button" className="quiet" onClick={() => setPending(null)}>取消移除</button></div>}
      <div className="settings-actions"><button type="submit" disabled={busy || invalid || Boolean(pending)}>保存连接</button>{draft.id && <button type="button" className="quiet" disabled={busy || Boolean(pending)} onClick={() => void prepare('delete')}>删除连接</button>}<button type="button" className="quiet" disabled={busy} onClick={() => { setDraft(null); setPending(null); setError('') }}>取消</button></div>
    </fieldset></form>}
  </section>
}
