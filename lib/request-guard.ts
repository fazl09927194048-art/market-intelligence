import { isIP } from 'node:net';

type Bucket={windowStart:number;count:number};
const buckets=new Map<string,Bucket>();
const WINDOW_MS=60_000;
const MAX_KEYS=5000;

/**
 * Render routes inbound web-service traffic through Cloudflare. Only use the
 * single-address CF-Connecting-IP header when that deployment trust is
 * explicitly enabled; never trust caller-controlled X-Forwarded-For/X-Real-IP.
 */
export function trustedClientIp(request:Pick<Request,'headers'>):string|null {
  if(process.env.TRUST_PROXY_HEADERS!=='true') return null;
  const candidate=request.headers.get('cf-connecting-ip')?.trim();
  return candidate && isIP(candidate)!==0 ? candidate.toLowerCase() : null;
}

function clientKey(request:Request,scope:string){
  const address=trustedClientIp(request);
  return address ? `${scope}:${address}` : `${scope}:untrusted-proxy-disabled`;
}

export function consumeRateLimit(request:Request,scope:string,limit:number){
  const now=Date.now();
  const key=clientKey(request,scope);
  if(!Number.isSafeInteger(limit)||limit<1) throw new Error('Rate-limit maximum must be a positive safe integer.');
  const current=buckets.get(key);
  if(!current||now-current.windowStart>=WINDOW_MS){
    if(!current&&buckets.size>=MAX_KEYS){
      // Enforce a hard memory bound even if an attacker rotates forwarded-IP headers.
      for(const [candidate,bucket] of buckets){
        if(now-bucket.windowStart>=WINDOW_MS) buckets.delete(candidate);
      }
      while(buckets.size>=MAX_KEYS){
        const oldestKey=buckets.keys().next().value as string|undefined;
        if(oldestKey===undefined) break;
        buckets.delete(oldestKey);
      }
    }
    buckets.set(key,{windowStart:now,count:1});
  }else{
    current.count+=1;
    if(current.count>limit){
      const retryAfter=Math.max(1,Math.ceil((WINDOW_MS-(now-current.windowStart))/1000));
      return {allowed:false,retryAfter};
    }
  }
  return {allowed:true,retryAfter:0};
}

export function tooLarge(request:Request,maxBytes:number){
  const length=Number(request.headers.get('content-length'));
  return Number.isFinite(length)&&length>maxBytes;
}

export type BoundedJsonBody<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 413; error: string };

/** Reads request JSON with an actual streaming byte cap, even without Content-Length. */
export async function readBoundedJsonBody<T = unknown>(request: Request, maxBytes: number): Promise<BoundedJsonBody<T>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('A positive safe request body limit is required.');
  }
  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, status: 400, error: 'Invalid Content-Length header.' };
    }
    if (parsedLength > maxBytes) {
      return { ok: false, status: 413, error: 'Request body is too large.' };
    }
  }
  if (!request.body) return { ok: false, status: 400, error: 'Request body is required.' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413, error: 'Request body is too large.' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: 'Request body could not be read.' };
  }
  try {
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const value = JSON.parse(new TextDecoder().decode(bytes)) as T;
    return { ok: true, value };
  } catch {
    return { ok: false, status: 400, error: 'Request body must contain valid JSON.' };
  }
}


export type BoundedTextBody =
  | { ok: true; value: string }
  | { ok: false; status: 400 | 413; error: string };

/** Reads raw request text with a streaming byte cap, for signed webhook payloads. */
export async function readBoundedTextBody(request: Request, maxBytes: number): Promise<BoundedTextBody> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('A positive safe request body limit is required.');
  }
  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, status: 400, error: 'Invalid Content-Length header.' };
    }
    if (parsedLength > maxBytes) return { ok: false, status: 413, error: 'Request body is too large.' };
  }
  if (!request.body) return { ok: false, status: 400, error: 'Request body is required.' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413, error: 'Request body is too large.' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: 'Request body could not be read.' };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, status: 400, error: 'Request body must be valid UTF-8.' };
  }
}
