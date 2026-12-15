import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localOriginRedirect} from './local-origin.mjs';
function run(value,request) {
  const headers={};let ended=false,next=false;
  const response={setHeader:(k,v)=>{headers[k]=v;},end:()=>{ended=true;}};
  localOriginRedirect(value)(request,response,()=>{next=true;});return {headers,ended,next,status:response.statusCode};
}
test('only redirects HTML documents to the configured local origin, preserving the return path',()=>{
  const request={method:'GET',url:'/login?from=%2Fhandouts',headers:{host:'127.0.0.1:3001',accept:'text/html'}};
  assert.deepEqual(run('http://localhost:3001',request),{headers:{Location:'http://localhost:3001/login?from=%2Fhandouts','Cache-Control':'no-store'},ended:true,next:false,status:307});
  for(const patch of [{headers:{...request.headers,host:'localhost:3001'}},{url:'/api/auth/oauth/google/start'},{method:'POST'},{headers:{...request.headers,accept:'application/json'}},{url:'//external.example/login'}])assert.equal(run('http://localhost:3001',{...request,...patch}).next,true);
});
test('is opt-in and cannot redirect to a remote site or retain credentials',()=>{
  assert.equal(run('',{method:'GET',url:'/',headers:{}}).next,true);
  for(const origin of ['https://localhost:3001','http://example.com','http://user:secret@localhost:3001','http://localhost:3001/path','http://localhost:3001/?key=secret'])assert.throws(()=>localOriginRedirect(origin));
});
