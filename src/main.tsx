import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { api, errorMessage, isInitialUser, tokenKey, type Auth, type User } from './api'
import { Avatar, displayNameOf } from './avatar'
import { KnowledgeView } from './knowledge-view'
import { ProfileView } from './profile'
import { UsersView } from './users'
import { WorkbenchView } from './workbench'
import { Workspace } from './workspace'
import { ObsView } from './observability'
import './style.css'

type View = 'chat' | 'workbench' | 'profile' | 'users' | 'knowledge' | 'observability'
type Account = { key: number; user: User; auth: Auth }

function readView(): View {
  const path = window.location.hash.slice(2).split('?')[0]
  switch (path) {
    case 'workbench': return 'workbench'
    case 'profile': return 'profile'
    case 'users': return 'users'
    case 'knowledge': return 'knowledge'
    case 'observability': return 'observability'
    default: return 'chat'
  }
}

function App() {
  const [account, setAccount] = useState<Account | null>(null)
  const [view, setView] = useState<View>(readView)
  const [pending, setPending] = useState(() => Boolean(localStorage.getItem(tokenKey)))
  const [error, setError] = useState('')
  const attempt = useRef<AbortController | null>(null)
  const sessionSeq = useRef(0)

  const endSession = useCallback((message = '', clearToken = true) => {
    attempt.current?.abort()
    if (clearToken) localStorage.removeItem(tokenKey)
    setAccount(null)
    setPending(false)
    setError(message)
  }, [])

  const expire = useCallback((token: string) => {
    endSession('登录已过期，请重新登录', localStorage.getItem(tokenKey) === token)
  }, [endSession])

  const makeAuth = useCallback((token: string, controller: AbortController): Auth => {
    const auth: Auth = {
      token,
      epoch: 0,
      signal: controller.signal,
      expire,
      replaceToken(newToken: string) {
        if (controller.signal.aborted) return
        const prev = auth.token
        auth.epoch += 1
        auth.token = newToken
        if (localStorage.getItem(tokenKey) === prev) localStorage.setItem(tokenKey, newToken)
      },
    }
    return auth
  }, [expire])

  const updateUser = useCallback((activeAuth: Auth, update: (prev: User) => User) => {
    if (activeAuth.signal.aborted) return
    setAccount((prev) => prev && prev.auth === activeAuth ? { ...prev, user: update(prev.user) } : prev)
  }, [])

  useEffect(() => {
    const onHashChange = () => setView(readView())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    attempt.current = controller
    const token = localStorage.getItem(tokenKey)
    if (token) {
      const auth = makeAuth(token, controller)
      void api<{ user: User }>('/api/auth/me', {}, auth).then(({ user }) => {
        setAccount({ key: ++sessionSeq.current, user, auth })
      }).catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(err))
      }).finally(() => {
        if (!controller.signal.aborted) setPending(false)
      })
    }
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === tokenKey || event.key === null) && event.newValue === null) {
        endSession('', false)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
      attempt.current?.abort()
      window.removeEventListener('storage', onStorage)
    }
  }, [endSession, makeAuth])

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const credentials = new FormData(event.currentTarget)
    const controller = new AbortController()
    attempt.current?.abort()
    attempt.current = controller
    setPending(true)
    setError('')
    try {
      const { token, user } = await api<{ token: string; user: User }>('/api/auth/login', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ username: String(credentials.get('username')).trim(), password: credentials.get('password') }),
      })
      localStorage.setItem(tokenKey, token)
      setAccount({ key: ++sessionSeq.current, user, auth: makeAuth(token, controller) })
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err))
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  function renderPage(active: Account) {
    switch (view) {
      case 'workbench':
        return <WorkbenchView key={active.key} auth={active.auth} user={active.user} />
      case 'profile':
        return <ProfileView key={active.key} auth={active.auth} user={active.user} onUserChange={(update) => updateUser(active.auth, update)} />
      case 'users':
        return <UsersView key={active.key} auth={active.auth} user={active.user} />
      case 'knowledge':
        return <KnowledgeView key={active.key} auth={active.auth} />
      case 'observability':
        return <ObsView key={active.key} auth={active.auth} />
      default:
        return <Workspace key={active.key} auth={active.auth} user={active.user} />
    }
  }

  return <>
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="#/chat"><span className="brand-mark" aria-hidden="true">H</span> Hana</a>
        {account ? <>
          <nav className="topnav" aria-label="主导航">
            <a href="#/chat" aria-current={view === 'chat' ? 'page' : undefined}>对话</a>
            <a href="#/workbench" aria-current={view === 'workbench' ? 'page' : undefined}>工作台</a>
            <a href="#/observability" aria-current={view === 'observability' ? 'page' : undefined}>可观测</a>
            {isInitialUser(account.user) && <a href="#/users" aria-current={view === 'users' ? 'page' : undefined}>用户管理</a>}
          </nav>
          <div className="account">
            <a className="account-link" href="#/profile" aria-label="个人资料" aria-current={view === 'profile' ? 'page' : undefined}>
              <Avatar user={account.user} />
              <span title={account.user.username}>{displayNameOf(account.user)}</span>
            </a>
            <button type="button" className="quiet" onClick={() => endSession()}>退出登录</button>
          </div>
        </> : <a href="/">旧版工作台</a>}
      </div>
    </header>
    {account ? renderPage(account) : <main className="sign-in">
      <h1>登录 Hana</h1>
      <form onSubmit={login}>
        <label>用户名<input name="username" autoComplete="username" required /></label>
        <label>密码<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={pending}>{pending ? '正在登录…' : '登录'}</button>
      </form>
    </main>}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
