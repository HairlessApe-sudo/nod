import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const ID='30000000-0000-4000-8000-000000000001';
const ENV={NODE_ENV:'development',PAYMENT_PROVIDER:'development',ENABLE_DEVELOPMENT_PAYMENTS:'true',NOD_SITE_URL:'http://127.0.0.1:3000'};
function fixture({expired=false}={}) {
 const calls=[];
 const order={id:ID,order_number:123,status:'pending',total_cents:1200,customer_email:'PRIVATE@example.invalid',expires_at:expired?'2000-01-01T00:00:00Z':'2030-01-01T00:00:00Z'};
 const admin={from(table){const q={select(){return q;},eq(){return q;},in(){return q;},maybeSingle:async()=>({data:order,error:null}),then(resolve,reject){return Promise.resolve({data:table==='order_holders'?[{id:'holder-fixture',first_name:'PRIVATE',last_name:'PLAYER'}]:[],error:null}).then(resolve,reject);}};return q;},
 async rpc(name,args){calls.push({name,args});return {data:[{ticket_id:'PRIVATE-TICKET',ticket_number:1,order_holder_id:'holder-fixture',claim_token_expires_at:'2030-01-01T00:00:00Z',newly_created:true,holder_email:'PRIVATE@example.invalid'}],error:null};}};
 const {module,logs}=loadTsModule('app/api/payments/development/route.ts',{
 'server-only':{},'next/server':{NextResponse:{json:(data,init)=>Response.json(data,init)}},'@/lib/supabase-admin':{supabaseAdmin:admin},
 '@/lib/checkout-access':{checkoutCookieName:()=> 'fixture',verifyCheckoutAccess:()=>true},
 '@/lib/ticket-claims':{generateTicketClaimData:()=>({token:'PRIVATE-CLAIM',tokenHash:'synthetic-hash',createdAt:'2026-01-01T00:00:00Z',expiresAt:'2030-01-01T00:00:00Z'}),encryptClaimEmailPayload:()=>({encryptedPayload:'synthetic-ciphertext',keyVersion:1})},
 },{process:{env:ENV},TextDecoder});
 const request=new Request('http://127.0.0.1:3000/api/payments/development',{method:'POST',headers:{Origin:'http://127.0.0.1:3000','Content-Type':'application/json'},body:JSON.stringify({orderId:ID})});request.cookies={get:()=>({value:'fixture-proof'})};
 return {POST:()=>module.POST(request),calls,logs};
}
test('mocked allowed branch preserves atomic fulfillment/email arguments but exposes no ticket or claim details',async()=>{
 const f=fixture(),r=await f.POST();assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{success:true,development:true,orderId:ID,orderNumber:123,ticketCount:1,emailQueued:true});
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].name,'fulfill_paid_order_with_email');
 assert.equal(f.calls[0].args.p_encrypted_payload,'synthetic-ciphertext');assert.equal(f.calls[0].args.p_claims.length,1);
 assert.equal(r.headers.get('cache-control').includes('no-store'),true);assert.deepEqual(f.logs,[]);
});
test('expired pending orders cannot reach fulfillment even with a valid receipt',async()=>{
 const f=fixture({expired:true}),r=await f.POST();assert.equal(r.status,409);assert.equal(f.calls.length,0);
});
