const [action, id, token, url] = process.argv.slice(2);
const allowed = new Set(['claim', 'pr_opened', 'release']);
if (!allowed.has(action))
  throw new Error(
    'Use claim | pr_opened <id> <token> <PR URL> | release <id> <token>.',
  );
const endpoint = new URL('/api/ai/gaps', process.env.DOCS_ORIGIN);
const agentToken = process.env.DOCS_GAP_AGENT_TOKEN;
if (endpoint.protocol !== 'https:' || !agentToken)
  throw new Error('Configure DOCS_ORIGIN and the scoped DOCS_GAP_AGENT_TOKEN.');
const response = await fetch(endpoint, {
  method: 'POST',
  redirect: 'error',
  headers: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + agentToken,
  },
  body: JSON.stringify({ action, id, token, url }),
});
if (!response.ok)
  throw new Error('Gap operation failed (' + response.status + ').');
console.log(JSON.stringify(await response.json()));
