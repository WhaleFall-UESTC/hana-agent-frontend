import { useState } from 'react'
import type { User } from './api'

export function displayNameOf(user: User) {
  return user.displayName || user.username
}

export function timezoneLabel(user: User) {
  return user.timezone || '服务器默认时区'
}

export function Avatar({ user, size = 'sm' }: { user: User; size?: 'sm' | 'lg' }) {
  const [brokenUrl, setBrokenUrl] = useState('')
  const src = user.avatarUrl?.startsWith('/api/avatars/') ? user.avatarUrl : ''
  const className = size === 'lg' ? 'avatar avatar-lg' : 'avatar'
  if (src && src !== brokenUrl) {
    return <span className={className}><img src={src} alt="" onError={() => setBrokenUrl(src)} /></span>
  }
  const initial = Array.from(displayNameOf(user) || '?')[0].toUpperCase()
  return <span className={className} aria-hidden="true">{initial}</span>
}
