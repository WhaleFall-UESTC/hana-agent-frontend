import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'
import { KnowledgeDocuments } from './knowledge-documents'
import { KnowledgeModels } from './knowledge-models'
import { isKnowledgeDisabled, type KnowledgeBase, type KnowledgeConfig } from './knowledge'

type Pane = { kind: 'list' } | { kind: 'models' } | { kind: 'kb'; id: string }
type Data = { kbs: KnowledgeBase[]; config: KnowledgeConfig }

export function KnowledgeView({ auth }: { auth: Auth }) {
  const [data, setData] = useState<Data | null>(null)
  const [disabled, setDisabled] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pane, setPane] = useState<Pane>({ kind: 'list' })
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [deleteError, setDeleteError] = useState('')

  const load = useCallback(async () => {
    setLoadError('')
    try {
      const [list, models] = await Promise.all([
        api<{ knowledgeBases: KnowledgeBase[] | null }>('/api/kbs', {}, auth),
        api<{ modelConfig: KnowledgeConfig }>('/api/kbs/models', {}, auth),
      ])
      if (!auth.signal.aborted) setData({ kbs: list.knowledgeBases ?? [], config: models.modelConfig })
    } catch (error) {
      if (auth.signal.aborted) return
      if (isKnowledgeDisabled(error)) setDisabled(true)
      else setLoadError(errorMessage(error))
    }
  }, [auth])

  useEffect(() => { void load() }, [load])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    setCreating(true)
    setCreateError('')
    try {
      const { knowledgeBase } = await api<{ knowledgeBase: KnowledgeBase }>('/api/kbs', {
        method: 'POST',
        body: JSON.stringify({
          name: String(fields.get('name')).trim(),
          description: String(fields.get('description')).trim(),
        }),
      }, auth)
      if (auth.signal.aborted) return
      // 服务端按最近更新倒序返回，新建的排在最前
      setData((prev) => prev && { ...prev, kbs: [knowledgeBase, ...prev.kbs] })
      form.reset()
    } catch (error) {
      if (!auth.signal.aborted) setCreateError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setCreating(false)
    }
  }

  async function remove(kb: KnowledgeBase) {
    if (!window.confirm(`确定删除知识库「${kb.name}」？文档与索引会一并删除，绑定了它的智能体自动解绑。`)) return
    setDeleteError('')
    try {
      await api(`/api/kbs/${encodeURIComponent(kb.id)}`, { method: 'DELETE' }, auth)
      if (auth.signal.aborted) return
      setData((prev) => prev && { ...prev, kbs: prev.kbs.filter((item) => item.id !== kb.id) })
      setPane({ kind: 'list' })
    } catch (error) {
      if (!auth.signal.aborted) setDeleteError(errorMessage(error))
    }
  }

  if (disabled) return <main className="page">
    <div className="page-header"><h1>知识库</h1></div>
    <section className="panel" aria-label="知识库状态">
      <p role="status">知识库服务未启用：服务端没有开启知识库功能，需要把 config.yaml 里的 knowledge.enabled 设为 true 后重启服务。对话等其他功能不受影响。</p>
      <div className="inline-row"><a className="button-like quiet" href="#/chat">返回对话</a></div>
    </section>
  </main>

  if (!data) return <main className="page">
    <div className="page-header"><h1>知识库</h1></div>
    {loadError && <div className="inline-row">
      <p role="alert" className="error">{loadError}</p>
      <button type="button" className="quiet" onClick={() => void load()}>重试</button>
    </div>}
    {!loadError && <p role="status">正在加载知识库…</p>}
  </main>

  if (pane.kind === 'models') return <KnowledgeModels
    auth={auth} config={data.config}
    onBack={() => setPane({ kind: 'list' })}
    onSaved={(config) => setData((prev) => prev && { ...prev, config })}
  />

  const selected = pane.kind === 'kb' ? data.kbs.find((kb) => kb.id === pane.id) : undefined
  if (selected) return <main className="page">
    <div className="page-header">
      <div>
        <a className="back-link" href="#/knowledge" onClick={(event) => { event.preventDefault(); setPane({ kind: 'list' }) }}>← 全部知识库</a>
        <h1>{selected.name}</h1>
        {selected.description && <p className="muted-meta">{selected.description}</p>}
      </div>
      <button type="button" className="quiet" onClick={() => void remove(selected)}>删除知识库</button>
    </div>
    {deleteError && <p role="alert" className="error">{deleteError}</p>}
    <KnowledgeDocuments key={selected.id} auth={auth} kb={selected} keywordOnly={!data.config.embeddingModel} />
  </main>

  return <main className="page">
    <div className="page-header"><h1>知识库</h1></div>
    <section className="panel" aria-label="新建知识库">
      <h2>新建知识库</h2>
      <form className="stack-form" onSubmit={create}>
        <label>名称<input name="name" maxLength={64} required /></label>
        <label>描述<textarea name="description" rows={2} /></label>
        {createError && <p role="alert" className="error">{createError}</p>}
        <div className="form-actions">
          <button type="submit" disabled={creating}>{creating ? '正在创建…' : '创建知识库'}</button>
        </div>
      </form>
    </section>
    <section className="panel" aria-label="已有知识库">
      <h2>已有知识库</h2>
      {deleteError && <p role="alert" className="error">{deleteError}</p>}
      {data.kbs.length === 0 && <p className="muted-meta">还没有知识库，先在上面创建一个。</p>}
      <ul className="item-list" aria-label="知识库列表">
        {data.kbs.map((kb) => <li className="item-row" key={kb.id}>
          <div className="item-body">
            <div className="item-title">{kb.name}</div>
            {kb.description && <div className="muted-meta">{kb.description}</div>}
          </div>
          <button type="button" className="quiet" aria-label={`打开 ${kb.name}`} onClick={() => { setDeleteError(''); setPane({ kind: 'kb', id: kb.id }) }}>打开</button>
          <button type="button" className="quiet" aria-label={`删除知识库 ${kb.name}`} onClick={() => void remove(kb)}>删除</button>
        </li>)}
      </ul>
    </section>
    <section className="panel" aria-label="检索模型">
      <div className="section-header">
        <h2>检索模型配置</h2>
        <button type="button" className="quiet" aria-label="配置检索模型" onClick={() => setPane({ kind: 'models' })}>配置</button>
      </div>
      <p className="muted-meta">向量、重排和文档解析（MinerU），按账号保存。</p>
    </section>
  </main>
}
