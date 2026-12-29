import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Eye, EyeOff, Layers, LockKeyhole, Ticket, UserRound, X } from 'lucide-react'
import { authenticate, type User } from './account'

export type AuthIntent = 'login' | 'register' | 'create' | 'required'

interface Props {
  intent: AuthIntent
  onClose: () => void
  onSuccess: (user: User) => void
}

export default function AuthDialog({ intent, onClose, onSuccess }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [register, setRegister] = useState(intent === 'register')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const required = intent === 'create' || intent === 'required'
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    element.querySelector('input')?.focus()
    return () => element.close()
  }, [])

  function switchMode() {
    setRegister(!register)
    setPassword('')
    setConfirm('')
    setError('')
    setVisible(false)
    dialog.current?.querySelector('input')?.focus()
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!username.trim() || !password) return setError('请输入用户名和密码。')
    if (register && password.length < 8) return setError('密码至少需要 8 位。')
    if (register && password !== confirm) return setError('两次输入的密码不一致，请重新输入。')
    if (register && !inviteCode.trim()) return setError('请填写邀请码。')
    setError('')
    setBusy(true)
    try {
      const user = await authenticate(register ? 'register' : 'login', {
        username: username.trim(),
        password,
        inviteCode: register ? inviteCode.trim() : undefined,
      })
      if (user) onSuccess(user)
    } catch (err) {
      setError(err instanceof TypeError ? '网络连接失败，请稍后再试。' : (err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog
      className="auth-box"
      ref={dialog}
      aria-labelledby="auth-title"
      aria-describedby="auth-subtitle"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <form onSubmit={submit} noValidate onChange={() => setError('')}>
        <button className="auth-close" type="button" aria-label="关闭" onClick={onClose} disabled={busy}>
          <X size={20} />
        </button>
        <span className="brand">
          <Layers size={26} />
        </span>
        <h2 id="auth-title">{register ? '注册账号' : required ? '请先登录' : '登录工作台'}</h2>
        <p id="auth-subtitle">
          {register
            ? '凭邀请码注册，即可生成标书。'
            : required
              ? '新建项目或生成标书需要登录账号。'
              : '登录后查看和管理你的投标项目。'}
        </p>
        <label htmlFor="account-name">用户名</label>
        <div className="auth-input">
          <UserRound size={18} />
          <input
            id="account-name"
            name="username"
            autoComplete="username"
            required
            maxLength={64}
            placeholder={register ? '2–64 个字符，支持中文' : '请输入用户名'}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </div>
        <label htmlFor="account-password">密码</label>
        <div className="auth-input">
          <LockKeyhole size={18} />
          <input
            id="account-password"
            name="password"
            type={visible ? 'text' : 'password'}
            required
            autoComplete={register ? 'new-password' : 'current-password'}
            maxLength={128}
            placeholder={register ? '请设置至少 8 位密码' : '请输入密码'}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button
            type="button"
            aria-label={visible ? '隐藏密码' : '显示密码'}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        {register && (
          <>
            <label htmlFor="confirm-password">确认密码</label>
            <div className="auth-input">
              <LockKeyhole size={18} />
              <input
                id="confirm-password"
                name="confirmation"
                type={visible ? 'text' : 'password'}
                required
                autoComplete="new-password"
                maxLength={128}
                placeholder="请再次输入密码"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>
            <label htmlFor="account-invite">邀请码</label>
            <div className="auth-input">
              <Ticket size={18} />
              <input
                id="account-invite"
                name="inviteCode"
                autoComplete="off"
                required
                maxLength={128}
                placeholder="请输入管理员提供的邀请码"
                value={inviteCode}
                onChange={(event) => setInviteCode(event.target.value)}
              />
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="primary auth-submit" disabled={busy}>
          {busy ? '正在提交…' : register ? '注册并登录' : '登录'}
        </button>
        <div className="auth-switch">
          {register ? '已有账号？' : '还没有账号？'}
          <button type="button" onClick={switchMode} disabled={busy}>
            {register ? '立即登录' : '立即注册'}
          </button>
        </div>
        <button type="button" className="continue-demo" onClick={onClose} disabled={busy}>
          <Eye size={16} />
          继续游客演示
        </button>
      </form>
    </dialog>
  )
}
