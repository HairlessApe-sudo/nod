import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsModule } from './helpers/load-ts-module.mjs';
const api=()=>loadTsModule('lib/checkout-security.ts',{'server-only':{}},{TextDecoder,process:{env:{}}}).module;
for(const raw of ['null','[]','42','{bad',JSON.stringify({value:'x'.repeat(131073)})]) test('bounded JSON body rejects malformed, non-object or oversized input',async()=>{
 const request=new Request('https://synthetic.invalid',{method:'POST',headers:{'Content-Type':'application/json'},body:raw});
 await assert.rejects(api().readCheckoutBody(request));
});
test('body cap is enforced despite a misleading small Content-Length',async()=>{
 const r=new Request('https://synthetic.invalid',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':'2'},body:JSON.stringify({v:'x'.repeat(131073)})});
 await assert.rejects(api().readCheckoutBody(r));
});
test('valid JSON object is read without permissive form coercion',async()=>{
 const r=new Request('https://synthetic.invalid',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:'{"value":1}'});
 assert.deepEqual(JSON.parse(JSON.stringify(await api().readCheckoutBody(r))),{value:1});
});
