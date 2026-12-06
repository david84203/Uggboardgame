/**
 * 店員身分物件
 * 店員不一定是會員，所以另外做一個「不是會員」的登入身分。
 * isStaffOnly = true 代表這個人只有店員身分，沒有會員資料。
 * 登入本身由伺服器（api/member.js staffLogin）比對 schedule_staff，這裡只負責把文件轉成畫面用的物件。
 */
export function toStaffIdentity(id, data) {
  return {
    id: `staff-${id}`,
    staffId: id,
    name: data.name || '',
    phone: data.phone || '',
    color: data.color || 'orange',
    isStaffOnly: true,
  }
}
