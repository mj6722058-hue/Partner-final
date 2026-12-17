# Fair Deals mobile authentication API

## Authoritative database migration order (17 December 2026)

This section is the current source of truth; older checkpoint paragraphs above that conflict with it are historical notes.

1. Ensure the existing Partner database schema is present first: `drivers.sql`, `passengers.sql`, `moderation.sql`, and the existing `driver_comments` / `driver_transactions` tables used by the features.
2. Run `lib/fair-deals-mobile-setup.sql`. It adds Fair Deals vehicle and registration fields, the private `driver-media` bucket, the `mobile_rides` table and atomic ride-accept function. It ALSO creates the private `mobile_driver_locations` GPS table.
3. Run `lib/fair-deals-mobile-features.sql`. It creates the ratings schema and `rate_mobile_ride` function. Its GPS table/index/RLS statements repeat the setup migration and are safe because they use `IF NOT EXISTS`; do not run `lib/fair-deals-gps.sql` separately, as that file is an older standalone duplicate of the same GPS setup.
4. Run `lib/fair-deals-commission.sql` after the mobile-features script. It creates commission settings and the atomic completion/ledger function.
5. Run `lib/fair-deals-otp-rate-limit.sql` before using the latest OTP send/verify routes. This is a separate migration; do not assume it was applied just because the ride/GPS/commission migrations were applied.

The user previously confirmed that steps 2–4 were run successfully in Supabase. The execution state of step 5 is not independently verified in this repository. The OTP routes call `consume_mobile_rate_limit` and fail closed if that function is missing. No database connector is available in this workflow to inspect the live Supabase schema directly.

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

## POST /api/mobile/auth/otp (temporary free testing)

Request JSON:
```json
{ "role": "driver", "countryCode": "+92", "phone": "3001234567" }
```

- Uses the existing `driver_otps` or `passenger_otps` table and stores only a SHA-256 hash of the six-digit code.
- Code expires after five minutes; a new request replaces the previous code for that phone.
- Returns `devCode` only in local development and Vercel Preview deployments. This code is for testing only and does not prove ownership of the phone number.
- On Vercel Production the endpoint returns HTTP 503 until a real SMS or WhatsApp provider is configured; it never returns an OTP in production.
- The endpoint enforces a 60-second cooldown per phone using the OTP table's creation time, plus a best-effort five-request per 15-minute per-instance limit by IP and role. A persistent distributed rate limiter is still needed before public launch.
- Both SMS and WhatsApp are planned provider options; neither provider is connected by this temporary endpoint.

The registration endpoint `POST /api/mobile/auth/register` accepts multipart form data, re-checks the hashed OTP server-side, enforces expiry and five-attempt limits, validates required images, stores documents in the private `driver-media` bucket under one account folder, creates an `active` driver/passenger row immediately after OTP verification, and consumes the OTP after a successful insert. It does not trust the UI pre-check. The updated `lib/fair-deals-mobile-setup.sql` now includes the required registration columns, gender/status constraints, and private `driver-media` bucket setup; re-run that updated script in Supabase SQL Editor before signup testing. The Fair Deals HTML signup screens submit to this endpoint. Production OTP delivery remains disabled until an SMS/WhatsApp provider is configured.

## POST /api/mobile/auth/verify-otp

Request JSON:
```json
{ "role": "driver", "countryCode": "+92", "phone": "3001234567", "code": "123456" }
```

- Checks the latest unexpired OTP in the role-specific OTP table.
- Rejects after five wrong attempts; wrong attempts are counted in the database.
- This endpoint is a UI pre-check only. It does not create an account, issue a login token, or consume the OTP.
- The final registration endpoint must repeat the OTP check and consume the OTP after a successful account insert. Never trust a client-side verified flag or this response alone.

## Fair Deals driver registration field mapping

The current Fair Deals driver form collects first/last name, gender, ID front/back, selfie with ID, licence front/back, car front/back, vehicle type, brand, model, year, color, and number plate. The existing `drivers` table already stores the identity/document and car brand/model fields, but it does not yet have dedicated columns for vehicle type, year, color, or plate. The SQL migration `lib/fair-deals-registration.sql` ensures the account status constraints support active/blocked values (and pending for legacy Admin workflows) and adds the four driver vehicle fields. It must be run in Supabase before registration can succeed. The Admin drivers API now returns and accepts these vehicle fields; the Admin screen still needs a visual pass to confirm how they should be displayed. Referral code is also collected but has no referral system or database mapping yet.

The Passenger form collects first/last name, gender, ID front/back, and selfie. Its gender selector currently has no explicit element ID, and the form has no phone field; the phone number is held in browser localStorage from the earlier phone screen. The signup pages currently do not submit these fields to a server.

## Important current limitations

1. These are login/session endpoints for accounts that already have a password in the existing Partner-final tables. They do not create accounts.
2. Fair Deals currently uses demo OTP/localStorage and does not collect a login password. The app UI must not be switched to this API until the intended sign-in experience is agreed and wired.
3. Existing OTP endpoints are not a usable public mobile flow: `/api/admin/drivers/otp` and `/api/admin/passengers/otp` require an Admin session and return `devCode`; `/api/send-whatsapp-otp` and `/api/verify-whatsapp-otp` are now disabled (HTTP 410) because the old sender disclosed OTPs and did not send WhatsApp messages. Do not use these legacy endpoints. A real provider integration must send the code server-side and verify it without ever returning the OTP to the app.
4. The secure server registration endpoint is now implemented, but the Fair Deals driver/passenger signup forms still only validate fields and navigate to a success page; front-end wiring and end-to-end testing remain.
5. No Android/Capacitor wrapper is present in the Fair Deals repository yet.

## Persistent OTP rate limiting

- New migration: `lib/fair-deals-otp-rate-limit.sql`. Run it in Supabase SQL Editor before deploying the latest OTP route changes.
- OTP requests are limited in the database to 5 per 15 minutes per IP/role and per phone/role; the existing 60-second phone cooldown remains.
- OTP verification is limited to 10 per 15 minutes per IP/role and per phone/role. The database function uses atomic upserts, so limits are shared across serverless instances rather than held only in memory.
- Rate-limit keys are HMACed with the server-only `ADMIN_SECRET`; raw phone numbers and IP addresses are not stored in this limiter table.
- If the migration has not been run, the rate-limited endpoints fail closed with a server error rather than silently reverting to weaker in-memory limits. Production OTP sending remains disabled until a real provider is connected.
- Optional cleanup SQL is included at the bottom of the migration to delete stale limiter rows.

## OTP database hash hardening

- OTP codes are now stored as HMAC-SHA256 values using a key derived from the server-only `ADMIN_SECRET` and a dedicated `mobile-otp` purpose label. A database-only leak cannot be used to test all one million six-digit codes without the server secret.
- OTP creation, pre-verification, and final registration all use the same keyed hash helper. Existing OTP rows created before this change will not verify; users must request a fresh code after deployment.
- This does not replace production SMS/WhatsApp delivery or a persistent distributed rate limiter.

## OTP security audit
The existing driver/passenger OTP tables store hashed codes and expire them after five minutes, but their send routes are Admin-session-only and expose a `devCode` for development. The legacy WhatsApp send and verify routes are disabled (HTTP 410); the old sender used `Math.random()`, logged the OTP, and returned it to the browser without sending WhatsApp. The old verifier used a separate `otp_codes` table. No Fair Deals mobile signup route should trust browser localStorage, a client-side `phoneVerified` flag, or an OTP value returned by an API response.

A real public signup flow still needs a configured SMS/WhatsApp provider and server-side credentials. Until that is selected and configured, public OTP sending must remain unavailable rather than pretending a phone number was verified.

## Checkpoint
The mobile auth endpoints, registration endpoint, and token helper are committed. The registration endpoint's upload-path and validation flow was corrected; Admin driver API now includes the Fair Deals vehicle fields. The mobile login route had malformed escaped newline text; this was corrected in commit `0f56cd9`. A schema-only migration for the extra Fair Deals vehicle fields was added in commit `247807f`; it is not applied to Supabase, and the live Admin API was deliberately left unchanged until that migration is run. No existing website UI or Fair Deals UI was changed. Build/deployment verification remains pending.

## Fair Deals OTP login and cross-origin access

- `POST /api/mobile/auth/otp` now supports both account flows. It returns `flow: "signup"` for a new phone number and `flow: "login"` for an existing account.
- `POST /api/mobile/auth/verify-otp` re-checks the code. Existing active accounts receive a signed mobile token and profile; new accounts receive a signup verification result. Registration independently verifies the OTP again before creating the account.
- Mobile API routes send `Access-Control-Allow-Origin: *` and support the required preflight methods/headers. These routes do not use cookies; protected operations require the signed Bearer token. No admin cookie or service-role key is exposed to the app.
- Free test codes are returned only on local development and Vercel Preview. Vercel Production deliberately returns HTTP 503 until real WhatsApp/SMS delivery is configured. Do not enable OTP disclosure in Production.
- Fair Deals phone and OTP pages now call the API. Driver and passenger signup form submission still needs final wiring and end-to-end testing before the app can create real accounts.


## Latest registration schema update

Before testing Fair Deals driver/passenger signup, run the latest complete `lib/fair-deals-registration.sql` in Supabase SQL Editor. It is idempotent and ensures the gender constraint accepts male/female/other, adds the driver front/back vehicle photo columns, and keeps the `driver-media` bucket private. Re-running the file is safe.

The Fair Deals static signup pages now submit multipart forms to `/api/mobile/auth/register`. Driver signup sends the 7 required images; passenger signup sends ID front, ID back, and selfie. Both save the returned mobile token/profile in session storage and route to the success page only after the API confirms account creation.


## CORS and OTP reuse hardening

- The mobile API CORS helper is applied to login, OTP request/verification, registration, session lookup, and private media responses, including error responses and OPTIONS preflight.
- Successful OTP login and registration mark the OTP row as consumed by setting its attempt count to the maximum. The row is retained so the 60-second phone cooldown cannot be bypassed by immediately requesting another code.
- If registration discovers that the phone was registered concurrently, any uploaded files are removed from private storage before returning the conflict response.
- CORS is not authentication. The mobile API never accepts an Admin session cookie as proof of identity.


## Fair Deals ride API (shared database)

Run `lib/fair-deals-mobile-setup.sql` once in Supabase SQL Editor before testing mobile ride booking. This adds the driver vehicle fields required by registration and creates the isolated `mobile_rides` table plus the atomic `accept_mobile_ride` database function. It does not alter the legacy `rides` table.

All endpoints below require the signed mobile Bearer token:

- `GET /api/mobile/rides`: passenger gets their rides and assigned driver; driver gets compatible open requests and their own rides. Driver polling updates `drivers.last_active`.
- `POST /api/mobile/rides`: passenger creates a ride with pickup/drop labels and optional coordinates, vehicle type, fare and comment.
- `PATCH /api/mobile/rides`: driver sets availability with `{ "action": "online" }` or `{ "action": "offline" }`.
- `PATCH /api/mobile/rides/:id`: driver accepts with `{ "action": "accept" }`; driver progresses through `arrived`, `started`, `completed`; passenger may cancel only a still-requested ride.
- `GET /api/admin/rides`: Admin-session-only list of mobile rides, optionally filtered by status.

Ride acceptance is performed by a single conditional database update, so two drivers cannot claim the same requested ride. The driver feed filters requests against the registered vehicle category. Ride booking, assignment, status progression, Admin listing and live polling are implemented; real-time GPS streaming, payment settlement/commission posting and production OTP delivery remain separate work.


## Live driver GPS

Run `lib/fair-deals-mobile-features.sql` once in Supabase SQL Editor after the main mobile setup migration. It creates the private `mobile_driver_locations` table and the rating schema/function.

- `POST /api/mobile/location` — driver sends coordinates only for a ride assigned to that driver while its status is accepted, arrived, or started.
- `GET /api/mobile/location?rideId=...` — only the passenger who booked that ride can retrieve the driver's latest location. Data older than 60 seconds is treated as unavailable.
- The Fair Deals driver page requests browser location permission only while an active assigned ride exists. The passenger page refreshes the marker while following the ride.
- The location row is deleted when the driver completes the ride. GPS is not collected for idle drivers and this browser-based tracking requires the driver app to remain open and location permission to remain enabled.


## Driver wallet

- `GET /api/mobile/wallet` — returns the authenticated driver's current balance and up to 200 ledger transactions. The API never accepts a driver ID from the client; it derives the account from the signed Bearer token.
- The Fair Deals `wallet.html` page now loads the real balance and transaction history from this endpoint. Top-ups remain Admin-controlled; the mobile page does not let a driver create their own credit.


## Passenger ratings

The same `lib/fair-deals-mobile-features.sql` script adds a ride reference to driver comments and a database function that prevents duplicate ratings and recalculates the driver's average.

- `POST /api/mobile/rides/:id/rating` — passenger-only; accepts a 1–5 star rating and optional comment for their own completed ride.
- Fair Deals opens `rate-driver.html` after the passenger's ride becomes completed and saves the rating through this endpoint.
- Tips are not connected to a payment provider yet and are visibly marked as coming soon; no tip payment is collected.


## Admin-configurable driver commission

Run `lib/fair-deals-commission.sql` once in Supabase SQL Editor after `lib/fair-deals-mobile-features.sql`. The Admin Settings tab can then save a commission percentage from 0 to 100. When a driver completes a mobile ride, `complete_mobile_ride_with_commission` atomically completes the ride, snapshots the active percentage into `driver_transactions.percent`, deducts the calculated amount from the driver's balance, and removes the ride GPS row. Changing the setting affects future ride completions only; completed rides are not charged again.

## Current integration status (16 December 2026)

This section supersedes older checkpoint notes above where they conflict with the current implementation.

- Admin approval is **not required** for Fair Deals mobile registrations. A successful server-side OTP check followed by registration creates the driver/passenger account with `status: "active"` and returns a signed mobile token.
- Driver and passenger signup pages save the returned token/profile in localStorage and continue to the matching home page after successful registration.
- Existing legacy accounts still marked `pending` are automatically changed to `active` after a valid OTP login, password login, or authenticated session check. This does not override an Admin block.
- Admin approval controls for mobile registration have been removed. Admin can still block/suspend accounts and manage their records.
- Production OTP sending remains intentionally disabled (HTTP 503) until a real SMS or WhatsApp provider is configured. Free `devCode` is only available in local development and Vercel Preview; it must never be enabled in Production.
- The mobile APIs, rides, GPS, wallet, ratings, and commission code are present, and the user has confirmed the Supabase setup, features, and commission SQL scripts ran successfully. End-to-end testing of signup, ride lifecycle, GPS, wallet, ratings, and commission is still outstanding.
- The Fair Deals repository currently contains static HTML pages; it does not yet contain an Android/Capacitor wrapper or APK build configuration.
- Vercel's latest reported deployment status was blocked by its build-rate limit. GitHub commits are saved independently; the latest changes need a successful Vercel deployment before they are live on the website.


## Admin panel cleanup and privilege boundaries

- Legacy `/admin/dashboard`, `/admin/drivers`, `/admin/rides`, and `/admin/settings` pages contained hard-coded demo data or non-functional controls. They now redirect to the live Admin panel at `/` so demo records cannot be mistaken for real platform data.
- Revealing a driver's or passenger's stored password is restricted to the main Admin session.
- Manual driver balance ledger entries and direct balance edits are restricted to the main Admin session. Reading a driver's balance/history remains available to authenticated Admin accounts.
- Changing the platform commission percentage is restricted to the main Admin session.



## Production SMS OTP provider (SendPK)

The production `POST /api/mobile/auth/otp` route now supports SendPK's fixed/approved OTP SMS template API. It sends from the server only; the API key and OTP are never returned to the app. Development and Vercel Preview retain the clearly marked test-code behavior; Vercel Production never returns `devCode`.

Configure these three server-only environment variables in Vercel for the Production environment (and Preview only if real delivery is intentionally wanted):

- `SENDPK_API_KEY`: API key from SendPK Profile → API Key.
- `SENDPK_SENDER`: the approved sender ID; for the short-code OTP route SendPK documents the shared sender `8584`.
- `SENDPK_OTP_TEMPLATE_ID`: ID of an approved Fixed-SMS/OTP template whose only variable is `#otp#`.

Suggested fixed template text: `Your Fair Deals verification code is #otp#. It expires in 5 minutes. Do not share this code.` Submit it for approval in SendPK's Fixed-SMS Templates area. The provider account may require identity/business verification and prepaid SMS credit; free account registration or testing credits do not guarantee unlimited free production SMS.

The server posts to `https://sendpk.com/api/sms.php` and accepts only a successful `OK` response. If provider configuration is missing, the send fails, or the provider times out, the API fails closed and removes the unsent OTP row. The code remains HMAC-hashed in the database, expires after five minutes, and is never included in a production API response. The existing persistent database rate limiter is also required; the production database was checked and `consume_mobile_rate_limit(text,integer,integer)` is present.

Provider docs: https://sendsms.pk/api.php
