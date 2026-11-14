import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visitorModule } from './helpers/visitor-module.mjs';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const ID='30000000-0000-4000-8000-000000000001', OTHER='30000000-0000-4000-8000-000000000002';
function fixture({proof=true,row,error=false,cookieId=ID}={}) {
 const calls=[];
 const access=loadTsModule('lib/checkout-access.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env:{NODE_ENV:'production',TICKET_CLAIM_ENCRYPTION_KEY:Buffer.alloc(32,73).toString('base64')}}}).module;
 const token=access.createCheckoutAccess(cookieId);
 const admin={from(table){calls.push({table});const q={select(fields){calls.push({fields});return q;},eq(...args){calls.push({filter:args});return q;},async maybeSingle(){return {data:row===undefined?{id:ID,status:'paid',order_number:123,total_cents:1200,currency:'EUR',inventory_state:'committed',customer_email:'PRIVATE@example.invalid',mollie_payment_id:'PRIVATE-PROVIDER',claimToken:'PRIVATE-TOKEN',participants:['PRIVATE-PLAYER']}:row,error:error?{message:'PRIVATE DIAGNOSTIC'}:null};}};return q;}};
 const {module}=visitorModule('app/checkout/success/page.tsx',{
  'server-only':{},'@/lib/supabase-admin':{supabaseAdmin:admin},'@/lib/checkout-access':access,
  'next/headers':{cookies:async()=>({get:name=>proof&&name===token.name?{value:token.value}:undefined})},
  'next/navigation':{redirect:location=>{throw new Error('REDIRECT:'+location);}},
 });
 return {calls,module,html:async(params={order:ID})=>renderToStaticMarkup(await module.default({searchParams:Promise.resolve(params)}))};
}
for(const params of [{},{order:''},{order:'bad'},{order:[ID]},{order:ID}])test('unauthorized/invalid confirmation is generic and performs no order lookup',async()=>{
 const f=fixture({proof:false});const html=await f.html(params);assert.match(html,/Order unavailable/);assert.equal(f.calls.length,0);assert.doesNotMatch(html,/PRIVATE|Order confirmed|customer_email/);
});
test('authorized confirmation projects a minimal paid summary without personal/provider/claim data',async()=>{
 const f=fixture();const html=await f.html();assert.match(html,/Order confirmed/);assert.match(html,/#123/);assert.match(html,/12\.00/);assert.doesNotMatch(html,/PRIVATE|customer_email|claimToken|mollie_payment_id|30000000/);
 assert.match(f.calls.find(c=>c.fields).fields,/order_number/);assert.doesNotMatch(f.calls.find(c=>c.fields).fields,/customer|payment|holder|claim/);
 assert.equal(f.module.dynamic,'force-dynamic');
});
for(const row of [null,{id:OTHER,status:'paid'}, {id:ID,status:'pending'}, {id:ID,status:'paid',order_number:1,total_cents:-1,currency:'EUR'}])test('missing/unpaid/mismatched/malformed orders use the same unavailable state',async()=>{
 const f=fixture({row});assert.match(await f.html(),/Order unavailable/);
});
test('proof belonging to another order cannot authorize the target',async()=>{
 const f=fixture({cookieId:OTHER});assert.match(await f.html(),/Order unavailable/);assert.equal(f.calls.length,0);
});
test('database failures do not reveal diagnostics',async()=>{
 const f=fixture({error:true});assert.doesNotMatch(await f.html(),/PRIVATE|Order confirmed/);
});
test('paid review state is recoverable without falsely declaring tickets fulfilled',async()=>{
 const f=fixture({row:{id:ID,status:'paid',order_number:123,total_cents:1200,currency:'EUR',inventory_state:'payment_review',inventory_review:{provider:'PRIVATE'}}});
 const html=await f.html();assert.match(html,/Payment requires review/);assert.match(html,/Do not pay again/);assert.doesNotMatch(html,/Order confirmed|PRIVATE/);
});

test('legacy claim query is redirected to a token-free local confirmation URL',async()=>{
 const f=fixture();await assert.rejects(f.html({order:ID,claim:'PRIVATE-TOKEN',claimExpiresAt:'PRIVATE'}),{message:'REDIRECT:/checkout/success?order='+ID});assert.equal(f.calls.length,0);
});
test('confirmation privacy metadata disallows indexing and referrers',()=>{
 const {module}=visitorModule('app/checkout/success/layout.tsx');assert.equal(module.metadata.referrer,'no-referrer');assert.equal(module.metadata.robots.index,false);assert.equal(module.metadata.robots.follow,false);
 const html=renderToStaticMarkup(React.createElement(module.default,null,'Fixture'));assert.match(html,/Fixture/);
});
