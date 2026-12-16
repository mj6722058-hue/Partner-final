# Fair Deals mobile authentication API

These endpoints are part of the Fair Deals ↔ Partner-final integration.

## POST /api/mobile/auth/login

Request JSON:
```json
{
  "role": "driver",
  "countryCode": "+92",
  "phone": "3001234567",
  "password": "the account password"
}
```

- `role` must be `driver` or `passenger`.
- `phone` is the national number without the country code.
- Looks up the existing row in the matching `drivers` or `passengers` table.
- Verifies the existing scrypt password hash.
- Rejects blocked accounts; expired timed blocks are lifted.
- Returns a signed, seven-day Bearer token and a minimal profile.
- Uses the server-only `ADMIN_SECRET` for a domain-separated token-signing key. The secret is never sent to the app.
- Failed login attempts are throttled per server instance. This is best-effort protection, not a substitute for a persistent distributed rate limiter.

## GET /api/mobile/auth/me

Send:
`Authorization: Bearer <token>`

- Validates token signature and expiry.
- Re-reads the account from the database on every request.
- Rejects deleted or blocked accounts, so an Admin block takes effect even while a token is still unexpired.
- Updates `last_active` for the existing online/offline indicator.

## POST /api/mobile/media

Send the mobile Bearer token in the `Authorization` header and a `multipart/form-data` body with a `file` field.

- Accepts JPEG, PNG, and WEBP images up to 6 MB.
- Checks the image's file signature, not just the browser-provided MIME type.
- Stores files in the existing private `driver-media` bucket, under `<role>/<account-id>/...`.
- Returns the private storage `path`; it does not expose the service-role key or make the bucket public.
- Re-checks the account status on each request.

## GET /api/mobile/media?path=<path>

Send the same Bearer token. The path must be inside the caller's own role/account folder. Returns a signed URL that expires after five minutes. Other users' paths are rejected.

**Scope:** this upload API is for already authenticated accounts. It does not solve pre-registration document upload or OTP delivery; those remain separate work.

## Fair Deals driver registration field mapping

The current Fair Deals driver form collects first/last name, gender, ID front/back, selfie with ID, licence front/back, car front/back, vehicle type, brand, model, year, color, and number plate. The existing `drivers` table already stores the identity/document and car brand/model fields, but it does not yet have dedicated columns for vehicle type, year, color, or plate. A separate SQL migration was added at `lib/fair-deals-vehicle-fields.sql` to add those four fields. It has **not** been run against Supabase, and no API currently depends on those columns. Referral code is also collected but has no referral system or database mapping yet.

The Passenger form collects first/last name, gender, ID front/back, and selfie. Its gender selector currently has no explicit element ID, and the form has no phone field; the phone number is held in browser localStorage from the earlier phone screen. The signup pages currently do not submit these fields to a server.

## Important current limitations

1. These are login/session endpoints for accounts that already have a password in the existing Partner-final tables. They do not create accounts.
2. Fair Deals currently uses demo OTP/localStorage and does not collect a login password. The app UI must not be switched to this API until the intended sign-in experience is agreed and wired.
3. Existing OTP endpoints return the OTP in the HTTP response and no SMS/WhatsApp delivery provider is actually called. They are not suitable for production mobile authentication.
4. The Fair Deals driver/passenger signup forms currently only validate fields and navigate to a success page; they do not upload documents or create database rows. A separate secure registration/upload workflow is still required.
5. No Android/Capacitor wrapper is present in the Fair Deals repository yet.

## Checkpoint
The two mobile auth endpoints and their token helper are committed. The mobile login route had malformed escaped newline text; this was corrected in commit `0f56cd9`. A schema-only migration for the extra Fair Deals vehicle fields was added in commit `247807f`; it is not applied to Supabase, and the live Admin API was deliberately left unchanged until that migration is run. No existing website UI or Fair Deals UI was changed. Build/deployment verification remains pending.
