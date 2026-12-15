import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { adminDb, fail, getSession, serverError } from '@/lib/admin-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BYTES = 6 * 1024 * 1024 // 6MB per image
const OK_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

// Receives the compressed image as multipart binary data, avoiding base64 JSON overhead.
export async function POST(req: NextRequest) {
  try {
    const s = await getSession(req)
    if (!s) return fail('Login nahi hai', 401)

    const form = await req.formData()
    const file = form.get('file')
    if (!file || typeof file === 'string') return fail('Tasveer select karein', 400)

    const ext = OK_TYPES[file.type]
    if (!ext) return fail('Sirf JPG, PNG ya WEBP tasveerein chalengi', 400)
    if (file.size === 0 || file.size > MAX_BYTES) return fail('Tasveer ka size 6MB se zyada nahi hona chahiye', 400)

    const folderValue = form.get('folder')
    const folder = typeof folderValue === 'string' && /^[a-z0-9_-]{1,40}$/i.test(folderValue) ? folderValue : 'misc'
    const path = `${folder}/${randomUUID()}.${ext}`
    const buf = Buffer.from(await file.arrayBuffer())
    const { error } = await adminDb().storage.from('driver-media').upload(path, buf, { contentType: file.type })
    if (error) throw error
    return NextResponse.json({ path })
  } catch (e) {
    return serverError(e)
  }
}
