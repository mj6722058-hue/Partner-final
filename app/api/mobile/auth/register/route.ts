import { createHash, randomBytes, randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { encryptText, hashPassword } from '@/lib/admin-crypto'
import { createMobileToken } from '@/lib/mobile-auth'
import { adminDb, fail, serverError } from '@/lib/admin-server'

import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BYTES = 4 * 1024 * 1024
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

export async function OPTIONS() { return mobileOptions() }

export async function POST(req: NextRequest) {
  const uploaded: string[] = []
  let accountCreated = false
  try {
    const contentLength = Number(req.headers.get('content-length') || 0)
    if (contentLength > 4 * 1024 * 1024) return mobileFail('Registration upload 4MB se zyada hai. Tasveerein compress karein.', 413)
    const form = await req.formData()
    const role = clean(form.get('role'))
    const countryCode = clean(form.get('countryCode'))
    const phone = clean(form.get('phone')).replace(/\D/g, '')
    const code = clean(form.get('otp'))
    const firstName = clean(form.get('firstName'))
    const lastName = clean(form.get('lastName'))
    const gender = clean(form.get('gender')).toLowerCase()

    if (role !== 'driver' && role !== 'passenger') return mobileFail('Account type theek nahi', 400)
    if (!/^\+\d{1,4}$/.test(countryCode) || phone.length < 6 || phone.length > 15) return mobileFail('Phone number theek nahi', 400)
    if (!/^\d{6}$/.test(code)) return mobileFail('6 digit OTP likhein', 400)
    if (!validName(firstName) || !validName(lastName)) return mobileFail('Pehla aur aakhri naam likhein', 400)
    if (!['male', 'female', 'other'].includes(gender)) return mobileFail('Gender chunein', 400)

    const fields = role === 'driver'
      ? ['idFront', 'idBack', 'selfie', 'licFront', 'licBack', 'carFront', 'carBack']
      : ['idFront', 'idBack', 'selfie']
    const files: Record<string, { file: File; bytes: Buffer; ext: string }> = {}
    for (const field of fields) {
      const value = form.get(field)
      if (!(value instanceof File) || value.size <= 0 || value.size > MAX_BYTES) {
        return mobileFail(`${field} ki tasveer missing hai ya 4MB se bari hai`, 400)
      }
      const ext = TYPES[value.type]
      if (!ext) return mobileFail('Sirf JPG, PNG ya WEBP tasveerein upload karein', 400)
      const bytes = Buffer.from(await value.arrayBuffer())
      if (!hasValidSignature(value.type, bytes)) return mobileFail('Tasveer file valid nahi hai', 400)
      files[field] = { file: value, bytes, ext }
    }

    let vehicle: Record<string, string | number> = {}
    if (role === 'driver') {
      const vehicleType = clean(form.get('vehicleType'))
      const yearText = clean(form.get('vehicleYear'))
      const year = Number(yearText)
      const brand = clean(form.get('brand'))
      const model = clean(form.get('model'))
      const color = clean(form.get('vehicleColor'))
      const plate = clean(form.get('vehiclePlate')).toUpperCase()
      if (!['car_all', 'bike', 'rickshaw', 'loader_rickshaw', 'loader_pickup', 'loader_shahzore', 'loader_mazda'].includes(vehicleType)) return mobileFail('Vehicle type theek nahi', 400)
      if (!/^\d{4}$/.test(yearText) || !Number.isInteger(year) || year < 1960 || year > new Date().getFullYear()) return mobileFail('Vehicle year theek nahi', 400)
      if (!brand || brand.length > 80 || !model || model.length > 80 || !color || color.length > 40 || !plate || plate.length > 24) return mobileFail('Vehicle ki tamam details likhein', 400)
      vehicle = {
        car_company: brand,
        car_name: model,
        car_model: String(year),
        vehicle_type: vehicleType,
        vehicle_year: year,
        vehicle_color: color,
        vehicle_plate: plate,
      }
    }

    const fullPhone = countryCode + phone
    const accountTable = role === 'driver' ? 'drivers' : 'passengers'
    const otpTable = role === 'driver' ? 'driver_otps' : 'passenger_otps'
    const { data: existing, error: existingError } = await adminDb()
      .from(accountTable).select('id').eq('country_code', countryCode).eq('phone', phone).maybeSingle()
    if (existingError) throw existingError
    if (existing) return mobileFail('Ye phone number pehle se registered hai', 409)

    const { data: otpRow, error: otpError } = await adminDb().from(otpTable)
      .select('id,code_hash,attempts,expires_at').eq('phone', fullPhone)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (otpError) throw otpError
    if (!otpRow || new Date(otpRow.expires_at).getTime() <= Date.now()) return mobileFail('OTP expire ho gaya. Naya code mangwayen.', 400)
    if ((otpRow.attempts || 0) >= 5) return mobileFail('OTP ki 5 ghalat koshishen ho chuki hain. Naya code mangwayen.', 429)
    if (hashCode(code) !== otpRow.code_hash) {
      const { error: attemptError } = await adminDb().from(otpTable)
        .update({ attempts: (otpRow.attempts || 0) + 1 }).eq('id', otpRow.id)
      if (attemptError) throw attemptError
      return mobileFail('OTP ghalat hai', 400)
    }

    // A single account folder keeps every private document together.
    const userId = randomUUID()
    const finalPaths: Record<string, string> = {}
    for (const field of fields) {
      const item = files[field]
      const objectPath = `${role}/${userId}/${randomUUID()}.${item.ext}`
      const { error: uploadError } = await adminDb().storage.from('driver-media').upload(objectPath, item.bytes, {
        contentType: item.file.type,
        upsert: false,
      })
      if (uploadError) throw uploadError
      uploaded.push(objectPath)
      finalPaths[field] = objectPath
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
      status: 'active',
    }

    let listNo: number
    if (role === 'driver') {
      const { data, error } = await adminDb().from('drivers').insert({
        ...common,
        lic_front_url: finalPaths.licFront,
        lic_back_url: finalPaths.licBack,
        car_front_url: finalPaths.carFront,
        car_back_url: finalPaths.carBack,
        ...vehicle,
      }).select('list_no').single()
      if (error) {
        if ((error as any).code === '23505') {
          await adminDb().storage.from('driver-media').remove(uploaded)
          uploaded.length = 0
          return mobileFail('Ye phone number pehle se registered hai', 409)
        }
        throw error
      }
      listNo = data.list_no
    } else {
      const { data, error } = await adminDb().from('passengers').insert(common).select('list_no').single()
      if (error) {
        if ((error as any).code === '23505') {
          await adminDb().storage.from('driver-media').remove(uploaded)
          uploaded.length = 0
          return mobileFail('Ye phone number pehle se registered hai', 409)
        }
        throw error
      }
      listNo = data.list_no
    }
    accountCreated = true

    // Keep the row as a short-lived rate-limit record and make the code unusable.
    const { error: consumeError } = await adminDb().from(otpTable)
      .update({ attempts: 5 }).eq('id', otpRow.id)
    if (consumeError) throw consumeError
    const token = createMobileToken(userId, role)
    return mobileJson({
      ok: true,
      token,
      user: { id: userId, listNo, firstName, lastName, role, countryCode, phone, balance: role === 'driver' ? 0 : undefined },
      listNo,
      status: 'active',
      message: 'Account successfully create ho gaya hai. Aap ab login hain.',
    })
  } catch (error) {
    if (!accountCreated && uploaded.length) {
      await adminDb().storage.from('driver-media').remove(uploaded)
    }
    return mobileServerError(error)
  }
}
