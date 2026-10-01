import { SignJWT, jwtVerify, createRemoteJWKSet, customFetch, base64url, importPKCS8 } from 'jose';
export class Fault extends Error { constructor(public status: number, public code: string) { super(code); } }
export const now = () => Math.floor(Date.now() / 1000);
export const bytes = (s: string) => new TextEncoder().encode(s);
export async function hash(s: string): Promise<string> { return base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(s)))); }
export async function boundedText(body: ReadableStream<Uint8Array> | null, max: number): Promise<string> {
  if (!body) throw new Fault(400, 'invalid_body');
  const reader = body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > max) throw new Fault(413, 'body_too_large'); chunks.push(value); } }
  finally { await reader.cancel().catch(() => {}); }
  const out = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(out);
}
export function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Fault(400, 'invalid_body'); return value as Record<string, unknown>; }
export async function body(req: Request, keys: string[]): Promise<Record<string, unknown>> {
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new Fault(415, 'json_required');
  const data = object(JSON.parse(await boundedText(req.body, 8192)));
  if (Object.keys(data).some(k => !keys.includes(k))) throw new Fault(400, 'invalid_body'); return data;
}
export function text(value: unknown, max: number): string { if (typeof value !== 'string' || !value.length || value.length > max) throw new Fault(400, 'invalid_body'); return value; }
function sessionKey(env: Env) { if (bytes(env.SESSION_SECRET || '').length < 32) throw new Fault(503, 'unavailable'); return bytes(env.SESSION_SECRET); }
export async function session(env: Env, principal: string, expectedBinding?: string): Promise<string> {
  const owner = await env.DB.prepare('SELECT binding FROM principals WHERE id=? AND enabled=1').bind(principal).first<{binding:string}>();
  if (!owner || (expectedBinding !== undefined && owner.binding !== expectedBinding)) throw new Fault(401, 'unauthorized');
  return new SignJWT({ scope: 'billing', binding: owner.binding }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuer(env.SESSION_ISSUER).setAudience('billing-api').setSubject(principal).setIssuedAt().setExpirationTime('15m').sign(sessionKey(env));
}
export async function authenticate(req: Request, env: Env): Promise<{principal:string;binding:string}> {
  try {
    const auth = req.headers.get('authorization') || ''; if (!auth.startsWith('Bearer ') || auth.length > 4096) throw new Error();
    const { payload } = await jwtVerify(auth.slice(7), sessionKey(env), { algorithms: ['HS256'], issuer: env.SESSION_ISSUER, audience: 'billing-api', requiredClaims: ['exp','iat','sub'], maxTokenAge: '15m' });
    if (payload.scope !== 'billing' || typeof payload.sub !== 'string' || typeof payload.binding !== 'string') throw new Error();
    const row = await env.DB.prepare('SELECT id FROM principals WHERE id = ? AND binding = ? AND enabled = 1').bind(payload.sub,payload.binding).first(); if (!row) throw new Error(); return {principal:payload.sub,binding:payload.binding};
  } catch { throw new Fault(401, 'unauthorized'); }
}
// Never derive a key URL or issuer from untrusted JWT headers/claims.
export const GOOGLE_ISSUER = 'https://accounts.google.com';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const googleKeys = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
  timeoutDuration: 5000, cooldownDuration: 30000, cacheMaxAge: 3600000,
  [customFetch]: async (url, options) => {
    const response = await fetch(url, { ...options, redirect: 'error' });
    if (!response.ok) throw new Error('jwks_unavailable');
    return new Response(await boundedText(response.body, 65536), { status: 200, headers: { 'content-type': 'application/json' } });
  }
});
export function googleAudience(env: Env): string {
  // An empty placeholder MUST remain a launch blocker, even if billing is enabled.
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_OAUTH_WEB_CLIENT_ID || '')) throw new Fault(503, 'google_identity_not_configured');
  return env.GOOGLE_OAUTH_WEB_CLIENT_ID;
}
export async function challenge(env: Env, deletion?: {principal:string;binding:string}) {
  const audience = googleAudience(env);
  const nonce = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const challengeToken = await new SignJWT({ nonce, scope: deletion ? 'google-delete' : 'google-login', googleAudience: audience, ...deletion })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuer(env.SESSION_ISSUER)
    .setAudience('billing-google-challenge').setIssuedAt().setExpirationTime('5m').sign(sessionKey(env));
  return { nonce, challengeToken, expiresIn: 300 };
}
export function bootstrap(idToken: string, challengeToken: string, env: Env): Promise<{sessionToken:string;expiresIn:number;obfuscatedAccountId:string}>;
export function bootstrap(idToken: string, challengeToken: string, env: Env, deleting: true): Promise<{deleted:boolean}>;
export async function bootstrap(idToken: string, challengeToken: string, env: Env, deleting = false) {
  const audience = googleAudience(env);
  let subject: string; let nonce: string; let expiry: number; let deletionBinding: string | undefined; let deletionPrincipal: string | undefined;
  try {
    const { payload: proof } = await jwtVerify(challengeToken, sessionKey(env), {
      algorithms: ['HS256'], issuer: env.SESSION_ISSUER, audience: 'billing-google-challenge',
      requiredClaims: ['iat', 'exp', 'nonce'], maxTokenAge: '5m'
    });
    if (proof.scope !== (deleting ? 'google-delete' : 'google-login') || proof.googleAudience !== audience || typeof proof.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof.nonce)) throw new Error();
    const { payload } = await jwtVerify(idToken, googleKeys, {
      algorithms: ['RS256'], issuer: [GOOGLE_ISSUER, 'accounts.google.com'], audience,
      requiredClaims: ['exp', 'iat', 'sub', 'nonce'], maxTokenAge: '5m'
    });
    if (payload.aud !== audience || typeof payload.sub !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(payload.sub) ||
      !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) || payload.exp! <= payload.iat! ||
      payload.iat! < proof.iat! - 30 || payload.nonce !== proof.nonce) throw new Error();
    // Native cross-client tokens may identify the registered Android OAuth client as azp.
    if (payload.azp !== undefined && payload.azp !== audience && (!env.GOOGLE_OAUTH_ANDROID_CLIENT_ID || payload.azp !== env.GOOGLE_OAUTH_ANDROID_CLIENT_ID)) throw new Error();
    subject = payload.sub; nonce = proof.nonce; expiry = proof.exp!;
    if (deleting) {
      if (typeof proof.binding !== 'string' || typeof proof.principal !== 'string') throw new Error();
      deletionBinding = proof.binding; deletionPrincipal = proof.principal;
    }
  } catch { throw new Fault(401, 'unauthorized'); }
  // Canonical issuer + Google stable sub: no email, installation ID, or client principal.
  const principal = await hash(GOOGLE_ISSUER + '\n' + subject);
  if (deleting) {
    if (principal !== deletionPrincipal) throw new Fault(401,'unauthorized');
    // Every statement fences the exact account incarnation. A retried old proof
    // cannot delete a subsequently created account. D1 batch is transactional.
    const matches = 'SELECT id FROM principals WHERE id=? AND binding=?';
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM purchase_locks WHERE principal_id IN (${matches})`).bind(principal,deletionBinding),
      env.DB.prepare(`DELETE FROM purchases WHERE principal_id IN (${matches})`).bind(principal,deletionBinding),
      // Keep only unlinkable, expiring replay digests: deleting them would allow
      // a captured pre-deletion login assertion to recreate the account.
      env.DB.prepare(`UPDATE bootstrap_nonces SET principal_id=NULL WHERE principal_id IN (${matches})`).bind(principal,deletionBinding),
      env.DB.prepare(`DELETE FROM rate_buckets WHERE (key GLOB ? OR key GLOB ?) AND EXISTS (${matches})`).bind('api:'+principal+':*', 'google:'+principal+':*',principal,deletionBinding),
      env.DB.prepare(`DELETE FROM principals WHERE id=? AND binding=?`).bind(principal,deletionBinding)
    ]);
    return {deleted:true};
  }
  try { await env.DB.batch([
    env.DB.prepare('INSERT INTO bootstrap_nonces(jti, expires_at, principal_id) VALUES (?, ?, ?)').bind(await hash('google-login:' + nonce), expiry, principal),
    env.DB.prepare('INSERT INTO principals(id,binding) VALUES (?,?) ON CONFLICT(id) DO NOTHING').bind(principal, base64url.encode(crypto.getRandomValues(new Uint8Array(32))))
  ]); } catch { throw new Fault(401, 'unauthorized'); }
  const row = await env.DB.prepare('SELECT binding FROM principals WHERE id=? AND enabled=1').bind(principal).first<{binding:string}>(); if (!row) throw new Fault(401, 'unauthorized');
  return { sessionToken: await session(env, principal, row.binding), expiresIn: 900, obfuscatedAccountId: row.binding };
}
export async function crypt(env: Env, tokenHash: string, input: string, decrypt = false): Promise<string> {
  const raw = base64url.decode(env.TOKEN_ENCRYPTION_KEY); if (raw.length !== 32) throw new Fault(503, 'unavailable');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt','decrypt']);
  if (decrypt) { const packed = base64url.decode(input); const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv:packed.slice(0,12),additionalData:bytes(tokenHash)},key,packed.slice(12)); return new TextDecoder().decode(plain); }
  const iv = crypto.getRandomValues(new Uint8Array(12)); const encrypted = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(tokenHash)},key,bytes(input))); const packed = new Uint8Array(12 + encrypted.length); packed.set(iv); packed.set(encrypted,12); return base64url.encode(packed);
}
export async function budget(env: Env, key: string, limit: number, window = 60, owner?: {principal:string;binding:string}) {
  const bucket = Math.floor(now()/window);
  const statement = owner
    ? env.DB.prepare('INSERT INTO rate_buckets(key,count,expires_at) SELECT ?,1,? WHERE EXISTS (SELECT 1 FROM principals WHERE id=? AND binding=?) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count < ? RETURNING count').bind(key+':'+bucket,(bucket+1)*window,owner.principal,owner.binding,limit)
    : env.DB.prepare('INSERT INTO rate_buckets(key,count,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count < ? RETURNING count').bind(key+':'+bucket,(bucket+1)*window,limit);
  const row = await statement.first();
  if (!row) throw new Fault(429, 'rate_limited');
}
export async function signEntitlementJwt(env: Env, accountId: string, verifiedAt: number, ttlSeconds: number): Promise<string> {
  if (!env.ENTITLEMENT_SIGNING_PRIVATE_KEY_PEM || !env.ENTITLEMENT_SIGNING_KID) throw new Fault(503, 'entitlement_signing_not_configured');
  const issuer = env.ENTITLEMENT_ISSUER || env.SESSION_ISSUER;
  const audience = env.PACKAGE_NAME;
  const key = await importPKCS8(env.ENTITLEMENT_SIGNING_PRIVATE_KEY_PEM, 'RS256');
  return new SignJWT({
    typ: 'tokenfront-entitlement+jwt',
    sku: env.PRODUCT_ID,
    package: env.PACKAGE_NAME,
    account: accountId,
    verifiedAt
  })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: env.ENTITLEMENT_SIGNING_KID })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(accountId)
    .setIssuedAt(verifiedAt)
    .setExpirationTime(verifiedAt + ttlSeconds)
    .sign(key);
}
