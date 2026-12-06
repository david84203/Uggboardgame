import { signInWithCustomToken, signOut } from 'firebase/auth'
import { auth } from '../firebase/config'

// 身分一律由伺服器（api/member.js）驗過後發 Firebase custom token，前端只負責登入。
// 之後 Firebase SDK 會自己存、自己續期，這裡不存任何 token。
const API = '/api/member'

/** 呼叫 api/member.js，回 { ok, status, data }；連線失敗 status 為 0 */
export async function memberApi(action, { method = 'POST', body, token } = {}) {
  const headers = {}
  if (body) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const r = await fetch(`${API}?action=${action}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }
  } catch (e) {
    return { ok: false, status: 0, data: { error: e?.message || '連線失敗' } }
  }
}

async function signInWith(action, body) {
  const r = await memberApi(action, { body })
  if (r.ok && r.data.token) await signInWithCustomToken(auth, r.data.token)
  return r
}

export const loginMember = (name, phone) => signInWith('login', { name, phone })
export const loginLine = (idToken) => signInWith('login', { idToken })
export const loginStaff = (phone) => signInWith('staffLogin', { phone })
export const logout = () => signOut(auth)

/** 目前登入者的 Firebase ID token（沒登入回 null）；SDK 會自動續期 */
export async function getIdToken() {
  await auth.authStateReady()
  return auth.currentUser ? auth.currentUser.getIdToken() : null
}

/** 打 ugg-suite 等跨站 API 用的標頭 */
export async function authHeaders() {
  const t = await getIdToken()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

export function loginErrorText(r) {
  if (r.status === 429) return '嘗試次數太多，請 15 分鐘後再試'
  if (r.status === 0) return `連線失敗：${r.data?.error || '請稍後再試'}`
  if (r.status >= 500) return '系統忙碌，請稍後再試'
  return '姓名與手機號碼不符，請確認後再試（還不是會員請至現場辦理）'
}
