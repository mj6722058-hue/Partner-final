import { NextRequest } from 'next/server'
import { adminDb } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'
import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function activeIdentity(req: NextRequest) {
  const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
  if (!identity) return null
  const table = identity.role === 'driver' ? 'drivers' : 'passengers'
  const { data, error } = await adminDb().from(table).select('id,status,blocked_until').eq('id', identity.sub).maybeSingle()
  if (error) throw error
  if (!data) return null
  if (data.status === 'blocked' && data.blocked_until && new Date(data.blocked_until).getTime() <= Date.now()) {
    const { error: updateError } = await adminDb().from(table).update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
    if (updateError) throw updateError
    data.status = 'active'
  }
  return data.status === 'active' ? identity : null
}

export async function OPTIONS() { return mobileOptions() }

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const identity = await activeIdentity(req)
    if (!identity) return mobileFail('Login invalid hai ya account active nahi', 401)
    const { id } = await context.params
    const body = await req.json().catch(() => ({}))
    const action = body.action

    if (identity.role === 'driver' && action === 'accept') {
      const { data, error } = await adminDb().rpc('accept_mobile_ride', { p_ride_id: id, p_driver_id: identity.sub })
      if (error) {
        if (String(error.message || '').includes('Driver account')) return mobileFail('Driver account active nahi', 403)
        throw error
      }
      const ride = Array.isArray(data) ? data[0] : data
      if (!ride) return mobileFail('Yeh ride kisi aur driver ne accept kar li ya available nahi', 409)
      return mobileJson({ ok: true, ride })
    }

    if (identity.role === 'passenger' && action === 'cancel') {
      const { data, error } = await adminDb().from('mobile_rides').update({
        status: 'cancelled', cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', id).eq('passenger_id', identity.sub).eq('status', 'requested').select('*').maybeSingle()
      if (error) throw error
      if (!data) return mobileFail('Sirf apni requested ride cancel kar sakte hain', 409)
      return mobileJson({ ok: true, ride: data })
    }

    if (identity.role === 'driver' && ['arrived','started','completed'].includes(action)) {
      if (action === 'completed') {
        const { data, error } = await adminDb().rpc('complete_mobile_ride_with_commission', {
          p_ride_id: id,
          p_driver_id: identity.sub,
        })
        if (error) throw error
        const result = Array.isArray(data) ? data[0] : data
        if (!result) return mobileFail('Ride status update nahi ho saka. Pehle wala step complete karein.', 409)
        return mobileJson({
          ok: true,
          ride: result.ride,
          commissionPercent: Number(result.commission_percent || 0),
          commissionAmount: Number(result.commission_amount || 0),
          driverBalance: Number(result.driver_balance || 0),
        })
      }

      const now = new Date().toISOString()
      const update: Record<string, string> = { status: action, updated_at: now }
      if (action === 'arrived') update.arrived_at = now
      if (action === 'started') update.started_at = now
      const allowedPrevious = action === 'arrived' ? 'accepted' : 'arrived'
      const { data, error } = await adminDb().from('mobile_rides').update(update)
        .eq('id', id).eq('driver_id', identity.sub).eq('status', allowedPrevious).select('*').maybeSingle()
      if (error) throw error
      if (!data) return mobileFail('Ride status update nahi ho saka. Pehle wala step complete karein.', 409)
      return mobileJson({ ok: true, ride: data })
    }

    return mobileFail('Yeh action allowed nahi', 403)
  } catch (error) {
    return mobileServerError(error)
  }
}
