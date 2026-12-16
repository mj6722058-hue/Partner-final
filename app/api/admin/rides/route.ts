import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, getSession, serverError } from '@/lib/admin-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Admin-only ride overview for the Partner dashboard.
export async function GET(req: NextRequest) {
  try {
    const session = await getSession(req)
    if (!session) return fail('Login nahi hai', 401)
    const status = req.nextUrl.searchParams.get('status')
    let query = adminDb().from('mobile_rides').select('*').order('created_at', { ascending: false }).limit(500)
    if (status && ['requested','accepted','arrived','started','completed','cancelled'].includes(status)) {
      query = query.eq('status', status)
    }
    const { data: rides, error } = await query
    if (error) throw error
    const driverIds = [...new Set((rides || []).map(r => r.driver_id).filter(Boolean))]
    const passengerIds = [...new Set((rides || []).map(r => r.passenger_id).filter(Boolean))]
    const [driversResult, passengersResult] = await Promise.all([
      driverIds.length ? adminDb().from('drivers').select('id,list_no,first_name,last_name,phone').in('id', driverIds) : Promise.resolve({ data: [], error: null }),
      passengerIds.length ? adminDb().from('passengers').select('id,list_no,first_name,last_name,phone').in('id', passengerIds) : Promise.resolve({ data: [], error: null }),
    ])
    if (driversResult.error) throw driversResult.error
    if (passengersResult.error) throw passengersResult.error
    const activeRideIds = (rides || []).filter(r => r.driver_id && ['accepted','arrived','started'].includes(r.status)).map(r => r.id)
    const { data: locations, error: locationError } = activeRideIds.length
      ? await adminDb().from('mobile_driver_locations').select('driver_id,ride_id,latitude,longitude,heading,speed,updated_at').in('ride_id', activeRideIds)
      : { data: [], error: null }
    if (locationError) throw locationError
    const drivers = Object.fromEntries((driversResult.data || []).map(d => [d.id, d]))
    const passengers = Object.fromEntries((passengersResult.data || []).map(p => [p.id, p]))
    const liveLocations = Object.fromEntries((locations || []).map(location => [location.ride_id, location]))
    return NextResponse.json({
      rides: (rides || []).map(r => ({
        ...r,
        driver: r.driver_id ? { ...(drivers[r.driver_id] || {}), liveLocation: liveLocations[r.id] || null } : null,
        passenger: passengers[r.passenger_id] || null,
      })),
    })
  } catch (error) {
    return serverError(error)
  }
}
