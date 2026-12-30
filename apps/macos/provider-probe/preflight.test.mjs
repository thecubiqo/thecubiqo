import test from 'node:test';
import assert from 'node:assert/strict';
import { checkResearchReadiness } from './preflight.mjs';

const env = {
  CUBIQO_LIVE_RESEARCH_ENABLED:'true',
  CUBIQO_LIVE_TEST_KEY:'scoped-fake-live',
  CUBIQO_RESEARCH_TEST_KEY:'scoped-fake-research'
};
const project='22a00000-0000-4000-8000-000000000000';
const task='22b00000-0000-4000-8000-000000000000';
const duo = {...env,CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',
  CUBIQO_DUO_TEST_PROJECT_ID:project,CUBIQO_DUO_TEST_TASK_ID:task,CUBIQO_DUO_TEST_ACCESS_TOKEN:'fake-user-token'};

test('local research preflight never contacts a provider or exposes keys', async () => {
  let calls=0;
  const result=await checkResearchReadiness({env,fetchImpl:async()=>{calls++;throw Error('should not call');}});
  assert.equal(result.ready,true);
  assert.equal(result.duo,false);
  assert.equal(calls,0);
  assert.doesNotMatch(JSON.stringify(result),/scoped-fake/);
});
test('fail closed before any network request on missing credentials or incompatible modes', async () => {
  for(const values of [{...duo,NODE_ENV:'production'},{...duo,CUBIQO_LIVE_TEST_KEY:''},
    {...duo,CUBIQO_RESEARCH_TEST_KEY:'a b'},{...duo,CUBIQO_DUO_TEST_TASK_ID:project},
    {...duo,CUBIQO_DUO_TEST_ACCESS_TOKEN:'sb_secret_no'},{...duo,CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED:'true'}]) {
    let calls=0;
    const result=await checkResearchReadiness({env:values,fetchImpl:async()=>{calls++;throw Error();}});
    assert.equal(result.ready,false);
    assert.equal(calls,0);
    assert.doesNotMatch(JSON.stringify(result),/scoped-fake|fake-user-token|sb_secret_no/);
  }
});
test('Duo preflight accesses only fixed local read-only endpoint with authenticated user', async () => {
  let calls=0;
  const result=await checkResearchReadiness({env:duo,fetchImpl:async(url,options)=>{
    calls++;
    assert.equal(url,'http://127.0.0.1:3000/api/duo/runtime-status?project_id='+project);
    assert.equal(options.method,undefined);
    assert.equal(options.headers.Authorization,'Bearer fake-user-token');
    assert.equal(options.redirect,'error');
    return Response.json({source:'duo',total:1,completed:0,active:1,waiting:0,failed:0,other:0});
  }});
  assert.equal(calls,1);
  assert.equal(result.ready,true);
  assert.doesNotMatch(JSON.stringify(result),/fake-user-token|22a00000/);
});
test('Duo failure, malformed status, or finished/multiple tasks deny readiness without leaking response', async () => {
  for(const fn of [
    async()=>{throw Error('fake-user-token');},
    async()=>new Response('fake-user-token',{status:403}),
    async()=>Response.json({source:'fixture',secret:'fake-user-token'}),
    async()=>Response.json({source:'duo',total:1,completed:1,active:0,waiting:0,failed:0,other:0}),
    async()=>Response.json({source:'duo',total:2,completed:0,active:2,waiting:0,failed:0,other:0})
  ]) {
    const result=await checkResearchReadiness({env:duo,fetchImpl:fn});
    assert.equal(result.ready,false);
    assert.doesNotMatch(JSON.stringify(result),/fake-user-token/);
  }
});
