import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, api, errorMessage, isInitialUser, type Auth, type User } from './api'
import { Avatar } from './avatar'

function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

function ForbiddenView({ message }: { message?: string }) {
  return <main className="page">
    <div className="page-header"><h1>用户管理</h1></div>
    <section className="panel">
      <p role="alert" className="error">{message || '无权访问用户管理。仅初始用户可以查看和创建普通账号。'}</p>
      <div className="inline-row">
        <a className="button-like quiet" href="#/chat">返回对话</a>
        <a className="button-like quiet" href="#/workbench">返回工作台</a>
      </div>
    </section>
  </main>
}

export function UsersView({ auth, user }: { auth: Auth; user: User }) {
  if (!isInitialUser(user)) return <ForbiddenView />
  return <AuthorizedUsersView auth={auth} />
}

function AuthorizedUsersView({ auth }: { auth: Auth }) {
  const [users, setUsers] = useState<User[] | null>(null)
  const [listError, setListError] = useState('')
  const [forbidden, setForbidden] = useState('')
  const [loading, setLoading] = useState(true)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [createNotice, setCreateNotice] = useState('')
  const listSeq = useRef(0)

  const loadUsers = useCallback(async () => {
    const seq = ++listSeq.current
    setLoading(true)
    setListError('')
    try {
      const data = await api<{ users: User[] | null }>('/api/users', {}, auth)
      if (seq !== listSeq.current) return
      setUsers(data.users ?? [])
    } catch (error) {
      if (auth.signal.aborted || seq !== listSeq.current) return
      if (error instanceof ApiError && error.status === 403) {
        setUsers(null)
        setForbidden(error.message)
        return
      }
      setListError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted && seq === listSeq.current) setLoading(false)
    }
  }, [auth])

  useEffect(() => { void loadUsers() }, [loadUsers])

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = username.trim()
    setCreateError('')
    setCreateNotice('')
    if (trimmed.length < 3 || trimmed.length > 32) {
      setCreateError('用户名长度需在 3-32 位之间')
      return
    }
    if (password.length < 8) {
      setCreateError('密码至少需要 8 位')
      return
    }
    setCreating(true)
    try {
      const { user: created } = await api<{ user: User }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username: trimmed, password }),
      }, auth)
      listSeq.current += 1
      setLoading(false)
      setUsers((prev) => {
        const list = prev ?? []
        if (created.id !== undefined && list.some((item) => item.id === created.id)) return list
        return [...list, created].sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
      })
      setUsername('')
      setPassword('')
      setShowPassword(false)
      setCreateNotice(`已创建账号 ${created.username}，当前登录账号不变，请将密码告知对方。`)
    } catch (error) {
      if (auth.signal.aborted) return
      if (error instanceof ApiError && error.status === 403) {
        setUsers(null)
        setForbidden(error.message)
        return
      }
      setCreateError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setCreating(false)
    }
  }

  if (forbidden) return <ForbiddenView message={forbidden} />

  return <main className="page">
    <div className="page-header">
      <h1>用户管理</h1>
    </div>
    <p className="muted-meta">系统不开放自助注册。创建的普通账号可独立登录，不会切换当前登录人。</p>

    <section className="panel" aria-label="创建普通账号">
      <h2>创建普通账号</h2>
      <form className="stack-form" onSubmit={createUser}>
        <label>用户名
          <input name="username" placeholder="3-32 位字符" autoComplete="off" value={username} required onChange={(event) => setUsername(event.currentTarget.value)} />
        </label>
        <label>密码
          <input name="password" type={showPassword ? 'text' : 'password'} placeholder="至少 8 位" autoComplete="new-password" value={password} required onChange={(event) => setPassword(event.currentTarget.value)} />
        </label>
        <div className="inline-row">
          <button type="button" className="quiet" onClick={() => setShowPassword((prev) => !prev)}>
            {showPassword ? '隐藏密码' : '显示密码'}
          </button>
          <button type="button" className="quiet" onClick={() => setPassword(generatePassword())}>生成随机密码</button>
          <button type="submit" disabled={creating}>{creating ? '正在创建…' : '创建账号'}</button>
        </div>
        {createError && <p role="alert" className="error">{createError}</p>}
        {createNotice && <p role="status" className="success">{createNotice}</p>}
      </form>
    </section>

    <section className="panel" aria-label="普通账号列表">
      <div className="section-header">
        <h2>普通账号列表</h2>
        <button type="button" className="quiet" disabled={loading} onClick={() => void loadUsers()}>刷新</button>
      </div>
      {loading && !users && <p role="status">正在加载账号列表…</p>}
      {listError && <div className="inline-row">
        <p role="alert" className="error">{listError}</p>
        <button type="button" className="quiet" onClick={() => void loadUsers()}>重试</button>
      </div>}
      {users?.length === 0 && <p className="muted-meta">暂无普通账号。</p>}
      {Boolean(users?.length) && <ul className="item-list">
        {users?.map((item) => <li className="item-row" key={item.id ?? item.username}>
          <Avatar user={item} />
          <div className="item-body">
            <div className="item-title">{item.displayName ? `${item.displayName}（${item.username}）` : item.username}</div>
            <div className="muted-meta">
              {item.id !== undefined ? `ID ${item.id}` : item.username}
              {item.createdAt ? ` · 创建于 ${item.createdAt.slice(0, 10)}` : ''}
            </div>
          </div>
        </li>)}
      </ul>}
    </section>
  </main>
}
