# Account deletion — implemented, not deployed

Billing remains disabled. No production migration, deployment, Console change or real deletion was performed.

## Contract
- POST `/v1/account/deletion/challenge` requires a valid billing bearer. The five-minute signed challenge binds operation, principal and random account incarnation.
- POST `/v1/account/delete` requires `confirm: "delete-account"`, that challenge and a fresh Google ID token whose nonce and stable subject match. Login proofs cannot authorize deletion. No caller-supplied account ID is trusted.
- D1 batch atomically deletes purchases (encrypted tokens, hashes, orders), associated locks, account-linked rate buckets and principal. It detaches nonce ownership. No personal account tombstone is retained.
- Same proof can retry within its five-minute lifetime after lost acknowledgement, including after session revocation. It only addresses the old incarnation, never a new registration. After expiry/process death, uncertain outcomes need support; do not automatically create a new account to pretend a deletion retry succeeded.
- Sessions include the random binding and cannot revive after re-registration. Verification writes and lock acquisition fence that binding; scheduled reconciliation carries its original binding. In-flight rate writes also fence the binding.
- Login replay digests are random-nonce hashes, detached from principal on deletion, retained until scheduled expiry cleanup (challenge expiry plus 120 seconds, then next successful run). They prevent captured already-used login proofs from recreating an account. Expired-row cleanup is not an exact retention SLA, especially if billing/scheduler is disabled.

## Client
Settings confirms the paid-benefit loss before fresh Google verification. The signed grant is cleared only after acknowledged server deletion; pending callbacks are generation-fenced. Memory entitlement ends immediately upon acknowledgement even if disk cleanup fails. A local failure is shown explicitly and queued invalidation retries. Retry cleanup does not call the server again.

## Launch blockers / limits
- Apply migration 0004 before enabling this code; existing pre-migration leases lack owners and should expire before activation. Existing sessions lacking binding fail closed.
- Native Google verification and device purchase integration still require release-environment acceptance testing. Tests mock Google and use isolated local D1, not real accounts.
- Provider backups / D1 Time Travel, logs, email support retention and restore procedures have not been operationally established. Do not claim instant erasure of backups or publish a fabricated deadline. A restored old database must not be served until deletions have been safely reapplied; this requires an approved operational process, not undisclosed personal tombstones.
- Other offline devices and disk-failure/process-death cases can keep a previously signed grant until its original expiry, at most 30 days. Offline signatures cannot be remotely revoked. Immediate global revocation requires changing that architecture. Local deletion does not erase game settings/progress.
- No Google account/Google Play record deletion and no refund is performed. Old Play purchases retain the old obfuscated binding; restoration after account deletion is not guaranteed.
- `web/delete-account.html` is a draft source page, not a claimed deployed URL. It offers the real public contact `korea@toris.kr`, explains identity verification, and contains no fake web Google login/form. Support processing, ownership verification for users unable to open the app and retention deadlines need an operational runbook before launch.
