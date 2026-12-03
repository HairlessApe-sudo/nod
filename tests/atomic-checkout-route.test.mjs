import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const EVENT='10000000-0000-4000-8000-000000000001', TYPE='20000000-0000-4000-8000-000000000001';
const ORDER='30000000-0000-4000-8000-000000000001', KEY='50000000-0000-4000-8000-000000000001';
const env={NODE_ENV:'development',TICKET_CLAIM_ENCRYPTION_KEY:Buffer.alloc(32,19).toString('base64')};
const valid=()=>({eventId:EVENT,customerName:'Synthetic Buyer',customerEmail:'buyer@example.invalid',items:[{ticketTypeId:TYPE,quantity:1}],holders:[{firstName:'Synthetic',lastName:'Player'}]});
const result=(override={})=>({success:true,orderId:ORDER,orderNumber:123,subtotalCents:1200,totalCents:1200,status:'pending',reservationState:'active',reservationExpiresAt:'2030-01-01T00:00:00Z',replayed:false,...override});
function fixture({error=null,data=result(),proof=true,rpc}={}) {
 const calls=[],issued=[];
 const context=loadTsModule('lib/checkout-context.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env}}).module;
 const c=context.createCheckoutContext();
 const {module,logs}=loadTsModule('app/api/orders/draft/route.ts',{
 'server-only':{},'node:crypto':crypto,
 'next/server':{NextResponse:{json(body,init){const response=Response.json(body,init);response.cookies={set:(...args)=>issued.push(args)};return response;}}},
 '@/lib/supabase-admin':{supabaseAdmin:{from(){calls.push({forbidden:true});throw new Error('Non-atomic fallback forbidden');},async rpc(name,args){calls.push({name,args});return rpc?rpc(name,args):{data,error};}}},
 },{Buffer,process:{env},TextDecoder});
 function request(body=valid(),headers={}) {const r=new Request('https://nod.example.invalid/api/orders/draft',{method:'POST',headers:{Origin:'https://nod.example.invalid','Content-Type':'application/json','Idempotency-Key':KEY,'X-Checkout-Context':c.contextId,...headers},body:JSON.stringify(body)});r.cookies={get:name=>proof&&name===c.name?{value:c.value}:undefined};return r;}
 return {POST:module.POST,request,calls,issued,logs};
}
test('atomic route calls one transaction RPC and never the old table inserts',async()=>{
 const f=fixture(),r=await f.POST(f.request());assert.equal(r.status,200);assert.deepEqual(await r.json(),result());
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].name,'create_checkout_draft');assert.equal(f.calls[0].args.p_reservation_seconds,900);
 assert.match(f.calls[0].args.p_scope_hash,/^[a-f0-9]{64}$/);assert.equal(f.issued.length,1);
});
test('missing atomic RPC is a safe unavailable response with zero fallback/cookie',async()=>{
 const f=fixture({error:{code:'PGRST202',message:'PRIVATE DIAGNOSTIC'}}),r=await f.POST(f.request());assert.equal(r.status,503);assert.equal(f.calls.length,1);assert.equal(f.issued.length,0);assert.doesNotMatch(await r.text(),/PRIVATE/);
});
test('lost committed RPC response followed by explicit retry recovers the same order and receipt',async()=>{
 let previous;
 const f=fixture({rpc:async(_name,args)=>{if(!previous){previous=args;throw new Error('Lost response after mocked commit');}assert.equal(args.p_key_hash,previous.p_key_hash);assert.equal(args.p_scope_hash,previous.p_scope_hash);assert.equal(args.p_payload_hash,previous.p_payload_hash);return {data:result({replayed:true}),error:null};}});
 assert.equal((await f.POST(f.request())).status,503);assert.equal(f.issued.length,0);
 const recovered=await f.POST(f.request());assert.equal(recovered.status,200);assert.equal((await recovered.json()).orderId,ORDER);assert.equal(f.issued.length,1);
 const access=loadTsModule('lib/checkout-access.ts',{'server-only':{},'node:crypto':crypto},{Buffer,process:{env}}).module;
 assert.equal(access.verifyCheckoutAccess(ORDER,f.issued[0][1]),true);
});
test('payload conflicts return generic 409 without leaking data or issuing a new receipt',async()=>{
 const f=fixture({error:{code:'NOD92',message:'PRIVATE'}}),r=await f.POST(f.request());assert.equal(r.status,409);assert.equal(f.issued.length,0);assert.doesNotMatch(await r.text(),/PRIVATE|buyer@example/);
});
test('missing context possession rejects UUID/key-only recovery without RPC',async()=>{
 const f=fixture({proof:false});assert.equal((await f.POST(f.request())).status,401);assert.equal(f.calls.length,0);
});
for(const data of [null,{},result({orderId:'bad'}),result({reservationState:'bogus'}),result({totalCents:NaN})])test('malformed transaction replies fail closed and disclose no private extras',async()=>{
 const f=fixture({data}),r=await f.POST(f.request());assert.equal(r.status,503);assert.equal(f.issued.length,0);
});
