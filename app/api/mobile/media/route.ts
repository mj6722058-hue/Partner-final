import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'

import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BYTES = 6 * 1024 * 1024
const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

function imageMatchesType(bytes: Buffer, type: string) {
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (type === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (type === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  return false
}

async function authenticatedUser(req: NextRequest) {
  const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
  if (!identity) return null
  const table = identity.role === 'driver' ? 'drivers' : 'passengers'
  const { data, error } = await adminDb().from(table)
    .select('id,status,blocked_until').eq('id', identity.sub).maybeSingle()
  if (error) throw error
  if (!data || data.status !== 'active') {
    if (data?.status === 'blocked' && data.blocked_until && new Date(data.blocked_until).getTime() <= Date.now()) {
      const { error: updateError } = await adminDb().from(table)
        .update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
      if (updateError) throw updateError
    } else {
      return null
    }
  }
  return identity
}

// POST multipart/form-data with field "file". Stores media privately under the caller's own account folder.
export async function OPTIONS() { return mobileOptions() }

export async function POST(req: NextRequest) {
  try {
    const identity = await authenticatedUser(req)
    if (!identity) return mobileFail('Login session invalid hai ya account blocked hai', 401)

    const form = await req.formData()
    const file = form.get('file')
    if (!file || typeof file === 'string') return mobileFail('Tasveer select karein', 400)
    const ext = TYPES[file.type]
    if (!ext) return mobileFail('Sirf JPG, PNG ya WEBP tasveerein allowed hain', 400)
    if (file.size <= 0 || file.size > MAX_BYTES) return mobileFail('Tasveer 6MB se chhoti honi chahiye', 400)

    const bytes = Buffer.from(await file.arrayBuffer())
    if (!imageMatchesType(bytes, file.type)) return mobileFail('Image file valid nahi hai', 400)

    const path = `${identity.role}/${identity.sub}/${randomUUID()}.${ext}`
    const { error } = await adminDb().storage.from('driver-media').upload(path, bytes, {
      contentType: file.type,
      upsert: false,
    })
    if (error) throw error
    return mobileJson({ ok: true, path })
  } catch (error) {
    return mobileServerError(error)
  }
}

// GET ?path=<returned path> returns a short-lived URL only for the caller's own media.
export async function GET(req: NextRequest) {
  try {
    const identity = await authenticatedUser(req)
    if (!identity) return mobileFail('Login session invalid hai ya account blocked hai', 401)

    const path = req.nextUrl.searchParams.get('path') || ''
    const prefix = `${identity.role}/${identity.sub}/`
    if (!path.startsWith(prefix) || path.includes('..') || path.includes('\\')) {
      return mobileFail('Media path allowed nahi hai', 403)
    }
    const { data, error } = await adminDb().storage.from('driver-media').createSignedUrl(path, 300)
    if (error) return mobileFail('Tasveer nahi mili', 404)
    return mobileJson({ url: data.signedUrl, expiresInSec: 300 })
  } catch (error) {
    return mobileServerError(error)
  }
}
