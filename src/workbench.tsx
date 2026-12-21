import { useEffect, useState } from 'react'
import { api, errorMessage, isInitialUser, type Agent, type Auth, type User } from './api'
import { Avatar, displayNameOf, timezoneLabel } from './avatar'
import { MemoryManager } from './memory'

export function WorkbenchView({ auth, user }: { auth: Auth; user: User }) {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [bindings, setBindings] = useState<Record<string, string>>({})
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    void api<{ agents: Agent[] }>('/api/agents', {}, auth).then(({ agents: list }) => {
      setAgents(list ?? [])
      for (const agent of list ?? []) {
        void api<{ agent: { workspaceId?: string } }>(`/api/agents/${encodeURIComponent(agent.id)}`, {}, auth).then(({ agent: detail }) => {
          setBindings(current => ({ ...current, [agent.id]: detail.workspaceId ?? '' }))
        }).catch(() => {})
      }
    }).catch((err: unknown) => {
      if (!auth.signal.aborted) setError(errorMessage(err))
    })
    void api<{ workspaces: { id: string; name: string }[] }>('/api/workspaces', {}, auth).then(result => setWorkspaces(result.workspaces ?? [])).catch(() => {})
  }, [auth])

  return <main className="page">
    <div className="page-header">
      <h1>工作台</h1>
      <a className="button-like quiet" href="#/observability">调用链路</a>
    </div>

    <section className="panel account-card" aria-label="当前账号">
      <div className="profile-head">
        <Avatar user={user} size="lg" />
        <div className="profile-identity">
          <div className="item-title">{displayNameOf(user)}</div>
          <div className="muted-meta">@{user.username}</div>
          <div className="muted-meta">时区：{timezoneLabel(user)}</div>
        </div>
      </div>
      <div className="inline-row">
        <a className="button-like quiet" href="#/profile">个人资料</a>
        {isInitialUser(user) && <a className="button-like quiet" href="#/users">用户管理</a>}
      </div>
    </section>

    <section className="panel" aria-label="我的智能体">
      <div className="section-header">
        <h2>我的智能体</h2>
        <a href="/">旧版工作台</a>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {!error && !agents && <p role="status">正在加载智能体…</p>}
      {agents?.length === 0 && <p className="muted-meta">暂无智能体。请先在<a href="/">旧版工作台</a>创建一个。</p>}
      {Boolean(agents?.length) && <ul className="item-list">
        {agents?.map((agent) => <li className="item-row" key={agent.id}>
          <div className="item-body">
            <div className="item-title">{agent.name}</div>
            {agent.id in bindings && <div className="muted-meta">工作区：{workspaces.find(item => item.id === bindings[agent.id])?.name ?? (bindings[agent.id] ? '不可用' : '未挂载')}</div>}
          </div>
          <a className="button-like quiet" href="#/chat">进入对话</a>
        </li>)}
      </ul>}
    </section>

    <section className="panel" aria-label="记忆">
      <div className="section-header">
        <h2>记忆</h2>
      </div>
      <MemoryManager auth={auth} />
    </section>

    <section className="panel" aria-label="知识库">
      <div className="section-header">
        <h2>知识库</h2>
        <a className="button-like quiet" href="#/knowledge">管理知识库</a>
      </div>
      <p className="muted-meta">上传文档并试搜，确认能检索到需要的内容后，在对话页为智能体绑定。</p>
    </section>
  </main>
}
