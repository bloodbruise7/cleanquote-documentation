import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, beforeEach, afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  registerTicketHooks,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

const adminRoot = fileURLToPath(new URL('../app/admin', import.meta.url));

const customerA1 = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'biz_alpha',
  email: 'customer-a1@alpha.example.invalid',
};
const customerA2 = {
  userId: '22222222-2222-4222-8222-222222222222',
  tenantId: 'biz_alpha',
  email: 'customer-a2@alpha.example.invalid',
};
const customerB1 = {
  userId: '33333333-3333-4333-8333-333333333333',
  tenantId: 'biz_beta',
  email: 'customer-b1@beta.example.invalid',
};
const staffAgent = {
  userId: '44444444-4444-4444-8444-444444444444',
  tenantId: 'biz_internal',
  email: 'agent@support.example.invalid',
};

const ticketA1 = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  ticket_number: 101,
  tenant_id: customerA1.tenantId,
  user_id: customerA1.userId,
  subject: 'Alpha user 1 ticket',
  status: 'open',
  customer_email: customerA1.email,
  assigned_to: null,
  docs_flagged: false,
  updated_at: '2026-01-03T00:00:00.000Z',
  transcript: [],
  search_history: [],
};
const ticketA2 = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  ticket_number: 102,
  tenant_id: customerA2.tenantId,
  user_id: customerA2.userId,
  subject: 'Alpha user 2 ticket',
  status: 'waiting',
  customer_email: customerA2.email,
  assigned_to: null,
  docs_flagged: false,
  updated_at: '2026-01-02T00:00:00.000Z',
  transcript: [],
  search_history: [],
};
const ticketB1 = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  ticket_number: 103,
  tenant_id: customerB1.tenantId,
  user_id: customerB1.userId,
  subject: 'Beta user 1 ticket',
  status: 'open',
  customer_email: customerB1.email,
  assigned_to: null,
  docs_flagged: false,
  updated_at: '2026-01-01T00:00:00.000Z',
  transcript: [],
  search_history: [],
};

const fixtureTickets = [ticketA1, ticketA2, ticketB1];
const fixtureReplies = {
  [ticketA1.id]: [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
      author_role: 'customer',
      body: 'Need help with alpha quote',
      created_at: '2026-01-03T00:01:00.000Z',
    },
  ],
  [ticketB1.id]: [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      author_role: 'customer',
      body: 'Private beta tenant details',
      created_at: '2026-01-01T00:01:00.000Z',
    },
  ],
};

function applyEqFilter(rows, field, param) {
  if (param === null) return rows;
  assert.ok(param.startsWith('eq.'), `Expected eq. filter for ${field}, got ${param}`);
  const expected = param.slice(3);
  return rows.filter((row) => row[field] === expected);
}

let hooks;
let ticketsLib;
let restoreEnv;
let priorFetch;

before(async () => {
  hooks = registerTicketHooks();
  ticketsLib = await import('../lib/tickets.ts');
});

after(() => {
  hooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv();
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
});

test('ticketList scopes customer queries to both session tenant_id and user_id', async () => {
  const seen = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    assert.equal(url.pathname, '/rest/v1/support_tickets');
    seen.push(url);
    let rows = [...fixtureTickets];
    rows = applyEqFilter(rows, 'tenant_id', url.searchParams.get('tenant_id'));
    rows = applyEqFilter(rows, 'user_id', url.searchParams.get('user_id'));
    rows = applyEqFilter(rows, 'status', url.searchParams.get('status'));
    return Response.json(rows);
  };

  const results = await ticketsLib.ticketList(customerA1, false, 0, '');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].searchParams.get('tenant_id'), 'eq.' + customerA1.tenantId);
  assert.equal(seen[0].searchParams.get('user_id'), 'eq.' + customerA1.userId);
  assert.equal(seen[0].searchParams.get('status'), null);
  assert.equal(seen[0].searchParams.get('limit'), '26');
  assert.equal(seen[0].searchParams.get('offset'), '0');
  assert.deepEqual(
    results.map((t) => t.id),
    [ticketA1.id],
    'customer A1 must not see business B tickets or user A2 tickets',
  );

  // Valid status filter and pagination offset are passed through; invalid status is ignored.
  await ticketsLib.ticketList(customerA1, false, 2, 'waiting');
  assert.equal(seen[1].searchParams.get('tenant_id'), 'eq.' + customerA1.tenantId);
  assert.equal(seen[1].searchParams.get('user_id'), 'eq.' + customerA1.userId);
  assert.equal(seen[1].searchParams.get('status'), 'eq.waiting');
  assert.equal(seen[1].searchParams.get('offset'), '50');

  await ticketsLib.ticketList(customerA1, false, 0, 'invalid_status');
  assert.equal(seen[2].searchParams.get('status'), null);
});

test('ticketList omits tenant_id and user_id filters for staff', async () => {
  const seen = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    assert.equal(url.pathname, '/rest/v1/support_tickets');
    seen.push(url);
    let rows = [...fixtureTickets];
    rows = applyEqFilter(rows, 'status', url.searchParams.get('status'));
    return Response.json(rows);
  };

  const results = await ticketsLib.ticketList(staffAgent, true, 0, 'open');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].searchParams.get('tenant_id'), null);
  assert.equal(seen[0].searchParams.get('user_id'), null);
  assert.equal(seen[0].searchParams.get('status'), 'eq.open');
  assert.deepEqual(
    results.map((t) => t.id),
    [ticketA1.id, ticketB1.id],
  );
});

test('thread rejects non-UUID ids without making any network request', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('fetch must not be called for non-UUID ticket ids');
  };

  for (const badId of ['', 'not-a-uuid', '12345', ticketA1.id + ' ', '../support_tickets']) {
    assert.equal(await ticketsLib.thread(customerA1, false, badId), null);
    assert.equal(await ticketsLib.thread(staffAgent, true, badId), null);
  }
  assert.equal(calls, 0);
});

test('thread scopes customer reads to session tenant_id and user_id and never fetches replies for inaccessible tickets', async () => {
  const seen = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    seen.push(url);
    if (url.pathname === '/rest/v1/support_tickets') {
      let rows = [...fixtureTickets];
      rows = applyEqFilter(rows, 'id', url.searchParams.get('id'));
      rows = applyEqFilter(rows, 'tenant_id', url.searchParams.get('tenant_id'));
      rows = applyEqFilter(rows, 'user_id', url.searchParams.get('user_id'));
      return Response.json(rows);
    }
    if (url.pathname === '/rest/v1/support_replies') {
      const id = url.searchParams.get('ticket_id')?.slice(3);
      return Response.json(fixtureReplies[id] ?? []);
    }
    throw new Error('Unexpected docsDb path: ' + url.pathname);
  };

  // Own ticket succeeds and sends both tenant_id and user_id filters.
  const own = await ticketsLib.thread(customerA1, false, ticketA1.id);
  assert.ok(own);
  assert.equal(own.ticket.id, ticketA1.id);
  assert.equal(own.replies.length, 1);
  assert.equal(seen[0].pathname, '/rest/v1/support_tickets');
  assert.equal(seen[0].searchParams.get('id'), 'eq.' + ticketA1.id);
  assert.equal(seen[0].searchParams.get('tenant_id'), 'eq.' + customerA1.tenantId);
  assert.equal(seen[0].searchParams.get('user_id'), 'eq.' + customerA1.userId);
  assert.equal(seen[1].pathname, '/rest/v1/support_replies');
  assert.equal(seen[1].searchParams.get('ticket_id'), 'eq.' + ticketA1.id);

  // Business B ticket is denied and support_replies is never queried.
  seen.length = 0;
  const crossTenant = await ticketsLib.thread(customerA1, false, ticketB1.id);
  assert.equal(crossTenant, null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].pathname, '/rest/v1/support_tickets');
  assert.equal(seen[0].searchParams.get('tenant_id'), 'eq.' + customerA1.tenantId);
  assert.equal(seen[0].searchParams.get('user_id'), 'eq.' + customerA1.userId);

  // Another user's ticket in the same business is also denied and support_replies is never queried.
  seen.length = 0;
  const sameTenantOtherUser = await ticketsLib.thread(customerA1, false, ticketA2.id);
  assert.equal(sameTenantOtherUser, null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].pathname, '/rest/v1/support_tickets');
  assert.equal(seen[0].searchParams.get('tenant_id'), 'eq.' + customerA1.tenantId);
  assert.equal(seen[0].searchParams.get('user_id'), 'eq.' + customerA1.userId);
});

test('thread omits tenant_id and user_id filters for staff and paginates replies in batches of 200', async () => {
  const seen = [];
  const allReplies = Array.from({ length: 201 }, (_, i) => ({
    id: `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, '0')}`,
    author_role: i % 2 === 0 ? 'customer' : 'staff',
    body: `Reply #${i}`,
    created_at: '2026-01-01T00:00:00.000Z',
  }));

  globalThis.fetch = async (input) => {
    const url = new URL(input);
    seen.push(url);
    if (url.pathname === '/rest/v1/support_tickets') {
      assert.equal(url.searchParams.get('tenant_id'), null);
      assert.equal(url.searchParams.get('user_id'), null);
      assert.equal(url.searchParams.get('id'), 'eq.' + ticketB1.id);
      return Response.json([ticketB1]);
    }
    if (url.pathname === '/rest/v1/support_replies') {
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      return Response.json(allReplies.slice(offset, offset + limit));
    }
    throw new Error('Unexpected docsDb path: ' + url.pathname);
  };

  const result = await ticketsLib.thread(staffAgent, true, ticketB1.id);
  assert.ok(result);
  assert.equal(result.ticket.id, ticketB1.id);
  assert.equal(result.replies.length, 201);
  assert.equal(seen.length, 3);
  assert.equal(seen[1].searchParams.get('offset'), '0');
  assert.equal(seen[2].searchParams.get('offset'), '200');
});

test('staffFor enforces email match case-insensitively and rejects mismatched or missing rows', async () => {
  let staffRow = null;
  const seen = [];

  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    assert.equal(url.pathname, '/rest/v1/support_staff');
    seen.push(url);
    return Response.json(staffRow ? [staffRow] : []);
  };

  // No row -> null
  assert.equal(await ticketsLib.staffFor(staffAgent), null);
  assert.equal(seen[0].searchParams.get('user_id'), 'eq.' + staffAgent.userId);
  assert.equal(seen[0].searchParams.get('limit'), '1');

  // Different email -> null
  staffRow = {
    user_id: staffAgent.userId,
    email: 'someone-else@support.example.invalid',
    role: 'owner',
    receive_ticket_emails: true,
  };
  assert.equal(await ticketsLib.staffFor(staffAgent), null);

  // Same email differing only by case -> returns staff row
  staffRow = {
    user_id: staffAgent.userId,
    email: 'AGENT@Support.Example.Invalid',
    role: 'agent',
    receive_ticket_emails: false,
  };
  assert.deepEqual(await ticketsLib.staffFor(staffAgent), staffRow);

  // Exact match -> returns staff row
  staffRow = {
    user_id: staffAgent.userId,
    email: staffAgent.email,
    role: 'owner',
    receive_ticket_emails: true,
  };
  assert.deepEqual(await ticketsLib.staffFor(staffAgent), staffRow);
});

test('rpc maps known TicketError codes and hides unknown or prototype error messages as unavailable', async () => {
  // Map known TicketError codes (including schema-v2 codes) and hide unknown/prototype messages as unavailable.
  for (const [message, expectedCode] of [
    ['forbidden', 'forbidden'],
    ['missing', 'missing'],
    ['own_role', 'own_role'],
    ['rate_limited', 'rate_limited'],
    ['already_open', 'already_open'],
    ['reopen_expired', 'reopen_expired'],
    ['active_limit', 'active_limit'],
    ['captcha', 'captcha'],
    ['invalid', 'invalid'],
    ['internal postgres stack trace', 'unavailable'],
    ['toString', 'unavailable'],
    ['constructor', 'unavailable'],
  ]) {
    globalThis.fetch = async () =>
      Response.json({ message }, { status: 400 });
    await assert.rejects(
      () => ticketsLib.rpc('support_update', {}),
      (err) => err instanceof ticketsLib.TicketError && err.code === expectedCode,
    );
  }
  assert.ok(ticketsLib.errorText.rate_limited.length > 0);
  assert.ok(ticketsLib.errorText.already_open.length > 0);
  assert.ok(ticketsLib.errorText.reopen_expired.length > 0);
});

test('ticketList(staff) sends exact PostgREST filters, priority_rank ordering, and staff fields while customer path omits internal fields and ignores staff filters', async () => {
  const seen = [];
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    assert.equal(url.pathname, '/rest/v1/support_tickets');
    seen.push(url);
    return Response.json([]);
  };

  // Staff default status (empty -> active) and priority_rank ordering + staff select fields.
  await ticketsLib.ticketList(staffAgent, true, 0, '');
  assert.equal(seen[0].searchParams.get('status'), 'in.(open,waiting)');
  assert.equal(
    seen[0].searchParams.get('order'),
    'priority_rank.desc,updated_at.desc,id.desc',
  );
  assert.equal(seen[0].searchParams.get('assigned_to'), null);
  assert.equal(seen[0].searchParams.get('priority'), null);
  const staffSelect = seen[0].searchParams.get('select').split(',');
  for (const col of [
    'tenant_id',
    'user_id',
    'priority',
    'created_at',
    'closed_by',
    'resolved_at',
    'assigned_to',
    'docs_flagged',
  ]) {
    assert.ok(staffSelect.includes(col), `staff select missing ${col}`);
  }

  // Staff status=active, assignee=me, priority=urgent.
  await ticketsLib.ticketList(staffAgent, true, 1, 'active', {
    assignee: 'me',
    priority: 'urgent',
  });
  assert.equal(seen[1].searchParams.get('status'), 'in.(open,waiting)');
  assert.equal(seen[1].searchParams.get('assigned_to'), 'eq.' + staffAgent.userId);
  assert.equal(seen[1].searchParams.get('priority'), 'eq.urgent');
  assert.equal(seen[1].searchParams.get('offset'), '25');

  // Staff status=all omits status; assignee=unassigned sends is.null; invalid priority ignored.
  await ticketsLib.ticketList(staffAgent, true, 0, 'all', {
    assignee: 'unassigned',
    priority: 'critical',
  });
  assert.equal(seen[2].searchParams.get('status'), null);
  assert.equal(seen[2].searchParams.get('assigned_to'), 'is.null');
  assert.equal(seen[2].searchParams.get('priority'), null);

  // Staff status=resolved + assignee=any + priority=low.
  await ticketsLib.ticketList(staffAgent, true, 0, 'resolved', {
    assignee: 'any',
    priority: 'low',
  });
  assert.equal(seen[3].searchParams.get('status'), 'eq.resolved');
  assert.equal(seen[3].searchParams.get('assigned_to'), null);
  assert.equal(seen[3].searchParams.get('priority'), 'eq.low');

  // Customer path ignores assignee/priority and omits tenant/user/assignee/priority/docs_flagged internals.
  await ticketsLib.ticketList(customerA1, false, 0, 'open', {
    assignee: 'me',
    priority: 'urgent',
  });
  assert.equal(seen[4].searchParams.get('tenant_id'), 'eq.' + customerA1.tenantId);
  assert.equal(seen[4].searchParams.get('user_id'), 'eq.' + customerA1.userId);
  assert.equal(seen[4].searchParams.get('status'), 'eq.open');
  assert.equal(seen[4].searchParams.get('assigned_to'), null);
  assert.equal(seen[4].searchParams.get('priority'), null);
  assert.equal(seen[4].searchParams.get('order'), 'updated_at.desc,id.desc');
  const customerSelect = seen[4].searchParams.get('select').split(',');
  for (const forbiddenCol of [
    'tenant_id',
    'user_id',
    'priority',
    'assigned_to',
    'docs_flagged',
  ]) {
    assert.equal(
      customerSelect.includes(forbiddenCol),
      false,
      `customer select must not include ${forbiddenCol}`,
    );
  }
});

function walkPages(dir) {
  const pages = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) pages.push(...walkPages(full));
    else if (entry.name === 'page.tsx') pages.push(full);
  }
  return pages;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

test('inventory: every app/admin/**/page.tsx (except /admin/tickets/[id] redirect) enforces staff/owner guard before any rows() call', () => {
  const pages = walkPages(adminRoot)
    .map((abs) => ({
      abs,
      rel: relative(adminRoot, abs).replaceAll('\\', '/'),
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  assert.ok(pages.length >= 4, 'Expected at least 4 admin pages');
  assert.ok(
    pages.some((p) => p.rel === 'page.tsx'),
    'Expected app/admin/page.tsx',
  );
  assert.ok(
    pages.some((p) => p.rel === 'doc-gaps/page.tsx'),
    'Expected app/admin/doc-gaps/page.tsx',
  );
  assert.ok(
    pages.some((p) => p.rel === 'settings/page.tsx'),
    'Expected app/admin/settings/page.tsx',
  );
  assert.ok(
    pages.some((p) => p.rel === 'tickets/[id]/page.tsx'),
    'Expected app/admin/tickets/[id]/page.tsx',
  );

  for (const { abs, rel } of pages) {
    const code = stripComments(readFileSync(abs, 'utf8'));

    if (rel === 'tickets/[id]/page.tsx') {
      assert.match(
        code,
        /redirect\(\s*['"]\/admin\?ticket=['"]/,
        'tickets/[id]/page.tsx must only redirect to /admin?ticket=...',
      );
      assert.doesNotMatch(
        code,
        /\b(rows|ticketList|thread|rpc|docsDb)\s*(?:<[^>]*>)?\s*\(/,
        'tickets/[id]/page.tsx redirect must not query the database',
      );
      continue;
    }

    // Must import identity + staff/owner guard + notFound (or centralized requireStaff/requireOwner helper).
    const usesDirectGuard =
      /import\s*\{[^}]*\bstaffFor\b[^}]*\}\s*from\s*['"]@\/lib\/tickets['"]/.test(code) &&
      /import\s*\{[^}]*\b(getIdentity|getSupportSession)\b[^}]*\}\s*from\s*['"]@\/lib\/auth['"]/.test(code) &&
      /import\s*\{[^}]*\bnotFound\b[^}]*\}\s*from\s*['"]next\/navigation['"]/.test(code);
    const usesHelperGuard =
      /import\s*\{[^}]*\b(requireStaff|requireOwner)\b[^}]*\}\s*from\s*['"]@\/lib\/ticket-access['"]/.test(
        code,
      );

    assert.ok(
      usesDirectGuard || usesHelperGuard,
      `app/admin/${rel} must import getIdentity or getSupportSession + staffFor + notFound (or requireStaff/requireOwner)`,
    );

    const guardCallMatch = usesHelperGuard
      ? code.match(/\b(requireStaff|requireOwner)\s*\(/)
      : code.match(/\bstaffFor\s*\(/);
    assert.ok(guardCallMatch, `app/admin/${rel} must call the staff/owner guard`);
    const guardIndex = guardCallMatch.index;

    if (usesDirectGuard) {
      const identityCall = code.match(/\b(getIdentity|getSupportSession)\s*\(\s*\)/);
      assert.ok(identityCall, `app/admin/${rel} must call getIdentity() or getSupportSession()`);
      assert.ok(
        identityCall.index < guardIndex,
        `app/admin/${rel} must read the session before staffFor()`,
      );
      const notFoundAfterGuard = code.indexOf('notFound()', guardIndex);
      assert.ok(
        notFoundAfterGuard !== -1,
        `app/admin/${rel} must call notFound() when staffFor() fails`,
      );

      // Every rows(), ticketList(), thread(), rpc(), docsDb(), <Workspace, or <StaffWorkspace call must occur after notFound().
      const dataAccess = code.match(
        /\b(rows|ticketList|thread|rpc|docsDb)\s*(?:<[^>]*>)?\s*\(|<(?:Staff)?Workspace\b/,
      );
      if (dataAccess) {
        assert.ok(
          notFoundAfterGuard < dataAccess.index,
          `app/admin/${rel} calls ${dataAccess[0]} before completing staffFor/notFound guard`,
        );
      }
    } else {
      const dataAccess = code.match(
        /\b(rows|ticketList|thread|rpc|docsDb)\s*(?:<[^>]*>)?\s*\(|<(?:Staff)?Workspace\b/,
      );
      if (dataAccess) {
        assert.ok(
          guardIndex < dataAccess.index,
          `app/admin/${rel} calls ${dataAccess[0]} before staff/owner guard`,
        );
      }
    }

    if (rel === 'settings/page.tsx') {
      const ownerCheck = code.match(/role\s*!==\s*['"]owner['"]|\brequireOwner\s*\(/);
      assert.ok(
        ownerCheck,
        'app/admin/settings/page.tsx must enforce owner-only access',
      );
      const firstRows = code.match(/\brows\s*(?:<[^>]*>)?\s*\(/);
      assert.ok(
        firstRows && ownerCheck.index < firstRows.index,
        'app/admin/settings/page.tsx must enforce owner role before any rows() call',
      );
    }
  }
});
