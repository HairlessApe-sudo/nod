import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { visitorModule } from './helpers/visitor-module.mjs';
for(const value of ['PRIVATE-PROVIDER-OR-TOKEN',['PRIVATE-PROVIDER-OR-TOKEN']])test('payment return never echoes arbitrary order input',async()=>{
 const {module}=visitorModule('app/checkout/return/page.tsx');
 const html=renderToStaticMarkup(await module.default({searchParams:Promise.resolve({order:value})}));
 assert.doesNotMatch(html,/PRIVATE-PROVIDER-OR-TOKEN/);
});
test('payment return offers only a proof-protected confirmation route for valid IDs',async()=>{
 const id='30000000-0000-4000-8000-000000000001';
 const {module}=visitorModule('app/checkout/return/page.tsx');
 const html=renderToStaticMarkup(await module.default({searchParams:Promise.resolve({order:id})}));
 assert.match(html,/\/checkout\/success\?order=/);assert.doesNotMatch(html,/Order reference:/);
});
