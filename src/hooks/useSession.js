import { useState, useEffect } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { auth, db } from '../firebase/config'
import { getLiffIdToken } from '../utils/liff'
import { loginLine } from '../utils/auth'
import { toStaffIdentity } from '../utils/staffAuth'

const IN_LINE = /Line\//.test(navigator.userAgent)
const EMPTY = { role: null, member: null, claims: null }

// 管理員（Lu）沒有會員資料，畫面上用這張假卡；身分只看 token 的 role，不看任何資料欄位
const OWNER_CARD = {
  id: 'owner', name: 'GM', nickname: '管理員', memberId: '0000', phone: '', birthday: '',
  exp: 9999, shoppingCredit: 0, isOwner: true,
}

/**
 * 全站登入狀態：身分看 Firebase ID token 的 role（owner／staff／member），由 SDK 自動續期。
 * 在 LINE 內且還沒登入時，自動用 LIFF idToken 向伺服器換身分。
 * 回傳 { ready, role, member, claims, lineUnbound }；member 在店員身分時是 toStaffIdentity 物件。
 */
export default function useSession() {
  const [s, setS] = useState({ ...EMPTY, loading: true })
  const [lineBusy, setLineBusy] = useState(IN_LINE)
  const [lineUnbound, setLineUnbound] = useState(false)

  useEffect(() => {
    let seq = 0
    return onAuthStateChanged(auth, async (user) => {
      const mine = ++seq
      const done = (v) => {
        if (mine !== seq) return
        setS({ ...v, loading: false })
        if (user) setLineBusy(false)
      }
      if (!user) return done(EMPTY)
      setS((p) => ({ ...p, loading: true }))
      try {
        const { claims } = await user.getIdTokenResult()
        if (claims.role === 'owner') return done({ role: 'owner', member: OWNER_CARD, claims })
        if (claims.role === 'member') {
          const snap = await getDoc(doc(db, 'members', claims.memberDocId))
          return done(snap.exists() ? { role: 'member', member: { ...snap.data(), id: snap.id }, claims } : EMPTY)
        }
        if (claims.role === 'staff') {
          const snap = await getDoc(doc(db, 'schedule_staff', claims.staffId))
          return done(snap.exists() ? { role: 'staff', member: toStaffIdentity(snap.id, snap.data()), claims } : EMPTY)
        }
        return done(EMPTY)
      } catch (e) {
        console.error('載入登入身分失敗:', e)
        return done(EMPTY)
      }
    })
  }, [])

  useEffect(() => {
    if (!IN_LINE) return
    ;(async () => {
      try {
        await auth.authStateReady()
        if (auth.currentUser) return setLineBusy(false)
        const idToken = await getLiffIdToken()
        const r = idToken ? await loginLine(idToken) : { ok: false }
        if (!r.ok) { setLineUnbound(true); setLineBusy(false) }
      } catch (e) {
        console.warn('LINE 自動登入失敗:', e)
        setLineBusy(false)
      }
    })()
  }, [])

  return { ...s, ready: !s.loading && !lineBusy, lineUnbound: lineUnbound && !s.member }
}
