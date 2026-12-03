import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const EVENT='10000000-0000-4000-8000-000000000001';
const TYPE='20000000-0000-4000-8000-000000000001';
const ORDER='30000000-0000-4000-8000-000000000001';
const HOLDER={firstName:'Synthetic',lastName:'Player',email:'player@example.invalid'};
const valid=()=>({eventId:EVENT,customerName:'Synthetic Buyer',customerEmail:'buyer@example.invalid',items:[{ticketTypeId:TYPE,quantity:1}],holders:[{...HOLDER}]});
function fixture({key=true,rows,fail}={}) {
 const calls=[],issued=[];
 const env={NODE_ENV:'development',TICKET_CLAIM_ENCRYPTION_KEY:key?Buffer.alloc(32,11).toString('base64'):undefined};
 const access=loadTsModule('lib/checkout-access.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env}}).module;
 const context=loadTsModule('lib/checkout-context.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env:{...env,TICKET_CLAIM_ENCRYPTION_KEY:Buffer.alloc(32,11).toString('base64')}}}).module.createCheckoutContext();
 const result={success:true,orderId:ORDER,orderNumber:123,subtotalCents:1200,totalCents:1200,status:'pending',reservationState:'active',reservationExpiresAt:'2030-01-01T00:00:00Z',replayed:false};
 // Catalog refusal is now a mocked SQL-RPC outcome; SQL-side validation is
 // covered separately by migration assertions and normative lifecycle tests.
 const admin={from(){throw new Error('Non-atomic table fallback forbidden');},async rpc(name,args){calls.push({name,args});return fail?{data:null,error:{message:'PRIVATE DIAGNOSTIC buyer@example.invalid'}}:rows?{data:null,error:{code:'NOD91',message:'PRIVATE catalog refusal'}}:{data:result,error:null};}};
 const {module,logs}=loadTsModule('app/api/orders/draft/route.ts',{
  'server-only':{},'node:crypto':crypto,'@/lib/supabase-admin':{supabaseAdmin:admin},'@/lib/checkout-access':access,
  'next/server':{NextResponse:{json(data,init){const response=Response.json(data,init);response.cookies={set:(...args)=>issued.push(args)};return response;}}},
 },{process:{env},Buffer,TextDecoder});
 function request(body=valid(),origin='https://nod.example.invalid',raw){const req=new Request('https://nod.example.invalid/api/orders/draft',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':'50000000-0000-4000-8000-000000000001','X-Checkout-Context':context.contextId,...(origin?{Origin:origin}:{})},body:raw??JSON.stringify(body)});req.cookies={get:name=>name===context.name?{value:context.value}:undefined};return req;}
 return {POST:module.POST,calls,issued,logs,request,access,result};
}
for(const quantity of [-1,0,1.5,21,1e20,'2',null]) test(`draft rejects quantity ${JSON.stringify(quantity)} before I/O`,async()=>{
 const f=fixture();const b=valid();b.items[0].quantity=quantity;
 assert.equal((await f.POST(f.request(b))).status,400);assert.equal(f.calls.length,0);assert.equal(f.issued.length,0);
});
test('valid guest draft projects RPC pricing, ignores caller prices and issues proof after a successful reply',async()=>{
 const f=fixture();const b=valid();b.items[0].priceCents=1;
 const r=await f.POST(f.request(b));assert.equal(r.status,200);
 assert.deepEqual(await r.json(),f.result);
 assert.equal(f.issued.length,1);const [name,value,options]=f.issued[0];
 assert.equal(name,f.access.checkoutCookieName(ORDER));assert.equal(f.access.verifyCheckoutAccess(ORDER,value),true);
 assert.equal(options.httpOnly,true);assert.equal(options.sameSite,'lax');
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].name,'create_checkout_draft');assert.equal(f.calls[0].args.p_request.items[0].priceCents,undefined);
 assert.equal(r.headers.get('cache-control').includes('no-store'),true);
});
for(const origin of [null,'null','https://evil.example.invalid'])test(`draft rejects foreign/missing origin ${origin}`,async()=>{
 const f=fixture();assert.equal((await f.POST(f.request(valid(),origin))).status,403);assert.equal(f.calls.length,0);
});
test('missing receipt signing key fails before draft persistence',async()=>{
 const f=fixture({key:false});assert.equal((await f.POST(f.request())).status,503);assert.equal(f.calls.length,0);assert.equal(f.issued.length,0);
});
test('invalid holder shape/name is rejected before creating a partial order',async()=>{
 const f=fixture();const b=valid();b.holders=[null];assert.equal((await f.POST(f.request(b))).status,400);assert.equal(f.calls.length,0);
});
for(const mutate of [
 b=>{b.eventId='bad';}, b=>{b.items=[{ticketTypeId:'bad',quantity:1}];},
 b=>{b.items=[b.items[0],b.items[0]];}, b=>{b.items.push({ticketTypeId:'20000000-0000-4000-8000-000000000002',quantity:20});},
 b=>{b.holders=[];}, b=>{delete b.customerName;}, b=>{b.customerName='   ';}, b=>{b.customerName='x'.repeat(161);}, b=>{b.customerEmail={email:'spoofed'};}, b=>{b.holders[0].firstName='x'.repeat(129);},
])test('unsupported draft combinations fail before I/O',async()=>{
 const f=fixture(),b=valid();mutate(b);assert.equal((await f.POST(f.request(b))).status,400);assert.equal(f.calls.length,0);
});
test('the valid total-20 boundary passes exactly twenty holder allocations to the atomic RPC',async()=>{
 const f=fixture(),b=valid();b.items[0].quantity=20;b.holders=Array.from({length:20},()=>({...HOLDER}));
 const r=await f.POST(f.request(b));assert.equal(r.status,200);assert.equal(f.calls[0].args.p_request.holders.length,20);
});
for(const override of [{active:false},{event_id:'10000000-0000-4000-8000-000000000002'},{price_cents:1.5},{quantity_available:0},{sales_start:'malformed'},{sales_end:'2000-01-01T00:00:00Z'}]) test('draft maps mocked unavailable-catalog RPC refusals without local insert fallback',async()=>{
 const row={id:TYPE,event_id:EVENT,active:true,price_cents:1200,quantity_available:null,sales_start:null,sales_end:null,...override};
 const f=fixture({rows:{ticket_types:[row]}});assert.equal((await f.POST(f.request())).status,409);assert.equal(f.calls.filter(c=>c.insert).length,0);
});

test('database failure returns no raw diagnostics, personal data or receipt cookie',async()=>{
 const f=fixture({fail:'order_holders'});const r=await f.POST(f.request());assert.equal(r.status,503);
 assert.doesNotMatch(await r.text(),/PRIVATE|buyer@example/);assert.doesNotMatch(JSON.stringify(f.logs),/PRIVATE|buyer@example/);assert.equal(f.issued.length,0);
});
