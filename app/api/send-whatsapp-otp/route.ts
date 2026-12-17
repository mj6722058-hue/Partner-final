import { NextResponse } from 'next/server'

// Legacy endpoint was insecure: it generated OTPs with Math.random(),
// logged them, and returned the code to the browser without sending WhatsApp.
// Keep it disabled; Fair Deals uses /api/mobile/auth/otp instead.
export async function POST() {
  return NextResponse.json(
    { error: 'Legacy OTP endpoint disabled. Use the secure mobile OTP flow.' },
    { status: 410 },
  )
}
