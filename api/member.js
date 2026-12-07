// 會員／店員換身分、朋友入場數、借出中清單、預約通知（GAS）代呼叫。?action= 分流。
// 規格：入場系統資安/規格.md。碰 Firestore 一律走 firebase-admin（不受規則限制），所以每個 action 自己把關。
import crypto from 'node:crypto'
import { getApps, getApp, initializeApp, cert } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'

const LOCK_MS = 15 * 60 * 1000
const MAX_FAILS = 5
// 店內 WiFi 大家同一個 IP：IP 只當輔助，門檻放寬，主鎖靠手機
const IP_MAX_FAILS = 20
const maxFails = (key) => (key.includes('-ip:') ? IP_MAX_FAILS : MAX_FAILS)
const PREFIX_END = ''

function adminApp() {
  if (getApps().length) return getApp()
  const json = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) })
  if (process.env.FIRESTORE_EMULATOR_HOST) return initializeApp({ projectId: process.env.GCLOUD_PROJECT })
  throw new Error('缺 FIREBASE_SERVICE_ACCOUNT_JSON')
}
const db = () => getFirestore(adminApp())
const auth = () => getAuth(adminApp())

const normPhone = (p) => String(p || '').replace(/[\s\-()]/g, '')
const digits = (p) => String(p || '').replace(/\D/g, '')
const isStr = (v) => typeof v === 'string' && v.trim() !== ''

function clientIp(req) {
  const h = req.headers || {}
  return String(h['x-forwarded-for'] || '').split(',')[0].trim() || String(h['x-real-ip'] || '') || req.socket?.remoteAddress || 'unknown'
}

// ── 限次：同一手機或同一 IP 錯 5 次鎖 15 分鐘。計數存 login_attempts（只有伺服器碰得到）──
const attemptRef = (key) => db().collection('login_attempts').doc(crypto.createHash('sha256').update(key).digest('hex').slice(0, 40))

async function isLocked(keys) {
  const snaps = await Promise.all(keys.map((k) => attemptRef(k).get()))
  return snaps.some((s) => s.exists && (s.data().lockedUntil || 0) > Date.now())
}

async function recordFail(keys) {
  await Promise.all(keys.map((k) => {
    const ref = attemptRef(k)
    return db().runTransaction(async (t) => {
      const d = (await t.get(ref)).data() || {}
      const now = Date.now()
      const inWindow = d.windowStart && now - d.windowStart < LOCK_MS
      const count = (inWindow ? d.count || 0 : 0) + 1
      if (count >= maxFails(k)) t.set(ref, { count: 0, windowStart: 0, lockedUntil: now + LOCK_MS })
      else t.set(ref, { count, windowStart: inWindow ? d.windowStart : now, lockedUntil: d.lockedUntil || 0 })
    })
  }))
}

// ── LINE idToken：伺服器自己驗，核對 aud（本店 channel）與 exp ──
async function verifyLine(idToken) {
  const channel = process.env.LINE_LOGIN_CHANNEL_ID
  if (!channel) return null
  try {
    const r = await fetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken, client_id: channel }).toString(),
    })
    if (!r.ok) return null
    const j = await r.json()
    if (String(j.aud) !== channel || !(Number(j.exp) > Date.now() / 1000) || !isStr(j.sub)) return null
    return j.sub
  } catch { return null }
}

const memberClaims = (id, d) => ({ role: 'member', memberDocId: id, phone: normPhone(d.phone), lineUserId: String(d.lineUserId || '') })
const staffClaims = (id) => ({ role: 'staff', staffId: id })

async function issue(res, uid, claims) {
  return res.status(200).json({ token: await auth().createCustomToken(uid, claims) })
}

/** 同一 lineUserId 多筆會員：取 sessions.checkInTime 最新那筆，並記一筆警告 */
async function pickLatestMember(docs, lineUserId) {
  if (docs.length === 1) return docs[0]
  console.warn(`[member] 同一 lineUserId 對到 ${docs.length} 筆會員：${lineUserId}`)
  const latest = await Promise.all(docs.map(async (d) => {
    const s = await db().collection('sessions').where('memberDocId', '==', d.id).get()
    return s.docs.reduce((max, x) => Math.max(max, x.data().checkInTime?.toMillis?.() || 0), 0)
  }))
  return docs[latest.indexOf(Math.max(...latest))]
}

// ── actions ──
async function login(req, res, body) {
  if ('idToken' in body) {
    if (!isStr(body.idToken)) return res.status(400).json({ error: 'bad_request' })
    const sub = await verifyLine(body.idToken)
    if (!sub) return res.status(401).json({ error: 'invalid_line_token' })
    if (process.env.OWNER_LINE_ID && sub === process.env.OWNER_LINE_ID) return issue(res, 'owner', { role: 'owner' })
    const ms = await db().collection('members').where('lineUserId', '==', sub).get()
    if (!ms.empty) {
      const m = await pickLatestMember(ms.docs, sub)
      return issue(res, `member:${m.id}`, memberClaims(m.id, m.data()))
    }
    const ss = await db().collection('schedule_staff').where('lineUserId', '==', sub).get()
    if (!ss.empty) return issue(res, `staff:${ss.docs[0].id}`, staffClaims(ss.docs[0].id))
    return res.status(401).json({ error: 'not_bound' })
  }

  if (!isStr(body.name) || !isStr(body.phone)) return res.status(400).json({ error: 'bad_request' })
  const name = body.name.trim()
  const phone = normPhone(body.phone)
  const keys = [`member-phone:${phone}`, `member-ip:${clientIp(req)}`]
  if (await isLocked(keys)) return res.status(429).json({ error: 'locked' })
  const snap = await db().collection('members').where('name', '==', name).get()
  const hit = snap.docs.find((d) => normPhone(d.data().phone) === phone)
  if (!hit) {
    await recordFail(keys)
    return res.status(401).json({ error: 'invalid_credentials' })
  }
  return issue(res, `member:${hit.id}`, memberClaims(hit.id, hit.data()))
}

async function staffLogin(req, res, body) {
  if (!isStr(body.phone) || !digits(body.phone)) return res.status(400).json({ error: 'bad_request' })
  const phone = digits(body.phone)
  const keys = [`staff-phone:${phone}`, `staff-ip:${clientIp(req)}`]
  if (await isLocked(keys)) return res.status(429).json({ error: 'locked' })
  const snap = await db().collection('schedule_staff').get()
  const hit = snap.docs.find((d) => digits(d.data().phone) === phone)
  if (!hit) {
    await recordFail(keys)
    return res.status(401).json({ error: 'invalid_credentials' })
  }
  return issue(res, `staff:${hit.id}`, staffClaims(hit.id))
}

/** 驗 Bearer token；失敗時已回 401 並回傳 null。沒帶 token 回 undefined（由呼叫端決定要不要擋）。 */
async function readToken(req, res) {
  const m = /^Bearer (.+)$/i.exec(String(req.headers?.authorization || ''))
  if (!m) return undefined
  try { return await auth().verifyIdToken(m[1]) } catch {
    res.status(401).json({ error: 'invalid_token' })
    return null
  }
}

async function bind(req, res, body) {
  const t = await readToken(req, res)
  if (t === null) return
  if (!t) return res.status(401).json({ error: 'login_required' })
  const target = t.role === 'member' && isStr(t.memberDocId) ? ['members', t.memberDocId]
    : t.role === 'staff' && isStr(t.staffId) ? ['schedule_staff', t.staffId] : null
  if (!target) return res.status(403).json({ error: 'forbidden' })
  if (!isStr(body.idToken)) return res.status(400).json({ error: 'bad_request' })
  const sub = await verifyLine(body.idToken)
  if (!sub) return res.status(401).json({ error: 'invalid_line_token' })
  const ref = db().collection(target[0]).doc(target[1])
  const cur = await ref.get()
  if (!cur.exists) return res.status(404).json({ error: 'not_found' })
  const bound = cur.data().lineUserId
  if (bound === sub) return res.status(200).json({ ok: true })
  if (bound) return res.status(403).json({ error: 'already_bound' })
  const taken = await db().collection(target[0]).where('lineUserId', '==', sub).limit(1).get()
  if (!taken.empty) return res.status(409).json({ error: 'line_in_use' })
  await ref.update({ lineUserId: sub })
  return res.status(200).json({ ok: true })
}

async function friends(req, res) {
  const t = await readToken(req, res)
  if (t === null) return
  if (!t) return res.status(401).json({ error: 'login_required' })
  if (t.role !== 'member' || !isStr(t.memberDocId)) return res.status(403).json({ error: 'forbidden' })
  const m = await db().collection('members').doc(t.memberDocId).get()
  if (!m.exists || !isStr(m.data().name)) return res.status(404).json({ error: 'not_found' })
  const prefix = `${m.data().name} 的朋友`
  const snap = await db().collection('sessions').where('name', '>=', prefix).where('name', '<=', prefix + PREFIX_END).get()
  // 朋友與本人同一次入場共用 checkInTime，用它把朋友歸到對應的那次入場（byKey）
  const byKey = {}
  let current = 0
  for (const d of snap.docs) {
    const s = d.data()
    if (s.status === 'in') current++
    const k = s.checkInTime?.seconds ?? s.date
    byKey[k] = (byKey[k] || 0) + 1
  }
  return res.status(200).json({ current, total: snap.size, byKey })
}

async function borrowed(req, res) {
  const snap = await db().collection('rentals').where('status', '==', 'rented').get()
  const games = snap.docs.flatMap((d) => (d.data().games || []).map((g) => ({
    gameId: g.gameId ?? null, gameName: g.gameName || '', returnDate: d.data().returnDate || '', status: 'rented',
  })))
  const out = { count: games.length, games }
  if (req.query?.counts) {
    // 遊戲卡「已被租借 N 次」：借出中＋已歸還的累計，只回遊戲 id／名稱對應的次數
    const done = await db().collection('rentals').where('status', '==', 'returned').get()
    const byId = {}
    const byName = {}
    for (const d of [...snap.docs, ...done.docs]) {
      for (const g of d.data().games || []) {
        if (g.gameId != null) byId[g.gameId] = (byId[g.gameId] || 0) + 1
        else if (g.gameName) byName[g.gameName.trim()] = (byName[g.gameName.trim()] || 0) + 1
      }
    }
    out.rentedTimes = { byId, byName }
  }
  // 不用登入就能打：讓 CDN 擋 1 分鐘，免得被連打時每次都整批讀 rentals
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=60')
  return res.status(200).json(out)
}

// ── 預約通知：伺服器用預約本身的資料呼叫 GAS，密鑰只在這裡 ──
function bookingRange(dateStr, timeValue) {
  const [h, m] = String(timeValue).split(':').map(Number)
  const start = new Date(new Date(`${dateStr}T00:00:00+08:00`).getTime() + (h * 60 + m) * 60000)
  return { start, end: new Date(start.getTime() + 3 * 60 * 60000) }
}

async function callGas(action, payload) {
  const url = process.env.GAS_BOOKING_URL
  const secret = process.env.GAS_BOOKING_SECRET || ''
  if (!url) return { ok: false, skipped: true, error: '尚未設定日曆連線' }
  const pick = (j) => ({ ok: !!j?.ok, eventId: j?.eventId, error: j?.error, unverified: j?.unverified, recovered: j?.recovered })
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, secret, booking: payload }),
    })
    const text = await r.text()
    try { return pick(JSON.parse(text)) } catch {
      // Apps Script 的 POST 回應有時被換成 HTML 頁，但腳本其實跑完了：confirm 回頭用 GET 查日曆，其他動作不當失敗
      if (action !== 'confirm') return { ok: true, unverified: true }
      try {
        const q = `${url}?action=verify&secret=${encodeURIComponent(secret)}&id=${encodeURIComponent(payload.id)}&start=${encodeURIComponent(payload.start)}`
        const v = JSON.parse(await (await fetch(q)).text())
        return v?.eventId ? { ok: true, eventId: v.eventId, recovered: true } : { ok: false, error: '日曆上查不到這筆，請自己補一筆' }
      } catch { return { ok: false, error: '無法確認日曆狀態，請開 Google 日曆看一下' } }
    }
  } catch (e) {
    return { ok: false, error: e?.message || '連線失敗' }
  }
}

async function bookingNotify(action, req, res, body) {
  const id = body.bookingId
  if (!isStr(id) || id.length > 100 || id.includes('/')) return res.status(400).json({ error: 'bad_request' })
  const t = await readToken(req, res)
  if (t === null) return
  if (action === 'confirm' || action === 'decline') {
    if (!t) return res.status(401).json({ error: 'login_required' })
    if (t.role !== 'owner') return res.status(403).json({ error: 'forbidden' })
  }
  const snap = await db().collection('bookings').doc(id).get()
  if (!snap.exists) return res.status(404).json({ error: 'not_found' })
  const b = snap.data()
  if (!isStr(b.date) || !isStr(b.time)) return res.status(422).json({ error: 'bad_booking' })
  // 客人（非店長）只能觸發一次通知／一次取消日曆，免得有人拿自己的預約 id 狂刷 LINE 推播
  let flagRef = null, flag = ''
  if (t?.role !== 'owner') {
    if (action === 'cancel' && b.status !== 'cancelled') return res.status(409).json({ error: 'not_cancelled' })
    flag = action === 'cancel' ? 'gasCancelAt' : (b.status === 'cancelled' ? 'notifiedCancelAt' : 'notifiedNewAt')
    flagRef = snap.ref
    const claimed = await db().runTransaction(async (tx) => {
      const cur = (await tx.get(flagRef)).data() || {}
      if (cur[flag]) return false
      tx.update(flagRef, { [flag]: Date.now() })
      return true
    })
    if (!claimed) return res.status(200).json({ ok: true, deduped: true })
  }
  const { start, end } = bookingRange(b.date, b.time)
  const result = await callGas(action, {
    id, name: b.name, phone: b.phone, people: b.people, floor: b.floor, note: b.note, firstVisit: b.firstVisit,
    lineUserId: b.lineUserId || null, date: b.date, time: b.time, start: start.toISOString(), end: end.toISOString(),
    calendarEventId: b.calendarEventId || null, reason: b.reason || '',
    kind: action === 'notify' && b.status === 'cancelled' ? 'cancelled' : 'new',
  })
  // 沒送成功就把旗標收回，讓客人重試得了
  if (flagRef && !result?.ok) await flagRef.update({ [flag]: FieldValue.delete() }).catch(() => {})
  return res.status(200).json(result)
}

const POST_ACTIONS = { login, staffLogin, bind }
const GET_ACTIONS = { friends, borrowed }

export default async function handler(req, res) {
  try {
    const action = String(req.query?.action || '')
    const isGet = action in GET_ACTIONS
    const isPost = action in POST_ACTIONS || ['notify', 'confirm', 'cancel', 'decline'].includes(action)
    if (!isGet && !isPost) return res.status(400).json({ error: 'unknown_action' })
    if (req.method !== (isGet ? 'GET' : 'POST')) return res.status(405).json({ error: 'method_not_allowed' })
    if (isGet) return await GET_ACTIONS[action](req, res)
    let body = req.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
    if (!body || typeof body !== 'object') body = {}
    return await (POST_ACTIONS[action] ? POST_ACTIONS[action](req, res, body) : bookingNotify(action, req, res, body))
  } catch (e) {
    console.error('[member]', e)
    return res.status(500).json({ error: 'server_error' })
  }
}
