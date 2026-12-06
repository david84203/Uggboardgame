// api/member.js（尚未存在）的行為測試——依「入場系統資安/規格.md」。
// 跑法：npx firebase emulators:exec --only firestore,auth --project demo-ugg "node --test tests/member-api.test.mjs"
//
// 【介面約定——規格沒定，由本測試先約定，實作者照此命名；見 ugg-suite-sec/tests/security/對照表.md】
//   Vercel 風格 handler：export default async function handler(req, res)，?action= 分流。
//   action=login      POST  body {name, phone}（LINE 外）或 {idToken}（LINE 內）→ 200 {token}（Firebase custom token）
//   action=bind       POST  Bearer token（會員）body {idToken}：首次把 LINE userId 寫進 members.lineUserId
//   action=friends    GET   Bearer token（會員）→ 200，內含「目前在場朋友數」「累計朋友數」兩個數字，不含會員欄位
//   action=borrowed   GET   公開 → 200，借出中遊戲名＋狀態＋筆數，不含會員欄位
//   action=notify|confirm|cancel|decline  POST body {bookingId}：代呼叫預約通知 GAS（密鑰只在伺服器 env）
//   鎖定回 429。LINE 驗證、GAS 為替身（攔 fetch），見下方 stub。
import { describe, it, before, after, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ID = 'demo-ugg'
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST
if (!FS_HOST || !AUTH_HOST) throw new Error('缺模擬器環境變數：請用 firebase emulators:exec 跑')

// ── 不碰正式環境 ──
process.env.GCLOUD_PROJECT = PROJECT_ID
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID
process.env.FIREBASE_PROJECT_ID = PROJECT_ID
delete process.env.GOOGLE_APPLICATION_CREDENTIALS
delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON
delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON
const LINE_CHANNEL = '1234567890'
for (const k of ['LINE_CHANNEL_ID', 'LINE_LOGIN_CHANNEL_ID', 'LIFF_CHANNEL_ID', 'VITE_LINE_CHANNEL_ID']) process.env[k] = LINE_CHANNEL
process.env.OWNER_LINE_ID = 'U_OWNER_TEST'
const GAS_URL = 'https://script.google.com/macros/s/TEST-DEPLOY/exec'
const GAS_SECRET = 'NEW-GAS-SECRET-xyz'
for (const k of ['GAS_BOOKING_URL', 'VITE_GAS_BOOKING_URL']) process.env[k] = GAS_URL
for (const k of ['GAS_BOOKING_SECRET', 'VITE_GAS_BOOKING_SECRET']) process.env[k] = GAS_SECRET

// ── 替身：LINE 驗證端點、GAS；其他對外請求一律擋下 ──
const realFetch = globalThis.fetch
const gasCalls = []
const blocked = []
const NOW_S = () => Math.floor(Date.now() / 1000)
const LINE_TOKENS = {
  'idt-U_A': { sub: 'U_A', aud: LINE_CHANNEL, exp: () => NOW_S() + 3600 },
  'idt-U_NEW': { sub: 'U_NEW', aud: LINE_CHANNEL, exp: () => NOW_S() + 3600 },
  'idt-U_DUP': { sub: 'U_DUP', aud: LINE_CHANNEL, exp: () => NOW_S() + 3600 },
  'idt-U_UNKNOWN': { sub: 'U_UNKNOWN', aud: LINE_CHANNEL, exp: () => NOW_S() + 3600 },
  'idt-wrong-aud': { sub: 'U_A', aud: '9999999999', exp: () => NOW_S() + 3600 },
  'idt-expired': { sub: 'U_A', aud: LINE_CHANNEL, exp: () => NOW_S() - 10 },
  'idt-owner': { sub: 'U_OWNER_TEST', aud: LINE_CHANNEL, exp: () => NOW_S() + 3600 },
}
globalThis.fetch = async (url, init = {}) => {
  const u = String(url?.url || url)
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(u)) return realFetch(url, init)
  if (u.startsWith('https://api.line.me/oauth2/v2.1/verify')) {
    const raw = typeof init.body === 'string' ? init.body : String(init.body ?? '')
    const idt = new URLSearchParams(raw).get('id_token') || (() => { try { return JSON.parse(raw).id_token } catch { return null } })()
    const t = LINE_TOKENS[idt]
    if (!t) return new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({ iss: 'https://access.line.me', sub: t.sub, aud: t.aud, exp: t.exp(), name: 'tester' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (u.startsWith('https://script.google.com/')) {
    gasCalls.push({ url: u, body: init.body })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  blocked.push(u)
  throw new Error(`[test] 擋下對外請求：${u}`)
}

// ── 工具 ──
const decodeJwt = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8'))
let Timestamp, adminAuth, db
const lastIp = { n: 0 }
const freshIp = () => `10.1.${Math.floor(++lastIp.n / 250)}.${lastIp.n % 250 + 1}`

function makeRes() {
  let resolve
  const done = new Promise(r => { resolve = r })
  const res = { statusCode: 200, headers: {}, body: undefined, finished: false }
  const fin = (b) => { if (!res.finished) { res.finished = true; res.body = b; resolve(res) } return res }
  res.status = (c) => { res.statusCode = c; return res }
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v; return res }
  res.getHeader = (k) => res.headers[String(k).toLowerCase()]
  res.writeHead = (c, h = {}) => { res.statusCode = c; Object.entries(h).forEach(([k, v]) => res.setHeader(k, v)); return res }
  res.json = fin; res.send = fin; res.end = fin
  return { res, done }
}

let handler
async function call(action, { method = 'POST', body, token, ip = freshIp(), query = {} } = {}) {
  const { res, done } = makeRes()
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': ip, 'x-real-ip': ip }
  if (token) headers.authorization = `Bearer ${token}`
  const req = { method, headers, query: { action, ...query }, body, url: `/api/member?action=${action}`, socket: { remoteAddress: ip } }
  let thrown
  const run = Promise.resolve().then(() => handler(req, res)).catch(e => { thrown = e; res.finished = true })
  const r = await Promise.race([done, run.then(() => res), new Promise(r => setTimeout(() => r('timeout'), 8000))])
  if (r === 'timeout') return { statusCode: 0, timedOut: true }
  return { statusCode: res.statusCode, body: res.body, thrown }
}

async function mintFirebaseToken(name, claims) {
  const email = `${name}-${Date.now()}@example.test`
  const user = await adminAuth.createUser({ email, password: 'Passw0rd!test' })
  if (claims) await adminAuth.setCustomUserClaims(user.uid, claims)
  const r = await realFetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'Passw0rd!test', returnSecureToken: true }),
  })
  return (await r.json()).idToken
}

/** 把 login 回傳的 custom token 換成 ID token 再解碼 claims（走 Auth 模擬器，不 mock） */
async function claimsOfLogin(r) {
  const ct = r.body?.token ?? r.body?.customToken
  assert.equal(typeof ct, 'string', `login 成功應回 {token}（custom token），實得 ${JSON.stringify(r.body)}`)
  const x = await realFetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ct, returnSecureToken: true }),
  })
  const j = await x.json()
  assert.ok(j.idToken, `Auth 模擬器不接受該 custom token：${JSON.stringify(j)}`)
  return decodeJwt(j.idToken)
}

const FORBIDDEN_KEYS = /^(phone|lineUserId|memberDocId|memberId|memberName|memberNo)$/i
function scan(obj, out = { keys: [], nums: [], strs: [] }) {
  if (Array.isArray(obj)) obj.forEach(v => scan(v, out))
  else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) { out.keys.push(k); scan(v, out) }
  else if (typeof obj === 'number') out.nums.push(obj)
  else if (typeof obj === 'string') out.strs.push(obj)
  return out
}
const MEMBER_SECRETS = ['王小明', '李小美', '陳大華', '周小華', '0912345678', '0987654321', '0955555555', '0966666666', 'U_A', 'U_B', 'U_DUP']
function assertNoMemberFields(body, label = '') {
  const s = scan(body)
  const badKeys = s.keys.filter(k => FORBIDDEN_KEYS.test(k))
  assert.deepEqual(badKeys, [], `${label}回傳含會員欄位名：${badKeys}`)
  const text = JSON.stringify(body ?? '')
  for (const secret of MEMBER_SECRETS) assert.ok(!text.includes(secret), `${label}回傳含會員資料 ${secret}`)
  for (const id of ['"mA"', '"mB"', '"mC"', '"mD"']) assert.ok(!text.includes(id), `${label}回傳含 memberDocId ${id}`)
}

// ── 種資料 ──
const ts = (iso) => Timestamp.fromDate(new Date(iso))
async function seed() {
  await realFetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' })
  const m = (id, d) => db.collection('members').doc(id).set(d)
  await m('mA', { name: '王小明', phone: '0912345678', lineUserId: 'U_A' })
  await m('mB', { name: '李小美', phone: '0987654321', lineUserId: 'U_B' })
  await m('mC', { name: '陳大華', phone: '0955555555', lineUserId: '' })
  await m('mD', { name: '周小華', phone: '0966666666', lineUserId: '' })
  await m('mE', { name: '舊帳號', phone: '0933333331', lineUserId: 'U_DUP' })
  await m('mF', { name: '新帳號', phone: '0933333332', lineUserId: 'U_DUP' })
  const s = (d) => db.collection('sessions').add(d)
  await s({ memberDocId: 'mE', name: '舊帳號', status: 'out', date: '2026-10-01', checkInTime: ts('2026-10-01T10:00:00Z') })
  await s({ memberDocId: 'mF', name: '新帳號', status: 'out', date: '2026-12-01', checkInTime: ts('2026-12-01T10:00:00Z') })
  // mA：本人在場＋2 位朋友在場＋1 位已離場（目前 2、累計 3）
  await s({ memberDocId: 'mA', name: '王小明', status: 'in', date: '2026-12-07', checkInTime: ts('2026-12-07T10:00:00Z') })
  await s({ memberDocId: null, name: '王小明 的朋友1', status: 'in', date: '2026-12-07', checkInTime: ts('2026-12-07T10:00:00Z') })
  await s({ memberDocId: null, name: '王小明 的朋友2', status: 'in', date: '2026-12-07', checkInTime: ts('2026-12-07T10:00:00Z') })
  await s({ memberDocId: null, name: '王小明 的朋友3', status: 'out', date: '2026-11-01', checkInTime: ts('2026-11-01T10:00:00Z') })
  // mB：目前 4、累計 5（用來偵測洩漏）
  await s({ memberDocId: 'mB', name: '李小美', status: 'in', date: '2026-12-07', checkInTime: ts('2026-12-07T11:00:00Z') })
  for (let i = 1; i <= 4; i++) await s({ memberDocId: null, name: `李小美 的朋友${i}`, status: 'in', date: '2026-12-07', checkInTime: ts('2026-12-07T11:00:00Z') })
  await s({ memberDocId: null, name: '李小美 的朋友9', status: 'out', date: '2026-11-02', checkInTime: ts('2026-11-02T11:00:00Z') })
  const r = (d) => db.collection('rentals').add(d)
  await r({ memberDocId: 'mA', memberName: '王小明', status: 'rented', returnDate: '2026-12-10', games: [{ gameId: 'g1', gameName: '卡坦島' }] })
  await r({ memberDocId: 'mB', memberName: '李小美', status: 'rented', returnDate: '2026-12-11', games: [{ gameId: 'g2', gameName: '璀璨寶石' }, { gameId: 'g3', gameName: '妙語說書人' }] })
  await r({ memberDocId: 'mC', memberName: '陳大華', status: 'returned', games: [{ gameId: 'g9', gameName: '已還遊戲' }] })
  await db.collection('bookings').doc('bk1').set({ name: '王小明', phone: '0912345678', date: '2026-12-20', time: '14:00', people: 4, floor: '不指定', status: 'pending' })
}

before(async () => {
  const { getApps, getApp, initializeApp } = await import('firebase-admin/app')
  const { getAuth } = await import('firebase-admin/auth')
  const fsm = await import('firebase-admin/firestore')
  const app = getApps().length ? getApp() : initializeApp({ projectId: PROJECT_ID })
  adminAuth = getAuth(app); db = fsm.getFirestore(app); Timestamp = fsm.Timestamp
  // 這行在 member.js 不存在時會丟錯，使整組測試失敗（預期）
  // MEMBER_API_PATH 僅供測試作者自驗用；正式驗收不設
  handler = (await import(pathToFileURL(process.env.MEMBER_API_PATH || path.join(here, '..', 'api', 'member.js')).href)).default
})
after(() => { globalThis.fetch = realFetch })
beforeEach(async () => { await seed(); gasCalls.length = 0 })

const LOGIN_OK = { name: '王小明', phone: '0912345678' }
const rejected = (r) => r.statusCode >= 400 && r.statusCode < 500

// ═════════════════ M1 LINE 外：姓名＋手機換身分、只回本人 ═════════════════
describe('M1 姓名＋手機登入（LINE 外）', () => {
  it('正確姓名＋手機 → 200，token 內是本人：role=member、memberDocId=字串 mA、phone、lineUserId', async () => {
    const r = await call('login', { body: LOGIN_OK })
    assert.equal(r.statusCode, 200)
    const c = await claimsOfLogin(r)
    assert.equal(c.role, 'member')
    assert.equal(c.memberDocId, 'mA')
    assert.equal(typeof c.memberDocId, 'string')
    assert.equal(c.phone, '0912345678')
    assert.equal(c.lineUserId, 'U_A')
  })
  it('回應內容不含其他會員的任何資料（只回本人）', async () => {
    const r = await call('login', { body: LOGIN_OK })
    const text = JSON.stringify(r.body)
    for (const other of ['李小美', '0987654321', 'U_B', '陳大華', '0955555555', '"mB"', '"mC"']) assert.ok(!text.includes(other), `含他人資料 ${other}`)
  })
  it('lineUserId 為空的會員（mC）登入成功，claims.lineUserId 為空', async () => {
    const r = await call('login', { body: { name: '陳大華', phone: '0955555555' } })
    assert.equal(r.statusCode, 200)
    const c = await claimsOfLogin(r)
    assert.equal(c.memberDocId, 'mC')
    assert.ok(!c.lineUserId)
  })
  it('名字對、手機錯 → 4xx，且不發 token', async () => {
    const r = await call('login', { body: { name: '王小明', phone: '0900000000' } })
    assert.ok(rejected(r)); assert.ok(!r.body?.token)
  })
  it('手機對、名字錯（拿別人的名字）→ 4xx', async () => {
    const r = await call('login', { body: { name: '李小美', phone: '0912345678' } })
    assert.ok(rejected(r)); assert.ok(!r.body?.token)
  })
  it('只有手機、沒有姓名／只有姓名／空物件／空字串 → 4xx（不是 500）', async () => {
    for (const b of [{ phone: '0912345678' }, { name: '王小明' }, {}, { name: '', phone: '' }, { name: '  ', phone: '0912345678' }, undefined]) {
      const r = await call('login', { body: b })
      assert.ok(rejected(r), `body=${JSON.stringify(b)} 實得 ${r.statusCode} ${r.thrown?.message || ''}`)
    }
  })
  it('型別錯：phone 是數字／陣列／物件 → 4xx', async () => {
    for (const phone of [912345678, ['0912345678'], { $ne: '' }, null]) {
      const r = await call('login', { body: { name: '王小明', phone } })
      assert.ok(rejected(r), `phone=${JSON.stringify(phone)} 實得 ${r.statusCode}`)
    }
  })
  it('name 是物件（想用查詢運算子繞過）→ 4xx', async () => {
    const r = await call('login', { body: { name: { $ne: '' }, phone: '0912345678' } })
    assert.ok(rejected(r))
  })
  it('不存在的人（空資料也算）→ 4xx，不洩漏「手機存在」與否（與錯名字同一狀態碼）', async () => {
    const ghost = await call('login', { body: { name: '路人', phone: '0911000000' } })
    const wrongName = await call('login', { body: { name: '路人', phone: '0912345678' } })
    assert.ok(rejected(ghost) && rejected(wrongName))
    assert.equal(ghost.statusCode, wrongName.statusCode)
  })
  it('GET 方法不能登入', async () => {
    const r = await call('login', { method: 'GET', query: LOGIN_OK })
    assert.ok(r.statusCode === 405 || rejected(r)); assert.ok(!r.body?.token)
  })
})

// ═════════════════ M2 錯 5 次鎖 15 分鐘 ═════════════════
describe('M2 限次：同一手機／同一 IP 錯 5 次鎖 15 分鐘', () => {
  const wrong = (phone, ip, name = '亂猜') => call('login', { body: { name, phone }, ip })

  it('同一手機：4 次錯不鎖，第 5 次錯之後，用正確資料也被鎖（429），換 IP 也一樣', async () => {
    const mC = { name: '陳大華', phone: '0955555555' }
    for (let i = 0; i < 4; i++) { const r = await wrong(mC.phone, freshIp()); assert.notEqual(r.statusCode, 429, `第 ${i + 1} 次不該鎖`) }
    // 第 5 次錯：回應碼不限制（401 或 429 皆可）
    await wrong(mC.phone, freshIp())
    const locked = await call('login', { body: mC, ip: freshIp() })
    assert.equal(locked.statusCode, 429, '同手機錯 5 次後，正確資料也應被鎖')
    assert.ok(!locked.body?.token)
  })
  it('同一手機鎖定不波及別的手機', async () => {
    for (let i = 0; i < 5; i++) await wrong('0955555555', freshIp())
    const r = await call('login', { body: LOGIN_OK, ip: freshIp() })
    assert.equal(r.statusCode, 200)
  })
  it('同一 IP：對不同手機各錯一次，5 次還不鎖（店內共用 WiFi），共 20 次後同 IP 用正確資料被鎖（429）', async () => {
    const ip = '203.0.113.50'
    for (let i = 0; i < 5; i++) await wrong(`09110000${10 + i}`.slice(0, 10), ip)
    assert.equal((await call('login', { body: LOGIN_OK, ip })).statusCode, 200, '同 IP 錯 5 次不該鎖')
    for (let i = 5; i < 20; i++) await wrong(`09110000${10 + i}`.slice(0, 10), ip)
    const locked = await call('login', { body: { name: '李小美', phone: '0987654321' }, ip })
    assert.equal(locked.statusCode, 429)
    assert.ok(!locked.body?.token)
  })
  it('同一 IP 鎖定不波及其他 IP', async () => {
    const ip = '203.0.113.51'
    for (let i = 0; i < 20; i++) await wrong(`09120000${10 + i}`.slice(0, 10), ip)
    const r = await call('login', { body: LOGIN_OK, ip: freshIp() })
    assert.equal(r.statusCode, 200)
  })
  it('錯 4 次後用正確資料可登入（還沒到 5 次）', async () => {
    const ip = '203.0.113.52'
    for (let i = 0; i < 4; i++) await wrong('0966666666', ip)
    // 4 次錯來自同手機同 IP：下一次正確應仍成功
    const r = await call('login', { body: { name: '周小華', phone: '0966666666' }, ip })
    assert.equal(r.statusCode, 200)
  })
  it('15 分鐘後解鎖、14 分鐘還鎖著（依賴伺服器用 Date.now()；若用 Firestore serverTimestamp 此題需調整計時方式）', async () => {
    const mD = { name: '周小華', phone: '0966666666' }
    const t0 = Date.now()
    mock.timers.enable({ apis: ['Date'], now: t0 })
    try {
      for (let i = 0; i < 5; i++) await wrong(mD.phone, freshIp())
      assert.equal((await call('login', { body: mD, ip: freshIp() })).statusCode, 429)
      mock.timers.setTime(t0 + 14 * 60 * 1000)
      assert.equal((await call('login', { body: mD, ip: freshIp() })).statusCode, 429, '14 分鐘仍應鎖定')
      mock.timers.setTime(t0 + 15 * 60 * 1000 + 1000)
      assert.equal((await call('login', { body: mD, ip: freshIp() })).statusCode, 200, '超過 15 分鐘應解鎖')
    } finally { mock.timers.reset() }
  })
  it('鎖定中不能用 LINE idToken 繞過同手機鎖（綁定手機後已鎖）——規格未明，不測', { skip: '規格未定：LINE 內登入是否受鎖定' }, () => {})
})

// ═════════════════ M3 LINE 內：idToken 換身分 ═════════════════
describe('M3 LINE idToken 登入', () => {
  it('合法 idToken、userId 對到會員 → 200，claims 為該會員', async () => {
    const r = await call('login', { body: { idToken: 'idt-U_A' } })
    assert.equal(r.statusCode, 200)
    const c = await claimsOfLogin(r)
    assert.equal(c.role, 'member'); assert.equal(c.memberDocId, 'mA'); assert.equal(c.lineUserId, 'U_A')
  })
  it('aud 不是本店 channel → 4xx（伺服器自己核對 aud）', async () => {
    const r = await call('login', { body: { idToken: 'idt-wrong-aud' } })
    assert.ok(rejected(r)); assert.ok(!r.body?.token)
  })
  it('exp 已過期 → 4xx（伺服器自己核對 exp）', async () => {
    const r = await call('login', { body: { idToken: 'idt-expired' } })
    assert.ok(rejected(r)); assert.ok(!r.body?.token)
  })
  it('LINE 驗證失敗（偽造的 idToken）→ 4xx', async () => {
    const r = await call('login', { body: { idToken: 'forged' } })
    assert.ok(rejected(r)); assert.ok(!r.body?.token)
  })
  it('合法 idToken 但沒有對應會員 → 4xx（不自動建立會員）', async () => {
    const r = await call('login', { body: { idToken: 'idt-U_UNKNOWN' } })
    assert.ok(rejected(r)); assert.ok(!r.body?.token)
    const snap = await db.collection('members').where('lineUserId', '==', 'U_UNKNOWN').get()
    assert.equal(snap.size, 0)
  })
  it('idToken 型別錯（數字／物件／空字串）→ 4xx', async () => {
    for (const idToken of [123, {}, '', null]) {
      const r = await call('login', { body: { idToken } })
      assert.ok(rejected(r), `idToken=${JSON.stringify(idToken)} 實得 ${r.statusCode}`)
    }
  })
  it('同一 lineUserId 對到多筆會員：取最近入場那筆（mF）', async () => {
    const r = await call('login', { body: { idToken: 'idt-U_DUP' } })
    assert.equal(r.statusCode, 200)
    assert.equal((await claimsOfLogin(r)).memberDocId, 'mF')
  })
  it('Lu 的 LINE userId（OWNER_LINE_ID）換到 role=owner；一般會員永遠換不到 owner', async () => {
    const o = await call('login', { body: { idToken: 'idt-owner' } })
    assert.equal(o.statusCode, 200)
    assert.equal((await claimsOfLogin(o)).role, 'owner')
    const m = await call('login', { body: { idToken: 'idt-U_A' } })
    assert.notEqual((await claimsOfLogin(m)).role, 'owner')
  })
})

// ═════════════════ M4 首次 LINE 綁定 ═════════════════
describe('M4 首次 LINE 綁定（bind）', () => {
  it('沒帶 token → 401', async () => {
    const r = await call('bind', { body: { idToken: 'idt-U_NEW' } })
    assert.equal(r.statusCode, 401)
  })
  it('會員（lineUserId 空）帶 token＋合法 idToken → 寫入 members.lineUserId', async () => {
    const login = await call('login', { body: { name: '陳大華', phone: '0955555555' } })
    const ct = login.body.token ?? login.body.customToken
    const idTok = (await (await realFetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ct, returnSecureToken: true }),
    })).json()).idToken
    const r = await call('bind', { token: idTok, body: { idToken: 'idt-U_NEW' } })
    assert.equal(r.statusCode, 200)
    assert.equal((await db.collection('members').doc('mC').get()).data().lineUserId, 'U_NEW')
  })
  it('已綁定別的 LINE 的會員不能被改綁（mA 已是 U_A）', async () => {
    const tok = await mintFirebaseToken('binda', { role: 'member', memberDocId: 'mA', phone: '0912345678', lineUserId: 'U_A' })
    const r = await call('bind', { token: tok, body: { idToken: 'idt-U_NEW' } })
    assert.ok(rejected(r))
    assert.equal((await db.collection('members').doc('mA').get()).data().lineUserId, 'U_A')
  })
  it('idToken 的 userId 已被別的會員綁定（U_B）→ 被拒，不產生重複綁定', async () => {
    LINE_TOKENS['idt-U_B'] = { sub: 'U_B', aud: LINE_CHANNEL, exp: () => NOW_S() + 3600 }
    const tok = await mintFirebaseToken('bindc', { role: 'member', memberDocId: 'mC', phone: '0955555555', lineUserId: '' })
    const r = await call('bind', { token: tok, body: { idToken: 'idt-U_B' } })
    assert.ok(rejected(r))
    assert.equal((await db.collection('members').doc('mC').get()).data().lineUserId, '')
  })
  it('aud 不對的 idToken 不能綁', async () => {
    const tok = await mintFirebaseToken('bindd', { role: 'member', memberDocId: 'mD', phone: '0966666666', lineUserId: '' })
    const r = await call('bind', { token: tok, body: { idToken: 'idt-wrong-aud' } })
    assert.ok(rejected(r))
    assert.equal((await db.collection('members').doc('mD').get()).data().lineUserId, '')
  })
})

// ═════════════════ M5 朋友入場數 ═════════════════
describe('M5 朋友入場數（friends）', () => {
  const tokenFor = (id, phone, lineUserId = '') => mintFirebaseToken(`fr${id}`, { role: 'member', memberDocId: id, phone, lineUserId })

  it('沒帶 token → 401；壞 token → 401', async () => {
    assert.equal((await call('friends', { method: 'GET' })).statusCode, 401)
    assert.equal((await call('friends', { method: 'GET', token: 'not.a.jwt' })).statusCode, 401)
  })
  it('本人 token：回傳含「目前 2」「累計 3」，且不含別人的 4、5', async () => {
    const r = await call('friends', { method: 'GET', token: await tokenFor('mA', '0912345678', 'U_A') })
    assert.equal(r.statusCode, 200)
    const nums = scan(r.body).nums
    assert.ok(nums.includes(2), `應含目前在場朋友數 2：${JSON.stringify(r.body)}`)
    assert.ok(nums.includes(3), `應含累計朋友數 3：${JSON.stringify(r.body)}`)
    assert.ok(!nums.includes(4) && !nums.includes(5), '不該含 mB 的朋友數')
  })
  it('回傳不含任何會員欄位（姓名、電話、lineUserId、memberDocId）與朋友的名字字串', async () => {
    const r = await call('friends', { method: 'GET', token: await tokenFor('mA', '0912345678', 'U_A') })
    assertNoMemberFields(r.body, 'friends ')
    assert.ok(!JSON.stringify(r.body).includes('的朋友'), '不該回傳朋友的入場紀錄名稱')
  })
  it('跨會員：帶 mA 的 token 在 body／query 指定 mB → 403，或忽略指定仍只回 mA 的數字', async () => {
    const tok = await tokenFor('mA', '0912345678', 'U_A')
    const r = await call('friends', { method: 'GET', token: tok, query: { memberDocId: 'mB', name: '李小美' }, body: { memberDocId: 'mB' } })
    if (r.statusCode === 403) return
    assert.equal(r.statusCode, 200)
    const nums = scan(r.body).nums
    assert.ok(!nums.includes(4) && !nums.includes(5), '洩漏了 mB 的朋友數')
  })
  it('沒有在場的會員（mC）→ 200，數字為 0，不報錯（空資料）', async () => {
    const r = await call('friends', { method: 'GET', token: await tokenFor('mC', '0955555555') })
    assert.equal(r.statusCode, 200)
    assert.ok(!scan(r.body).nums.some(n => n > 0))
  })
  it('型別錯：token 的 memberDocId 是數字 → 被拒（401/403）', async () => {
    const r = await call('friends', { method: 'GET', token: await mintFirebaseToken('frnum', { role: 'member', memberDocId: 123, phone: '0912345678', lineUserId: 'U_A' }) })
    assert.ok(r.statusCode === 401 || r.statusCode === 403)
  })
  it('沒有 role 的登入者／店員 token 不能查朋友數 → 403', async () => {
    assert.equal((await call('friends', { method: 'GET', token: await mintFirebaseToken('frnr', null) })).statusCode, 403)
  })
})

// ═════════════════ M6 借出中公開清單 ═════════════════
describe('M6 借出中公開清單（borrowed）', () => {
  it('不需登入（陌生客人看遊戲列表）→ 200，含借出中的遊戲名、不含已歸還的', async () => {
    const r = await call('borrowed', { method: 'GET' })
    assert.equal(r.statusCode, 200)
    const text = JSON.stringify(r.body)
    for (const g of ['卡坦島', '璀璨寶石', '妙語說書人']) assert.ok(text.includes(g), `應含 ${g}`)
    assert.ok(!text.includes('已還遊戲'), '已歸還的不該出現')
  })
  it('回傳不含任何會員欄位與會員資料', async () => {
    const r = await call('borrowed', { method: 'GET' })
    assertNoMemberFields(r.body, 'borrowed ')
  })
  it('借出筆數正確：回傳數字含 3（共 3 款借出中）', async () => {
    const r = await call('borrowed', { method: 'GET' })
    assert.ok(scan(r.body).nums.includes(3), `應含筆數 3：${JSON.stringify(r.body)}`)
  })
  it('空資料：沒有任何借出 → 200 且不含遊戲名，不報錯', async () => {
    const snap = await db.collection('rentals').get()
    await Promise.all(snap.docs.map(d => d.ref.delete()))
    const r = await call('borrowed', { method: 'GET' })
    assert.equal(r.statusCode, 200)
    assert.ok(!JSON.stringify(r.body).includes('卡坦島'))
  })
  it('帶別人的 token 或亂塞 query（memberDocId、phone）也不會多回會員欄位', async () => {
    const r = await call('borrowed', { method: 'GET', query: { memberDocId: 'mA', phone: '0912345678' } })
    assertNoMemberFields(r.body, 'borrowed(query) ')
  })
})

// ═════════════════ M7 預約通知 GAS 代呼叫 ═════════════════
describe('M7 預約通知代呼叫（notify／confirm／cancel／decline）', () => {
  const ACTIONS = ['notify', 'confirm', 'cancel', 'decline']
  for (const a of ACTIONS) {
    it(`${a}：不帶 token、bookingId 是隨便湊的 → 被拒，且不會呼叫 GAS`, async () => {
      const r = await call(a, { body: { bookingId: 'zzzzzzzzzzzzzzzzzzzz' } })
      assert.ok(rejected(r), `實得 ${r.statusCode}`)
      assert.equal(gasCalls.length, 0)
    })
    it(`${a}：不帶 token、沒有 bookingId／空 body → 被拒，不呼叫 GAS`, async () => {
      for (const b of [{}, undefined, { bookingId: '' }, { bookingId: 123 }]) {
        const r = await call(a, { body: b })
        assert.ok(rejected(r), `body=${JSON.stringify(b)} 實得 ${r.statusCode}`)
      }
      assert.equal(gasCalls.length, 0)
    })
    it(`${a}：壞 token → 401，不呼叫 GAS`, async () => {
      const r = await call(a, { token: 'not.a.jwt', body: { bookingId: 'bk1' } })
      assert.equal(r.statusCode, 401)
      assert.equal(gasCalls.length, 0)
    })
  }
  for (const a of ['confirm', 'decline']) {
    it(`${a}（Lu 的動作）：不帶 token、bookingId 真實存在也被拒 → 401`, async () => {
      const r = await call(a, { body: { bookingId: 'bk1' } })
      assert.equal(r.statusCode, 401)
      assert.equal(gasCalls.length, 0)
    })
    it(`${a}：會員 token → 403，不呼叫 GAS`, async () => {
      const tok = await mintFirebaseToken('memnotify', { role: 'member', memberDocId: 'mA', phone: '0912345678', lineUserId: 'U_A' })
      const r = await call(a, { token: tok, body: { bookingId: 'bk1' } })
      assert.equal(r.statusCode, 403)
      assert.equal(gasCalls.length, 0)
    })
    it(`${a}：Lu token → 伺服器代呼叫 GAS（新密鑰只在伺服器），回應不洩漏密鑰`, async () => {
      const tok = await mintFirebaseToken('ownernotify', { role: 'owner' })
      const r = await call(a, { token: tok, body: { bookingId: 'bk1' } })
      assert.ok(r.statusCode < 400, `實得 ${r.statusCode} ${r.thrown?.message || ''}`)
      assert.ok(gasCalls.length >= 1, '應代呼叫 GAS')
      assert.ok(gasCalls.every(c => c.url.startsWith(GAS_URL)))
      assert.ok(!JSON.stringify(r.body ?? '').includes(GAS_SECRET), '回應洩漏 GAS 密鑰')
    })
  }
  it('客人 notify 同一筆預約只送一次（防狂刷 LINE 推播），店長不受限', async () => {
    const r1 = await call('notify', { body: { bookingId: 'bk1' } })
    const r2 = await call('notify', { body: { bookingId: 'bk1' } })
    assert.ok(r1.statusCode < 400 && r2.statusCode < 400, `實得 ${r1.statusCode}/${r2.statusCode}`)
    assert.equal(gasCalls.length, 1, '第二次不該再呼叫 GAS')
    const tok = await mintFirebaseToken('ownernotify', { role: 'owner' })
    await call('notify', { token: tok, body: { bookingId: 'bk1' } })
    assert.equal(gasCalls.length, 2, '店長照樣可以重送')
  })
  it('客人 cancel：預約還沒取消 → 409，不呼叫 GAS', async () => {
    const r = await call('cancel', { body: { bookingId: 'bk1' } })
    assert.equal(r.statusCode, 409)
    assert.equal(gasCalls.length, 0)
  })
  it('一般請求完全不帶 GAS 密鑰回前端（login 回應也不含）', async () => {
    const r = await call('login', { body: LOGIN_OK })
    assert.ok(!JSON.stringify(r.body ?? '').includes(GAS_SECRET))
  })
})

// ═════════════════ M8 通則 ═════════════════
describe('M8 通則', () => {
  it('未知 action → 4xx（不是 500）', async () => {
    const r = await call('nope', { method: 'GET' })
    assert.ok(rejected(r))
  })
  it('沒帶 action → 4xx', async () => {
    const r = await call(undefined, { method: 'GET' })
    assert.ok(rejected(r))
  })
  it('整組測試期間沒有對外（LINE 驗證、GAS 以外）請求', () => {
    assert.deepEqual(blocked, [])
  })
})
