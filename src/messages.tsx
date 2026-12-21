import Markdown from 'react-markdown'
import type { HistoryMessage, StreamEvent } from './api'

type SharedFile = { name: string; size: number; url: string }
type Tool = {
  type: 'tool'
  id?: string
  name: string
  content: string
  status: '等待执行' | '执行中' | '已完成' | '失败' | '已结束'
  files: SharedFile[]
}
export type Message = Tool | { type: 'text' | 'thinking' | 'summary' | 'developer'; content: string }
  | { type: 'recall'; count: number }

function shareFiles(details: unknown): SharedFile[] {
  if (!details || typeof details !== 'object' || !('type' in details) || details.type !== 'share'
    || !('files' in details) || !Array.isArray(details.files)) return []
  return details.files.filter((file): file is SharedFile =>
    typeof file?.name === 'string' && Number.isSafeInteger(file.size) && file.size >= 0
    && typeof file.url === 'string' && file.url.startsWith('/api/shares/')
    && /^\/api\/shares\/[a-zA-Z0-9_-]+\/[^/]+$/.test(new URL(file.url, window.location.origin).pathname))
}

export function appendEvent(messages: Message[], event: StreamEvent): Message[] {
  const content = event.content ?? ''
  switch (event.type) {
    case 'text_start':
    case 'thinking_start':
      return [...messages, { type: event.type === 'text_start' ? 'text' : 'thinking', content }]
    case 'text_delta':
    case 'thinking_delta': {
      if (!content) return messages
      const type = event.type === 'text_delta' ? 'text' : 'thinking'
      const last = messages.at(-1)
      return last?.type === type
        ? [...messages.slice(0, -1), { type, content: last.content + content }]
        : [...messages, { type, content }]
    }
    case 'summary':
    case 'developer':
      return [...messages, { type: event.type, content }]
    case 'memory_recall':
      // 服务端只在命中数大于 0 时发这个事件；徽标随轮次留存在消息流里
      return event.count ? [...messages, { type: 'recall', count: event.count }] : messages
    case 'tool_call':
    case 'tool_start':
    case 'tool_delta':
    case 'tool_end': {
      let index = messages.length - 1
      for (; index >= 0; index--) {
        const part = messages[index]
        if (part.type !== 'tool') continue
        if (event.toolCallId ? part.id === event.toolCallId
          : (event.type === 'tool_delta' || event.type === 'tool_end') && part.status === '执行中') break
      }
      const match = messages[index]
      const previous = match?.type === 'tool' ? match : undefined
      if (event.type === 'tool_delta' && !previous) return messages
      const tool: Tool = {
        type: 'tool', id: event.toolCallId, name: event.name ?? previous?.name ?? '工具',
        content: event.type === 'tool_delta' ? (previous?.content ?? '') + content : content || previous?.content || '',
        status: event.type === 'tool_call' ? '等待执行' : event.type === 'tool_end' ? (event.isError ? '失败' : '已完成') : '执行中',
        files: shareFiles(event.details),
      }
      return index < 0 ? [...messages, tool] : messages.map((part, i) => i === index ? tool : part)
    }
    default:
      return messages
  }
}

export function historyMessages(messages: Message[], entry: HistoryMessage): Message[] {
  switch (entry.role) {
    case 'assistant':
      if (entry.parts?.length) {
        for (const part of entry.parts) {
          if (part.type === 'tool') messages = appendEvent(messages, { ...part, type: 'tool_call' })
          else if ((part.type === 'text' || part.type === 'thinking') && part.content) {
            messages.push({ type: part.type, content: part.content })
          }
        }
      } else {
        if (entry.thinking) messages.push({ type: 'thinking', content: entry.thinking })
        if (entry.content) messages.push({ type: 'text', content: entry.content })
      }
      return messages
    case 'tool':
      return appendEvent(messages, { ...entry, type: 'tool_end' })
    case 'summary':
    case 'developer':
      return [...messages, { type: entry.role, content: entry.content }]
    default:
      return messages
  }
}

function safeURL(url: string) {
  try {
    const parsed = new URL(url, window.location.href)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? url : undefined
  } catch {
    return undefined
  }
}

function formatSize(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KiB`
  return `${(size / 1024 ** 2).toFixed(1)} MiB`
}

export function MessageView({ message, running }: { message: Message; running: boolean }) {
  switch (message.type) {
    case 'text':
      return message.content && <div className="reply"><Markdown skipHtml urlTransform={safeURL} components={{
        a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
        img: ({ src, alt }) => src ? <img src={src} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" /> : <span>{alt}</span>,
      }}>{message.content}</Markdown></div>
    case 'thinking':
      return message.content && <details className="message-detail"><summary>思考过程</summary><p>{message.content}</p></details>
    case 'tool': {
      const status = !running && (message.status === '等待执行' || message.status === '执行中') ? '已结束' : message.status
      return <div className="tool-message">
        <details className="message-detail">
          <summary>{message.name} · {status}</summary>
          <p>{message.content || '暂无结果'}</p>
        </details>
        {message.files.length > 0 && <ul className="shared-files">
          {message.files.map((file, index) => <li key={index}>
            <a href={file.url} download={file.name}>{file.name}</a> <span>{formatSize(file.size)}</span>
          </li>)}
        </ul>}
      </div>
    }
    case 'summary':
      return <details className="message-detail summary-message"><summary>会话摘要</summary><p>{message.content}</p></details>
    case 'developer':
      return <p className="developer-message">开发者通知 · {message.content}</p>
    case 'recall':
      return <p className="recall-badge">想起了 {message.count} 条往日对话</p>
  }
}
