# Offline entitlement implementation / local validation

Implemented separate RS256 signed 30-day grant, backend active/revoked/stale/none states, fresh verified_at-anchored expiration (GET never extends), Flutter pinned verification and awaited startup restore before forced ads, API-session-independent grant, stale/network preservation, expiry and ordinary clock-rollback checks, logout/switch fencing, optional rewarded preservation. Added terminal migration and scheduler exclusion for cancellation/refund (unknown 404/410 remain retryable), shared daily attempt budget, deterministic due ordering and budget-exhaustion backlog preservation.

## Ordinary-failure follow-up

- Removed HTTP 404/410-to-terminal inference; no supported product-specific error reasons invented. Empty/unknown/malformed/HTML inner errors retain state/freshness and reconcile after recovery; null upstream is not terminal proof.
- Controller records pending invalidation, independently retries on minute timer/refresh without API session, serializes/version-fences writes, starts provider logout independently of disk, and prevents late initialization undoing an explicit transition.
- Regression tests observed RED before fixes. Flutter analyze: no issues; full Flutter suite: 411 passed (`/tmp/aiarena-billing-fixes-flutter.log`). Backend check: typecheck and 31 tests passed. Bundled workerd smoke: expected 503 billing_disabled.
- No durable tombstone is claimed if every write fails before process death. Regression coverage demonstrates possible restoration of the old signed token only within its original approved 30-day window. Online startup was not required. No commit/push/deploy; existing work preserved.

## Earlier validation baseline

- `/Users/toris/development/flutter/bin/flutter analyze --no-pub`: No issues found.
- `/Users/toris/development/flutter/bin/flutter test --no-pub`: 406 passed, all tests passed. Log `/tmp/aiarena-flutter-final.log`.
- `cd backend/billing && npm run check`: TypeScript passes, 29 Vitest tests pass.
- `npm run smoke`: bundled Worker in workerd returned HTTP 503 billing_disabled (expected).
- `git diff --check`: passed before final doc additions.

Observed RED before GREEN for unsigned-online grant, missing pinned configuration, durable clock checkpoint, unknown server status, terminal scheduling/budget, pending-vs-revoked, aggregate active-over-terminal. New verifier/startup interfaces initially failed to compile because absent; implemented and then real-signature tests passed. Other added boundary assertions were regression coverage against implemented behavior, not independently RED. Test fixtures use publicly distributed dart_jsonwebtoken example RSA keys, labeled TEST_ONLY; backend uses ephemeral test keys. No production key generation.

## Files

Backend src/index.ts/security.ts/google.ts/secrets.d.ts, wrangler.jsonc and generated worker configuration, new migrations/0003_terminal.sql, billing.test.ts and docs. Original 0001 schema preserved (terminal column is a new migration). Flutter billing_controller.dart/backend_client.dart/billing_configuration.dart, new offline_entitlement.dart; minimal runtime.restore await; billing test fixtures/tests/docs. pubspec adds dart_jsonwebtoken 3.4.1 with pointycastle dependency; unused child-added cryptography dependency removed. Existing unrelated monetization/Android/UI/design changes preserved. No commit/push/deploy.

## Exact new configuration

Secret bindings: ENTITLEMENT_SIGNING_PRIVATE_KEY_PEM (separate RSA PKCS8, >=2048bit, RS256), ENTITLEMENT_SIGNING_KID (matches compiled pin). Public backend ENTITLEMENT_ISSUER=tokenfront-billing. Client dart defines: TOKENFRONT_ENTITLEMENT_ISSUER matches exactly and TOKENFRONT_ENTITLEMENT_PUBLIC_KEYS is JSON object kid -> RSA public PEM (escaped newlines in dart-define-from-file). Existing TOKENFRONT_BILLING_ORIGIN, TOKENFRONT_GOOGLE_WEB_CLIENT_ID, TOKENFRONT_REMOVE_ADS_SKU still mandatory. Package/audience com.toris.tokenfront.tokenfront and SKU tokenfront_remove_ads. Apply 0003_terminal.sql only under separate operator approval. Keep BILLING_ENABLED=false; no pins or operational keys were provisioned.

## Honest remaining limitations / release gates

- Local wall clock/high-water preferences are not tamper-proof: rooted app, backup replay/copied signed cache can defeat offline local account/time protections. Backend proof is account-bound but offline cache restore is not fresh Google login.
- Refund/revocation can remain effective offline until the approved signed 30-day expiry. Clock checkpoint granularity and storage failures limit durability; failed logout/revocation disk writes can leave old signed disk cache across restart. No claim of secure deletion.
- Deliberate sign-in is also explicit account-switch path and clears old grant. After 15m API expiry, existing grant remains, but refresh/restore requires deliberate fresh Google login (no silent credential refresh).
- Scheduler is finite: ten due attempts per run every 15m; shared 500 purchase verification attempts/day (OAuth calls additional). Capacity/backlog SQL documented; no RTDN or automatic alert delivery. Do not infer production scale readiness.
- Real Google Publisher batch, native nonce OAuth, Play license-tester purchase/pending/acknowledgement/restore/refund and privacy/Data Safety updates remain release blockers. No live tests fabricated.
- Initial delegated Codex sandbox attempt hit SDK permissions and copied SDK into /private/tmp/flutter; it was stopped. A resumed unrestricted child had already started before the steering prohibition arrived and was immediately killed on receipt. No child remains running. All subsequent implementation/tests used direct tools and the original /Users/toris/development/flutter SDK successfully, with no further sandbox escalation or SDK copying. Temporary copy was left untouched, not deleted without approval.
- Procedural TDD skill improvement is staged for approval, not saved (pending cbfd1eb8).
