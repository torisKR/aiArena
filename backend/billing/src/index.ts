import { Fault, now, hash, crypt, body, text, bootstrap, challenge, googleAudience, authenticate, budget, signEntitlementJwt } from './security';
import { googleAccess, googlePurchase, validatePurchase } from './google';
const LEASE_SECONDS = 3600;
const OFFLINE_ENTITLEMENT_SECONDS = 30 * 86400;
function json(data: unknown, status = 200) { return Response.json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff','strict-transport-security':'max-age=31536000'}}); }
export async function signEntitlementToken(env: Env, binding: string, verifiedAt: number): Promise<string> {
  return signEntitlementJwt(env, binding, verifiedAt, OFFLINE_ENTITLEMENT_SECONDS);
}
export async function entitlement(env: Env, principal: string, expectedBinding?: string) {
  const owner = await env.DB.prepare('SELECT binding FROM principals WHERE id=? AND enabled=1').bind(principal).first<{binding:string}>();
  if (!owner || (expectedBinding !== undefined && owner.binding !== expectedBinding)) throw new Fault(401,'unauthorized');
  const row = await env.DB.prepare("SELECT active, verified_at, terminal_status FROM purchases WHERE principal_id=? AND product_id=? ORDER BY CASE WHEN active=1 AND terminal_status='none' AND verified_at>? THEN 0 WHEN terminal_status='none' THEN 1 ELSE 2 END, verified_at DESC LIMIT 1").bind(principal,env.PRODUCT_ID,now()-LEASE_SECONDS).first<{active:number;verified_at:number;terminal_status:string}>();
  if (!row) {
    return {productId:env.PRODUCT_ID,status:'none',removeAds:false,validUntil:null,rewardedAdsAvailable:true,entitlementToken:null};
  }
  if (row.terminal_status !== 'none') {
    return {productId:env.PRODUCT_ID,status:'revoked',removeAds:false,validUntil:null,rewardedAdsAvailable:true,entitlementToken:null};
  }
  const isFresh = row.verified_at > (now() - LEASE_SECONDS);
  if (!isFresh || row.active !== 1) {
    return {productId:env.PRODUCT_ID,status:'stale',removeAds:false,validUntil:null,rewardedAdsAvailable:true,entitlementToken:null};
  }
  const validUntil = row.verified_at + OFFLINE_ENTITLEMENT_SECONDS;
  const entitlementToken = await signEntitlementToken(env, owner.binding, row.verified_at);
  return {
    productId:env.PRODUCT_ID,
    status:'active',
    removeAds:true,
    validUntil,
    rewardedAdsAvailable:true,
    entitlementToken
  };
}
export async function verify(env: Env, principal: string, token: string, access?: string, expectedBinding?: string) {
  const owner = await env.DB.prepare('SELECT binding FROM principals WHERE id=? AND enabled=1').bind(principal).first<{binding:string}>();
  if (!owner || (expectedBinding !== undefined && owner.binding !== expectedBinding)) throw new Fault(401,'unauthorized');
  const digest = await hash(token); const lease = crypto.randomUUID();
  const locked = await env.DB.prepare('INSERT INTO purchase_locks(token_hash,lease,expires_at,principal_id) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM principals WHERE id=? AND binding=? AND enabled=1) ON CONFLICT(token_hash) DO UPDATE SET lease=excluded.lease,expires_at=excluded.expires_at,principal_id=excluded.principal_id WHERE expires_at < ? RETURNING lease').bind(digest,lease,now()+60,principal,principal,owner.binding,now()).first();
  if (!locked) throw new Fault(409,'retry_later');
  try {
    const existing = await env.DB.prepare('SELECT principal_id FROM purchases WHERE token_hash=?').bind(digest).first<{principal_id:string}>();
    if (existing && existing.principal_id !== principal) throw new Fault(409,'ownership_conflict');
    const checked = validatePurchase(await googlePurchase(env,token,access || await googleAccess(env)),env,owner.binding);
    // Invalid/mismatched first claims must not squat a legitimate token's owner.
    if (!existing && !checked.active) return false;
    // Recheck lock at the write itself: an expired/stale response can never overwrite a newer check.
    const result = await env.DB.prepare(`INSERT INTO purchases(token_hash,principal_id,product_id,token_cipher,order_id,active,verified_at,next_check,terminal_status)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM purchase_locks WHERE token_hash=? AND lease=? AND expires_at>?) AND EXISTS (SELECT 1 FROM principals WHERE id=? AND binding=? AND enabled=1)
      ON CONFLICT(token_hash) DO UPDATE SET active=excluded.active,verified_at=excluded.verified_at,next_check=excluded.next_check,terminal_status=excluded.terminal_status,
      order_id=COALESCE(excluded.order_id,purchases.order_id),generation=generation+1
      WHERE purchases.principal_id=excluded.principal_id RETURNING active`).bind(digest,principal,env.PRODUCT_ID,await crypt(env,digest,token),checked.orderId,checked.active?1:0,now(),checked.terminal?2147483647:now()+900,checked.terminal||'none',digest,lease,now(),principal,owner.binding).first();
    if (!result) throw new Fault(409,'retry_later');
    return checked.active;
  } finally { await env.DB.prepare('DELETE FROM purchase_locks WHERE token_hash=? AND lease=?').bind(digest,lease).run(); }
}
export async function reconcile(env: Env) {
  if (String(env.BILLING_ENABLED) !== 'true') return;
  googleAudience(env);
  // Bounded batch: at most 10 Google calls + OAuth, well below free subrequest ceiling.
  const rows = await env.DB.prepare("SELECT token_hash,principal_id,token_cipher,binding FROM purchases JOIN principals ON principals.id=purchases.principal_id WHERE terminal_status='none' AND next_check<=? ORDER BY next_check,token_hash LIMIT 10").bind(now()).all<{token_hash:string;principal_id:string;token_cipher:string;binding:string}>();
  if (rows.results.length) {
    let access: string | undefined;
    for (const row of rows.results) {
      try { await budget(env,'google-global',500,86400); } catch { break; }
      try {
        access ||= await googleAccess(env);
        await verify(env,row.principal_id,await crypt(env,row.token_hash,row.token_cipher,true),access,row.binding);
      }
      catch { // Never extend entitlement freshness on failures; backoff prevents one token starving the queue.
        await env.DB.prepare('UPDATE purchases SET next_check=? WHERE token_hash=? AND next_check<=?').bind(now()+900,row.token_hash,now()).run();
      }
    }
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM bootstrap_nonces WHERE expires_at<?').bind(now()-120),
    env.DB.prepare('DELETE FROM rate_buckets WHERE expires_at<?').bind(now()),
    env.DB.prepare('DELETE FROM purchase_locks WHERE expires_at<?').bind(now()-60)
  ]);
}
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      if (String(env.BILLING_ENABLED) !== 'true') throw new Fault(503,'billing_disabled');
      googleAudience(env);
      const url = new URL(req.url); if (url.search) throw new Fault(400,'query_not_allowed');
      if (!(await env.EDGE_LIMIT.limit({key:await hash(req.headers.get('cf-connecting-ip') || 'local')})).success) throw new Fault(429,'rate_limited');
      if (req.method === 'POST' && url.pathname === '/v1/session/challenge') {
        await budget(env,'challenge-global',60); await body(req,[]);
        return json(await challenge(env));
      }
      if (req.method === 'POST' && url.pathname === '/v1/session') {
        await budget(env,'bootstrap-global',60); const data = await body(req,['idToken','challengeToken']);
        return json(await bootstrap(text(data.idToken,6000),text(data.challengeToken,1500),env));
      }
      if (req.method === 'POST' && url.pathname === '/v1/account/deletion/challenge') {
        const identity = await authenticate(req,env); await body(req,[]);
        return json(await challenge(env,identity));
      }
      if (req.method === 'POST' && url.pathname === '/v1/account/delete') {
        const data = await body(req,['idToken','challengeToken','confirm']);
        if (data.confirm !== 'delete-account') throw new Fault(400,'confirmation_required');
        return json(await bootstrap(text(data.idToken,6000),text(data.challengeToken,1500),env,true));
      }
      if (!((req.method === 'POST' && url.pathname === '/v1/purchases/verify') || (req.method === 'GET' && url.pathname === '/v1/entitlement'))) throw new Fault(404,'not_found');
      const {principal,binding} = await authenticate(req,env); await budget(env,'api:'+principal,20,60,{principal,binding});
      if (req.method === 'GET') return json(await entitlement(env,principal,binding));
      const data = await body(req,['purchaseToken','productId']);
      if (data.productId !== env.PRODUCT_ID) throw new Fault(400,'unsupported_product');
      const token = text(data.purchaseToken,4096); if (!/^[A-Za-z0-9._~+\/-]+={0,2}$/.test(token)) throw new Fault(400,'invalid_body');
      await budget(env,'google-global',500,86400); await budget(env,'google:'+principal,5,60,{principal,binding});
      const verified = await verify(env,principal,token,undefined,binding);
      return json({verified,...await entitlement(env,principal,binding)});
    } catch (error) {
      // Never echo an exception, request URL/body/header, token or Google response.
      return json({error:error instanceof Fault ? error.code : 'unavailable'},error instanceof Fault ? error.status : 503);
    }
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    try { await reconcile(env); } catch { /* Freshness expiry fails closed even during upstream outage. */ }
  }
} satisfies ExportedHandler<Env>;
