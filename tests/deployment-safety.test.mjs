import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';
class NextResponse extends Response { static json(body,init){return Response.json(body,init);} }
for (const [route,method] of [['payments/create','POST'],['payments/webhook','POST'],['cron/ticket-emails','GET'],['cron/ticket-emails','POST']]) {
 test(`production deployment refuses ${method} ${route} before any provider or database access`,async()=>{
  let io=0;
  const forbidden=()=>{io++;throw new Error('Forbidden external operation');};
  const {module,logs}=loadTsModule(`app/api/${route}/route.ts`,{
   'server-only':{},crypto,'node:crypto':crypto,'next/server':{NextResponse},
   '@/lib/supabase-admin':{supabaseAdmin:{from:forbidden,rpc:forbidden}},
   '@/lib/checkout-access':{checkoutCookieName:()=> 'fixture',verifyCheckoutAccess:()=>true},
   '@/lib/ticket-claims':{encryptClaimEmailPayload:forbidden,generateTicketClaimData:forbidden,decryptClaimEmailPayload:forbidden},
   nodemailer:{__esModule:true,default:{createTransport:forbidden}},
  },{Buffer,TextDecoder,process:{env:{NODE_ENV:'production',MOLLIE_API_KEY:'synthetic-not-a-key',CRON_SECRET:'synthetic-cron',RESEND_API_KEY:'synthetic-mail',NOD_SITE_URL:'https://nod.example.invalid'}},fetch:forbidden});
  const headers={Origin:'https://nod.example.invalid',Authorization:'Bearer synthetic-cron'};
  if(method==='POST') headers['Content-Type']=route==='payments/webhook'?'application/x-www-form-urlencoded':'application/json';
  const request=new Request(`https://nod.example.invalid/api/${route}`,{method,headers,...(method==='POST'?{body:route==='payments/webhook'?'id=synthetic-payment':JSON.stringify({orderId:'30000000-0000-4000-8000-000000000001'})}:{})});
  request.cookies={get:()=>({value:'synthetic-proof'})};
  const result=await module[method](request);
  assert.equal(result.status,503);assert.equal(io,0);assert.equal(logs.length,0);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.doesNotMatch(await result.text(),/synthetic|API_KEY|CRON_SECRET|paymentId|recipient/);
 });
}

test('NOD-20: ticket-email cron refuses callers without the secret before revealing whether email is enabled', async () => {
  let io = 0; const forbidden = () => { io++; throw new Error('Forbidden external operation'); };
  const { module } = loadTsModule('app/api/cron/ticket-emails/route.ts', {
    'server-only': {}, crypto, 'node:crypto': crypto, 'next/server': { NextResponse },
    '@/lib/supabase-admin': { supabaseAdmin: { from: forbidden, rpc: forbidden } },
    '@/lib/ticket-claims': { encryptClaimEmailPayload: forbidden, generateTicketClaimData: forbidden, decryptClaimEmailPayload: forbidden },
    nodemailer: { __esModule: true, default: { createTransport: forbidden } },
  }, { Buffer, TextDecoder, process: { env: { NODE_ENV: 'production', CRON_SECRET: 'synthetic-cron' } }, fetch: forbidden });
  for (const auth of [undefined, 'Bearer wrong']) {
    const result = await module.GET(new Request('https://nod.example.invalid/api/cron/ticket-emails', { headers: auth ? { Authorization: auth } : {} }));
    assert.equal(result.status, 401); assert.doesNotMatch(await result.text(), /email|delivery/i);
  }
  assert.equal(io, 0);
});
