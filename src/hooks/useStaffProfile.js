import { useState, useEffect } from 'react'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase/config'

/**
 * 店員身分判定
 * 身分看登入 token 的 role（staff／owner），名單沿用排班表的 schedule_staff。
 * 只有店員與管理員才讀名單（含手機與 LINE id），其他人一律不載入。
 */
export default function useStaffProfile(session) {
  const role = session?.role
  const canRead = role === 'staff' || role === 'owner'
  const [staffList, setStaffList] = useState([])
  const [loading, setLoading] = useState(canRead)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!canRead) return
    const unsub = onSnapshot(
      collection(db, 'schedule_staff'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
        setStaffList(list)
        setError('')
        setLoading(false)
      },
      (err) => {
        console.warn('讀取店員名單失敗:', err)
        setError(`讀取店員名單失敗：${err?.code || err?.message || ''}`)
        setLoading(false)
      }
    )
    return unsub
  }, [canRead])

  const staff = role === 'staff'
    ? staffList.find((s) => s.id === session.claims?.staffId) || null
    : null

  return { staffList: canRead ? staffList : [], staff, isStaff: !!staff, isOwner: role === 'owner', loading: canRead && loading, error }
}
