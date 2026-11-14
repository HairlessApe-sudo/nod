import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const ID='30000000-0000-4000-8000-000000000001';
const env={NODE_ENV:'production',TICKET_CLAIM_ENCRYPTION_KEY:Buffer.alloc(32,17).toString('base64')};
function api(options={}) {return loadTsModule('lib/checkout-context.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env:{...env,...options}}}).module;}
test('pre-draft context uses a unique HttpOnly host cookie and creates a private scope',()=>{
 const a=api(),first=a.createCheckoutContext(),second=a.createCheckoutContext();
 assert.notEqual(first.contextId,second.contextId);assert.notEqual(first.name,second.name);
 assert.equal(first.options.httpOnly,true);assert.equal(first.options.secure,true);assert.equal(first.options.maxAge,86400);
 const scope=a.verifyCheckoutContext(first.contextId,first.value);assert.match(scope,/^[a-f0-9]{64}$/);
 assert.equal(a.verifyCheckoutContext(second.contextId,first.value),null);
 assert.equal(a.verifyCheckoutContext(first.contextId,first.value+'!'),null);
});
test('request hashes scope idempotency keys and reject caller-chosen hash substitutes',()=>{
 const a=api(),c=a.createCheckoutContext(),scope=a.verifyCheckoutContext(c.contextId,c.value);
 const one=a.checkoutRequestHashes(scope,ID,{eventId:ID,items:[],holders:[]});
 assert.deepEqual(JSON.parse(JSON.stringify(one)),JSON.parse(JSON.stringify(a.checkoutRequestHashes(scope,ID,{eventId:ID,items:[],holders:[]}))));
 assert.notEqual(one.payloadHash,a.checkoutRequestHashes(scope,ID,{eventId:ID,items:[1],holders:[]}).payloadHash);
 assert.notEqual(one.keyHash,a.checkoutRequestHashes('1'.repeat(64),ID,{}).keyHash);
 assert.throws(()=>a.checkoutRequestHashes(scope,'bad',{}));
});
test('missing context key fails closed and order receipts cannot authorize a context',()=>{
 assert.throws(()=>api({TICKET_CLAIM_ENCRYPTION_KEY:undefined}).createCheckoutContext());
 const order=loadTsModule('lib/checkout-access.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env}}).module.createCheckoutAccess(ID);
 assert.equal(api().verifyCheckoutContext(ID,order.value),null);
});
