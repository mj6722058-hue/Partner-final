import { NextRequest } from 'next/server'
import { adminDb } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'
import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function identityFor(req: NextRequest) {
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

// Driver publishes GPS only while assigned to an active ride.
export async function POST(req: NextRequest) {
  try {
    const identity = await identityFor(req)
    if (!identity) return mobileFail('Login invalid hai ya account active nahi', 401)
    if (identity.role !== 'driver') return mobileFail('Sirf driver location share kar sakta hai', 403)
    const body = await req.json().catch(() => ({}))
    const rideId = typeof body.rideId === 'string' ? body.rideId : ''
    const latitude = Number(body.latitude), longitude = Number(body.longitude)
    const heading = body.heading == null ? null : Number(body.heading)
    const speed = body.speed == null ? null : Number(body.speed)
    if (!rideId || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      return mobileFail('GPS location data theek nahi', 400)
    }
    if (heading !== null && (!Number.isFinite(heading) || heading < 0 || heading > 360)) return mobileFail('Heading theek nahi', 400)
    if (speed !== null && (!Number.isFinite(speed) || speed < 0 || speed > 150)) return mobileFail('Speed theek nahi', 400)
    const { data: ride, error: rideError } = await adminDb().from('mobile_rides')
      .select('id').eq('id', rideId).eq('driver_id', identity.sub).in('status', ['accepted','arrived','started']).maybeSingle()
    if (rideError) throw rideError
    if (!ride) return mobileFail('Is ride ke liye GPS share karne ki ijazat nahi', 403)
    const { error } = await adminDb().from('mobile_driver_locations').upsert({
      driver_id: identity.sub, ride_id: rideId, latitude, longitude, heading, speed, updated_at: new Date().toISOString(),
    }, { onConflict: 'driver_id' })
    if (error) throw error
    return mobileJson({ ok: true })
  } catch (error) {
    return mobileServerError(error)
  }
}

// Passenger can see GPS only for their own currently assigned ride.
export async function GET(req: NextRequest) {
  try {
    const identity = await identityFor(req)
    if (!identity) return mobileFail('Login invalid hai ya account active nahi', 401)
    if (identity.role !== 'passenger') return mobileFail('Sirf passenger assigned driver ki location dekh sakta hai', 403)
    const rideId = req.nextUrl.searchParams.get('rideId') || ''
    if (!rideId) return mobileFail('Ride ID zaroori hai', 400)
    const { data: ride, error: rideError } = await adminDb().from('mobile_rides')
      .select('id,driver_id,status').eq('id', rideId).eq('passenger_id', identity.sub)
      .in('status', ['accepted','arrived','started']).maybeSingle()
    if (rideError) throw rideError
    if (!ride || !ride.driver_id) return mobileFail('Is ride ki live location abhi available nahi', 404)
    const { data, error } = await adminDb().from('mobile_driver_locations')
      .select('latitude,longitude,heading,speed,updated_at').eq('driver_id', ride.driver_id).eq('ride_id', rideId).maybeSingle()
    if (error) throw error
    if (!data) return mobileFail('Driver ki GPS location abhi receive nahi hui', 404)
    if (Date.now() - new Date(data.updated_at).getTime() > 60000) return mobileFail('Driver ki GPS location purani hai', 404)
    return mobileJson({ ok: true, location: data })
  } catch (error) {
    return mobileServerError(error)
  }
}
