import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { loadTsModule } from './helpers/load-ts-module.mjs';
function fixture(key=true){const cookies=[];const {module}=loadTsModule('app/api/orders/context/route.ts',{'server-only':{},'node:crypto':crypto,'next/server':{NextResponse:{json(data,init){const r=Response.json(data,init);r.cookies={set:(...args)=>cookies.push(args)};return r;}}}},{Buffer,TextDecoder,process:{env:{NODE_ENV:'production',TICKET_CLAIM_ENCRYPTION_KEY:key?Buffer.alloc(32,17).toString('base64'):undefined}}});return {POST:module.POST,cookies};}
const request=(origin='https://nod.example.invalid')=>new Request('https://nod.example.invalid/api/orders/context',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:'{}'});
test('context preflight issues only a unique HttpOnly context cookie, not an order or secret body',async()=>{
 const f=fixture(),r=await f.POST(request()),body=await r.json();assert.equal(r.status,200);assert.equal(body.success,true);assert.equal(Object.keys(body).sort().join(','),'contextId,success');assert.equal(f.cookies.length,1);assert.equal(f.cookies[0][2].httpOnly,true);assert.equal(f.cookies[0][2].secure,true);assert.equal(r.headers.get('cache-control').includes('no-store'),true);
});
for(const origin of [null,'https://evil.example.invalid'])test('context initialization rejects foreign/missing Origin',async()=>{const f=fixture();assert.equal((await f.POST(request(origin))).status,403);assert.equal(f.cookies.length,0);});
test('missing crypto configuration produces no usable checkout context',async()=>{const f=fixture(false);assert.equal((await f.POST(request())).status,503);assert.equal(f.cookies.length,0);});
