import { createHash, randomBytes, randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { encryptText, hashPassword } from '@/lib/admin-crypto'
import { adminDb, fail, serverError } from '@/lib/admin-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BYTES = 6 * 1024 * 1024
const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex')
const clean = (v: FormDataEntryValue | null) => typeof v === 'string' ? v.trim() : ''
const validName = (v: string) => v.length >= 1 && v.length <= 60

function hasValidSignature(type: string, bytes: Buffer) {
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (type === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (type === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  return false
}

export async function POST(req: NextRequest) {
  const uploaded: string[] = []
  try {
    const form = await req.formData()
    const role = clean(form.get('role'))
    const countryCode = clean(form.get('countryCode'))
    const phone = clean(form.get('phone')).replace(/\D/g, '')
    const code = clean(form.get('otp'))
    const firstName = clean(form.get('firstName'))
    const lastName = clean(form.get('lastName'))
    const gender = clean(form.get('gender')).toLowerCase()

    if (role !== 'driver' && role !== 'passenger') return fail('Account type theek nahi', 400)
    if (!/^\+\d{1,4}$/.test(countryCode) || phone.length < 6 || phone.length > 15) return fail('Phone number theek nahi', 400)
    if (!/^\d{6}$/.test(code)) return fail('6 digit OTP likhein', 400)
    if (!validName(firstName) || !validName(lastName)) return fail('Pehla aur aakhri naam likhein', 400)
    if (!['male', 'female', 'other'].includes(gender)) return fail('Gender chunein', 400)

    const fullPhone = countryCode + phone
    const accountTable = role === 'driver' ? 'drivers' : 'passengers'
    const otpTable = role === 'driver' ? 'driver_otps' : 'passenger_otps'
    const { data: existing, error: existingError } = await adminDb()
      .from(accountTable).select('id').eq('country_code', countryCode).eq('phone', phone).maybeSingle()
    if (existingError) throw existingError
    if (existing) return fail('Ye phone number pehle se registered hai', 409)

    const { data: otpRow, error: otpError } = await adminDb().from(otpTable)
      .select('id,code_hash,attempts,expires_at').eq('phone', fullPhone)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (otpError) throw otpError
    if (!otpRow || new Date(otpRow.expires_at).getTime() <= Date.now()) return fail('OTP expire ho gaya. Naya code mangwayen.', 400)
    if ((otpRow.attempts || 0) >= 5) return fail('OTP ki 5 ghalat koshishen ho chuki hain. Naya code mangwayen.', 429)
    if (hashCode(code) !== otpRow.code_hash) {
      const { error: attemptError } = await adminDb().from(otpTable)
        .update({ attempts: (otpRow.attempts || 0) + 1 }).eq('id', otpRow.id)
      if (attemptError) throw attemptError
      return fail('OTP ghalat hai', 400)
    }

    const fields = role === 'driver'
      ? ['idFront', 'idBack', 'selfie', 'licFront', 'licBack', 'carFront', 'carBack']
      : ['idFront', 'idBack', 'selfie']
    const files: Record<string, { path: string; type: string }> = {}
    for (const field of fields) {
      const value = form.get(field)
      if (!(value instanceof File) || value.size <= 0 || value.size > MAX_BYTES) {
        return fail(`\${field} ki tasveer missing hai ya 6MB se bari hai`, 400)
      }
      const ext = TYPES[value.type]
      if (!ext) return fail('Sirf JPG, PNG ya WEBP tasveerein upload karein', 400)
      const bytes = Buffer.from(await value.arrayBuffer())
      if (!hasValidSignature(value.type, bytes)) return fail('Tasveer file valid nahi hai', 400)
      files[field] = { path: '', type: value.type }
      const objectPath = `\${role}/\${randomUUID()}/\${randomUUID()}.\${ext}`
      // Use one stable account folder for every document in this registration.
      files[field].path = objectPath
      const { error: uploadError } = await adminDb().storage.from('driver-media').upload(objectPath, bytes, { contentType: value.type, upsert: false })
      if (uploadError) throw uploadError
      uploaded.push(objectPath)
    }

    // All files for one account must share the same folder. Re-home them after validation.
    const userId = randomUUID()
    const finalPaths: Record<string, string> = {}
    for (const field of fields) {
      const oldPath = files[field].path
      const ext = TYPES[files[field].type]
      const newPath = `\${role}/\${userId}/\${randomUUID()}.\${ext}`
      const { data: downloaded, error: downloadError } = await adminDb().storage.from('driver-media').download(oldPath)
      if (downloadError || !downloaded) throw downloadError || new Error('Uploaded image could not be read')
      const { error: moveUploadError } = await adminDb().storage.from('driver-media').upload(newPath, Buffer.from(await downloaded.arrayBuffer()), { contentType: files[field].type, upsert: false })
      if (moveUploadError) throw moveUploadError
      uploaded.push(newPath)
      finalPaths[field] = newPath
    }

    const generatedPassword = randomBytes(32).toString('base64url')
    const common = {
      id: userId,
      first_name: firstName,
      last_name: lastName,
      gender,
      country_code: countryCode,
      phone,
      username: fullPhone,
      password_hash: hashPassword(generatedPassword),
      password_enc: encryptText(generatedPassword),
      selfie_url: finalPaths.selfie,
      id_front_url: finalPaths.idFront,
      id_back_url: finalPaths.idBack,
      status: 'pending',
    }

    let inserted: { list_no: number } | null = null
    if (role === 'driver') {
      const vehicleType = clean(form.get('vehicleType'))
      const year = Number(clean(form.get('vehicleYear')))
      const brand = clean(form.get('brand'))
      const model = clean(form.get('model'))
      const color = clean(form.get('vehicleColor'))
      const plate = clean(form.get('vehiclePlate')).toUpperCase()
      if (!['car_all', 'bike', 'rickshaw', 'loader_rickshaw', 'loader_pickup', 'loader_shahzore', 'loader_mazda'].includes(vehicleType)) return fail('Vehicle type theek nahi', 400)
      if (!Number.isInteger(year) || year < 1960 || year > 2100) return fail('Vehicle year theek nahi', 400)
      if (!brand || brand.length > 80 || !model || model.length > 80 || !color || color.length > 40 || !plate || plate.length > 24) return fail('Vehicle ki tamam details likhein', 400)
      const { data, error } = await adminDb().from('drivers').insert({
        ...common,
        lic_front_url: finalPaths.licFront,
        lic_back_url: finalPaths.licBack,
        car_front_url: finalPaths.carFront,
        car_back_url: finalPaths.carBack,
        car_company: brand,
        car_name: model,
        car_model: String(year),
        vehicle_type: vehicleType,
        vehicle_year: year,
        vehicle_color: color,
        vehicle_plate: plate,
      }).select('list_no').single()
      if (error) {
        if ((error as any).code === '23505') return fail('Ye phone number pehle se registered hai', 409)
        throw error
      }
      inserted = data
    } else {
      const { data, error } = await adminDb().from('passengers').insert(common).select('list_no').single()
      if (error) {
        if ((error as any).code === '23505') return fail('Ye phone number pehle se registered hai', 409)
        throw error
      }
      inserted = data
    }

    const { error: consumeError } = await adminDb().from(otpTable).delete().eq('phone', fullPhone)
    if (consumeError) throw consumeError
    return NextResponse.json({ ok: true, listNo: inserted?.list_no, status: 'pending', message: 'Registration Admin approval ke liye submit ho gayi hai.' })
  } catch (error) {
    if (uploaded.length) {
      await adminDb().storage.from('driver-media').remove(uploaded).catch(() => ({ data: null, error: null }))
    }
    return serverError(error)
  }
}
