import { NextResponse } from 'next/server'
import { fail, serverError } from '@/lib/admin-server'

// Mobile endpoints are intentionally public cross-origin APIs. They do not use
// cookies; authenticated operations require the signed Bearer token instead.
function addMobileCors<T extends NextResponse>(response: T): T {
  response.headers.set('Access-Control-Allow-Origin', '*')
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS')
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  response.headers.set('Access-Control-Max-Age', '86400')
  return response
}

export function mobileOptions() {
  return addMobileCors(new NextResponse(null, { status: 204 }))
}

export function mobileJson(body: unknown, init?: ResponseInit) {
  return addMobileCors(NextResponse.json(body, init))
}

export function mobileFail(message: string, status: number) {
  return addMobileCors(fail(message, status))
}

export function mobileServerError(error: unknown) {
  return addMobileCors(serverError(error))
}
