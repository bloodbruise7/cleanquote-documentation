import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  claim as clientClaim,
  summary as clientSummary,
  verifyEvidenceRefs,
} from '../scripts/gap-client.mjs';
import { handleRpcMessage } from '../scripts/doc-gaps-mcp.mjs';
import {
  registerTicketHooks,
  TEST_DOCS_ORIGIN,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

const VALID_AGENT_TOKEN = 'test-agent-token-0123456789abcdef0123456789';
const GAP_ID = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
const LEASE_TOKEN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const PINNED_REF = '0123456789abcdef0123456789abcdef01234567:src/billing.ts';
const FAKE_JWT =
  'eyJ' +
  'hbGciOiJIUzI1NiJ9.' +
  'eyJzdWIiOiJmaXh0dXJlIn0.' +
  'abcdefghijklmnop123456';

const CONVERSATION_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const TICKET_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

// Private rows the egress guard loads for a claimed gap (fictional customer data).
function privateContextFetch(url, context = {}) {
  if (url.pathname === '/rest/v1/doc_gaps') {
    if (context.missing) return Response.json([]);
    return Response.json([
      {
        id: GAP_ID,
        conversation_id: context.conversation ? CONVERSATION_ID : null,
        ticket_id: context.ticket ? TICKET_ID : null,
        triage_notes: context.triageNotes ?? null,
      },
    ]);
  }
  if (url.pathname === '/rest/v1/docs_conversations') {
    return Response.json([context.conversation]);
  }
  if (url.pathname === '/rest/v1/support_tickets') {
    return Response.json([context.ticket]);
  }
  if (url.pathname === '/rest/v1/support_replies') {
    return Response.json(context.replies ?? []);
  }
  return null;
}

function agentRequest(body, token = VALID_AGENT_TOKEN) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (token !== null) headers.set('authorization', 'Bearer ' + token);
  return new Request(`${TEST_DOCS_ORIGIN}/api/ai/gaps`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

let hooks;
let aiGapsRoute;
let priorFetch;
let restoreEnv;

before(async () => {
  hooks = registerTicketHooks();
  aiGapsRoute = await import('../app/api/ai/gaps/route.ts');
});

after(() => {
  hooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv({
    DOCS_GAP_AGENT_TOKEN: VALID_AGENT_TOKEN,
  });
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
});

test('POST /api/ai/gaps rejects missing, short, or wrong bearer tokens with 401', async () => {
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    throw new Error('should not call DB on 401');
  };

  assert.equal((await aiGapsRoute.POST(agentRequest({ action: 'claim' }, null))).status, 401);
  assert.equal((await aiGapsRoute.POST(agentRequest({ action: 'claim' }, 'wrong-token'))).status, 401);

  process.env.DOCS_GAP_AGENT_TOKEN = 'too-short-token';
  assert.equal((await aiGapsRoute.POST(agentRequest({ action: 'claim' }, 'too-short-token'))).status, 401);

  delete process.env.DOCS_GAP_AGENT_TOKEN;
  assert.equal((await aiGapsRoute.POST(agentRequest({ action: 'claim' }, VALID_AGENT_TOKEN))).status, 401);
  assert.equal(fetches, 0);
});

test('POST /api/ai/gaps maps claim rows (with optional notes), handles null, bad PR URLs, 409, and numeric-only summary', async () => {
  let claimResponse = [];
  let finishResult = true;

  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/rpc/docs_claim_gap') {
      return Response.json(claimResponse);
    }
    if (url.pathname === '/rest/v1/rpc/docs_finish_gap') {
      return Response.json(finishResult);
    }
    if (url.pathname === '/rest/v1/rpc/docs_gap_queue_summary') {
      return Response.json([
        { approved_unclaimed: 3, claimed: 1, pr_opened: 2, ignored_extra: 'must not leak' },
      ]);
    }
    const contextResponse = privateContextFetch(url);
    if (contextResponse) return contextResponse;
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // claim null -> null
  claimResponse = [];
  const emptyRes = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
  assert.equal(emptyRes.status, 200);
  assert.equal(await emptyRes.json(), null);

  // claim row without notes -> omits notes
  claimResponse = [
    {
      id: GAP_ID,
      token: LEASE_TOKEN,
      reason: 'low_confidence',
      area: 'invoicing',
      intent: 'find',
      topic_url: '/docs/invoicing',
      question: 'How do I export a monthly invoice report?',
      refs: [PINNED_REF],
      notes: null,
    },
  ];
  const noNotesRes = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
  assert.equal(noNotesRes.status, 200);
  assert.deepEqual(await noNotesRes.json(), {
    id: GAP_ID,
    token: LEASE_TOKEN,
    reason: 'low_confidence',
    area: 'invoicing',
    intent: 'find',
    publicDoc: '/docs/invoicing',
    question: 'How do I export a monthly invoice report?',
    evidenceRefs: [PINNED_REF],
  });

  // claim row with sanitized notes -> includes notes
  claimResponse[0].notes = 'Cover CSV and PDF options.';
  const withNotesRes = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
  assert.equal(withNotesRes.status, 200);
  assert.deepEqual(await withNotesRes.json(), {
    id: GAP_ID,
    token: LEASE_TOKEN,
    reason: 'low_confidence',
    area: 'invoicing',
    intent: 'find',
    publicDoc: '/docs/invoicing',
    question: 'How do I export a monthly invoice report?',
    evidenceRefs: [PINNED_REF],
    notes: 'Cover CSV and PDF options.',
  });

  // Bad PR URLs -> 400
  for (const badUrl of [
    'https://github.com/attacker/cleanquote-documentation/pull/1',
    'https://github.com/bloodbruise7/cleanquote-documentation/pull/0',
    'https://github.com/bloodbruise7/cleanquote-documentation/pull/12/',
    'http://github.com/bloodbruise7/cleanquote-documentation/pull/12',
  ]) {
    const res = await aiGapsRoute.POST(
      agentRequest({
        action: 'pr_opened',
        id: GAP_ID,
        token: LEASE_TOKEN,
        url: badUrl,
      }),
    );
    assert.equal(res.status, 400, `Expected 400 for bad PR URL ${badUrl}`);
  }

  // RPC false -> 409
  finishResult = false;
  const conflictRes = await aiGapsRoute.POST(
    agentRequest({
      action: 'pr_opened',
      id: GAP_ID,
      token: LEASE_TOKEN,
      url: 'https://github.com/bloodbruise7/cleanquote-documentation/pull/12',
    }),
  );
  assert.equal(conflictRes.status, 409);

  // Summary contains strictly numbers and no free text
  const sumRes = await aiGapsRoute.POST(agentRequest({ action: 'summary' }));
  assert.equal(sumRes.status, 200);
  const sumData = await sumRes.json();
  assert.deepEqual(sumData, { approvedUnclaimed: 3, claimed: 1, prOpened: 2 });
  for (const val of Object.values(sumData)) {
    assert.equal(typeof val, 'number');
  }
});

test('POST /api/ai/gaps release sends the gap back to owner review instead of the front of the approved queue', async () => {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    calls.push({ path: url.pathname, body: init.body ? JSON.parse(init.body) : null });
    if (url.pathname === '/rest/v1/rpc/docs_return_gap_to_review') return Response.json(true);
    throw new Error('Unexpected fetch: ' + url.href);
  };
  const res = await aiGapsRoute.POST(
    agentRequest({ action: 'release', id: GAP_ID, token: LEASE_TOKEN }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [
    {
      path: '/rest/v1/rpc/docs_return_gap_to_review',
      body: { gap_id: GAP_ID, token: LEASE_TOKEN },
    },
  ]);
  // A release never goes through docs_finish_gap(..., 'open') any more.
  assert.equal(calls.some((c) => c.path === '/rest/v1/rpc/docs_finish_gap'), false);
});

test('POST /api/ai/gaps egress sanitization guard blocks private email, phone, UUID, and token and returns the gap to owner review', async () => {
  const badPayloads = [
    {
      label: 'email in question',
      question: 'Why did customer@alpha.example.invalid fail to sign in?',
      notes: null,
    },
    {
      label: 'phone in notes',
      question: 'How do I update my company contact settings?',
      notes: 'Customer phone (555) 234-5678 was mentioned.',
    },
    {
      label: 'uuid in question',
      question: 'Why did record 11111111-1111-4111-8111-111111111111 vanish?',
      notes: null,
    },
    {
      label: 'token in notes',
      question: 'How do I refresh my webhook secret?',
      notes: `Seen token ${FAKE_JWT} in logs.`,
    },
  ];

  for (const item of badPayloads) {
    const released = [];
    const returned = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (url.pathname === '/rest/v1/rpc/docs_claim_gap') {
        return Response.json([
          {
            id: GAP_ID,
            token: LEASE_TOKEN,
            reason: 'low_confidence',
            area: 'general',
            intent: 'understand',
            topic_url: '/docs/getting-started',
            question: item.question,
            refs: [PINNED_REF],
            notes: item.notes,
          },
        ]);
      }
      if (url.pathname === '/rest/v1/rpc/docs_finish_gap') {
        released.push(JSON.parse(init.body));
        return Response.json(true);
      }
      if (url.pathname === '/rest/v1/rpc/docs_return_gap_to_review') {
        returned.push(JSON.parse(init.body));
        return Response.json(true);
      }
      const contextResponse = privateContextFetch(url);
      if (contextResponse) return contextResponse;
      throw new Error('Unexpected fetch: ' + url.href);
    };

    const res = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
    assert.equal(res.status, 422, `Expected 422 block for ${item.label}`);
    const bodyText = await res.text();
    assert.equal(bodyText.includes('alpha.example.invalid'), false);
    assert.equal(bodyText.includes('234-5678'), false);
    assert.equal(bodyText.includes('11111111-1111'), false);
    assert.equal(bodyText.includes(FAKE_JWT), false);
    // Releasing would put the gap back at the head of the approved queue, where every
    // later claim leases it again and fails; it must go back to owner review instead.
    assert.equal(released.length, 0, `Blocked gap must not be released for ${item.label}`);
    assert.deepEqual(returned, [{ gap_id: GAP_ID, token: LEASE_TOKEN }]);
  }
});

function claimRow(overrides = {}) {
  return {
    id: GAP_ID,
    token: LEASE_TOKEN,
    reason: 'ticket_escalation',
    area: 'invoicing',
    intent: 'find',
    topic_url: '/docs/invoicing',
    question: 'How do I resend an invoice reminder to a customer?',
    refs: [PINNED_REF],
    notes: null,
    ...overrides,
  };
}

function egressHarness(row, context) {
  const calls = { released: [], returned: [] };
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/rpc/docs_claim_gap') return Response.json([row]);
    if (url.pathname === '/rest/v1/rpc/docs_finish_gap') {
      calls.released.push(JSON.parse(init.body));
      return Response.json(true);
    }
    if (url.pathname === '/rest/v1/rpc/docs_return_gap_to_review') {
      calls.returned.push(JSON.parse(init.body));
      return Response.json(true);
    }
    if (context === 'unavailable' && url.pathname !== '/rest/v1/rpc/docs_claim_gap') {
      return new Response('down', { status: 503 });
    }
    const contextResponse = privateContextFetch(url, context);
    if (contextResponse) return contextResponse;
    throw new Error('Unexpected fetch: ' + url.href);
  };
  return calls;
}

// Fictional private context for one escalated conversation.
const PRIVATE_CONTEXT = {
  conversation: {
    tenant_id: 'biz_sparkle_co',
    user_id: '77777777-7777-4777-8777-777777777777',
    messages: [
      {
        role: 'user',
        content: 'My dispatcher cannot archive old recurring commercial cleaning routes on Fridays.',
      },
      { role: 'assistant', content: 'I could not find a documented answer.' },
    ],
  },
  ticket: {
    subject: 'Reminder emails stopped after the November price change',
    tenant_id: 'biz_sparkle_co',
    user_id: '77777777-7777-4777-8777-777777777777',
    customer_email: 'jane.doe@sparkle-maids.example',
    transcript: [],
  },
  replies: [
    { body: 'I reset the reminder schedule on your Sparkle account and resent invoice reminders manually.' },
  ],
  triageNotes: 'Owner of the Hillcrest franchise keeps hitting this every Monday morning.',
};

test('POST /api/ai/gaps re-runs the full private-content lint at egress against the gap private context', async () => {
  // Each of these passes the pattern-only check the route used to run at egress, so a row
  // approved by an older guard (or written outside the staff route) would have left.
  const leaks = [
    ['conversation verbatim', { question: 'Why can a dispatcher not archive old recurring commercial cleaning routes?' }],
    ['ticket subject verbatim', { question: 'Why have reminder emails stopped after the November price change?' }],
    ['staff reply verbatim', { notes: 'Explain how to reset the reminder schedule on your Sparkle account and resend invoices.' }],
    ['triage notes verbatim', { notes: 'The owner of the Hillcrest franchise keeps hitting this every Monday morning.' }],
    ['tenant id written with spaces', { question: 'Why does biz sparkle co not see invoice reminders?' }],
    ['customer name from email', { notes: 'Jane Doe reported that reminders stopped.' }],
    ['email domain spelled out', { notes: 'Seen on sparkle-maids dot example accounts.' }],
    ['tenant id inside an evidence ref path', { refs: [PINNED_REF, '0123456789abcdef0123456789abcdef01234567:src/biz_sparkle_co/reminders.ts'] }],
  ];
  for (const [label, overrides] of leaks) {
    const row = claimRow(overrides);
    const calls = egressHarness(row, PRIVATE_CONTEXT);
    const res = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
    assert.equal(res.status, 422, `Expected 422 for ${label}`);
    const body = await res.text();
    for (const secret of ['Sparkle', 'sparkle', 'Hillcrest', 'Jane', 'dispatcher', 'November']) {
      assert.equal(body.includes(secret), false, `${label}: response leaked ${secret}`);
    }
    assert.deepEqual(calls.returned, [{ gap_id: GAP_ID, token: LEASE_TOKEN }], label);
    assert.equal(calls.released.length, 0, label);
  }

  // Positive control: a generalized question and notes with the same private context leave.
  const clean = claimRow({ notes: 'Cover manual resend and the automatic reminder schedule.' });
  const calls = egressHarness(clean, PRIVATE_CONTEXT);
  const ok = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {
    id: GAP_ID,
    token: LEASE_TOKEN,
    reason: 'ticket_escalation',
    area: 'invoicing',
    intent: 'find',
    publicDoc: '/docs/invoicing',
    question: 'How do I resend an invoice reminder to a customer?',
    evidenceRefs: [PINNED_REF],
    notes: 'Cover manual resend and the automatic reminder schedule.',
  });
  assert.equal(calls.returned.length + calls.released.length, 0);
});

test('POST /api/ai/gaps egress guard sees through Unicode-obfuscated contact details', async () => {
  const obfuscated = [
    ['full-width at sign', 'Ask jane\uFF20sparkle-maids about reminders.'],
    ['small at sign', 'Ask jane\uFE6Bsparkle-maids about reminders.'],
    ['zero-width space in phone', 'Customer line 555\u200B-234-5678 gets reminders.'],
    ['en dash phone', 'Customer line 555\u2013234\u20135678 gets reminders.'],
    ['full-width digits', 'Invoice \uFF11\uFF10\uFF14\uFF12\uFF13\uFF13 reminder failed.'],
    ['soft hyphen in account number', 'Account 104\u00AD233 reminder failed.'],
    ['zero-width in domain', 'Reminders from acme-cleaning\u200B.com bounce.'],
    ['spelled-out email', 'Write to jane at sparkle dot com for reminders.'],
    ['Cyrillic look-alike in domain', 'Reminders from acme.\u0441om bounce.'],
  ];
  for (const [label, notes] of obfuscated) {
    const calls = egressHarness(claimRow({ notes }), {});
    const res = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
    assert.equal(res.status, 422, `Expected 422 for ${label}`);
    assert.deepEqual(calls.returned, [{ gap_id: GAP_ID, token: LEASE_TOKEN }], label);
  }
});

test('POST /api/ai/gaps never returns a gap when its private context cannot be checked or the row is malformed', async () => {
  // Context lookup fails: nothing leaves and the lease goes back to the approved queue
  // (a transient error is not the gap's fault, so its approval is kept).
  let calls = egressHarness(claimRow(), 'unavailable');
  let res = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
  assert.equal(res.status, 503);
  assert.equal((await res.text()).includes('invoice reminder'), false);
  assert.deepEqual(calls.released, [
    { gap_id: GAP_ID, token: LEASE_TOKEN, next_status: 'open', pull_url: null },
  ]);
  assert.equal(calls.returned.length, 0);

  // Gap row vanished between claim and lookup.
  calls = egressHarness(claimRow(), { missing: true });
  res = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
  assert.equal(res.status, 422);

  // Free text where an enum label is expected.
  for (const overrides of [
    { area: 'Jane Doe at Sparkle Maids' },
    { intent: 'call 555 234 5678' },
    { reason: null },
    { refs: Array.from({ length: 9 }, () => PINNED_REF) },
  ]) {
    calls = egressHarness(claimRow(overrides), {});
    res = await aiGapsRoute.POST(agentRequest({ action: 'claim' }));
    assert.equal(res.status, 422, JSON.stringify(overrides));
    const body = await res.text();
    assert.equal(body.includes('Jane'), false);
    assert.equal(body.includes('555'), false);
    assert.deepEqual(calls.returned, [{ gap_id: GAP_ID, token: LEASE_TOKEN }]);
  }
});

test('gap-client sends X-Docs-Preview only when configured, uses redirect:error, and verifies refs against git', async () => {
  const seenRequests = [];
  const fakeFetch = async (url, init) => {
    seenRequests.push({ url: String(url), init });
    return Response.json({ approvedUnclaimed: 1, claimed: 0, prOpened: 0 });
  };

  // Reject non-https origin
  await assert.rejects(
    clientClaim(
      { origin: 'http://docs.example', token: VALID_AGENT_TOKEN, fetchImpl: fakeFetch },
      {},
    ),
    /https/,
  );

  // Without DOCS_PREVIEW_SECRET -> no X-Docs-Preview header
  await clientSummary(
    { origin: TEST_DOCS_ORIGIN, token: VALID_AGENT_TOKEN, fetchImpl: fakeFetch },
    {},
  );
  assert.equal(seenRequests[0].init.redirect, 'error');
  assert.ok(seenRequests[0].init.signal);
  assert.equal(seenRequests[0].init.headers['X-Docs-Preview'], undefined);

  // With DOCS_PREVIEW_SECRET -> sends X-Docs-Preview header
  await clientSummary(
    {
      origin: TEST_DOCS_ORIGIN,
      token: VALID_AGENT_TOKEN,
      previewSecret: 'preview-gate-secret',
      fetchImpl: fakeFetch,
    },
    {},
  );
  assert.equal(
    seenRequests[1].init.headers['X-Docs-Preview'],
    'preview-gate-secret',
  );

  // Real local temp git repo verification via verifyEvidenceRefs
  const repoDir = mkdtempSync(path.join(tmpdir(), 'cq-refs-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: repoDir });
    writeFileSync(path.join(repoDir, 'billing.ts'), 'export const x = 1;\n', 'utf8');
    execFileSync('git', ['add', 'billing.ts'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir })
      .toString('utf8')
      .trim();

    const good = verifyEvidenceRefs([`${sha}:billing.ts`], { checkoutDir: repoDir });
    assert.equal(good.ok, true);
    assert.equal(good.results[0].valid, true);

    const missing = verifyEvidenceRefs([`${sha}:missing.ts`], { checkoutDir: repoDir });
    assert.equal(missing.ok, false);
    assert.equal(missing.results[0].valid, false);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('spawned doc-gaps-mcp.mjs answers initialize and tools/list over stdio and dispatches tools/call', async () => {
  const mcpPath = fileURLToPath(
    new URL('../scripts/doc-gaps-mcp.mjs', import.meta.url),
  );
  const child = spawn(process.execPath, [mcpPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, DOCS_GAP_AGENT_TOKEN: '', DOCS_ORIGIN: '' },
  });

  const responses = [];
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const received = new Promise((resolve, reject) => {
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        responses.push(JSON.parse(line));
        if (responses.length >= 2) resolve();
      }
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (responses.length < 2) {
        reject(new Error(`MCP exited early (${code}): ${stderr}`));
      }
    });
  });

  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    }) + '\n',
  );
  child.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
  );
  child.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n',
  );

  await received;
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));

  assert.equal(stderr, '');
  assert.equal(responses[0].id, 1);
  assert.equal(responses[0].result.serverInfo.name, 'cleanquote-doc-gaps');
  assert.ok(responses[0].result.capabilities.tools);

  assert.equal(responses[1].id, 2);
  const toolNames = responses[1].result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    'claim_doc_gap',
    'release_doc_gap',
    'mark_doc_gap_pr_opened',
    'doc_gap_queue_summary',
    'verify_evidence_refs',
  ]);
  for (const tool of responses[1].result.tools) {
    assert.match(tool.description, /lease token/i);
    assert.match(tool.description, /never/i);
  }

  // Unit-check tools/call dispatch via handleRpcMessage
  const sumCall = await handleRpcMessage(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'doc_gap_queue_summary', arguments: {} },
    },
    { summary: async () => ({ approvedUnclaimed: 2, claimed: 0, prOpened: 1 }) },
  );
  assert.equal(sumCall.id, 3);
  assert.deepEqual(JSON.parse(sumCall.result.content[0].text), {
    approvedUnclaimed: 2,
    claimed: 0,
    prOpened: 1,
  });
});
