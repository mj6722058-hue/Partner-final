import { NextResponse } from 'next/server'

// Legacy verifier reads the separate otp_codes table and is not part of the
// secure Fair Deals mobile OTP flow. Disabled together with its unsafe sender.
export async function POST() {
  return NextResponse.json(
    { error: 'Legacy OTP endpoint disabled. Use the secure mobile OTP flow.' },
    { status: 410 },
  )
}
