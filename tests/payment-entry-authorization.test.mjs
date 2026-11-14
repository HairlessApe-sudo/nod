import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const ID='30000000-0000-4000-8000-000000000001';
for(const origin of [null,'https://evil.example.invalid','https://nod.example.invalid'])test('Mollie entry denies unowned requests before configuration/database/provider access',async()=>{
 let io=0;const {module}=loadTsModule('app/api/payments/create/route.ts',{
 'server-only':{},'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},
 '@/lib/supabase-admin':{supabaseAdmin:{from:()=>{io++;throw new Error('Must not query');}}},
 '@/lib/checkout-access':{checkoutCookieName:()=> 'fixture',verifyCheckoutAccess:()=>false},
 },{process:{env:{}},TextDecoder,fetch:()=>{io++;throw new Error('Provider access prohibited');}});
 const r=new Request('https://nod.example.invalid/api/payments/create',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify({orderId:ID})});r.cookies={get:()=>undefined};
 const response=await module.POST(r);assert.equal(response.status,origin==='https://nod.example.invalid'?404:403);assert.equal(io,0);assert.doesNotMatch(await response.text(),/MOLLIE|API_KEY|paymentId/);
});
