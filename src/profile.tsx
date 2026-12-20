import { useState, type ChangeEvent, type FormEvent } from 'react'
import { api, errorMessage, type Auth, type User } from './api'
import { Avatar, displayNameOf } from './avatar'

const maxAvatarBytes = 4 * 1024 * 1024
const commonTimezones = [
  'Asia/Shanghai',
  'UTC',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
]

type ProfileProps = {
  auth: Auth
  user: User
  onUserChange: (update: (prev: User) => User) => void
}

export function ProfileView({ auth, user, onUserChange }: ProfileProps) {
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarError, setAvatarError] = useState('')
  const [avatarNotice, setAvatarNotice] = useState('')

  const [displayName, setDisplayName] = useState(user.displayName)
  const [timezone, setTimezone] = useState(user.timezone ?? '')
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [profileNotice, setProfileNotice] = useState('')

  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [passwordNotice, setPasswordNotice] = useState('')

  async function uploadAvatar(file: File) {
    setPendingFile(file)
    setAvatarError('')
    setAvatarNotice('')
    if (file.size > maxAvatarBytes) {
      setAvatarError('头像不能超过 4MB')
      return
    }
    const body = new FormData()
    body.append('file', file)
    setAvatarBusy(true)
    try {
      const { avatarUrl } = await api<{ avatarUrl: string }>('/api/auth/avatar', { method: 'POST', body }, auth)
      onUserChange((prev) => ({ ...prev, avatarUrl }))
      setPendingFile(null)
      setAvatarNotice('头像已更新')
    } catch (error) {
      if (!auth.signal.aborted) setAvatarError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setAvatarBusy(false)
    }
  }

  function handleAvatarSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) void uploadAvatar(file)
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setProfileBusy(true)
    setProfileError('')
    setProfileNotice('')
    try {
      const { user: saved } = await api<{ user: User }>('/api/auth/me', {
        method: 'PUT',
        body: JSON.stringify({ displayName: displayName.trim(), timezone: timezone.trim() }),
      }, auth)
      onUserChange((prev) => ({ ...prev, displayName: saved.displayName, timezone: saved.timezone }))
      setDisplayName(saved.displayName)
      setTimezone(saved.timezone ?? '')
      setProfileNotice('资料已保存')
    } catch (error) {
      if (!auth.signal.aborted) setProfileError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setProfileBusy(false)
    }
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPasswordError('')
    setPasswordNotice('')
    if (newPassword.length < 8) {
      setPasswordError('新密码至少需要 8 位')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的新密码不一致')
      return
    }
    setPasswordBusy(true)
    try {
      // 鉴权中间件的 X-New-Token 仍按旧版本签发，改密响应体里的 token 才是新版本
      const data = await api<{ token: string }>('/api/auth/password', {
        method: 'PUT',
        skipRenew: true,
        body: JSON.stringify({ oldPassword, newPassword }),
      }, auth)
      if (!data.token) throw new Error('服务未返回新凭证')
      auth.replaceToken(data.token)
      setOldPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordNotice('密码已修改，其他旧登录凭证已失效')
    } catch (error) {
      if (!auth.signal.aborted) setPasswordError(errorMessage(error))
    } finally {
      if (!auth.signal.aborted) setPasswordBusy(false)
    }
  }

  return <main className="page">
    <div className="page-header">
      <h1>个人资料</h1>
    </div>

    <section className="panel" aria-label="头像">
      <div className="profile-head">
        <Avatar user={user} size="lg" />
        <div className="profile-identity">
          <div className="item-title">{displayNameOf(user)}</div>
          <div className="muted-meta">@{user.username}</div>
        </div>
        <label className="button-like quiet">
          {avatarBusy ? '正在上传…' : '更换头像'}
          <input className="sr-only" type="file" accept=".png,.jpg,.jpeg,.webp" disabled={avatarBusy} onChange={handleAvatarSelect} />
        </label>
      </div>
      {pendingFile && avatarError && <div className="inline-row">
        <span className="muted-meta">待上传文件：{pendingFile.name}</span>
        <button type="button" className="quiet" disabled={avatarBusy} onClick={() => void uploadAvatar(pendingFile)}>重试上传</button>
      </div>}
      {avatarError && <p role="alert" className="error">{avatarError}</p>}
      {avatarNotice && <p role="status" className="success">{avatarNotice}</p>}
    </section>

    <section className="panel" aria-label="基本资料">
      <h2>基本资料</h2>
      <form className="stack-form" onSubmit={saveProfile}>
        <label>展示名称
          <input name="displayName" value={displayName} placeholder="默认使用用户名" onChange={(event) => setDisplayName(event.currentTarget.value)} />
        </label>
        <label>时区
          <input name="timezone" list="iana-timezones" value={timezone} placeholder="如 Asia/Shanghai，留空使用服务器时区" onChange={(event) => setTimezone(event.currentTarget.value)} />
          <datalist id="iana-timezones">
            {commonTimezones.map((zone) => <option key={zone} value={zone} />)}
          </datalist>
        </label>
        {profileError && <p role="alert" className="error">{profileError}</p>}
        {profileNotice && <p role="status" className="success">{profileNotice}</p>}
        <div className="form-actions">
          <button type="submit" disabled={profileBusy}>{profileBusy ? '正在保存…' : '保存资料'}</button>
        </div>
      </form>
    </section>

    <section className="panel" aria-label="修改密码">
      <h2>修改密码</h2>
      <form className="stack-form" onSubmit={savePassword}>
        <label>旧密码
          <input name="oldPassword" type="password" autoComplete="current-password" value={oldPassword} required onChange={(event) => setOldPassword(event.currentTarget.value)} />
        </label>
        <label>新密码
          <input name="newPassword" type="password" autoComplete="new-password" placeholder="至少 8 位" value={newPassword} required onChange={(event) => setNewPassword(event.currentTarget.value)} />
        </label>
        <label>确认新密码
          <input name="confirmPassword" type="password" autoComplete="new-password" value={confirmPassword} required onChange={(event) => setConfirmPassword(event.currentTarget.value)} />
        </label>
        {passwordError && <p role="alert" className="error">{passwordError}</p>}
        {passwordNotice && <p role="status" className="success">{passwordNotice}</p>}
        <div className="form-actions">
          <button type="submit" disabled={passwordBusy}>{passwordBusy ? '正在修改…' : '修改密码'}</button>
        </div>
      </form>
    </section>
  </main>
}
