import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { api, errorMessage, type Auth } from './api'

export function Terminal({ auth, workspaceId, close }: { auth: Auth; workspaceId: string; close: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('正在连接终端…')

  useEffect(() => {
    let active = true
    let socket: WebSocket | undefined
    const terminal = new XTerm({ convertEol: true, cursorBlink: true })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(container.current!)
    const resize = () => {
      fit.fit()
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }))
    }
    const observer = new ResizeObserver(resize)
    observer.observe(container.current!)
    terminal.onData(data => { if (socket?.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(data)) })
    const stop = () => { active = false; socket?.close() }
    auth.signal.addEventListener('abort', stop)
    void api<{ ticket: string }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/terminal/ticket`, { method: 'POST' }, auth).then(({ ticket }) => {
      if (!active || auth.signal.aborted) return
      const url = new URL(`/api/workspaces/${encodeURIComponent(workspaceId)}/terminal`, location.href)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('ticket', ticket)
      socket = new WebSocket(url)
      socket.binaryType = 'arraybuffer'
      socket.onopen = () => { if (active) { setStatus('终端已连接'); resize(); terminal.focus() } }
      socket.onmessage = event => {
        if (!active) return
        if (event.data instanceof ArrayBuffer) terminal.write(new Uint8Array(event.data))
        else {
          try { const message = JSON.parse(event.data); if (message.type === 'error') setStatus(message.message) } catch { setStatus('终端返回了无效消息') }
        }
      }
      socket.onclose = () => { if (active) setStatus('终端连接已断开') }
      socket.onerror = () => { if (active) setStatus('终端连接失败') }
    }).catch((error: unknown) => { if (active && !auth.signal.aborted) setStatus(errorMessage(error)) })
    return () => { stop(); auth.signal.removeEventListener('abort', stop); observer.disconnect(); terminal.dispose() }
  }, [auth, workspaceId])

  return <section className="panel" aria-label="工作区终端">
    <div className="inline-row"><strong>终端</strong><span role="status">{status}</span><button type="button" onClick={close}>关闭终端</button></div>
    <div ref={container} style={{ height: 300, width: '100%' }} />
  </section>
}
