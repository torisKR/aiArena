import {beforeAll,afterAll,beforeEach,afterEach,it,expect,vi} from 'vitest';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFile} from 'node:fs/promises';
import {generateKeyPair,exportPKCS8,exportJWK,SignJWT,jwtVerify} from 'jose';
import worker,{verify,entitlement,reconcile,signEntitlementToken} from '../src/index';
import {bootstrap as googleBootstrap,challenge,GOOGLE_ISSUER,GOOGLE_JWKS_URL,session,hash,crypt,budget,now} from '../src/security';
import {validatePurchase,googleAccess,googlePurchase} from '../src/google';
let mf:Miniflare; let env:Env; let signing:CryptoKey; let publicKey:CryptoKey; let principal:string; let binding:string;
const good = () => ({purchaseStateContext:{purchaseState:'PURCHASED'},productLineItem:[{productId:env.PRODUCT_ID,productOfferDetails:{quantity:1,refundableQuantity:1,consumptionState:'CONSUMPTION_STATE_YET_TO_BE_CONSUMED'}}],obfuscatedExternalAccountId:binding,orderId:'GPA.1234-5678-9012-34567',purchaseCompletionTime:new Date().toISOString(),acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING'});
function multipart(value:unknown,status=200) { return new Response(`--response\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 ${status} OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(value)}\r\n--response--\r\n`,{headers:{'content-type':'multipart/mixed; boundary=response'}}); }
function mockGoogle(value:unknown=good(),status=200) { return vi.spyOn(globalThis,'fetch').mockImplementation(async (url,init) => {
  expect(String(url)).not.toContain('secret-purchase');
  if (String(url).includes('oauth2')) return Response.json({access_token:'test-access',token_type:'Bearer'});
  expect(String(url)).toBe('https://androidpublisher.googleapis.com/batch'); expect(init?.method).toBe('POST'); return multipart(value,status);
}); }
async function assertion(sub='installation_subject_123',extra:Record<string,unknown>={}) {
  const c = await challenge(env);
  const idToken = await new SignJWT({iss:GOOGLE_ISSUER,aud:env.GOOGLE_OAUTH_WEB_CLIENT_ID,sub,iat:now(),exp:now()+3600,nonce:c.nonce,...extra}).setProtectedHeader({alg:'RS256',kid:'test-google'}).sign(signing);
  return {idToken,challengeToken:c.challengeToken};
}
async function bootstrap(a:Awaited<ReturnType<typeof assertion>>|string,e:Env) {
  return googleBootstrap(typeof a==='string'?a:a.idToken,typeof a==='string'?'invalid':a.challengeToken,e);
}
async function req(path:string,data?:unknown,auth?:string) { return worker.fetch(new Request('https://billing.test'+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})}),env); }
beforeAll(async()=>{
  mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'test',modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-09-21',d1Databases:['DB']}]}));
  const keys=await generateKeyPair('RS256',{extractable:true}); signing=keys.privateKey; publicKey=keys.publicKey;
  env={DB:await mf.getD1Database('DB'),EDGE_LIMIT:{limit:async()=>({success:true})},BILLING_ENABLED:'true',PACKAGE_NAME:'com.toris.tokenfront.tokenfront',PRODUCT_ID:'tokenfront_remove_ads',GOOGLE_OAUTH_WEB_CLIENT_ID:'123456-test.apps.googleusercontent.com',GOOGLE_OAUTH_ANDROID_CLIENT_ID:'',SESSION_ISSUER:'tokenfront-billing',ENTITLEMENT_ISSUER:'tokenfront-billing',ALLOW_TEST_PURCHASES:'false',SESSION_SECRET:'test-only-random-key-not-production-123456',TOKEN_ENCRYPTION_KEY:'A'.repeat(43),GOOGLE_CLIENT_EMAIL:'test@example.invalid',GOOGLE_PRIVATE_KEY_PEM:await exportPKCS8(signing),ENTITLEMENT_SIGNING_PRIVATE_KEY_PEM:await exportPKCS8(signing),ENTITLEMENT_SIGNING_KID:'test-billing-key-1'} as Env;
  for(const file of ['0001_billing.sql','0002_locks.sql','0003_terminal.sql','0004_deletion.sql']) { const sql=await readFile(new URL('../migrations/'+file,import.meta.url),'utf8'); for(const statement of sql.split(';').filter(s=>s.trim())) await env.DB.prepare(statement).run(); }
});
afterAll(async()=>{await mf.dispose();});
beforeEach(async()=>{for(const table of ['purchases','purchase_locks','principals','bootstrap_nonces','rate_buckets'])await env.DB.prepare('DELETE FROM '+table).run();vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{expect(String(url)).toBe(GOOGLE_JWKS_URL);expect(options?.redirect).toBe('error');return Response.json({keys:[{...await exportJWK(publicKey),kid:'test-google',alg:'RS256',use:'sig'}]});});const s=await bootstrap(await assertion(),env);binding=s.obfuscatedAccountId; principal=await hash(GOOGLE_ISSUER+'\ninstallation_subject_123');vi.restoreAllMocks();});
afterEach(()=>vi.restoreAllMocks());
it('deletion rolls back all cleanup if any statement fails',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase'); vi.restoreAllMocks();
  const proof=await challenge(env,{principal,binding});
  const idToken=await new SignJWT({nonce:proof.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject('installation_subject_123').setIssuedAt().setExpirationTime('1h').sign(signing);
  await env.DB.prepare("CREATE TRIGGER fail_delete BEFORE DELETE ON principals BEGIN SELECT RAISE(ABORT, 'test'); END").run();
  try {
    expect((await req('/v1/account/delete',{idToken,challengeToken:proof.challengeToken,confirm:'delete-account'})).status).toBe(503);
    expect((await env.DB.prepare('SELECT * FROM purchases').all()).results).toHaveLength(1);
  } finally {await env.DB.prepare('DROP TRIGGER fail_delete').run();}
});
it('deletion during scheduled reconciliation cannot recreate purchase rows',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase'); vi.restoreAllMocks();
  await env.DB.prepare('UPDATE purchases SET next_check=0').run();
  const proof=await challenge(env,{principal,binding});
  const idToken=await new SignJWT({nonce:proof.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject('installation_subject_123').setIssuedAt().setExpirationTime('1h').sign(signing);
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url)=>{
    if(String(url).includes('oauth2')) return Response.json({access_token:'test',token_type:'Bearer'});
    expect((await req('/v1/account/delete',{idToken,challengeToken:proof.challengeToken,confirm:'delete-account'})).status).toBe(200);
    return multipart(good());
  });
  await reconcile(env);
  for(const table of ['purchases','principals','purchase_locks']) expect((await env.DB.prepare('SELECT * FROM '+table).all()).results).toHaveLength(0);
});
it('deletion rejects absent confirmation, wrong Google identity, login proof and stale proof',async()=>{
  const proof=await challenge(env,{principal,binding});
  async function token(sub:string) { return new SignJWT({nonce:proof.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(signing); }
  expect((await req('/v1/account/deletion/challenge',{})).status).toBe(401);
  expect((await req('/v1/account/delete',{idToken:await token('installation_subject_123'),challengeToken:proof.challengeToken})).status).toBe(400);
  expect((await req('/v1/account/delete',{idToken:await token('other'),challengeToken:proof.challengeToken,confirm:'delete-account'})).status).toBe(401);
  expect((await req('/v1/account/delete',{...await assertion(),confirm:'delete-account'})).status).toBe(401);
  const data={idToken:await token('installation_subject_123'),challengeToken:proof.challengeToken,confirm:'delete-account'};
  vi.useFakeTimers(); vi.setSystemTime(Date.now()+301000);
  try {expect((await req('/v1/account/delete',data)).status).toBe(401);} finally {vi.useRealTimers();}
  expect((await env.DB.prepare('SELECT * FROM principals').all()).results).toHaveLength(1);
});
it('in-flight verification cannot recreate a deleted account even after re-registration',async()=>{
  const proof=await challenge(env,{principal,binding});
  const idToken=await new SignJWT({nonce:proof.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject('installation_subject_123').setIssuedAt().setExpirationTime('1h').sign(signing);
  const purchase=good();
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{
    expect((await req('/v1/account/delete',{idToken,challengeToken:proof.challengeToken,confirm:'delete-account'})).status).toBe(200);
    await bootstrap(await assertion(),env);
    return multipart(purchase);
  });
  await expect(verify(env,principal,'secret-purchase','access')).rejects.toMatchObject({status:409});
  expect((await env.DB.prepare('SELECT * FROM purchases').all()).results).toHaveLength(0);
});
it('fresh Google deletion deletes only its binding and retries without a tombstone',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase'); vi.restoreAllMocks();
  const bearer=await session(env,principal);
  await budget(env,'api:'+principal,20); await budget(env,'google:'+principal,5);
  const other=await bootstrap(await assertion('other-account'),env);
  const c=await req('/v1/account/deletion/challenge',{},bearer);
  expect(c.status).toBe(200);
  const proof=await c.json() as any;
  const idToken=await new SignJWT({nonce:proof.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject('installation_subject_123').setIssuedAt().setExpirationTime('1h').sign(signing);
  const data={idToken,challengeToken:proof.challengeToken,confirm:'delete-account'};
  expect((await req('/v1/account/delete',data)).status).toBe(200);
  expect((await req('/v1/account/delete',data)).status).toBe(200);
  for(const table of ['purchases','purchase_locks','rate_buckets']) expect((await env.DB.prepare('SELECT * FROM '+table).all()).results).toHaveLength(0);
  expect(await env.DB.prepare('SELECT * FROM principals WHERE id=?').bind(principal).first()).toBeNull();
  expect((await env.DB.prepare('SELECT * FROM bootstrap_nonces WHERE principal_id=?').bind(principal).all()).results).toHaveLength(0);
  expect((await req('/v1/entitlement',undefined,other.sessionToken)).status).toBe(200);
  expect((await req('/v1/entitlement',undefined,bearer)).status).toBe(401);
  const replacement=await bootstrap(await assertion(),env);
  expect(replacement.obfuscatedAccountId).not.toBe(binding);
  expect((await req('/v1/entitlement',undefined,bearer)).status).toBe(401);
  expect((await req('/v1/account/delete',data)).status).toBe(200);
  expect((await env.DB.prepare('SELECT * FROM principals').all()).results).toHaveLength(2);
});
it('accepts only trusted signed bootstrap, prevents replay and keeps binding stable',async()=>{const a=await assertion();const s=await bootstrap(a,env);expect(s.obfuscatedAccountId).toBe(binding);await expect(bootstrap(a,env)).rejects.toMatchObject({status:401});await expect(bootstrap('unsigned',env)).rejects.toMatchObject({status:401});});
it('rejects wrong issuer/audience, expired/future/stale tokens, subject and nonce mismatch',async()=>{
  for(const extra of [{iss:'evil'},{aud:'other.apps.googleusercontent.com'},{aud:[env.GOOGLE_OAUTH_WEB_CLIENT_ID,'other']},{exp:1},{iat:now()+60},{iat:now()-400},{sub:''},{nonce:'wrong'},{nonce:undefined},{azp:'untrusted'}]) await expect(bootstrap(await assertion(undefined,extra),env)).rejects.toMatchObject({status:401});
});
it('canonical Google issuer restores same binding; concurrent nonce redemption has one winner',async()=>{
  const a=await assertion(undefined,{iss:'accounts.google.com'});
  const results=await Promise.allSettled([bootstrap(a,env),bootstrap(a,env)]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect((results.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<any>).value.obfuscatedAccountId).toBe(binding);
});
it('rejects challenge substitution, tampering, expiration and disabled account',async()=>{
  const a=await assertion();const b=await challenge(env);
  await expect(googleBootstrap(a.idToken,b.challengeToken,env)).rejects.toMatchObject({status:401});
  await expect(googleBootstrap(a.idToken,a.challengeToken+'x',env)).rejects.toMatchObject({status:401});
  vi.useFakeTimers();vi.setSystemTime(Date.now()+301000);
  try {await expect(bootstrap(a,env)).rejects.toMatchObject({status:401});} finally {vi.useRealTimers();}
  await env.DB.prepare('UPDATE principals SET enabled=0').run();
  await expect(bootstrap(await assertion(),env)).rejects.toMatchObject({status:401});
});
it('HTTP challenge/session contract rejects arbitrary principal and missing audience',async()=>{
  const c=await req('/v1/session/challenge',{});expect(c.status).toBe(200);
  const proof=await c.json() as any;
  const idToken=await new SignJWT({nonce:proof.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject('installation_subject_123').setIssuedAt().setExpirationTime('1h').sign(signing);
  const login=await req('/v1/session',{idToken,challengeToken:proof.challengeToken});expect(login.status).toBe(200);expect((await login.json() as any).obfuscatedAccountId).toBe(binding);
  expect((await req('/v1/session',{idToken,challengeToken:proof.challengeToken})).status).toBe(401);
  expect((await req('/v1/session',{principalId:'attacker'})).status).toBe(400);
  const r=await worker.fetch(new Request('https://billing.test/v1/entitlement'),{...env,GOOGLE_OAUTH_WEB_CLIENT_ID:''});expect(r.status).toBe(503);expect(await r.json()).toEqual({error:'google_identity_not_configured'});
});
it('rejects forged Google signatures and untrusted JWKS headers',async()=>{
  const c=await challenge(env);const rogue=await generateKeyPair('RS256');
  const token=await new SignJWT({nonce:c.nonce}).setProtectedHeader({alg:'RS256',kid:'test-google',jku:'https://attacker.invalid/keys'}).setIssuer(GOOGLE_ISSUER).setAudience(env.GOOGLE_OAUTH_WEB_CLIENT_ID).setSubject('attacker').setIssuedAt().setExpirationTime('1h').sign(rogue.privateKey);
  const spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('unexpected_network'));
  await expect(googleBootstrap(token,c.challengeToken,env)).rejects.toMatchObject({status:401});expect(spy).not.toHaveBeenCalled();
});
it('unauthenticated client cannot invoke Google; JWT tampering denied',async()=>{const spy=mockGoogle();expect((await req('/v1/purchases/verify',{purchaseToken:'secret-purchase',productId:env.PRODUCT_ID})).status).toBe(401);expect((await req('/v1/entitlement',undefined,(await session(env,principal))+'x')).status).toBe(401);expect(spy).not.toHaveBeenCalled();});
it('validates SKU, quantity, order, binding, refunds, pending, consumption, test and rental',()=>{expect(validatePurchase(good(),env,binding).active).toBe(true);for(const patch of [{orderId:''},{obfuscatedExternalAccountId:'wrong'},{testPurchaseContext:{}},{purchaseStateContext:{purchaseState:'PENDING'}},{purchaseStateContext:{purchaseState:'CANCELLED'}}])expect(validatePurchase({...good(),...patch},env,binding).active).toBe(false);for(const patch of [{quantity:2},{refundableQuantity:0},{consumptionState:'CONSUMPTION_STATE_CONSUMED'},{rentOfferDetails:{}}]){const p=good();Object.assign(p.productLineItem[0]!.productOfferDetails,patch);expect(validatePurchase(p,env,binding).active).toBe(false);}const p=good();p.productLineItem[0]!.productId='other';expect(validatePurchase(p,env,binding).active).toBe(false);});
it('signs OAuth JWT with exact Google audience and scope',async()=>{vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{expect(String(url)).toBe('https://oauth2.googleapis.com/token');const params=new URLSearchParams(String(init?.body));const {payload}=await jwtVerify(params.get('assertion')!,publicKey,{audience:String(url),issuer:env.GOOGLE_CLIENT_EMAIL});expect(payload.scope).toBe('https://www.googleapis.com/auth/androidpublisher');return Response.json({access_token:'test',token_type:'Bearer'});});expect(await googleAccess(env)).toBe('test');});
it('binds exact package in nested request body without token in network URL',async()=>{const spy=mockGoogle();await googlePurchase(env,'secret-purchase','test');expect(String(spy.mock.calls[0]![1]?.body)).toContain('/applications/com.toris.tokenfront.tokenfront/purchases/productsv2/tokens/secret-purchase');});
it('persists before responding, encrypts token, idempotent restore, disallows transfer',async()=>{mockGoogle();expect(await verify(env,principal,'secret-purchase')).toBe(true);expect(await verify(env,principal,'secret-purchase')).toBe(true);const rows=await env.DB.prepare('SELECT * FROM purchases').all();expect(rows.results).toHaveLength(1);expect(JSON.stringify(rows)).not.toContain('secret-purchase');expect((await entitlement(env,principal)).removeAds).toBe(true);await bootstrap(await assertion('different_installation_456'),env);const other=await hash(GOOGLE_ISSUER+'\ndifferent_installation_456');await expect(verify(env,other,'secret-purchase')).rejects.toMatchObject({status:409});});
it('serializes concurrent checks with D1 uniqueness and rejects duplicate order reuse',async()=>{mockGoogle();const results=await Promise.allSettled([verify(env,principal,'secret-purchase'),verify(env,principal,'secret-purchase')]);expect(results.some(r=>r.status==='fulfilled')).toBe(true);expect((await env.DB.prepare('SELECT * FROM purchases').all()).results).toHaveLength(1);await expect(verify(env,principal,'different-token')).rejects.toThrow();});
it('stale lock holder cannot write after lease reassignment',async()=>{vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{await env.DB.prepare('UPDATE purchase_locks SET lease=?').bind('replacement').run();return multipart(good());});await expect(verify(env,principal,'secret-purchase','access')).rejects.toMatchObject({status:409});expect((await entitlement(env,principal)).removeAds).toBe(false);});
it('scheduled authenticated checks revoke refunds and freshness fails closed',async()=>{const spy=mockGoogle();await verify(env,principal,'secret-purchase');await env.DB.prepare('UPDATE purchases SET next_check=0').run();spy.mockRestore();mockGoogle({...good(),purchaseStateContext:{purchaseState:'CANCELLED'}});await reconcile(env);expect((await entitlement(env,principal)).removeAds).toBe(false);});
it('reconcile marks terminal purchases terminal_status and excludes them from future reconciliation',async()=>{
  mockGoogle();
  await verify(env,principal,'secret-purchase');
  await env.DB.prepare('UPDATE purchases SET next_check=0').run();
  vi.restoreAllMocks();
  mockGoogle({...good(),purchaseStateContext:{purchaseState:'CANCELLED'}});
  await reconcile(env);
  const row = await env.DB.prepare('SELECT active, terminal_status, next_check FROM purchases WHERE principal_id=?').bind(principal).first<{active:number;terminal_status:string;next_check:number}>();
  expect(row?.active).toBe(0);
  expect(row?.terminal_status).toBe('cancelled');
  expect(row?.next_check).toBe(2147483647);
  await env.DB.prepare('UPDATE purchases SET next_check=0').run();
  vi.restoreAllMocks();
  const spy = mockGoogle();
  await reconcile(env);
  expect(spy).not.toHaveBeenCalled();
});
it('scheduled verification shares daily Google budget and preserves due backlog when exhausted',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase');
  await env.DB.prepare('UPDATE purchases SET next_check=0').run();
  await env.DB.prepare('INSERT INTO rate_buckets(key,count,expires_at) VALUES (?,500,?)').bind('google-global:'+Math.floor(now()/86400),now()+86400).run();
  vi.restoreAllMocks(); const spy=mockGoogle();
  await reconcile(env);
  expect(spy).not.toHaveBeenCalled();
  expect((await env.DB.prepare('SELECT next_check FROM purchases').first<{next_check:number}>())?.next_check).toBe(0);
});
it('outage does not extend freshness; 404 retries; errors are redacted',async()=>{mockGoogle();await verify(env,principal,'secret-purchase');await env.DB.prepare('UPDATE purchases SET verified_at=1,next_check=0').run();vi.restoreAllMocks();vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('secret-purchase PRIVATE KEY'));await worker.scheduled({} as ScheduledController,env);expect((await entitlement(env,principal)).removeAds).toBe(false);const r=await req('/v1/purchases/verify',{productId:env.PRODUCT_ID,purchaseToken:'secret-purchase'},await session(env,principal));expect(await r.text()).not.toMatch(/secret-purchase|PRIVATE KEY/);vi.restoreAllMocks();mockGoogle({},404);await expect(verify(env,principal,'secret-purchase')).rejects.toMatchObject({status:503});});
it('wrong account cannot reserve an unclaimed token',async()=>{const p=good();p.obfuscatedExternalAccountId='wrong';const spy=mockGoogle(p);expect(await verify(env,principal,'secret-purchase')).toBe(false);expect((await env.DB.prepare('SELECT * FROM purchases').all()).results).toHaveLength(0);spy.mockRestore();mockGoogle();expect(await verify(env,principal,'secret-purchase')).toBe(true);});
it('rejects malformed upstream and authentication failures without granting',async()=>{for(const response of [new Response('bad',{headers:{'content-type':'multipart/mixed; boundary=x'}}),multipart({},403)]) {vi.spyOn(globalThis,'fetch').mockResolvedValue(response);await expect(verify(env,principal,'secret-purchase','access')).rejects.toThrow();vi.restoreAllMocks();}expect((await entitlement(env,principal)).removeAds).toBe(false);});
it.each([404,410])('unknown inner %i preserves verification and reconciliation recovers',async(status)=>{
  mockGoogle(); await verify(env,principal,'secret-purchase');
  for (const payload of ['','{}','{"error":{"errors":[{"reason":"unknown"}]}}','{broken','<html>gateway error</html>']) {
    await env.DB.prepare('UPDATE purchases SET verified_at=1,next_check=0').run();
    vi.restoreAllMocks();
    vi.spyOn(globalThis,'fetch').mockImplementation(async(url)=>String(url).includes('oauth2')
      ? Response.json({access_token:'test',token_type:'Bearer'})
      : new Response(`--response\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 ${status} Error\r\nContent-Type: text/html\r\n\r\n${payload}\r\n--response--\r\n`,{headers:{'content-type':'multipart/mixed; boundary=response'}}));
    await expect(verify(env,principal,'secret-purchase','access')).rejects.toMatchObject({status:503});
    await reconcile(env);
    const row=await env.DB.prepare('SELECT active,verified_at,terminal_status,next_check FROM purchases').first<any>();
    expect(row).toMatchObject({active:1,verified_at:1,terminal_status:'none'});
    expect(row.next_check).toBeGreaterThan(now());
    // Interactive retries also cannot overwrite an existing terminal decision.
    await env.DB.prepare("UPDATE purchases SET active=0,terminal_status='refunded'").run();
    await expect(verify(env,principal,'secret-purchase','access')).rejects.toMatchObject({status:503});
    expect(await env.DB.prepare('SELECT active,verified_at,terminal_status FROM purchases').first()).toEqual({active:0,verified_at:1,terminal_status:'refunded'});
    await env.DB.prepare("UPDATE purchases SET active=1,terminal_status='none'").run();
    vi.restoreAllMocks(); mockGoogle();
    await env.DB.prepare('UPDATE purchases SET next_check=0').run();
    await reconcile(env);
    expect((await entitlement(env,principal)).status).toBe('active');
  }
},20000);
it('null upstream is not a documented terminal reason; refunds remain terminal',async()=>{
  expect(()=>validatePurchase(null,env,binding)).toThrow();
  const p=good(); p.productLineItem[0]!.productOfferDetails.refundableQuantity=0;
  expect(validatePurchase(p,env,binding).terminal).toBe('refunded');
  expect(validatePurchase({...good(),purchaseStateContext:{purchaseState:'PENDING'}},env,binding).terminal).toBeUndefined();
});
it('a pending observation cannot declare a definitive revocation',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase');
  vi.restoreAllMocks(); mockGoogle({...good(),purchaseStateContext:{purchaseState:'PENDING'}});
  await verify(env,principal,'secret-purchase');
  expect((await entitlement(env,principal)).status).toBe('stale');
});
it('fresh active purchase wins over a different terminal purchase for same account',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase');
  await env.DB.prepare("INSERT INTO purchases(token_hash,principal_id,product_id,token_cipher,active,verified_at,terminal_status) VALUES ('other',?,?,?,0,?,'refunded')").bind(principal,env.PRODUCT_ID,'unused',now()+1).run();
  expect((await entitlement(env,principal)).status).toBe('active');
});
it('GET does not renew signed expiry without fresh Google verification',async()=>{
  mockGoogle(); await verify(env,principal,'secret-purchase');
  const first=await entitlement(env,principal);
  vi.useFakeTimers();vi.setSystemTime(Date.now()+600000);
  try { const second=await entitlement(env,principal);expect(second.validUntil).toBe(first.validUntil); } finally { vi.useRealTimers(); }
});
it('offline entitlement cannot authenticate as API bearer',async()=>{
  mockGoogle();await verify(env,principal,'secret-purchase');
  const grant=await entitlement(env,principal);
  expect((await req('/v1/entitlement',undefined,grant.entitlementToken!)).status).toBe(401);
});
it('AES-GCM is bound to purchase hash',async()=>{const c=await crypt(env,'a','secret');expect(await crypt(env,'a',c,true)).toBe('secret');await expect(crypt(env,'b',c,true)).rejects.toThrow();});
it('D1 budget is race safe',async()=>{const results=await Promise.allSettled(Array.from({length:8},()=>budget(env,'test',3)));expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(3);});
it('bounds body, rejects extra fields/query and wrong product before Google',async()=>{const spy=mockGoogle();const auth=await session(env,principal);expect((await req('/v1/purchases/verify',{productId:'wrong',purchaseToken:'secret'},auth)).status).toBe(400);expect((await req('/v1/purchases/verify',{productId:env.PRODUCT_ID,purchaseToken:'x'.repeat(9000)},auth)).status).toBe(413);expect((await req('/v1/purchases/verify',{principalId:'self',productId:env.PRODUCT_ID},auth)).status).toBe(400);expect((await req('/v1/entitlement?token=secret',undefined,auth)).status).toBe(400);expect(spy).not.toHaveBeenCalled();});
it('kill switch and edge rate limiting fail closed',async()=>{const r=new Request('https://billing.test/v1/entitlement');expect((await worker.fetch(r,{...env,BILLING_ENABLED:'false'})).status).toBe(503);expect((await worker.fetch(r,{...env,EDGE_LIMIT:{limit:async()=>({success:false})}})).status).toBe(429);});
it('entitlement returns distinct active, revoked, and stale states with signed token only on active fresh verified_at',async()=>{
  mockGoogle();
  const verifyRes = await verify(env,principal,'secret-purchase');
  expect(verifyRes).toBe(true);
  const entActive = await entitlement(env,principal);
  expect(entActive.status).toBe('active');
  expect(entActive.removeAds).toBe(true);
  expect(typeof entActive.entitlementToken).toBe('string');
  const {payload} = await jwtVerify(entActive.entitlementToken!,publicKey,{
    issuer: 'tokenfront-billing',
    audience: 'com.toris.tokenfront.tokenfront',
    algorithms: ['RS256']
  });
  expect(payload.typ).toBe('tokenfront-entitlement+jwt');
  expect(payload.sub).toBe(binding);
  expect(payload.sku).toBe(env.PRODUCT_ID);
  expect(payload.package).toBe(env.PACKAGE_NAME);
  expect(payload.exp! - payload.iat!).toBe(30 * 86400);

  // Age past 1h freshness: status must become 'stale', removeAds=false, NO signed token!
  await env.DB.prepare('UPDATE purchases SET verified_at=?').bind(now() - 3700).run();
  const entStale = await entitlement(env,principal);
  expect(entStale.status).toBe('stale');
  expect(entStale.removeAds).toBe(false);
  expect(entStale.entitlementToken).toBeNull();

  // Terminal refund: status becomes 'revoked'
  await env.DB.prepare('UPDATE purchases SET active=0, terminal_status=?').bind('refunded').run();
  const entRevoked = await entitlement(env,principal);
  expect(entRevoked.status).toBe('revoked');
  expect(entRevoked.removeAds).toBe(false);
  expect(entRevoked.entitlementToken).toBeNull();
});
