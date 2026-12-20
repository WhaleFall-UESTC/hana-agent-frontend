import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { api, errorMessage, tokenKey, type Auth, type User } from './api'
import { Workspace } from './workspace'
import './style.css'

function App() {
  const [account, setAccount] = useState<{ user: User; auth: Auth } | null>(null)
  const [pending, setPending] = useState(() => Boolean(localStorage.getItem(tokenKey)))
  const [error, setError] = useState('')
  const attempt = useRef<AbortController | null>(null)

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

  useEffect(() => {
    const controller = new AbortController()
    attempt.current = controller
    const token = localStorage.getItem(tokenKey)
    if (token) {
      const auth = { token, signal: controller.signal, expire }
      void api<{ user: User }>('/api/auth/me', {}, auth).then(({ user }) => {
        setAccount({ user, auth })
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error))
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
  }, [endSession, expire])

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
      setAccount({ user, auth: { token, signal: controller.signal, expire } })
    } catch (error) {
      if (!controller.signal.aborted) setError(errorMessage(error))
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return <>
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand"><span className="brand-mark" aria-hidden="true">H</span> Hana</div>
        {account ? <div className="account">
          <span title={account.user.username}>{account.user.displayName || account.user.username}</span>
          <button type="button" className="quiet" onClick={() => endSession()}>退出登录</button>
        </div> : <a href="/">旧版工作台</a>}
      </div>
    </header>
    {account ? <Workspace auth={account.auth} /> : <main className="sign-in">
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
