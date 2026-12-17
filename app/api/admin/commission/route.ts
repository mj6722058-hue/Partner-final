import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, getSession, serverError } from '@/lib/admin-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const session = await getSession(req)
    if (!session) return fail('Login nahi hai', 401)
    const { data, error } = await adminDb()
      .from('fair_deals_commission_settings')
      .select('commission_percent,updated_at')
      .eq('id', 1)
      .maybeSingle()
    if (error) throw error
    return NextResponse.json({
      commissionPercent: Number(data?.commission_percent ?? 0),
      updatedAt: data?.updated_at ?? null,
    })
  } catch (error) {
    return serverError(error)
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await getSession(req)
    if (!session) return fail('Login nahi hai', 401)
    if (session.r !== 'root') return fail('Sirf main admin commission change kar sakta hai', 403)
    const body = await req.json().catch(() => ({}))
    const percent = Number(body.commissionPercent)
    if (body.commissionPercent === '' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      return fail('Commission 0 se 100 percent ke darmiyan hona chahiye', 400)
    }
    const { data, error } = await adminDb()
      .from('fair_deals_commission_settings')
      .upsert({ id: 1, commission_percent: percent, updated_at: new Date().toISOString() }, { onConflict: 'id' })
      .select('commission_percent,updated_at')
      .single()
    if (error) throw error
    return NextResponse.json({ ok: true, commissionPercent: Number(data.commission_percent), updatedAt: data.updated_at })
  } catch (error) {
    return serverError(error)
  }
}
