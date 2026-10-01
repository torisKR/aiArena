# Tokenfront billing backend — gated implementation, NOT production ready

Only this directory is owned by this backend. No deployment, Console changes, credentials, account login, commits or pushes were performed. Flutter billing now consumes a separate signed offline entitlement. This is a runnable Worker + D1 verification implementation, **not a completed identity/restore product**. `BILLING_ENABLED=false`, no route, workers.dev and previews disabled prevent accidental public launch.

Package: `com.toris.tokenfront.tokenfront`. Single allowlisted proposed SKU: `tokenfront_remove_ads` (**not Console-confirmed**). KRW 3,900 is a Console pricing decision, not a value trusted by the verifier. Remove forced ads only; optional rewarded ads remain available.

## Local verification

Node >=22.12; tested with Node 26.8.2. Exact dependencies and npm lockfile included.

```sh
cd backend/billing
npm ci --include=dev --ignore-scripts
npm run types
npm run check
npm run smoke
npm audit --include=dev
npx wrangler d1 migrations apply tokenfront-billing --local
npm run dev
```

No live Google calls in tests: generated ephemeral RSA keys, mocked Google HTTP, real local Miniflare/workerd D1. Typecheck covers Worker source; Vitest transpiles test harness. Tests cover bootstrap/replay, JWT tampering, validation, concurrent uniqueness, stale fencing, restore, refunds, outage/freshness, ciphertext integrity, budgets and redaction. Google multipart transport and native Billing are NOT live-validated. Miniflare 5 alpha is pinned because the current Wrangler depends on it; older Miniflare/Vitest pins were rejected after audit findings. Do not expose dev servers.

## Google identity trust boundary (configuration/native integration release blockers)

Google OIDC replaces the custom issuer: no app-specific identity service, client-selected principal, email identity, anonymous install registration, or shared APK secret. `jose` verifies RS256 with pinned `https://www.googleapis.com/oauth2/v3/certs` (bounded response, timeout, no redirects, cached keys/rotation). Only `https://accounts.google.com` and Google's documented `accounts.google.com` spelling are accepted, both canonicalized to HTTPS for identity. JWT-provided key URLs never establish trust.

**DEPLOY BLOCKER:** `GOOGLE_OAUTH_WEB_CLIENT_ID` is intentionally empty. Operator must configure the actual approved OAuth **Web application** client ID as a server variable; native Google sign-in must use this same server client ID. It is the single allowlisted audience; audience arrays are rejected. Missing/malformed configuration returns `503 google_identity_not_configured` even when billing is enabled. For cross-client tokens with an Android `azp`, set `GOOGLE_OAUTH_ANDROID_CLIENT_ID` to the exact registered Android OAuth client ID (package/signing certificate registered in Google). Otherwise leave empty: present `azp` must equal the Web ID. IDs are public configuration, not Publisher service-account credentials. No OAuth client secret or custom assertion key is required.

Require signature, issuer, audience, stable nonempty `sub`, integer `iat`/`exp`, unexpired token, age <=5 minutes, no future `iat`, and exact server challenge nonce. Token issuance must follow challenge issuance (30-second issuance-order tolerance only, no expiry/future-time tolerance). Principal is base64url(SHA-256(canonical HTTPS Google issuer + newline + `sub`)); email/profile/raw subject are not persisted. Google `jti` is not required: the nonce hash is atomically consumed in D1 together with principal creation; concurrent redemption has one winner. Used nonce rows survive challenge expiry +120 seconds, and expired challenges remain invalid after cleanup. A dropped success response requires a new challenge/login, never replay.

Same Google account on reinstall/another device restores the same principal and random purchase binding. Google sign-in is not proof of the Play Store buyer account: Publisher validation and returned obfuscated binding remain mandatory. Different Google accounts cannot transfer ownership using a Play token. Missing/different purchase bindings and old custom-issuer principals are not auto-merged; any legacy migration needs separate reviewed authentication proof.

Billing session remains HS256, pinned issuer/audience, scope billing, 15-minute expiry; disabled principals are denied on each API call. Renewal requires fresh challenge/login; no refresh endpoint or stored Google refresh token. Logout/account switching must clear client session and entitlement state. Google logout alone does not revoke an issued billing bearer; it remains valid until expiry, principal disable, or SESSION_SECRET rotation.

## Exact client API

HTTPS only. JSON requests, no query parameters, never tokens in URLs. Responses `Cache-Control: no-store`. No CORS enabled (native client only). No arbitrary upstream URL/package input. All errors are `{ "error": "fixed_code" }`; clients must not log requests, bearer sessions, raw errors, Google receipts, or tokens.

1. `POST /v1/session/challenge`, JSON body `{}` (no bearer). Response 200: `{ "nonce": "<43-char random base64url>", "challengeToken": "<signed challenge>", "expiresIn": 300 }`.
   Retain both for this login attempt. Use a nonce-capable Google native sign-in flow (e.g. Android Credential Manager Google ID option `setNonce`), with the configured Web client ID as server client ID. Pass the **exact returned nonce**, not its hash, as the Google OIDC nonce. Obtain a newly issued ID token, not a cached token. Browser redirect alternatives must additionally validate client OAuth state/PKCE and callback binding. Never accept externally supplied login results or use embedded WebViews.
   Within five minutes, `POST /v1/session`, body `{ "idToken": "<Google ID token>", "challengeToken": "<matching challenge>" }`. Do not send access tokens, auth codes, emails, subjects or Play tokens. Response 200: `{ "sessionToken": "<bearer>", "expiresIn": 900, "obfuscatedAccountId": "<43-char random server binding>" }`. Discard ID token/challenge after exchange; keep billing bearer in memory only. Do NOT use obfuscatedAccountId as authentication; it is only attribution.
   **Native integration blocker:** confirm the chosen Flutter/native Google flow supports sending a nonce and receiving it in the ID token. If its plugin cannot, add a compatible native bridge/flow; never weaken nonce validation. Native changes are outside this task.
2. **Before purchase**, pass returned `obfuscatedAccountId` as Google Billing `setObfuscatedAccountId`. `InAppPurchaseGateway` passes the binding via `PurchaseParam.applicationUserName`; verify native mapping on the release device. Do not launch until binding is actually attached. This backend does not edit Flutter.
3. `POST /v1/purchases/verify`, header `Authorization: Bearer <sessionToken>`, body `{ "productId": "tokenfront_remove_ads", "purchaseToken": "<PurchaseDetails.verificationData.serverVerificationData>" }`.
   Response 200: `{ "verified": true|false, "productId": "tokenfront_remove_ads", "removeAds": true|false, "validUntil": <Unix seconds|null>, "rewardedAdsAvailable": true }`.
   `verified` concerns THIS token; `removeAds` is aggregate fresh entitlement (another purchase could be valid). `PurchaseVerifier.verify` must return true only for `verified==true && removeAds==true`; a 200 by itself is not proof. Grant is persisted atomically in D1 before successful response. Parent caches freshness durably then calls existing `completePurchase` only after verification/persistence. Never consume the nonconsumable. Backend does not acknowledge: current client lifecycle owns acknowledgement; monitor Google's acknowledgement deadline. Do not sell while verification or completion is broken.
4. `GET /v1/entitlement`, bearer required, no body/query. Same response minus `verified`. The response now also contains `status` (`active`, `revoked`, `stale`, or `none`) and `entitlementToken` (RS256 compact JWT or null). Stale is not a revocation. Only active fresh positive Publisher verification can supply a token; expiry is anchored to its original verified_at, never GET time.
5. Google `restorePurchases()` emits restored callbacks through step 3, using the SAME authenticated principal. Never grant from callback alone. Session renewal uses step 1. No `principalId`, client order ID, price, status, quantity, or client grant accepted.

Errors: 400 invalid body/product/query; 401 unauthorized; 404 route; 409 ownership_conflict or retry_later; 413 oversize; 415 wrong content type; 429 rate_limited; 503 billing_disabled/google_identity_not_configured/google_unavailable/unavailable. Exponential backoff with jitter for 409 retry_later, 429, 503. Do not retry ownership_conflict as a new identity. Session expired: authenticate again. Fixed false is not acknowledged/granted.

## Google validation / privacy

Service-account RS256 JWT assertion is exchanged directly at `https://oauth2.googleapis.com/token`, Android Publisher scope, then ProductPurchaseV2 is checked. Fixed server package is in Publisher path; SKU comes from returned line item, not client claims. Require PURCHASED, exactly one line, configured SKU, quantity=1, refundableQuantity=1, unconsumed, no rental/preorder, valid completion timestamp, expected acknowledgement enum, nonempty standard GPA order ID and exact Google-returned obfuscated account binding. Test purchases denied unless explicitly enabled in isolated staging. Strict quantity/order requirements can reject unusual legitimate orders; validate sandbox/production fixtures before release, do not silently default missing fields.

Google's documented `getproductpurchasev2` requires the token in its GET path. To keep it out of the actual network URL, this implementation sends a **single multipart batch subrequest** to the discovery-advertised `https://androidpublisher.googleapis.com/batch`. Nested HTTP path containing token is inside TLS request BODY, never a fetch URL. No sensitive logging/tracing, redirects rejected; 8-second upstream timeouts and 32KB bounded upstream body. Batch transport is implemented and fixture-tested but requires a real credentialed staging validation by an authorized operator. If batch support fails in real Publisher use, this is a release blocker: do not silently fall back to token-bearing network URLs without explicit privacy requirement revision.

D1 stores SHA-256 token uniqueness key and AES-256-GCM token ciphertext (hash authenticated as AAD), not plaintext. Decryption exists solely for reconciliation. Order ID unique; token ownership immutable. Short-lived per-token D1 lease serializes checks; conditional write fences an expired/reassigned lease. Invalid first claims do not reserve token ownership. D1 primary reads used (no replica API). All SQL inputs parameter-bound. No public verification proxy: authentication is checked before Google budget/use.

## Reconciliation / offline behavior

Cron every 15 minutes selects the oldest due ten nonterminal purchases, with token-hash tie-breaking and shared OAuth per run. CANCELLED and refunded quantity zero become terminal, revoke, and leave the polling queue. Inner 404/410 are always retryable upstream errors: no documented product-specific terminal reason has been established. Unknown, empty, malformed or HTML errors preserve active/terminal state and verified_at; reconciliation backs off and can recover on a subsequent valid response. Pending and other nondefinitive denials return stale. Transient errors back off 15 minutes without extending grants; exhausted shared daily budget leaves unprocessed rows due. RTDN is not implemented. D1 migration 0003_terminal.sql is required.

User-approved offline policy: RS256 entitlement expires exactly 30 days after successful positive Google verification. GET may reissue the same expiration only while that verification is fresh (<1h); stale does not mint. Cached signed grants survive API session expiry and outages. Offline refunds can remain effective until signed expiry, at most 30 days after last positive verification. This is not lifetime offline verification. Optional rewarded ads remain. Capacity is finite: ten attempts/run, shared 500 verification attempts/day with interactive traffic. OAuth exchanges are additional bounded subrequests, not included in that purchase-attempt counter. With every purchase due each 15m, even a small population can exhaust daily capacity. Before release monitor `SELECT COUNT(*), MIN(next_check) FROM purchases WHERE terminal_status='none' AND next_check<=unixepoch()` and budget use; growing traffic requires reviewed capacity/RTDN design. No alert delivery is implemented.

Rate limits: edge 30/min per hashed CF-provided IP (per-location/eventually consistent, NOT a global financial guarantee); D1 20/min per principal, 5/min Google verifies per principal, 500 shared interactive/scheduled purchase-verification attempts/day globally, 60 bootstrap/min and 60 challenge/min globally. Cron consumes the same D1 purchase-attempt budget. Edge limits and Worker free plan are still susceptible to distributed quota exhaustion; add WAF and Google login/challenge abuse protection, monitor free-tier quotas, stay fail-closed rather than enabling paid overages. Defaults prioritize bounded spend over availability. No promise of unlimited zero cost.

## Offline signing configuration

Additional secret bindings (operator-provisioned only): `ENTITLEMENT_SIGNING_PRIVATE_KEY_PEM` = separate RSA PKCS8 private key for RS256, minimum 2048 bits; `ENTITLEMENT_SIGNING_KID` = matching public pin identifier. Do not reuse Publisher or session keys. Public `ENTITLEMENT_ISSUER` must exactly match client `TOKENFRONT_ENTITLEMENT_ISSUER`. Client `TOKENFRONT_ENTITLEMENT_PUBLIC_KEYS` is a JSON kid-to-public-PEM map compiled explicitly into the app, never fetched from token-specified URLs. Audience/package are `com.toris.tokenfront.tokenfront`; SKU is `tokenfront_remove_ads`. No operational signing keys were generated/provisioned. See the Flutter billing README for rotation and local-clock/storage limits. Signed entitlement is not an API bearer; API HS256 audience remains billing-api. Privacy policy updates and real Play license/batch verification remain launch blockers.

## Operator deployment runbook — NOT executed

Keep off main auto-deploy until reviewed. No paid subscriptions required by this design, but operator must confirm current Free plan limits and rate-limit binding availability. Configure a separate isolated staging Worker/database first. Steps below are instructions only, require explicit operator authorization:

1. Create D1: `npx wrangler d1 create tokenfront-billing`; put returned ID in `wrangler.jsonc`. Keep kill switch false. Apply `npx wrangler d1 migrations apply tokenfront-billing --remote`.
2. Configure real Google OAuth Web client ID (and Android authorized presenter ID when used), approved single product and package, unique edge rate-limit namespace, and an HTTPS custom domain route. Do not expose workers.dev. Create separate environment/config for staging; never share DB/secrets between stages. Confirm Play one-time product and KRW price in Console independently.
3. Enable Android Publisher API and grant service account only required app-scoped Play purchase/order permissions. Operator supplies secrets interactively via `npx wrangler secret put NAME`: `SESSION_SECRET` (random >=32 bytes represented as a string), `TOKEN_ENCRYPTION_KEY` (base64url encoding of 32 random bytes), `GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY_PEM` (PKCS8). Never paste secrets into chat/source/config, never place service-account JSON in the app. This task did not read any service-account files.
4. `npm run types && npm run check && npm audit --include=dev`; operator deploys `npx wrangler deploy` only to the reviewed target. Leave `BILLING_ENABLED=false` until complete end-to-end gates below. Enable only in isolated staging with test purchases; production test switch remains false.
5. Test license-tester installed internal-track build: binding, purchase, pending→purchased, acknowledgement, duplicate callback, offline retry, same-principal restore, reinstall/recovery, revoked/refunded/consumed token, Google outage, cron backlog and client freshness expiration. Verify DB without printing token ciphertext or raw receipts. Inspect route/platform logs to confirm no sensitive request-body or header capture. Default observability intentionally disabled; do not turn on raw request traces or tail Google bodies. Build only sanitized status counters/alerts before release.
6. Enable after identity/recovery, SKU, Publisher batch, native integration and reconciliation gates pass. Emergency kill: set BILLING_ENABLED=false and disable sales. Disabling principal `enabled=0` revokes sessions immediately. Rotate SESSION_SECRET to invalidate all sessions. Preserve encryption key in secure backup; losing it prevents scheduled checks, so entitlements expire. Encryption-key rotation requires decrypt/re-encrypt migration with controlled dual-key period (not provided); Google signing-key rotation uses the pinned remote JWKS resolver. Never casually replace encryption key.

## Sources reviewed

- https://developers.google.com/identity/openid-connect/openid-connect

- https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.productsv2/getproductpurchasev2
- https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.productsv2
- https://developers.google.com/identity/protocols/oauth2/service-account
- https://www.googleapis.com/discovery/v1/apis/androidpublisher/v3/rest (`rootUrl`, `batchPath` fetched)
- https://developer.android.com/google/play/billing/security
- https://developers.cloudflare.com/d1/worker-api/d1-database/
- https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- https://developers.cloudflare.com/workers/best-practices/workers-best-practices/

Existing custom gateway and non-granting verifier interface were inspected first. `jose` is used for JWT implementation instead of homemade signing/validation. This custom backend is explicitly requested; a managed billing service would not remove the need to decide identity/recovery policy.
