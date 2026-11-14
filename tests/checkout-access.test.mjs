import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { hkdfSync, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';

const ID = 'a1111111-2222-4333-8444-555555555555';
const OTHER = 'b1111111-2222-4333-8444-555555555555';
const KEY = Buffer.alloc(32, 73).toString('base64');
const NOW = 1800000000000;
function access({ key = KEY, mode = 'test', now = NOW } = {}) {
  const clock = { now };
  class Clock extends Date { static now() { return clock.now; } }
  const env = { NODE_ENV: mode, TICKET_CLAIM_ENCRYPTION_KEY: key };
  const loaded = loadTsModule('lib/checkout-access.ts', {
    'server-only': {},
    'node:crypto': { hkdfSync, createHmac, randomBytes, timingSafeEqual },
  }, { Buffer, process: { env }, Date: Clock });
  return { ...loaded.module, env, clock };
}

test('checkout capability roundtrips with server-only host cookie and isolated per-order proof', () => {
  const api = access();
  assert.equal(api.assertCheckoutAccessConfigured(), undefined);
  const cookie = api.createCheckoutAccess(ID);
  assert.equal(cookie.name, '__Host-nod-order-' + ID);
  assert.equal(api.checkoutCookieName(ID), cookie.name);
  assert.deepEqual(JSON.parse(JSON.stringify(cookie.options)), {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 86400,
  });
  assert.equal(api.verifyCheckoutAccess(ID, cookie.value), true);
  assert.equal(api.verifyCheckoutAccess(OTHER, cookie.value), false);
  assert.notEqual(api.createCheckoutAccess(ID).value, cookie.value);
  assert.equal(cookie.value.includes(KEY), false);
});

test('proof expires at 24 hours and fails closed for future issuance and bad clocks', () => {
  const api = access();
  const token = api.createCheckoutAccess(ID).value;
  api.clock.now = NOW + 86400000 - 1000;
  assert.equal(api.verifyCheckoutAccess(ID, token), true);
  for (const now of [NOW + 86400000, NOW - 1000, NaN, Infinity, -1000]) {
    api.clock.now = now;
    assert.equal(api.verifyCheckoutAccess(ID, token), false, String(now));
  }
  assert.throws(() => api.createCheckoutAccess(ID));
});

for (const key of [null, '', 'not-base64', Buffer.alloc(31).toString('base64'), Buffer.alloc(33).toString('base64'), KEY+'\n']) test('invalid or absent root key cannot sign or verify', () => {
  const good=access().createCheckoutAccess(ID).value;
  const api=access({key});
  assert.throws(()=>api.assertCheckoutAccessConfigured());
  assert.throws(()=>api.createCheckoutAccess(ID));
  assert.equal(api.verifyCheckoutAccess(ID,good),false);
});

test('capability rejects noncanonical signatures, oversized input and malformed identifiers',()=>{
  const api=access(), value=api.createCheckoutAccess(ID).value;
  assert.equal(api.verifyCheckoutAccess(ID,value+'!'),false);
  assert.equal(api.verifyCheckoutAccess(ID,value+'='.repeat(1024)),false);
  for(const id of ['', 'bad', `${ID}\r\nforged`, null]) {
    assert.equal(api.verifyCheckoutAccess(id,value),false);
    assert.throws(()=>api.createCheckoutAccess(id));
  }
});

test('even correctly signed noncanonical/versioned/nonce payloads fail the protocol contract',()=>{
 const api=access();const key=hkdfSync('sha256',Buffer.from(KEY,'base64'),'nod:checkout-access:hkdf:v1','nod:checkout-receipt:v1',32);
 const iat=Math.floor(NOW/1000),exp=iat+86400,nonce=randomBytes(32).toString('base64url');
 for(const payload of [`v2.${iat}.${exp}.${nonce}`,`v1.0${iat}.${exp}.${nonce}`,`v1.${iat}.${exp}.short`,`v1.${iat}.${exp}.${nonce}.extra`]) {
  const sig=createHmac('sha256',Buffer.from(key)).update(`nod:checkout-receipt:v1\n${ID}\n${payload}`).digest('base64url');
  assert.equal(api.verifyCheckoutAccess(ID,`${payload}.${sig}`),false,payload);
 }
});
