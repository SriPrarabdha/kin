#!/usr/bin/env node
/**
 * One-time Vonage setup for the demo calls. Needs VONAGE_API_KEY and VONAGE_API_SECRET in .env; then:
 *   1. creates a Voice application (Vonage generates its RSA key; the private key is stored base64 in .env),
 *   2. reuses an owned number or buys one with voice capability and links it to the application,
 *   3. writes VONAGE_APPLICATION_ID, VONAGE_PRIVATE_KEY and VONAGE_FROM_NUMBER to .env.
 * Idempotent: values already in .env are kept. Prints no secrets.
 *   node infra/vonage-setup.mjs [--countries US,GB]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ENV = resolve(process.env.KIN_ENV_FILE ?? '.env');
const args = process.argv.slice(2);
const countries = (args[args.indexOf('--countries') + 1] && args.includes('--countries') ? args[args.indexOf('--countries') + 1] : 'US,GB').split(',');

function readEnv() {
  const out = {};
  for (const line of readFileSync(ENV, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}
function setEnv(key, value) {
  let text = readFileSync(ENV, 'utf8');
  const re = new RegExp(`^${key}=.*$`, 'm');
  text = re.test(text) ? text.replace(re, `${key}=${value}`) : `${text.replace(/\n?$/, '\n')}${key}=${value}\n`;
  writeFileSync(ENV, text);
}

const env = readEnv();
const key = env.VONAGE_API_KEY;
const secret = env.VONAGE_API_SECRET;
if (!key || !secret) {
  console.error('Put VONAGE_API_KEY and VONAGE_API_SECRET in .env first (Vonage API dashboard home page).');
  process.exit(1);
}
const basic = `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
const q = (o) => new URLSearchParams({ api_key: key, api_secret: secret, ...o }).toString();

async function json(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

// 0. Credentials and balance.
{
  const r = await fetch(`https://rest.nexmo.com/account/get-balance?${q({})}`);
  const b = await json(r);
  if (!r.ok) {
    console.error('Vonage rejected the API key/secret:', r.status, b['error-code-label'] ?? b.title ?? b.raw ?? '');
    process.exit(1);
  }
  console.log(`account ok, balance ${Number(b.value).toFixed(2)} (EUR/USD per account currency)`);
}

// 1. Application.
let appId = env.VONAGE_APPLICATION_ID;
if (!appId || !env.VONAGE_PRIVATE_KEY) {
  const r = await fetch('https://api.nexmo.com/v2/applications', {
    method: 'POST',
    headers: { Authorization: basic, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `Kin demo calls ${new Date().toISOString().slice(0, 10)}`,
      // Every call carries its own answer/event URLs on the current tunnel host; these are only for inbound calls.
      capabilities: { voice: { webhooks: { answer_url: { address: 'https://example.com/voice/answer', http_method: 'POST' }, event_url: { address: 'https://example.com/voice/hangup', http_method: 'POST' } } } },
    }),
  });
  const a = await json(r);
  if (!r.ok || !a.id || !a.keys?.private_key) {
    console.error('could not create the Vonage application:', r.status, a.title ?? '', a.detail ?? '', a.raw ?? '');
    process.exit(1);
  }
  appId = a.id;
  setEnv('VONAGE_APPLICATION_ID', appId);
  setEnv('VONAGE_PRIVATE_KEY', Buffer.from(a.keys.private_key).toString('base64'));
  console.log('created application', appId);
} else console.log('application already configured', appId);

// 2. Number.
let from = env.VONAGE_FROM_NUMBER;
if (!from) {
  const owned = await json(await fetch(`https://rest.nexmo.com/account/numbers?${q({ size: '10' })}`));
  const voice = (owned.numbers ?? []).find((n) => (n.features ?? []).includes('VOICE'));
  let country;
  if (voice) {
    from = voice.msisdn;
    country = voice.country;
    console.log('reusing owned number', from);
  } else {
    for (const c of countries) {
      const s = await json(await fetch(`https://rest.nexmo.com/number/search?${q({ country: c, features: 'VOICE', size: '5' })}`));
      const pick = (s.numbers ?? [])[0];
      if (!pick) {
        console.log(`no voice numbers offered in ${c}`, s['error-code-label'] ?? '');
        continue;
      }
      const b = await json(await fetch('https://rest.nexmo.com/number/buy', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: q({ country: c, msisdn: pick.msisdn }) }));
      if (String(b['error-code']) === '200') {
        from = pick.msisdn;
        country = c;
        console.log(`bought ${from} (${c}, ${pick.cost}/month)`);
        break;
      }
      console.log(`could not buy a ${c} number:`, b['error-code'], b['error-code-label'] ?? b.raw ?? '');
    }
  }
  if (!from) {
    console.error('No number available. Buy one in the dashboard (Numbers → Buy numbers) and re-run.');
    process.exit(2);
  }
  const u = await json(await fetch('https://rest.nexmo.com/number/update', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: q({ country, msisdn: from, app_id: appId }) }));
  console.log('linked number to application:', u['error-code-label'] ?? u['error-code'] ?? 'ok');
  setEnv('VONAGE_FROM_NUMBER', `+${from}`);
} else console.log('number already configured', from);

console.log('done: now run  docker compose up -d web voice');
