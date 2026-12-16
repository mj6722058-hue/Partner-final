import { NextRequest } from 'next/server'
import { adminDb } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'
import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function OPTIONS() { return mobileOptions() }

export async function GET(req: NextRequest) {
  try {
    const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
    if (!identity || identity.role !== 'driver') return mobileFail('Driver login zaroori hai', 401)
    const { data: driver, error: driverError } = await adminDb().from('drivers')
      .select('id,status,blocked_until,balance').eq('id', identity.sub).maybeSingle()
    if (driverError) throw driverError
    if (!driver) return mobileFail('Driver account nahi mila', 401)
    if (driver.status !== 'active' && !(driver.status === 'blocked' && driver.blocked_until && new Date(driver.blocked_until).getTime() <= Date.now())) {
      return mobileFail('Driver account active nahi', 403)
    }
    if (driver.status === 'blocked') {
      const { error } = await adminDb().from('drivers').update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
      if (error) throw error
    }
    const { data: transactions, error } = await adminDb().from('driver_transactions')
      .select('id,ride_detail,percent,amount,type,created_at')
      .eq('driver_id', identity.sub).order('created_at', { ascending: false }).limit(200)
    if (error) throw error
    return mobileJson({ ok: true, balance: Number(driver.balance || 0), transactions: transactions || [] })
  } catch (error) {
    return mobileServerError(error)
  }
}
