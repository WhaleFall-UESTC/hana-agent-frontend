import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'
import type { Citation, KnowledgeBase, KnowledgeDocument } from './knowledge'

type Upload = { key: number; file: File; status: 'uploading' | 'done' | 'failed'; nodes?: number; reason?: string }
type Search =
  | { state: 'idle' | 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'done'; hits: Citation[] }

const uploadAccept = '.txt,.md,.markdown,.json,.html,.htm,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.png,.jpg,.jpeg,.jp2,.webp,.gif,.bmp'

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function KnowledgeDocuments({ auth, kb, keywordOnly }: { auth: Auth; kb: KnowledgeBase; keywordOnly: boolean }) {
  const [docs, setDocs] = useState<KnowledgeDocument[] | null>(null)
  const [docsError, setDocsError] = useState('')
  const [uploads, setUploads] = useState<Upload[]>([])
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<Search>({ state: 'idle' })
  const seq = useRef(0)
  const queue = useRef(Promise.resolve())
  const base = `/api/kbs/${encodeURIComponent(kb.id)}`

  const loadDocs = useCallback(async () => {
    setDocsError('')
    try {
      const { documents } = await api<{ documents: KnowledgeDocument[] | null }>(base, {}, auth)
      if (!auth.signal.aborted) setDocs(documents ?? [])
    } catch (error) {
      if (!auth.signal.aborted) setDocsError(errorMessage(error))
    }
  }, [auth, base])

  useEffect(() => { void loadDocs() }, [loadDocs])

  // 逐个排队：服务端同步解析上传，并发提交只会让每个请求排队等更久
  function enqueue(key: number, file: File) {
    queue.current = queue.current.then(async () => {
      const settle = (patch: Partial<Upload>) => {
        if (!auth.signal.aborted) setUploads((prev) => prev.map((item) => item.key === key ? { ...item, ...patch } : item))
      }
      const body = new FormData()
      body.append('file', file)
      try {
        const { document } = await api<{ document: { nodes: number } }>(`${base}/documents`, { method: 'POST', body }, auth)
        settle({ status: 'done', nodes: document.nodes })
      } catch (error) {
        settle({ status: 'failed', reason: errorMessage(error) })
      }
      await loadDocs()
    })
  }

  function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    // FileList 是活对象，清空 value 后它也随之变空，先拷贝
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    for (const file of files) {
      const key = ++seq.current
      setUploads((prev) => [...prev, { key, file, status: 'uploading' }])
      enqueue(key, file)
    }
  }

  function retry(item: Upload) {
    setUploads((prev) => prev.map((other) => other.key === item.key ? { ...other, status: 'uploading', reason: undefined } : other))
    enqueue(item.key, item.file)
  }

  async function removeDoc(doc: KnowledgeDocument) {
    if (!window.confirm(`确定删除文档「${doc.name}」？`)) return
    try {
      await api(`${base}/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' }, auth)
      if (auth.signal.aborted) return
      setSearch({ state: 'idle' })
      await loadDocs()
    } catch (error) {
      if (!auth.signal.aborted) setDocsError(errorMessage(error))
    }
  }

  async function submitQuery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = query.trim()
    if (!text || search.state === 'loading') return
    setSearch({ state: 'loading' })
    try {
      const { result } = await api<{ result: { citations: Citation[] | null } }>(`${base}/query`, {
        method: 'POST', body: JSON.stringify({ query: text }),
      }, auth)
      if (!auth.signal.aborted) setSearch({ state: 'done', hits: result?.citations ?? [] })
    } catch (error) {
      if (!auth.signal.aborted) setSearch({ state: 'failed', message: errorMessage(error) })
    }
  }

  return <>
    <section className="panel" aria-label="文档">
      <div className="section-header">
        <h2>文档</h2>
        <label className="button-like quiet">
          上传文档
          <input className="sr-only" type="file" multiple accept={uploadAccept} onChange={handleFiles} />
        </label>
      </div>
      {uploads.length > 0 && <ul className="item-list" aria-label="处理进度">
        {uploads.map((item) => <li className="item-row" key={item.key}>
          <div className="item-body">
            <div className="item-title">{item.file.name}</div>
            {item.status === 'uploading' && <div className="muted-meta">正在处理，复杂格式可能需要 1–2 分钟…</div>}
            {item.status === 'done' && <div className="success">已入库，切片 {item.nodes} 段</div>}
            {item.status === 'failed' && <div role="alert" className="error">处理失败：{item.reason}</div>}
          </div>
          {item.status === 'failed' && <button type="button" className="quiet" onClick={() => retry(item)}>重试</button>}
        </li>)}
      </ul>}
      {docsError && <div className="inline-row">
        <p role="alert" className="error">{docsError}</p>
        <button type="button" className="quiet" onClick={() => void loadDocs()}>重试</button>
      </div>}
      {!docsError && docs === null && <p role="status">正在加载文档…</p>}
      {docs?.length === 0 && <p className="muted-meta">还没有文档，上传后先试搜，确认能找到需要的内容再绑定给智能体。</p>}
      <ul className="item-list" aria-label="文档列表">
        {docs?.map((doc) => <li className="item-row" key={doc.id}>
          <div className="item-body">
            <div className="item-title">{doc.name}</div>
            <div className="muted-meta">{formatSize(doc.size)} · {doc.nodes} 段 · {doc.createdAt.slice(0, 10)}</div>
          </div>
          <button type="button" className="quiet" aria-label={`删除文档 ${doc.name}`} onClick={() => void removeDoc(doc)}>删除</button>
        </li>)}
      </ul>
    </section>
    <section className="panel" aria-label="试搜">
      <h2>试搜</h2>
      <p className="muted-meta">{keywordOnly
        ? '未配置向量模型，当前按关键词检索，请使用文档里出现过的原词。'
        : '向量与关键词混合检索，可以用自己的话提问。'}</p>
      <form className="stack-form" onSubmit={submitQuery}>
        <label>检索词
          <input value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <div className="form-actions">
          <button type="submit" disabled={!query.trim() || search.state === 'loading'}>试搜</button>
        </div>
      </form>
      {search.state === 'loading' && <p role="status">正在检索…</p>}
      {search.state === 'failed' && <p role="alert" className="error">{search.message}</p>}
      {search.state === 'done' && (search.hits.length === 0
        ? <p role="status">没有找到相关内容。</p>
        : <ol className="hit-list">
          {search.hits.map((hit) => <li className="hit" key={hit.position}>
            <div className="muted-meta">[{hit.position}] {hit.node.metadata?.source?.name}</div>
            <p>{hit.node.content}</p>
          </li>)}
        </ol>)}
    </section>
  </>
}
