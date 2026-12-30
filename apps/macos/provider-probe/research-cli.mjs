// A terminal-only entry point. No Live session, microphone or desktop access.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createResearchBroker, defaultResearchDirectory, normalizeTopic } from './research-task.mjs';

const args = process.argv.slice(2);
const demo = args[0] === '--demo';
if (demo) args.shift();
const [command, ...params] = args;
const directory = demo ? join(defaultResearchDirectory(), 'Demo') : defaultResearchDirectory();

async function demoWorker({signal, onProgress}) {
  for (const phase of ['searching', 'validating', 'writing']) {
    await onProgress(phase);
    await wait(400, undefined, {signal});
  }
  const sources = ['https://example.org/one', 'https://example.org/two'].map(url => ({url}));
  return {
    sources,
    markdown:'# Offline demo\n\nSimulated references only. No research was performed.\n\n' +
      '## Sources\n\n- [1](<https://example.org/one>)\n- [2](<https://example.org/two>)\n',
  };
}

async function main() {
  const query = params.join(' ');
  if (!['start','status','resume','cancel','show','export-docx'].includes(command) ||
      (command === 'start' ? !normalizeTopic(query) : params.length !== 1 && !(command === 'status' && !params.length))) {
    console.error('Usage: node research-cli.mjs [--demo] start "public topic" | status [task-id] | resume task-id | cancel task-id | show task-id | export-docx task-id');
    process.exitCode = 2;
    return;
  }
  const dispatch = command === 'start' || command === 'resume';
  if (!demo && dispatch && (process.env.CUBIQO_LIVE_RESEARCH_ENABLED !== 'true' ||
      !process.env.CUBIQO_RESEARCH_TEST_KEY?.trim())) {
    console.error('Public web research may incur charges. Set CUBIQO_LIVE_RESEARCH_ENABLED=true and CUBIQO_RESEARCH_TEST_KEY, or use --demo.');
    process.exitCode = 2;
    return;
  }
  if (demo && command !== 'show') console.log('Offline demo using simulated sources. No research provider is contacted.');
  const worker = demo || !dispatch ? demoWorker : (await import('./research.mjs')).runResearch;
  const broker = await createResearchBroker({runDirectory:directory, worker});
  const controller = new AbortController();
  const {signal} = controller;
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const selector = {taskId:params[0],signal};
    if (command === 'show') {
      const {markdown} = await broker.readArtifact(selector);
      process.stdout.write(markdown);
      return;
    }
    if (command === 'export-docx') {
      const result = await broker.exportDocx(selector);
      console.log('Verified Word document ' + result.path);
      console.log('Bytes ' + result.bytes + '  SHA-256 ' + result.sha256);
      return;
    }
    let task = command === 'start' ? await broker.start({query, delegationId:randomUUID(),signal}) :
      await broker[command](selector);
    let previous;
    for (;;) {
      if (task.taskId && !previous) console.log('Task ' + task.taskId);
      const line = task.status + ' ' + task.progress + '%  ' + task.message;
      if (previous !== line) console.log(line);
      previous = line;
      if (!dispatch || task.status !== 'running') break;
      await wait(150);
      task = await broker.status({taskId:task.taskId});
    }
    if (task.usage) {
      const {inputTokens,outputTokens,totalTokens,webSearchCalls} = task.usage;
      console.log('Attempt ' + task.attempt + ' reported ' + inputTokens + ' input tokens, ' +
        outputTokens + ' output tokens, ' + totalTokens + ' total. Web search calls observed ' + webSearchCalls + '.');
    } else if (!demo && task.taskId) console.log('No verified token usage for this attempt.');
    if (task.publicationAttempted) console.log('Duo publication was reserved. Check the destination for the outcome.');
    if (task.artifactVerified) {
      console.log('Linked sources ' + task.sourceCount);
      console.log('Verified document ' + join(directory, task.taskId + '.md'));
    } else if (dispatch) {
      process.exitCode = signal.aborted ? 130 : 1;
    }
  } finally {
    await broker.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

main().catch(error => {
  const safe = ['unknown_task','invalid_request','cannot_resume','directory_busy','unsafe_directory',
    'artifact_unavailable','invalid_ledger','capacity_reached','storage_unavailable','interrupted','export_conflict'];
  console.error(safe.includes(error.code) ? error.code : 'Local research could not be verified.');
  process.exitCode = 1;
});
