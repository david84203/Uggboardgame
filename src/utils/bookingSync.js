import { memberApi, getIdToken } from './auth'

// 預約通知（Google 日曆與 LINE）改由伺服器 api/member.js 代呼叫 Apps Script：
// 前端只送預約 id，伺服器自己讀預約內容、帶密鑰，密鑰不會出現在前端。
// confirm／decline 只有管理員（Lu）的登入身分過得了；notify／cancel 只要 id 是真的預約。

/**
 * action: 'confirm' | 'cancel' | 'decline' | 'notify'（notify＝通知店長有新預約／客人取消）
 * 回傳 { ok, eventId?, error?, skipped? }
 */
export async function syncBooking(action, booking) {
  const r = await memberApi(action, { body: { bookingId: booking.id }, token: await getIdToken() })
  if (r.ok) return r.data
  const reason = { 401: '請先用管理員身分登入', 403: '沒有權限', 404: '找不到這筆預約' }[r.status]
  return { ok: false, error: reason || r.data?.error || `通知失敗（${r.status || '連線'}）` }
}
