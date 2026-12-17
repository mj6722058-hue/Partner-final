import { NextRequest } from 'next/server'
import { adminDb } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'
import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function getActiveIdentity(req: NextRequest) {
  const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
  if (!identity) return null
  const table = identity.role === 'driver' ? 'drivers' : 'passengers'
  const { data, error } = await adminDb().from(table)
    .select('id,status,blocked_until').eq('id', identity.sub).maybeSingle()
  if (error) throw error
  if (!data) return null
  if (data.status === 'blocked' && data.blocked_until && new Date(data.blocked_until).getTime() <= Date.now()) {
    const { error: updateError } = await adminDb().from(table)
      .update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
    if (updateError) throw updateError
    data.status = 'active'
  }
  if (data.status !== 'active') return null
  return identity
}

export async function OPTIONS() { return mobileOptions() }

// Passenger: own ride history. Driver: new requests plus the driver's active/history rides.
// Driver polling also refreshes last_active so the Admin panel can show online status.
export async function GET(req: NextRequest) {
  try {
    const identity = await getActiveIdentity(req)
    if (!identity) return mobileFail('Login invalid hai ya account active nahi', 401)

    if (identity.role === 'driver') {
      await adminDb().from('drivers').update({ last_active: new Date().toISOString() }).eq('id', identity.sub)
      const [{ data: available, error: availableError }, { data: mine, error: mineError }] = await Promise.all([
        adminDb().from('mobile_rides').select('id,passenger_id,pickup_label,pickup_lat,pickup_lng,dropoff_label,dropoff_lat,dropoff_lng,vehicle_type,fare,comment,status,created_at')
          .eq('status', 'requested').is('driver_id', null).order('created_at', { ascending: false }).limit(100),
        adminDb().from('mobile_rides').select('*').eq('driver_id', identity.sub).order('created_at', { ascending: false }).limit(100),
      ])
      if (availableError) throw availableError
      if (mineError) throw mineError
      const { data: driverInfo, error: driverInfoError } = await adminDb().from('drivers')
        .select('vehicle_type').eq('id', identity.sub).maybeSingle()
      if (driverInfoError) throw driverInfoError
      const driverType = driverInfo?.vehicle_type || ''
      const supportsRide = (rideType: string) => {
        if (!driverType) return true
        if (rideType === 'bike') return driverType === 'bike'
        if (rideType === 'rickshaw') return ['rickshaw','loader_rickshaw'].includes(driverType)
        if (rideType === 'loader' || rideType === 'delivery') return driverType.startsWith('loader_')
        if (rideType === 'pickup') return ['loader_pickup','loader_shahzore','loader_mazda'].includes(driverType)
        if (rideType === 'truck') return ['loader_shahzore','loader_mazda'].includes(driverType)
        return driverType === 'car_all'
      }
      const eligibleAvailable = (available || []).filter(r => supportsRide(r.vehicle_type))
      const ids = [...new Set(eligibleAvailable.map(r => r.passenger_id))]
      let passengers: Record<string, any> = {}
      if (ids.length) {
        const { data, error } = await adminDb().from('passengers').select('id,first_name,last_name,rating,rating_count').in('id', ids)
        if (error) throw error
        passengers = Object.fromEntries((data || []).map(p => [p.id, p]))
      }
      return mobileJson({ ok: true, available: eligibleAvailable.map(r => ({ ...r, passenger: passengers[r.passenger_id] || null })), rides: mine || [] })
    }

    const { data, error } = await adminDb().from('mobile_rides').select('*')
      .eq('passenger_id', identity.sub).order('created_at', { ascending: false }).limit(100)
    if (error) throw error
    const driverIds = [...new Set((data || []).map(r => r.driver_id).filter(Boolean))]
    let drivers: Record<string, any> = {}
    if (driverIds.length) {
      const { data: rows, error: driverError } = await adminDb().from('drivers')
        .select('id,first_name,last_name,country_code,phone,rating,rating_count,car_company,car_name,vehicle_color,vehicle_plate')
        .in('id', driverIds)
      if (driverError) throw driverError
      drivers = Object.fromEntries((rows || []).map(d => [d.id, d]))
    }
    return mobileJson({ ok: true, rides: (data || []).map(r => ({ ...r, driver: r.driver_id ? drivers[r.driver_id] || null : null })) })
  } catch (error) {
    return mobileServerError(error)
  }
}

// Passenger creates a real ride request in the shared database.
export async function POST(req: NextRequest) {
  try {
    const identity = await getActiveIdentity(req)
    if (!identity) return mobileFail('Login invalid hai ya account active nahi', 401)
    if (identity.role !== 'passenger') return mobileFail('Sirf passenger ride book kar sakta hai', 403)

    const body = await req.json().catch(() => ({}))
    const pickup = typeof body.pickup === 'string' ? body.pickup.trim().slice(0, 300) : ''
    const dropoff = typeof body.dropoff === 'string' ? body.dropoff.trim().slice(0, 300) : ''
    const vehicleType = typeof body.vehicleType === 'string' ? body.vehicleType.trim().slice(0, 40) : ''
    const fare = Number(body.fare)
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 500) : null
    if (pickup.length < 3 || dropoff.length < 3) return mobileFail('Pickup aur drop location zaroori hain', 400)
    if (!vehicleType || !Number.isFinite(fare) || fare < 50 || fare > 1000000) return mobileFail('Vehicle ya fare theek nahi', 400)

    const coord = (v: unknown) => v === null || v === undefined || v === '' ? null : Number(v)
    const pickupLat = coord(body.pickupLat), pickupLng = coord(body.pickupLng)
    const dropoffLat = coord(body.dropoffLat), dropoffLng = coord(body.dropoffLng)
    const coordinateChecks: Array<[number | null, number, number]> = [
      [pickupLat, -90, 90], [dropoffLat, -90, 90],
      [pickupLng, -180, 180], [dropoffLng, -180, 180],
    ]
    for (const [v, min, max] of coordinateChecks) {
      if (v !== null && (!Number.isFinite(v) || v < min || v > max)) return mobileFail('Location coordinates theek nahi', 400)
    }
    const { data, error } = await adminDb().from('mobile_rides').insert({
      passenger_id: identity.sub,
      pickup_label: pickup, pickup_lat: pickupLat, pickup_lng: pickupLng,
      dropoff_label: dropoff, dropoff_lat: dropoffLat, dropoff_lng: dropoffLng,
      vehicle_type: vehicleType, fare, comment, status: 'requested',
    }).select('*').single()
    if (error) throw error
    return mobileJson({ ok: true, ride: data, message: 'Ride request drivers ko bhej di gayi hai' }, { status: 201 })
  } catch (error) {
    return mobileServerError(error)
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const identity = await getActiveIdentity(req)
    if (!identity) return mobileFail('Login invalid hai ya account active nahi', 401)
    if (identity.role !== 'driver') return mobileFail('Sirf driver availability update kar sakta hai', 403)
    const body = await req.json().catch(() => ({}))
    if (body.action !== 'online' && body.action !== 'offline') return mobileFail('Availability action theek nahi', 400)
    const { error } = await adminDb().from('drivers').update({
      last_active: body.action === 'online' ? new Date().toISOString() : null,
    }).eq('id', identity.sub)
    if (error) throw error
    return mobileJson({ ok: true, availability: body.action })
  } catch (error) {
    return mobileServerError(error)
  }
}
