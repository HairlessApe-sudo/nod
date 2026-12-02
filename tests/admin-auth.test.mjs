import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTsModule} from './helpers/load-ts-module.mjs';
const USER='10000000-0000-4000-8000-000000000001';
const token=(exp=Math.floor(Date.now()/1000)+600)=>Buffer.from('{}').toString('base64url')+'.'+Buffer.from(JSON.stringify({exp,role:'admin',email:'not-authority@example.invalid'})).toString('base64url')+'.signature';
function setup({user={id:USER},authError=null,reply={authorized:true,contract:'nod-event-admin-v1'},rpcError=null,env={NODE_ENV:'production'}}={}){
 const calls=[];const {module}=loadTsModule('lib/admin-auth.ts',{'server-only':{},'@/lib/supabase-admin':{supabaseAdmin:{auth:{getUser:async(t)=>{calls.push(['auth',t]);return {data:{user},error:authError};}},rpc:async(n,a)=>{calls.push(['rpc',n,a]);return {data:reply,error:rpcError};}}}},{Buffer,process:{env}});return {module,calls};
}
test('admin identity is verified Auth UUID plus protected role RPC, never token role/email',async()=>{
 const f=setup();const result=await f.module.verifyAdminToken(token());assert.equal(result.ok,true);assert.equal(result.actorId,USER);
 assert.equal(f.calls[1][1],'nod_admin_access');assert.deepEqual(JSON.parse(JSON.stringify(f.calls[1][2])),{p_actor_id:USER});
});
for(const bad of [null,undefined,'','not-a-jwt','a.b.c','a b.c.d',token(1),'x'.repeat(9000)])test('invalid or expired admin token cannot reach Auth or role lookup',async()=>{
 const f=setup();assert.equal((await f.module.verifyAdminToken(bad)).state,'sign_in');assert.equal(f.calls.length,0);
});
for(const options of [{user:null},{user:{id:'invalid'}},{authError:{message:'PRIVATE'}}])test('Auth refusal overrides client claims and performs no role lookup',async()=>{
 const f=setup(options);assert.equal((await f.module.verifyAdminToken(token())).state,'sign_in');assert.equal(f.calls.filter(c=>c[0]==='rpc').length,0);
});
for(const options of [{reply:{authorized:false,contract:'nod-event-admin-v1'}},{rpcError:{code:'NOD80'}}])test('ordinary users and denied roles fail server authorization',async()=>{
 const f=setup(options);assert.equal((await f.module.verifyAdminToken(token())).state,'forbidden');
});
for(const options of [{rpcError:{code:'PGRST202',message:'PRIVATE SQL'}},{reply:{authorized:true}},{reply:true},{reply:null}])test('missing or malformed administration contract fails closed without fallback',async()=>{
 const f=setup(options);assert.equal((await f.module.verifyAdminToken(token())).state,'unavailable');
});
test('admin cookie lifetime cannot exceed verified token expiry or fifteen minutes',()=>{
 const f=setup();assert.equal(f.module.adminCookieName(),'__Host-nod_admin_session');const options=f.module.adminCookieOptions(2000,1000000);assert.equal(options.maxAge,900);assert.equal(options.httpOnly,true);assert.equal(options.secure,true);assert.equal(options.sameSite,'strict');assert.equal(options.path,'/');assert.equal(f.module.adminCookieOptions(1002,1000000).maxAge,2);
});
