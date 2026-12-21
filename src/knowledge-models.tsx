import { useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'
import type { KnowledgeConfig } from './knowledge'

type Props = {
  auth: Auth
  config: KnowledgeConfig
  onBack: () => void
  onSaved: (config: KnowledgeConfig) => void
}

export function KnowledgeModels({ auth, config, onBack, onSaved }: Props) {
  const [embeddingBaseUrl, setEmbeddingBaseUrl] = useState(config.embeddingBaseUrl)
  const [embeddingModel, setEmbeddingModel] = useState(config.embeddingModel)
  const [rerankBaseUrl, setRerankBaseUrl] = useState(config.rerankBaseUrl)
  const [rerankModel, setRerankModel] = useState(config.rerankModel)
  const [rerankWeight, setRerankWeight] = useState(String(config.rerankWeight))
  const [searchThreshold, setSearchThreshold] = useState(String(config.searchThreshold))
  const [embeddingApiKey, setEmbeddingApiKey] = useState('')
  const [rerankApiKey, setRerankApiKey] = useState('')
  const [mineruApiKey, setMineruApiKey] = useState('')
  const [saved, setSaved] = useState(config)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const keyPlaceholder = (hasKey: boolean) => hasKey ? '已保存，留空保持不变' : '可选'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { modelConfig } = await api<{ modelConfig: KnowledgeConfig }>('/api/kbs/models', {
        method: 'PUT',
        body: JSON.stringify({
          embeddingBaseUrl: embeddingBaseUrl.trim(),
          embeddingModel: embeddingModel.trim(),
          embeddingApiKey,
          rerankBaseUrl: rerankBaseUrl.trim(),
          rerankModel: rerankModel.trim(),
          rerankApiKey,
          rerankWeight: Number(rerankWeight),
          searchThreshold: Number(searchThreshold),
          mineruApiKey,
        }),
      }, auth)
      if (auth.signal.aborted) return
      onSaved(modelConfig)
      setSaved(modelConfig)
      setRerankWeight(String(modelConfig.rerankWeight))
      setSearchThreshold(String(modelConfig.searchThreshold))
      setEmbeddingApiKey('')
      setRerankApiKey('')
      setMineruApiKey('')
      setNotice('配置已保存，下一轮检索生效')
    } catch (error) {
      if (!auth.signal.aborted) setError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setBusy(false)
    }
  }

  return <main className="page">
    <div className="page-header">
      <div>
        <a className="back-link" href="#/knowledge" onClick={(event) => { event.preventDefault(); onBack() }}>← 全部知识库</a>
        <h1>检索模型配置</h1>
        <p className="muted-meta">按账号保存，所有知识库共用。</p>
      </div>
    </div>
    <form className="stack-form" onSubmit={save}>
      <fieldset className="fields" disabled={busy}>
        <section className="panel" aria-label="向量模型">
          <h2>向量模型（Embedding）</h2>
          <div className="stack-form">
            <label>向量接口地址
              <input value={embeddingBaseUrl} placeholder="如 https://api.siliconflow.cn/v1" onChange={(event) => setEmbeddingBaseUrl(event.currentTarget.value)} />
            </label>
            <label>向量模型名
              <input value={embeddingModel} placeholder="如 BAAI/bge-m3" onChange={(event) => setEmbeddingModel(event.currentTarget.value)} />
            </label>
            <label>向量 API Key
              <input type="password" autoComplete="off" value={embeddingApiKey} placeholder={keyPlaceholder(saved.hasEmbeddingKey)} onChange={(event) => setEmbeddingApiKey(event.currentTarget.value)} />
            </label>
          </div>
          <p className="muted-meta">不填模型名时按关键词检索，换措辞会搜不到。</p>
        </section>
        <section className="panel" aria-label="重排模型">
          <h2>重排模型（Rerank，可选）</h2>
          <div className="stack-form">
            <label>重排接口地址
              <input value={rerankBaseUrl} placeholder="如 https://api.siliconflow.cn/v1" onChange={(event) => setRerankBaseUrl(event.currentTarget.value)} />
            </label>
            <label>重排模型名
              <input value={rerankModel} placeholder="如 BAAI/bge-reranker-v2-m3" onChange={(event) => setRerankModel(event.currentTarget.value)} />
            </label>
            <label>重排 API Key
              <input type="password" autoComplete="off" value={rerankApiKey} placeholder={keyPlaceholder(saved.hasRerankKey)} onChange={(event) => setRerankApiKey(event.currentTarget.value)} />
            </label>
            <label>重排权重
              <input type="number" min={0} max={1} step={0.1} value={rerankWeight} onChange={(event) => setRerankWeight(event.currentTarget.value)} />
            </label>
            <label>检索阈值
              <input type="number" min={0} max={1} step={0.05} value={searchThreshold} onChange={(event) => setSearchThreshold(event.currentTarget.value)} />
            </label>
          </div>
          <p className="muted-meta">权重 1 只按重排排序，0 到 1 之间与原检索排名融合，0 关闭重排。阈值 0 关闭，开启重排后作用于重排分。</p>
        </section>
        <section className="panel" aria-label="文档解析">
          <h2>文档解析（MinerU）</h2>
          <div className="stack-form">
            <label>MinerU API Token
              <input type="password" autoComplete="off" value={mineruApiKey} placeholder={keyPlaceholder(saved.hasMineruKey)} onChange={(event) => setMineruApiKey(event.currentTarget.value)} />
            </label>
          </div>
          <p className="muted-meta">PDF、Office 和图片由 MinerU 云端解析，需要你自己的 Token。</p>
        </section>
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="success">{notice}</p>}
      <div className="form-actions">
        <button type="submit" disabled={busy}>{busy ? '正在保存…' : '保存配置'}</button>
      </div>
    </form>
  </main>
}
