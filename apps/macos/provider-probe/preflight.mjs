// Local readiness check. Never prints credentials or makes provider requests.
import { pathToFileURL } from 'node:url';
import { createDuoStatusReader } from './duo-status.mjs';
import { createDuoResearchPublisher } from './duo-research.mjs';

const keyFormat = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 8192 && !/\s|[\u0000-\u001f\u007f]/u.test(value);

export async function checkResearchReadiness({ env = process.env, fetchImpl = fetch } = {}) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  add('Development mode', env.NODE_ENV !== 'production' &&
    env.CUBIQO_LIVE_RESEARCH_ENABLED === 'true', 'Research mode must be explicitly enabled outside production.');
  add('Live credential present', keyFormat(env.CUBIQO_LIVE_TEST_KEY), 'Presence and format only; provider authorization is not tested.');
  add('Research credential present', keyFormat(env.CUBIQO_RESEARCH_TEST_KEY), 'Presence and format only; provider authorization is not tested.');
  add('Fixture execution disabled', env.CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED !== 'true', 'Research mode is not a fixture execution session.');
  const duo = env.CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED === 'true';
  if (duo) {
    let configurationOK = false;
    try { configurationOK = typeof createDuoResearchPublisher({env,fetchImpl}) === 'function'; } catch {}
    add('Duo configuration', configurationOK, 'Requires a fixed isolated project, distinct task and test user token.');
    if (configurationOK && checks.every(check => check.ok)) {
      try {
        const reader = createDuoStatusReader({projectID:env.CUBIQO_DUO_TEST_PROJECT_ID,accessToken:env.CUBIQO_DUO_TEST_ACCESS_TOKEN,fetchImpl});
        const result = await reader.read();
        add('Duo read-only probe', result.total === 1 && result.completed === 0 && result.failed === 0,
          'One unfinished task expected. This aggregate check does not verify task identity, publication permission or database isolation.');
      } catch {
        add('Duo read-only probe', false, 'Local authenticated status endpoint unavailable or rejected the request.');
      }
    }
  }
  return {ready:checks.every(check => check.ok),duo,checks};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkResearchReadiness();
  for (const check of result.checks) console.log((check.ok ? 'PASS ' : 'FAIL ') + check.name + ': ' + check.detail);
  console.log(result.ready ? 'Ready for a manually authorized trial; live provider capability is not verified.' :
    'Not ready. No OpenAI request was made.');
  process.exitCode = result.ready ? 0 : 2;
}
