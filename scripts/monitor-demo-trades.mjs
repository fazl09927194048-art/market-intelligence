const endpoint = process.env.DRO_DEMO_MONITOR_URL;
const secret = process.env.DRO_DEMO_MONITOR_SECRET;

if (!endpoint || !secret || secret.length < 32) {
  throw new Error('DRO_DEMO_MONITOR_URL and a 32+ character DRO_DEMO_MONITOR_SECRET are required');
}

const response = await fetch(endpoint, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${secret}`,
    'content-type': 'application/json',
  },
  signal: AbortSignal.timeout(55_000),
});

const body = await response.text();
if (!response.ok) {
  throw new Error(`DRO demo monitor failed (${response.status}): ${body.slice(0, 1000)}`);
}

let result;
try { result = JSON.parse(body); } catch { result = body; }
console.log(JSON.stringify({ completedAt: new Date().toISOString(), result }));
