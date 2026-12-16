import { NextRequest } from 'next/server'
import { adminDb } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'
import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function OPTIONS() { return mobileOptions() }

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
    if (!identity || identity.role !== 'passenger') return mobileFail('Passenger login zaroori hai', 401)
    const { id } = await context.params
    const body = await req.json().catch(() => ({}))
    const rating = Number(body.rating)
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return mobileFail('Rating 1 se 5 stars ke darmiyan honi chahiye', 400)
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 1000) : ''
    const { data: passenger, error: passengerError } = await adminDb().from('passengers')
      .select('id,status,blocked_until,first_name,last_name').eq('id', identity.sub).maybeSingle()
    if (passengerError) throw passengerError
    if (!passenger) return mobileFail('Passenger account nahi mila', 401)
    if (passenger.status !== 'active' && !(passenger.status === 'blocked' && passenger.blocked_until && new Date(passenger.blocked_until).getTime() <= Date.now())) {
      return mobileFail('Passenger account active nahi', 403)
    }
    if (passenger.status === 'blocked') {
      const { error } = await adminDb().from('passengers').update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
      if (error) throw error
    }
    const { data, error } = await adminDb().rpc('rate_mobile_ride', {
      p_ride_id: id,
      p_passenger_id: identity.sub,
      p_rating: rating,
      p_comment: comment,
      p_passenger_name: [passenger.first_name, passenger.last_name].filter(Boolean).join(' '),
    })
    if (error) {
      const message = String(error.message || '')
      if (message.includes('already been rated')) return mobileFail('Is ride ko pehle hi rate kar chuke hain', 409)
      if (message.includes('Completed ride not found')) return mobileFail('Sirf apni completed ride ko rate kar sakte hain', 403)
      throw error
    }
    return mobileJson({ ok: true, rating, driver: Array.isArray(data) ? data[0] : data })
  } catch (error) {
    return mobileServerError(error)
  }
}
