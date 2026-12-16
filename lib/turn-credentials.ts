import {createHmac} from 'node:crypto';

export type EphemeralTurnConfig={servers:Array<{urls:string[];username:string;credential:string}>;expiresAt:number};

/** Coturn REST API credentials: short-lived username plus HMAC-SHA1 shared-secret credential. */
export function createEphemeralTurnConfig(urls:string[],sharedSecret:string,subject:string,now=Date.now(),ttlSeconds=3600):EphemeralTurnConfig {
  if(typeof sharedSecret!=='string'||sharedSecret.length<32)throw new Error('TURN_SHARED_SECRET_MUST_BE_AT_LEAST_32_CHARACTERS');
  if(typeof subject!=='string'||!subject.trim()||subject.length>128)throw new Error('INVALID_TURN_SUBJECT');
  if(!Number.isFinite(now)||now<=0||!Number.isSafeInteger(ttlSeconds)||ttlSeconds<60||ttlSeconds>86400)throw new Error('INVALID_TURN_CREDENTIAL_LIFETIME');
  const safeUrls=urls.map(value=>value.trim()).filter(Boolean);
  if(!safeUrls.length||safeUrls.length>10||safeUrls.some(value=>!/^turns?:[^s@]+$/i.test(value)))throw new Error('INVALID_TURN_URLS');
  const expiresAt=Math.floor(now/1000)+ttlSeconds;
  const username=`${expiresAt}:${subject.trim()}`;
  const credential=createHmac('sha1',sharedSecret).update(username).digest('base64');
  return {servers:[{urls:safeUrls,username,credential}],expiresAt};
}
