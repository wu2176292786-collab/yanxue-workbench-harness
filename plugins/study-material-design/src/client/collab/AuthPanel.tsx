/**
 * 团队协作的手机号验证码登录入口。
 *
 * P15F 只交付了 apiClient 的认证接缝，没有登录界面；团队空间的所有接口都要求
 * 真实身份，所以集成时补上这个最小登录卡片：
 *   1. 手机号 + 验证码（开发环境服务端会把验证码直接返回，正式环境走短信）；
 *   2. 登录成功写入 localStorage 与同站 cookie，然后刷新页面，让团队页重新取数；
 *   3. 登录态过期时复用同一张卡片，并说明原因。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { KeyRound, LoaderCircle, LogIn, Smartphone } from 'lucide-react'
import { authApi, collabErrorMessage, isValidPhone } from './apiClient.ts'

export function AuthPanel({ expired = false }: { expired?: boolean }) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [devCode, setDevCode] = useState('')
  const [sending, setSending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const timer = useRef(0)

  useEffect(() => () => window.clearInterval(timer.current), [])

  const startCooldown = () => {
    setCooldown(60)
    window.clearInterval(timer.current)
    timer.current = window.setInterval(() => {
      setCooldown(prev => {
        if (prev <= 1) { window.clearInterval(timer.current); return 0 }
        return prev - 1
      })
    }, 1000)
  }

  const sendCode = async () => {
    if (!isValidPhone(phone) || sending || cooldown > 0) return
    setError('')
    setSending(true)
    try {
      const res = await authApi.requestCode(phone)
      setDevCode(res.devCode ?? '')
      startCooldown()
    } catch (err) {
      setError(collabErrorMessage(err))
    } finally {
      setSending(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!isValidPhone(phone)) { setError('请输入 11 位手机号'); return }
    if (!/^\d{6}$/.test(code.trim())) { setError('请输入 6 位验证码'); return }
    setError('')
    setBusy(true)
    try {
      await authApi.login(phone, code, name)
      // 让团队页、素材中心都从「已登录」状态重新取数。
      window.location.reload()
    } catch (err) {
      setError(collabErrorMessage(err))
      setBusy(false)
    }
  }

  const phoneOk = isValidPhone(phone)

  return <section className="cl-auth" aria-labelledby="cl-auth-title">
    <div className="cl-auth-head">
      <span className="cl-auth-ic" aria-hidden><Smartphone size={20} /></span>
      <div>
        <h2 id="cl-auth-title">{expired ? '团队验证已过期，请重新验证' : '团队协作需要单独验证手机号'}</h2>
        <p>
          {expired
            ? '重新用手机号接收验证码即可继续；空间、成员和共享素材都绑定在这个团队账号上。'
            : '团队空间目前使用独立的手机号账号，还没有和工作台登录打通。验证后可以创建空间、邀请同事、共享素材；工作台里的项目和素材不受影响。'}
        </p>
      </div>
    </div>

    <form className="cl-auth-form" onSubmit={submit}>
      <label className="cl-auth-field">
        <span>手机号</span>
        <input
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          maxLength={11}
          placeholder="11 位手机号"
          value={phone}
          onChange={e => setPhone(e.target.value.replace(/[^\d]/g, ''))}
          aria-label="手机号"
        />
      </label>

      <label className="cl-auth-field cl-auth-code">
        <span>验证码</span>
        <div className="cl-auth-code-row">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="6 位验证码"
            value={code}
            onChange={e => setCode(e.target.value.replace(/[^\d]/g, ''))}
            aria-label="验证码"
          />
          <button type="button" className="mini-btn" onClick={() => void sendCode()}
            disabled={!phoneOk || sending || cooldown > 0}>
            {sending && <LoaderCircle size={14} className="cl-spin" aria-hidden />}
            {cooldown > 0 ? `${cooldown} 秒后重发` : '获取验证码'}
          </button>
        </div>
      </label>

      <label className="cl-auth-field">
        <span>称呼（可选）</span>
        <input
          type="text"
          maxLength={20}
          placeholder="同事看到的名字，例如「陈晓」"
          value={name}
          onChange={e => setName(e.target.value)}
          aria-label="称呼"
        />
      </label>

      {devCode && <p className="cl-auth-dev" role="status">
        <KeyRound size={14} aria-hidden />
        <span>测试环境验证码：<b>{devCode}</b>（正式环境由短信发送，不会显示在这里）</span>
      </p>}

      {error && <p className="cl-auth-error" role="alert">{error}</p>}

      <div className="cl-auth-actions">
        <span className="cl-auth-hint">已验证过的手机会直接进入原团队账号；新手机号会自动建一个团队账号，不需要另填注册表。</span>
        <button type="submit" className="mini-btn pj-primary" disabled={busy || !phoneOk || code.length !== 6}>
          {busy ? <LoaderCircle size={15} className="cl-spin" aria-hidden /> : <LogIn size={15} aria-hidden />}
          {busy ? '正在登录…' : '登录'}
        </button>
      </div>
    </form>
  </section>
}
