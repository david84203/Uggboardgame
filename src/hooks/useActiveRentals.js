import { useState, useEffect } from 'react'
import { memberApi } from '../utils/auth'

// 借出中清單改由伺服器（api/member.js borrowed）提供：只有遊戲名與狀態，不含任何會員資料
export default function useActiveRentals() {
  const [rentedById, setRentedById] = useState(new Map())
  const [rentedByName, setRentedByName] = useState(new Map())
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    memberApi('borrowed', { method: 'GET' }).then(r => {
      if (!alive) return
      if (!r.ok) {
        console.error('borrowed:', r.status, r.data)
        setError(`借出狀態讀取失敗（${r.status || '連線'}）`)
        return
      }
      const byId = new Map()
      const byName = new Map()
      ;(r.data.games || []).forEach(g => {
        if (g.gameId) byId.set(g.gameId, g.returnDate || '')
        if (g.gameName) byName.set(g.gameName.trim(), g.returnDate || '')
      })
      setRentedById(byId)
      setRentedByName(byName)
    })
    return () => { alive = false }
  }, [])

  function isRented(game) {
    return rentedById.has(game.id) || rentedByName.has(game.name)
  }

  function getRentalInfo(game) {
    if (rentedById.has(game.id)) return { rented: true, returnDate: rentedById.get(game.id) }
    if (rentedByName.has(game.name)) return { rented: true, returnDate: rentedByName.get(game.name) }
    return { rented: false, returnDate: '' }
  }

  return { isRented, getRentalInfo, error }
}
