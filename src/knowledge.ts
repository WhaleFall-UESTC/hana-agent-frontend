import { ApiError } from './api'

export type KnowledgeBase = { id: string; name: string; description: string; createdAt: string; updatedAt: string }
export type KnowledgeDocument = { id: string; name: string; size: number; nodes: number; createdAt: string; updatedAt: string }
// 服务端只返回密钥是否已保存，密钥本身不出接口
export type KnowledgeConfig = {
  embeddingBaseUrl: string
  embeddingModel: string
  hasEmbeddingKey: boolean
  rerankBaseUrl: string
  rerankModel: string
  rerankWeight: number
  hasRerankKey: boolean
  searchThreshold: number
  hasMineruKey: boolean
}
export type Citation = { position: number; node: { content: string; metadata?: { source?: { name?: string } } } }

// 服务端关闭 knowledge.enabled 时不注册 /api/kbs 路由，请求得到 404
export function isKnowledgeDisabled(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}
