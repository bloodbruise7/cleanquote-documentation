import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIMILARITY_CUTOFF,
  answer,
  assistantResponseSchema,
  promptLimits,
} from '../lib/brain-answer.ts';
import {
  formatRetryDuration,
  handleAsk,
  handleAskStatus,
  retryAfterSeconds,
} from '../lib/ai-handler.ts';
import { resolveAskPageState } from '../app/ask/ask-state.ts';

const origin = 'https://documentation.example.invalid';
const identity = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant_fixture_01',
};
const validCid = '22222222-2222-4222-8222-222222222222';
const validTurnId = '33333333-3333-4333-8333-333333333333';

function jsonRequest(body, headers = {}) {
  return new Request(origin + '/api/ai', {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function makeDeps(overrides = {}) {
  const calls = {
    getIdentity: 0,
    loadConversation: [],
    rpc: [],
    answer: [],
  };
  const deps = {
    isSameOrigin: (req) => req.headers.get('origin') === origin,
    getIdentity: async () => {
      calls.getIdentity++;
      return identity;
    },
    loadConversation: async (cid, tenantId, userId) => {
      calls.loadConversation.push({ cid, tenantId, userId });
      return [];
    },
    rpc: async (name, payload) => {
      calls.rpc.push({ name, payload });
      if (name === 'docs_take_assistant_quota') return 'ok';
      if (name === 'docs_save_turn') return true;
      if (name === 'docs_record_feedback') return true;
      throw new Error('Unexpected rpc: ' + name);
    },
    answer: async (question, history) => {
      calls.answer.push({ question, history });
      return {
        role: 'assistant',
        id: validTurnId,
        area: 'scheduling',
        intent: 'change',
        topic: '/docs/scheduling#reschedule',
        top_score: 0.84,
        supported: true,
        content: 'Open the job and choose Reschedule.',
        citations: [
          {
            title: 'Scheduling — Reschedule',
            url: '/docs/scheduling#reschedule',
            passage: 'Open the job and choose Reschedule.',
          },
        ],
      };
    },
    now: () => Date.UTC(2026, 11, 7, 15, 20, 0),
    ...overrides,
  };
  return { deps, calls };
}

test('rejects wrong origin (403) and unauthenticated requests (401) before any storage, rpc or AI calls', async () => {
  const { deps, calls } = makeDeps();
  const badOrigin = await handleAsk(
    jsonRequest(
      { question: 'How do quotes work?' },
      { origin: 'https://other.example.invalid' },
    ),
    deps,
  );
  assert.equal(badOrigin.status, 403);
  assert.deepEqual(await badOrigin.json(), { error: 'Invalid request origin.' });
  assert.equal(calls.getIdentity, 0);
  assert.equal(calls.loadConversation.length, 0);
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.answer.length, 0);

  const noAuth = makeDeps({ getIdentity: async () => null });
  const unauth = await handleAsk(
    jsonRequest({ question: 'How do quotes work?' }),
    noAuth.deps,
  );
  assert.equal(unauth.status, 401);
  assert.deepEqual(await unauth.json(), { error: 'Sign in to ask a question.' });
  assert.equal(noAuth.calls.loadConversation.length, 0);
  assert.equal(noAuth.calls.rpc.length, 0);
  assert.equal(noAuth.calls.answer.length, 0);
});

test('GET /api/ai returns signedIn status with private no-store headers and no identity fields', async () => {
  const signedOut = await handleAskStatus({
    getSupportSession: async () => null,
  });
  assert.equal(signedOut.status, 200);
  assert.equal(signedOut.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await signedOut.json(), { signedIn: false });

  const staffOnly = await handleAskStatus({
    getSupportSession: async () => ({
      userId: identity.userId,
      staffOnly: true,
    }),
  });
  assert.equal(staffOnly.status, 200);
  assert.equal(staffOnly.headers.get('cache-control'), 'private, no-store');
  const staffBody = await staffOnly.json();
  assert.deepEqual(staffBody, { signedIn: false, staffOnly: true });
  assert.equal('userId' in staffBody, false);
  assert.equal('email' in staffBody, false);

  const member = await handleAskStatus({
    getSupportSession: async () => ({
      userId: identity.userId,
      tenantId: identity.tenantId,
    }),
  });
  assert.equal(member.status, 200);
  assert.equal(member.headers.get('cache-control'), 'private, no-store');
  const memberBody = await member.json();
  assert.deepEqual(memberBody, { signedIn: true });
  assert.equal('userId' in memberBody, false);
  assert.equal('tenantId' in memberBody, false);
});

test('validates body size (413), conversationId (400), question length (400), ownership (404) and 40-message cap (409)', async () => {
  const { deps, calls } = makeDeps({
    loadConversation: async (cid) => {
      if (cid === validCid) return null;
      return Array.from({ length: 40 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: 'turn ' + i,
      }));
    },
  });

  const tooBig = await handleAsk(
    jsonRequest({ question: 'a'.repeat(12500) }),
    deps,
  );
  assert.equal(tooBig.status, 413);
  assert.deepEqual(await tooBig.json(), { error: 'Question too long.' });

  const badCid = await handleAsk(
    jsonRequest({ conversationId: 'not-a-uuid', question: 'Hello?' }),
    deps,
  );
  assert.equal(badCid.status, 400);
  assert.deepEqual(await badCid.json(), { error: 'Invalid conversation.' });

  const tooLongQuestion = await handleAsk(
    jsonRequest({ question: 'q'.repeat(1801) }),
    deps,
  );
  assert.equal(tooLongQuestion.status, 400);
  assert.deepEqual(await tooLongQuestion.json(), {
    error: 'Enter a question of up to 1,800 characters.',
  });

  const foreignConversation = await handleAsk(
    jsonRequest({ conversationId: validCid, question: 'Hello?' }),
    deps,
  );
  assert.equal(foreignConversation.status, 404);
  assert.deepEqual(await foreignConversation.json(), {
    error: 'Conversation unavailable.',
  });

  const fullCid = '44444444-4444-4444-8444-444444444444';
  const fullConversation = await handleAsk(
    jsonRequest({ conversationId: fullCid, question: 'One more?' }),
    deps,
  );
  assert.equal(fullConversation.status, 409);
  assert.deepEqual(await fullConversation.json(), {
    error: 'Start a new conversation to ask another question.',
  });

  // None of the rejected requests touched quota, save_turn, or Gemini.
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.answer.length, 0);
});

test('enforces per-user and per-business quota with 429, Retry-After header and no AI or save calls', async () => {
  // 15:20:00 UTC -> 40 minutes (2400s) until next UTC hour, 8h40m (31200s) until next UTC day.
  const fixedNow = Date.UTC(2026, 11, 7, 15, 20, 0);
  assert.equal(retryAfterSeconds('user_limit', fixedNow), 2400);
  assert.equal(retryAfterSeconds('tenant_limit', fixedNow), 31200);
  assert.equal(formatRetryDuration(30), '1 minute');
  assert.equal(formatRetryDuration(2400), '40 minutes');
  assert.equal(formatRetryDuration(3600), '1 hour');
  assert.equal(formatRetryDuration(31200), '8 hours and 40 minutes');

  for (const [limit, expectedRetry, expectedFragment] of [
    ['user_limit', 2400, '40 minutes'],
    ['tenant_limit', 31200, '8 hours and 40 minutes'],
  ]) {
    let generateCalls = 0;
    let matchCalls = 0;
    const { deps, calls } = makeDeps({
      now: () => fixedNow,
      rpc: async (name, payload) => {
        calls.rpc.push({ name, payload });
        if (name === 'docs_take_assistant_quota') return limit;
        throw new Error('Unexpected rpc after quota denial: ' + name);
      },
      answer: async (question, history) =>
        answer(question, history, {
          matches: async () => {
            matchCalls++;
            return [];
          },
          generate: async () => {
            generateCalls++;
            return {};
          },
          chatModel: 'gemini-3.5-flash-lite',
          log: () => {},
        }),
    });

    const res = await handleAsk(
      jsonRequest(
        { question: 'How do I create an invoice?' },
        { accept: 'application/x-ndjson' },
      ),
      deps,
    );
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), String(expectedRetry));
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    const body = await res.json();
    assert.equal(body.retryAfter, expectedRetry);
    assert.ok(body.error.includes(expectedFragment), body.error);
    assert.deepEqual(calls.rpc, [
      {
        name: 'docs_take_assistant_quota',
        payload: { tenant: identity.tenantId, actor: identity.userId },
      },
    ]);
    assert.equal(matchCalls, 0);
    assert.equal(generateCalls, 0);
  }
});

test('answer paths cover no_match, model_declined, MAX_TOKENS/parse failure logging, composed answer + verified quotes, responseSchema and prompt caps', async () => {
  // 1. No matches / unanchored / below cutoff -> low_confidence, decline_kind='no_match', top_score recorded, no generate call.
  {
    for (const [returnedMatches, expectedTopScore] of [
      [[], undefined],
      [
        [{ title: 'Overview', url: '/docs/overview', body: 'No anchor.', score: 0.9 }],
        0.9,
      ],
      [
        [
          {
            title: 'Stripe — Fees',
            url: '/docs/connect-stripe#check-the-fees',
            body: 'Below cutoff match.',
            score: SIMILARITY_CUTOFF - 0.1,
          },
        ],
        SIMILARITY_CUTOFF - 0.1,
      ],
    ]) {
      let generateCalls = 0;
      const savedPayloads = [];
      const { deps } = makeDeps({
        rpc: async (name, payload) => {
          if (name === 'docs_take_assistant_quota') return 'ok';
          if (name === 'docs_save_turn') {
            savedPayloads.push(payload);
            return true;
          }
          throw new Error('Unexpected rpc: ' + name);
        },
        answer: (q, h) =>
          answer(q, h, {
            matches: async () => returnedMatches,
            generate: async () => {
              generateCalls++;
              return {};
            },
            chatModel: 'gemini-3.5-flash-lite',
            log: () => {},
          }),
      });
      const res = await handleAsk(
        jsonRequest({
          question: 'Where are custom webhooks?',
          initialQuery: 'webhooks',
        }),
        deps,
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.turn.reason, 'low_confidence');
      assert.equal(body.turn.decline_kind, 'no_match');
      assert.equal(body.turn.top_score, expectedTopScore);
      assert.equal(body.turn.supported, false);
      assert.deepEqual(body.turn.citations, []);
      assert.equal(generateCalls, 0);
      assert.equal(savedPayloads.length, 1);
      assert.equal(savedPayloads[0].answer.decline_kind, 'no_match');
      assert.equal(savedPayloads[0].answer.top_score, expectedTopScore);
    }
  }

  // 2. Composed answer with no verified quotes -> low_confidence, decline_kind='model_declined', composed answer withheld.
  {
    const turn = await answer('Can CleanQuote file taxes?', [], {
      matches: async () => [
        {
          title: 'Stripe — Check the fees',
          url: '/docs/connect-stripe#check-the-fees',
          body: 'CleanQuote charges a **1% platform fee** on card and bank payments.',
          score: 0.72,
        },
      ],
      generate: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    answer: 'Yes, CleanQuote files all your taxes automatically.',
                    quotes: [
                      {
                        source: 0,
                        text: 'CleanQuote files quarterly taxes automatically.',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
      chatModel: 'gemini-3.5-flash-lite',
      log: () => {},
    });
    assert.equal(turn.supported, false);
    assert.equal(turn.reason, 'low_confidence');
    assert.equal(turn.decline_kind, 'model_declined');
    assert.equal(turn.top_score, 0.72);
    assert.equal(turn.content.includes('files all your taxes'), false);
    assert.deepEqual(turn.citations, []);
  }

  // 3. MAX_TOKENS finish or unparseable JSON -> reason='unavailable', structured log with NO user text/secrets.
  {
    const logs = [];
    const secretQuestion = 'PRIVATE_USER_QUESTION_SHOULD_NOT_LOG';
    const maxTokensTurn = await answer(secretQuestion, [], {
      matches: async () => [
        {
          title: 'Invoices — Send',
          url: '/docs/invoices#send',
          body: 'Open the invoice and select **Send Invoice** to email the customer.',
          score: 0.85,
        },
      ],
      generate: async () => ({
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: { parts: [{ text: '{"answer":"truncated' }] },
          },
        ],
      }),
      chatModel: 'gemini-3.5-flash-lite',
      log: (entry) => logs.push(entry),
    });
    assert.equal(maxTokensTurn.reason, 'unavailable');
    assert.equal(maxTokensTurn.supported, false);
    assert.equal(maxTokensTurn.decline_kind, undefined);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].event, 'docs-assistant');
    assert.equal(logs[0].status, 'provider_finish');
    assert.equal(logs[0].finishReason, 'MAX_TOKENS');
    assert.equal(JSON.stringify(logs[0]).includes(secretQuestion), false);

    const parseLogs = [];
    const badJsonTurn = await answer(secretQuestion, [], {
      matches: async () => [
        {
          title: 'Invoices — Send',
          url: '/docs/invoices#send',
          body: 'Open the invoice and select **Send Invoice** to email the customer.',
          score: 0.85,
        },
      ],
      generate: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ text: 'not valid json {' }] },
          },
        ],
      }),
      chatModel: 'gemini-3.5-flash-lite',
      log: (entry) => parseLogs.push(entry),
    });
    assert.equal(badJsonTurn.reason, 'unavailable');
    assert.equal(badJsonTurn.supported, false);
    assert.equal(parseLogs.length, 1);
    assert.equal(parseLogs[0].status, 'invalid_response');
    assert.equal(JSON.stringify(parseLogs[0]).includes(secretQuestion), false);
  }

  // 4. Valid composed answer + normalized quote + one invented quote dropped individually; responseSchema + prompt caps sent.
  {
    const longHistory = Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: 'H'.repeat(1200) + i,
    }));
    const rawMatches = Array.from({ length: 8 }, (_, i) => ({
      title: `Invoices — Step ${i}`,
      url: `/docs/invoices#step-${i}`,
      body:
        i === 0
          ? 'Open the invoice and click **Send Invoice** to email it. ' +
            'X'.repeat(3000)
          : 'Body ' + 'Y'.repeat(3000),
      score: 0.9 - i * 0.01,
    }));
    let capturedGenerate = null;
    const turn = await answer('How do I send an invoice?', longHistory, {
      matches: async () => rawMatches,
      generate: async (model, method, body) => {
        capturedGenerate = { model, method, body };
        return {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning' },
                  {
                    text: JSON.stringify({
                      answer:
                        'Open the invoice and select Send Invoice to email it to your customer.',
                      quotes: [
                        {
                          source: 0,
                          text: 'Open the invoice and click Send Invoice to email it.',
                        },
                        {
                          source: 0,
                          text: 'Invented second quote that should be dropped.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        };
      },
      chatModel: 'gemini-3.5-flash-lite',
      log: () => {},
    });

    assert.equal(turn.supported, true);
    assert.equal(turn.reason, undefined);
    assert.equal(turn.top_score, 0.9);
    assert.equal(
      turn.content,
      'Open the invoice and select Send Invoice to email it to your customer.',
    );
    assert.deepEqual(turn.citations, [
      {
        title: 'Invoices — Step 0',
        url: '/docs/invoices#step-0',
        passage: 'Open the invoice and click **Send Invoice** to email it.',
      },
    ]);

    assert.equal(capturedGenerate.model, 'gemini-3.5-flash-lite');
    assert.equal(capturedGenerate.method, 'generateContent');
    assert.deepEqual(
      capturedGenerate.body.generationConfig.responseSchema,
      assistantResponseSchema,
    );
    assert.deepEqual(capturedGenerate.body.generationConfig.thinkingConfig, {
      thinkingLevel: 'MINIMAL',
    });
    const promptPayload = JSON.parse(
      capturedGenerate.body.contents[0].parts[0].text,
    );
    assert.equal(promptPayload.prior.length, promptLimits.maxPriorTurns);
    for (const item of promptPayload.prior) {
      assert.ok(item.content.length <= promptLimits.maxPriorTurnChars);
    }
    assert.equal(promptPayload.excerpts.length, promptLimits.maxExcerpts);
    for (const excerpt of promptPayload.excerpts) {
      assert.ok(excerpt.length <= promptLimits.maxExcerptChars);
    }
  }
});

test('positive and negative feedback use docs_record_feedback with no Gemini call or quota and reject invalid values', async () => {
  const { deps, calls } = makeDeps({
    rpc: async (name, payload) => {
      calls.rpc.push({ name, payload });
      if (name === 'docs_record_feedback') {
        return payload.turn === validTurnId;
      }
      throw new Error('Unexpected rpc during feedback: ' + name);
    },
  });

  const invalidValue = await handleAsk(
    jsonRequest({
      conversationId: validCid,
      feedback: 'maybe',
      turnId: validTurnId,
    }),
    deps,
  );
  assert.equal(invalidValue.status, 400);

  const unknownTurn = await handleAsk(
    jsonRequest({
      conversationId: validCid,
      feedback: 'down',
      turnId: '99999999-9999-4999-8999-999999999999',
    }),
    deps,
  );
  assert.equal(unknownTurn.status, 404);
  assert.deepEqual(await unknownTurn.json(), { error: 'Answer unavailable.' });

  const thumbsUp = await handleAsk(
    jsonRequest({
      conversationId: validCid,
      feedback: 'up',
      turnId: validTurnId,
    }),
    deps,
  );
  assert.equal(thumbsUp.status, 200);
  assert.deepEqual(await thumbsUp.json(), { ok: true });

  const thumbsDown = await handleAsk(
    jsonRequest({
      conversationId: validCid,
      feedback: 'down',
      turnId: validTurnId,
    }),
    deps,
  );
  assert.equal(thumbsDown.status, 200);
  assert.deepEqual(await thumbsDown.json(), { ok: true });

  assert.equal(calls.answer.length, 0);
  assert.ok(
    calls.rpc.every((c) => c.name === 'docs_record_feedback'),
    'feedback must not consume quota or save turns',
  );
  assert.deepEqual(
    calls.rpc.map((c) => c.payload.value),
    ['down', 'up', 'down'],
  );
});

test('NDJSON stream emits status events, verified citations in order, and final {conversationId, turn}; save failure emits a single {error} event', async () => {
  const multiCitations = [
    {
      title: 'Quotes — Create',
      url: '/docs/quotes#create',
      passage: 'Select **New Quote** to start an estimate.',
    },
    {
      title: 'Quotes — Send',
      url: '/docs/quotes#send',
      passage: 'Click **Send Quote** to email the customer.',
    },
  ];
  const { deps } = makeDeps({
    answer: async () => ({
      role: 'assistant',
      id: validTurnId,
      area: 'quotes',
      intent: 'create',
      topic: '/docs/quotes#create',
      top_score: 0.87,
      supported: true,
      content: 'Start an estimate with New Quote, then click Send Quote.',
      citations: multiCitations,
    }),
  });

  const okRes = await handleAsk(
    jsonRequest(
      {
        conversationId: validCid,
        question: 'How do I create and send a quote?',
      },
      { accept: 'application/x-ndjson' },
    ),
    deps,
  );
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get('content-type') ?? '', /application\/x-ndjson/);
  const lines = (await okRes.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

  assert.equal(lines.length, 5);
  assert.deepEqual(lines[0], { status: 'Searching the documentation…' });
  assert.deepEqual(lines[1], { status: 'Saving your conversation…' });
  assert.deepEqual(lines[2], { citation: multiCitations[0], position: 0 });
  assert.deepEqual(lines[3], { citation: multiCitations[1], position: 1 });
  assert.equal(lines[4].conversationId, validCid);
  assert.equal(lines[4].turn.id, validTurnId);
  assert.equal(lines[4].turn.supported, true);

  // Failure in docs_save_turn emits a single { error } event and no citations or final turn.
  const failing = makeDeps({
    rpc: async (name) => {
      if (name === 'docs_take_assistant_quota') return 'ok';
      if (name === 'docs_save_turn') return false;
      throw new Error('Unexpected rpc: ' + name);
    },
  });
  const failRes = await handleAsk(
    jsonRequest(
      { question: 'How do I reschedule?' },
      { accept: 'application/x-ndjson' },
    ),
    failing.deps,
  );
  assert.equal(failRes.status, 200);
  const failEvents = (await failRes.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const errorEvents = failEvents.filter((e) => 'error' in e);
  const citationEvents = failEvents.filter((e) => 'citation' in e);
  const turnEvents = failEvents.filter((e) => 'turn' in e);
  assert.equal(errorEvents.length, 1);
  assert.deepEqual(errorEvents[0], {
    error: 'Your conversation could not be saved. Please try again.',
  });
  assert.equal(citationEvents.length, 0);
  assert.equal(turnEvents.length, 0);
});

test('resolveAskPageState handles staff-only sessions, owned conversation resume, and foreign conversation privacy', async () => {
  const staffState = await resolveAskPageState(
    { conversation: validCid },
    {
      getSupportSession: async () => ({
        userId: identity.userId,
        email: 'staff@example.invalid',
        staffOnly: true,
      }),
      loadConversation: async () => {
        throw new Error('should not load conversation for staff-only session');
      },
    },
  );
  assert.deepEqual(staffState, { kind: 'staff_only' });

  const signedOutState = await resolveAskPageState(
    { q: 'Stripe fees', conversation: validCid },
    {
      getSupportSession: async () => null,
      loadConversation: async () => null,
    },
  );
  assert.deepEqual(signedOutState, {
    kind: 'signed_out',
    query: 'Stripe fees',
    conversationId: validCid,
  });

  const savedTurns = [
    { role: 'user', content: 'What are Stripe fees?' },
    {
      role: 'assistant',
      id: validTurnId,
      supported: true,
      content: 'CleanQuote charges a 1% platform fee.',
      feedback: 'up',
    },
  ];
  const resumed = await resolveAskPageState(
    { conversation: validCid },
    {
      getSupportSession: async () => ({
        userId: identity.userId,
        tenantId: identity.tenantId,
        email: 'owner@example.invalid',
      }),
      loadConversation: async (cid, tenantId, userId) => {
        assert.equal(cid, validCid);
        assert.equal(tenantId, identity.tenantId);
        assert.equal(userId, identity.userId);
        return savedTurns;
      },
    },
  );
  assert.deepEqual(resumed, {
    kind: 'signed_in',
    query: '',
    conversationId: validCid,
    history: savedTurns,
  });

  // Foreign or nonexistent conversation returns empty state and reveals nothing.
  const foreign = await resolveAskPageState(
    { conversation: '99999999-9999-4999-8999-999999999999' },
    {
      getSupportSession: async () => ({
        userId: identity.userId,
        tenantId: identity.tenantId,
        email: 'owner@example.invalid',
      }),
      loadConversation: async () => null,
    },
  );
  assert.deepEqual(foreign, {
    kind: 'signed_in',
    query: '',
    conversationId: '',
    history: [],
  });
});
