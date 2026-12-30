import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runResearch} from './research.mjs';

const env = {CUBIQO_RESEARCH_TEST_KEY:'scoped-test-only'};
const goal = 'How does the local test work?';
const a = 'https://www.example.org/research?a=1';
const b = 'https://docs.example.org/guide';
function output() {
  const first = '([example.org](' + a + '&utm_source=openai))';
  const second = '[docs.example.org](' + b + ')';
  const text = 'First fact. ' + first + '\n\nSecond fact. ' + second;
  const citation = (marker,url,title) => ({
    type:'url_citation',title,url,start_index:text.indexOf(marker),end_index:text.indexOf(marker) + marker.length
  });
  return {status:'completed', output:[
    {type:'web_search_call',status:'completed',action:{
      type:'search',sources:[{type:'url',url:a},{type:'url',url:b}]
    }},
    {type:'message',status:'completed',role:'assistant',content:[{
      type:'output_text',text,annotations:[citation(first,a + '&utm_source=openai','A guide'), citation(second,b,'Reference')]
    }]}
  ]};
}
const run = (response, options = {}) => runResearch({goal,...options},
  {env,fetchImpl:async () => Response.json(response)});

test('one bounded web-only call, source reconciliation, anchored Markdown and progress', async () => {
  const progress = [];
  let calls = 0;
  const result = await runResearch({goal,onProgress:async step => progress.push(step)}, {
    env,fetchImpl:async (url,init) => {
      calls++;
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.equal(init.method,'POST');
      assert.equal(init.redirect,'error');
      assert.equal(init.headers.Authorization,'Bearer scoped-test-only');
      assert.equal(init.signal.aborted,false);
      const body = JSON.parse(init.body);
      assert.deepEqual(body.tools,[{type:'web_search',external_web_access:true}]);
      assert.deepEqual(body.include,['web_search_call.action.sources']);
      assert.equal(body.store,false);
      assert.equal(body.input,goal);
      assert.equal(body.max_tool_calls,3);
      assert.equal(body.max_output_tokens,4000);
      assert.equal(body.tool_choice,'required');
      assert.equal(body.model,'gpt-6.2-sol');
      return Response.json(output());
    }
  });
  assert.equal(calls,1);
  assert.deepEqual(progress,['searching','validating','writing']);
  assert.deepEqual(result.sources,[{url:a,title:'A guide'},{url:b,title:'Reference'}]);
  assert.equal(result.title,goal);
  assert.equal(result.markdown,'# ' + goal + '\n\nFirst fact. [1](<' + a + '>)\n\nSecond fact. [2](<' + b +
    '>)\n\n## Sources\n\n- [1](<' + a + '>) A guide\n- [2](<' + b + '>) Reference\n');
});

test('reject invalid goals and prevent fallback to other keys', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; throw Error(); };
  for (const value of [undefined, null, 1, [], '', ' ', 'a'.repeat(2001), 'a\u0000b']) {
    await assert.rejects(runResearch({goal:value},{env,fetchImpl}),/invalid_research_goal/);
  }
  await assert.rejects(runResearch({goal},{env:{OPENAI_API_KEY:'ignored',CUBIQO_LIVE_TEST_KEY:'ignored'},fetchImpl}),/research_disabled/);
  assert.equal(calls,0);
});

test('fail closed on incomplete research, unverified citations, hidden text or unsupported output', async t => {
  const cases = {
    incomplete:r => { r.status = 'incomplete'; },
    searchFailed:(r,call) => { call.status = 'failed'; },
    missingSources:(r,call) => { delete call.action.sources; },
    missingSearch:r => { r.output.shift(); },
    extraSearches:(r,call) => { r.output.push(call,call,call); },
    refusal:(r,c,p) => { p.type = 'refusal'; },
    unconsulted:(r,c,p) => { p.annotations[1].url = 'https://invented.example.org/'; },
    mismatchedHref:(r,c,p) => { p.annotations[1].url = a; p.annotations[0].url = b; },
    duplicateOnly:(r,c,p) => { p.annotations[1].url = a + '#section'; },
    uncitedParagraph:(r,c,p) => { p.text += '\n\nUnfounded extra fact.'; },
    forgedLink:(r,c,p) => { p.text += ' [Click](https://other.example.org)'; },
    invalidRange:(r,c,p) => { p.annotations[0].end_index = p.text.length + 1; },
    overlap:(r,c,p) => { p.annotations.push(p.annotations[0]); },
    eraseProse:(r,c,p) => { p.annotations[0].start_index = 0; },
    noEvidence:(r,c,p) => { p.annotations = []; },
    wrongType:(r,c,p) => { p.annotations[0].type = 'file_citation'; },
    unsafeTitle:(r,c,p) => { p.annotations[0].title = 'spoof\u202e'; },
    noTitle:(r,c,p) => { p.annotations[0].title = ''; }
  };
  for (const [name,mutate] of Object.entries(cases)) await t.test(name,async () => {
    const value = output();
    mutate(value,value.output[0],value.output[1].content[0]);
    const events = [];
    await assert.rejects(run(value,{onProgress:s=>events.push(s)}),/research_evidence_unverified/);
    assert.deepEqual(events,['searching','validating']);
  });
});

test('even provider-sourced nonpublic or unsafe URLs are refused', async () => {
  for (const url of ['javascript:alert(1)','http://example.org','https://user:secret@example.org',
    'https://127.0.0.1/','https://[::1]/','https://local.lan','https://printer.local',
    'https://localhost/','https://example.org:8888/','https://example.org/a>bad']) {
    const value = output();
    value.output[0].action.sources[1].url = url;
    value.output[1].content[0].annotations[1].url = url;
    await assert.rejects(run(value),/research_evidence_unverified/);
  }
});

test('character offsets, citation order and untrusted title or HTML are safely handled', async () => {
  const value = output(), part = value.output[1].content[0];
  part.text = '🌱' + part.text + ' <b>plain</b>';
  for (const item of part.annotations.reverse()) { item.start_index++; item.end_index++; }
  part.annotations[0].title = '![x](javascript:demo)';
  const {markdown} = await run(value,{goal:'<img> [task](javascript:demo)'});
  assert.ok(markdown.includes('🌱First fact. [1](<' + a + '>)'));
  assert.ok(!markdown.includes('<img>') && !markdown.includes('<b>'));
  assert.ok(!markdown.includes('](javascript:'));
});

test('cancellation before dispatch, during the provider call and while writing suppresses output', async () => {
  const first = new AbortController();
  first.abort();
  let calls = 0;
  await assert.rejects(runResearch({goal,signal:first.signal},{env,fetchImpl:()=>calls++}),{name:'AbortError'});
  assert.equal(calls,0);
  const second = new AbortController();
  await assert.rejects(runResearch({goal,signal:second.signal},{env,fetchImpl:async (_,init)=>{
    second.abort();
    assert.ok(init.signal.aborted);
    return Response.json(output());
  }}),{name:'AbortError'});
  const third = new AbortController();
  await assert.rejects(run(output(),{signal:third.signal,onProgress:s=>{if(s==='writing')third.abort();}}),{name:'AbortError'});
});

test('provider failures, malformed JSON and oversized streams fail without retry or leaking body', async () => {
  for (const make of [
    () => new Response('sensitive-provider-body',{status:429}),
    () => { throw Error('sensitive provider details'); },
    () => new Response('invalid JSON'),
    () => new Response('x'.repeat(1024*1024+1)),
    () => new Response('x',{headers:{'content-length':'1048577'}})
  ]) {
    let calls = 0;
    await assert.rejects(runResearch({goal},{env,fetchImpl:async () => { calls++; return make(); }}),
      {message:'research_provider_unavailable'});
    assert.equal(calls,1);
  }
});

test('record observed tool calls and consistent token counts only, even before evidence fails', async () => {
  const value = output();
  value.usage = {input_tokens:75, output_tokens:1186, total_tokens:1261, raw:'private-provider-details'};
  const expected = {inputTokens:75,outputTokens:1186,totalTokens:1261,webSearchCalls:1};
  const observed = [];
  const task = await run(value,{onUsage:usage=>observed.push(usage)});
  assert.deepEqual(task.usage,expected);
  assert.deepEqual(observed,[expected]);
  value.status = 'incomplete';
  await assert.rejects(run(value,{onUsage:usage=>observed.push(usage)}),/research_evidence_unverified/);
  assert.deepEqual(observed,[expected,expected]);
  for (const bad of [undefined, null, {}, {...value.usage,input_tokens:'75'},
    {...value.usage,output_tokens:-1}, {...value.usage,total_tokens:8}, {...value.usage,total_tokens:1e25}]) {
    const result = await run({...output(),usage:bad},{onUsage:()=>assert.fail('unexpected usage')});
    assert.equal(result.usage,null);
  }
});
