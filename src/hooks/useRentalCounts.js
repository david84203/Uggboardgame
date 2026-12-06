import { useState, useEffect } from 'react'
import { memberApi } from '../utils/auth'

// 「已被租借 N 次」由伺服器（api/member.js borrowed&counts=1）統計，只回遊戲 id／名稱對應的次數
export default function useRentalCounts() {
  const [byId, setById] = useState({})
  const [byName, setByName] = useState({})
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    memberApi('borrowed&counts=1', { method: 'GET' }).then(r => {
      if (!alive) return
      if (!r.ok) {
        console.error('rentals counts:', r.status, r.data)
        setError(`租借次數讀取失敗（${r.status || '連線'}）`)
        return
      }
      setById(r.data.rentedTimes?.byId || {})
      setByName(r.data.rentedTimes?.byName || {})
    })
    return () => { alive = false }
  }, [])

  function getRentalCount(gameId, gameName) {
    return (byId[gameId] || 0) + (byName[gameName?.trim()] || 0)
  }

  return { getRentalCount, error }
}
