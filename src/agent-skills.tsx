import { useEffect, useState, type FormEvent } from 'react'
import { api, errorMessage, type Auth } from './api'

type Skill = { ID: string; Name: string; Description: string; Scope: string }
type SkillDetail = Skill & { Content: string }
type AgentProps = { auth: Auth; agentId: string }

function skillsPath(agentId: string) {
  return '/api/agents/' + encodeURIComponent(agentId) + '/skills'
}

export function SkillPicker({ auth, agentId, disabled, onInsert }: AgentProps & {
  disabled: boolean; onInsert: (name: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [skills, setSkills] = useState<Skill[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let current = true
    setSkills(null)
    setError('')
    void api<{ skills: Skill[] }>(skillsPath(agentId), {}, auth).then(result => {
      if (current) setSkills(result.skills ?? [])
    }).catch(err => { if (current) setError(errorMessage(err)) })
    return () => { current = false }
  }, [agentId, auth, open])

  return <div className="inline-row">
    <button type="button" className="quiet" disabled={disabled} aria-expanded={open}
      onClick={() => setOpen(!open)}>插入技能</button>
    {open && error && <span role="alert" className="error">{error}</span>}
    {open && !error && !skills && <span role="status">正在加载技能…</span>}
    {open && skills?.length === 0 && <span>暂无可用技能</span>}
    {open && Boolean(skills?.length) && <select aria-label="选择技能" value="" disabled={disabled}
      onChange={event => {
        if (!event.currentTarget.value) return
        onInsert(event.currentTarget.value)
        setOpen(false)
      }}>
      <option value="">选择技能</option>
      {skills?.map(skill => <option key={skill.ID} value={skill.Name}>{skill.Name}</option>)}
    </select>}
  </div>
}

export function AgentSkills({ auth, agentId, onClose, onChanged }: AgentProps & {
  onClose: () => void; onChanged: () => void
}) {
  const path = skillsPath(agentId)
  const [skills, setSkills] = useState<Skill[] | null>(null)
  const [editing, setEditing] = useState<SkillDetail | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    void api<{ skills: Skill[] }>(path, {}, auth).then(result => {
      if (current) setSkills(result.skills ?? [])
    }).catch(err => { if (current) setError(errorMessage(err)) })
    return () => { current = false }
  }, [auth, path])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function change(url: string, method: string, body?: BodyInit) {
    await api(url, { method, body }, auth)
    onChanged()
    setEditing(null)
    const result = await api<{ skills: Skill[] }>(path, {}, auth)
    setSkills(result.skills ?? [])
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing) return
    const fields = new FormData(event.currentTarget)
    const body = JSON.stringify(Object.fromEntries(fields))
    void run(() => editing.ID
      ? change(path + '/' + encodeURIComponent(editing.ID), 'PUT', body)
      : change(path, 'POST', body))
  }

  return <section className="panel" aria-label="技能管理">
    <div className="section-header">
      <h2>技能管理</h2>
      <button type="button" className="quiet" onClick={onClose}>关闭技能管理</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {!skills && !error && <p role="status">正在加载技能…</p>}
    {skills && <>
      <div className="inline-row">
        <button type="button" disabled={busy} onClick={() => {
          setError('')
          setEditing({ ID: '', Name: '', Description: '', Scope: 'agent', Content: '' })
        }}>新建技能</button>
        <label>导入技能 <input type="file" accept=".md,.zip" disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          const zip = file.name.toLowerCase().endsWith('.zip')
          const body = new FormData()
          body.set(zip ? 'file' : 'SKILL.md', file)
          void run(() => change(path + (zip ? '/upload-zip' : '/upload'), 'POST', body))
        }} /></label>
      </div>
      {skills.length === 0 && <p>暂无可用技能</p>}
      <ul className="item-list">
        {skills.map(skill => <li className="item-row" key={skill.ID}>
          <div className="item-body">
            <div className="item-title">{skill.Name}</div>
            <div>{skill.Description}</div>
          </div>
          {skill.Scope === 'agent' ? <>
            <button type="button" disabled={busy} aria-label={'编辑 ' + skill.Name} onClick={() => void run(async () => {
              const result = await api<{ skill: SkillDetail }>(path + '/' + encodeURIComponent(skill.ID), {}, auth)
              setEditing(result.skill)
            })}>编辑</button>
            <button type="button" disabled={busy} aria-label={'删除 ' + skill.Name} onClick={() => {
              if (window.confirm('删除技能 ' + skill.Name + '？')) void run(() => change(path + '/' + encodeURIComponent(skill.ID), 'DELETE'))
            }}>删除</button>
          </> : <span className="muted-meta">共享技能</span>}
        </li>)}
      </ul>
    </>}
    {editing && <form className="stack-form" key={editing.ID} onSubmit={save}>
      <label>技能名称<input name="name" defaultValue={editing.Name} readOnly={Boolean(editing.ID)} required /></label>
      <label>描述<input name="description" defaultValue={editing.Description} required /></label>
      <label>技能正文<textarea name="content" rows={6} defaultValue={editing.Content} required /></label>
      <div className="form-actions">
        <button type="submit" disabled={busy}>保存技能</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => setEditing(null)}>取消</button>
      </div>
    </form>}
  </section>
}
