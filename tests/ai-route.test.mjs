import assert from 'node:assert/strict';
import test from 'node:test';
import { answer, promptLimits } from '../lib/brain-answer.ts';
import {
  formatRetryDuration,
  handleAsk,
  retryAfterSeconds,
} from '../lib/ai-handler.ts';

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
      if (name === 'docs_negative_feedback') return true;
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
    jsonRequest({ question: 'How do quotes work?' }, { origin: 'https://other.example.invalid' }),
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

test('answer paths cover low_confidence, unavailable (matches error or bad JSON), valid quotes, minimal thinking and prompt caps', async () => {
  // 1. No matches -> low_confidence, supported=false, saved via docs_save_turn (no generate call).
  {
    for (const returnedMatches of [
      [],
      [{ title: 'Overview', url: '/docs/overview', body: 'No anchor.', score: 0.9 }],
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
      assert.equal(body.turn.supported, false);
      assert.deepEqual(body.turn.citations, []);
      assert.equal(generateCalls, 0);
      assert.equal(savedPayloads.length, 1);
      assert.equal(savedPayloads[0].expected_length, 0);
      assert.equal(savedPayloads[0].answer.reason, 'low_confidence');
      assert.equal(savedPayloads[0].answer.supported, false);
      assert.deepEqual(
        savedPayloads[0].searches.map((s) => s.query),
        ['webhooks', 'Where are custom webhooks?'],
      );
    }
  }

  // 2. matches throwing (global daily ceiling / budget denied or unpublished index) -> unavailable, still saved, no generate call.
  {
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
          matches: async () => {
            throw new Error('AI unavailable.');
          },
          generate: async () => {
            generateCalls++;
            return {};
          },
          chatModel: 'gemini-3.5-flash-lite',
        }),
    });
    const res = await handleAsk(
      jsonRequest({ question: 'How do I send a receipt?' }),
      deps,
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.turn.reason, 'unavailable');
    assert.equal(body.turn.supported, false);
    assert.equal(generateCalls, 0);
    assert.equal(savedPayloads.length, 1);
    assert.equal(savedPayloads[0].answer.reason, 'unavailable');
    assert.equal(savedPayloads[0].answer.supported, false);
  }

  // 3. Unparseable model JSON -> unavailable, still saved.
  {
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
          matches: async () => [
            {
              title: 'Invoices — Send',
              url: '/docs/invoices#send',
              body: 'Open the invoice and select Send Invoice to email the customer.',
              score: 0.85,
            },
          ],
          generate: async () => ({
            candidates: [{ content: { parts: [{ text: 'not valid json {' }] } }],
          }),
          chatModel: 'gemini-3.5-flash-lite',
        }),
    });
    const res = await handleAsk(
      jsonRequest({ question: 'How do I send an invoice?' }),
      deps,
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.turn.reason, 'unavailable');
    assert.equal(body.turn.supported, false);
    assert.equal(savedPayloads.length, 1);
    assert.equal(savedPayloads[0].answer.reason, 'unavailable');
  }

  // 4. Valid quotes -> supported=true, source-owned URLs, minimal thinking level, capped excerpts & prior turns.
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
          ? 'Open the invoice and click Send Invoice to email it. ' + 'X'.repeat(3000)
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
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning' },
                  {
                    text: JSON.stringify({
                      quotes: [
                        {
                          source: 0,
                          text: 'Open the invoice and click Send Invoice to email it.',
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
    });

    assert.equal(turn.supported, true);
    assert.equal(turn.reason, undefined);
    assert.deepEqual(turn.citations, [
      {
        title: 'Invoices — Step 0',
        url: '/docs/invoices#step-0',
        passage: 'Open the invoice and click Send Invoice to email it.',
      },
    ]);
    assert.equal(
      turn.content,
      'Open the invoice and click Send Invoice to email it.',
    );

    assert.equal(capturedGenerate.model, 'gemini-3.5-flash-lite');
    assert.equal(capturedGenerate.method, 'generateContent');
    assert.deepEqual(capturedGenerate.body.generationConfig.thinkingConfig, {
      thinkingLevel: 'MINIMAL',
    });
    const promptPayload = JSON.parse(capturedGenerate.body.contents[0].parts[0].text);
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

test('negative feedback returns 404 for unknown turnId, { ok: true } for valid turnId, and uses no Gemini call or quota', async () => {
  const { deps, calls } = makeDeps({
    rpc: async (name, payload) => {
      calls.rpc.push({ name, payload });
      if (name === 'docs_negative_feedback') {
        return payload.turn === validTurnId;
      }
      throw new Error('Unexpected rpc during feedback: ' + name);
    },
  });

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

  const knownTurn = await handleAsk(
    jsonRequest({
      conversationId: validCid,
      feedback: 'down',
      turnId: validTurnId,
    }),
    deps,
  );
  assert.equal(knownTurn.status, 200);
  assert.deepEqual(await knownTurn.json(), { ok: true });

  assert.equal(calls.answer.length, 0);
  assert.ok(
    calls.rpc.every((c) => c.name === 'docs_negative_feedback'),
    'feedback must not consume quota or save turns',
  );
});

test('NDJSON stream emits status events, verified citations in order, and final {conversationId, turn}; save failure emits a single {error} event', async () => {
  const multiCitations = [
    {
      title: 'Quotes — Create',
      url: '/docs/quotes#create',
      passage: 'Select New Quote to start an estimate.',
    },
    {
      title: 'Quotes — Send',
      url: '/docs/quotes#send',
      passage: 'Click Send Quote to email the customer.',
    },
  ];
  const { deps } = makeDeps({
    answer: async () => ({
      role: 'assistant',
      id: validTurnId,
      area: 'quotes',
      intent: 'create',
      topic: '/docs/quotes#create',
      supported: true,
      content: multiCitations.map((c) => c.passage).join('\n\n'),
      citations: multiCitations,
    }),
  });

  const okRes = await handleAsk(
    jsonRequest(
      { conversationId: validCid, question: 'How do I create and send a quote?' },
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
