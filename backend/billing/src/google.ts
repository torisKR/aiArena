import { importPKCS8, SignJWT } from 'jose';
import { Fault, boundedText, object, now } from './security';
const OAUTH = 'https://oauth2.googleapis.com/token';
export async function googleAccess(env: Env): Promise<string> {
  const assertion = await new SignJWT({scope:'https://www.googleapis.com/auth/androidpublisher'})
    .setProtectedHeader({alg:'RS256',typ:'JWT'}).setIssuer(env.GOOGLE_CLIENT_EMAIL).setAudience(OAUTH)
    .setIssuedAt().setExpirationTime(now()+300).sign(await importPKCS8(env.GOOGLE_PRIVATE_KEY_PEM,'RS256'));
  const response = await fetch(OAUTH,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
  if (!response.ok) { await response.body?.cancel(); throw new Fault(503,'google_unavailable'); }
  const data = object(JSON.parse(await boundedText(response.body,16384)));
  if (typeof data.access_token !== 'string' || data.token_type !== 'Bearer') throw new Fault(503,'google_unavailable');
  return data.access_token;
}
// Publisher discovery advertises batchPath="batch". A single batch subrequest keeps
// the token out of the actual fetch URL (Google's documented GET requires it in its path).
// The nested HTTP path is sensitive request BODY data: never trace request bodies.
export async function googlePurchase(env: Env, token: string, access: string): Promise<unknown> {
  const boundary = 'request_' + crypto.randomUUID();
  const path = `/androidpublisher/v3/applications/${encodeURIComponent(env.PACKAGE_NAME)}/purchases/productsv2/tokens/${encodeURIComponent(token)}`;
  const requestBody = `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <purchase>\r\n\r\nGET ${path} HTTP/1.1\r\nAccept: application/json\r\n\r\n--${boundary}--\r\n`;
  const response = await fetch('https://androidpublisher.googleapis.com/batch',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{authorization:`Bearer ${access}`,'content-type':`multipart/mixed; boundary=${boundary}`},body:requestBody});
  if (!response.ok) { await response.body?.cancel(); throw new Fault(503,'google_unavailable'); }
  const contentType = response.headers.get('content-type') || '';
  const match = /boundary="?([A-Za-z0-9_.=-]{1,200})"?/.exec(contentType);
  if (!contentType.startsWith('multipart/mixed') || !match) throw new Fault(503,'google_unavailable');
  const raw = await boundedText(response.body,32768);
  const parts = raw.split('--'+match[1]).filter(p => p.includes('Content-Type: application/http') || p.includes('content-type: application/http'));
  if (parts.length !== 1) throw new Fault(503,'google_unavailable');
  const part = parts[0]!; const status = /HTTP\/1\.[01] (\d{3})[^\r\n]*\r\n/.exec(part);
  if (!status) throw new Fault(503,'google_unavailable');
  // HTTP absence alone is not documented proof of product revocation.
  // Unknown 404/410 (including gateway HTML) must remain retryable.
  if (status[1] !== '200') throw new Fault(503,'google_unavailable');
  const start = part.indexOf('\r\n\r\n', part.indexOf(status[0]));
  if (start < 0) throw new Fault(503,'google_unavailable');
  return JSON.parse(part.slice(start+4).trim());
}
export function validatePurchase(value: unknown, env: Env, binding: string): {active:boolean;orderId:string|null;terminal?:'cancelled'|'refunded'|'invalid'} {
  // Null/malformed bodies are not evidence of revocation.
  if (value === null) throw new Fault(503,'google_unavailable');
  const p = object(value);
  const state = object(p.purchaseStateContext).purchaseState;
  if (state === 'CANCELLED') return {active:false,orderId:null,terminal:'cancelled'};
  if (state === 'PENDING') return {active:false,orderId:null};
  if (state !== 'PURCHASED') throw new Fault(503,'google_unavailable');
  if (!Array.isArray(p.productLineItem) || p.productLineItem.length !== 1) return {active:false,orderId:null};
  const line = object(p.productLineItem[0]); const offer = object(line.productOfferDetails);
  if (offer.refundableQuantity === 0) return {active:false,orderId:null,terminal:'refunded'};
  const active = line.productId === env.PRODUCT_ID && p.obfuscatedExternalAccountId === binding &&
    offer.quantity === 1 && offer.refundableQuantity === 1 &&
    offer.consumptionState === 'CONSUMPTION_STATE_YET_TO_BE_CONSUMED' &&
    !offer.rentOfferDetails && !offer.preorderOfferDetails &&
    (p.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING' || p.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED') &&
    (!p.testPurchaseContext || String(env.ALLOW_TEST_PURCHASES) === 'true') &&
    typeof p.orderId === 'string' && /^GPA\.\d{4}-\d{4}-\d{4}-\d{5}$/.test(p.orderId) &&
    typeof p.purchaseCompletionTime === 'string' && Number.isFinite(Date.parse(p.purchaseCompletionTime)) && Date.parse(p.purchaseCompletionTime) <= Date.now()+60000;
  return {active,orderId:active ? p.orderId as string : null};
}
