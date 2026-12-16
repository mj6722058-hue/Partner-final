import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function OPTIONS() { return new NextResponse(null, { status: 204 }) }

export async function GET(req: NextRequest) {
  try {
    const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
    if (!identity) return fail('Login session expire ya invalid hai', 401)

    const table = identity.role === 'driver' ? 'drivers' : 'passengers'
    const columns = identity.role === 'driver'
      ? 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until,balance'
      : 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until'
    const { data: user, error } = await adminDb().from(table)
      .select(columns).eq('id', identity.sub).maybeSingle()
    if (error) throw error
    if (!user) return fail('Account nahi mila', 401)

    if (user.status === 'pending') return fail('Aap ki registration Admin approval ka intezar kar rahi hai', 403)

    if (user.status === 'blocked') {
      if (user.blocked_until && new Date(user.blocked_until).getTime() <= Date.now()) {
        const { error: updateError } = await adminDb().from(table)
          .update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
        if (updateError) throw updateError
      } else {
        return fail('Aap ka account Admin ne block kiya hua hai', 403)
      }
    }

    await adminDb().from(table).update({ last_active: new Date().toISOString() }).eq('id', identity.sub)
    return NextResponse.json({
      ok: true,
      user: {
        id: user.id,
        listNo: user.list_no,
        firstName: user.first_name,
        lastName: user.last_name,
        role: identity.role,
        countryCode: user.country_code,
        phone: user.phone,
        balance: identity.role === 'driver' ? Number((user as any).balance || 0) : undefined,
      },
    })
  } catch (error) {
    return serverError(error)
  }
}
