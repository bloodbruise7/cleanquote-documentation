import { timingSafeEqual, createHash } from 'node:crypto';
import { readBoundedJson } from '@/lib/brain-input';
import { docsDb } from '@/lib/db';
import { PINNED_REF_RE } from '@/lib/doc-gaps';
import { findPrivateContent } from '@/lib/gap-sanitize';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pr =
  /^https:\/\/github\.com\/bloodbruise7\/cleanquote-documentation\/pull\/[1-9]\d*$/;
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });

function hasBlockedEgressContent(claim: {
  question?: unknown;
  notes?: unknown;
  refs?: unknown;
  topic_url?: unknown;
}): boolean {
  if (typeof claim.question !== 'string' || !claim.question.trim()) return true;
  if (findPrivateContent(claim.question).length > 0) return true;
  if (
    claim.notes !== null &&
    claim.notes !== undefined &&
    (typeof claim.notes !== 'string' || findPrivateContent(claim.notes).length > 0)
  ) {
    return true;
  }
  if (
    !Array.isArray(claim.refs) ||
    claim.refs.length === 0 ||
    claim.refs.some(
      (ref) =>
        typeof ref !== 'string' || ref.length > 260 || !PINNED_REF_RE.test(ref),
    )
  ) {
    return true;
  }
  if (
    claim.topic_url !== null &&
    claim.topic_url !== undefined &&
    (typeof claim.topic_url !== 'string' || !claim.topic_url.startsWith('/docs'))
  ) {
    return true;
  }
  return false;
}

export async function POST(req: Request) {
  const configured = process.env.DOCS_GAP_AGENT_TOKEN;
  const authHeader = req.headers.get('authorization') ?? '';
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const digest = (s: string) => createHash('sha256').update(s).digest();
  if (
    !configured ||
    configured.length < 32 ||
    !provided ||
    !timingSafeEqual(digest(configured), digest(provided))
  )
    return json({ error: 'Unauthorized.' }, 401);

  try {
    const parsed = await readBoundedJson(req, 1600);
    if (!parsed || typeof parsed !== 'object') {
      return json({ error: 'Invalid request.' }, 400);
    }
    const { action, id, token, url } = parsed as Record<string, unknown>;

    if (action === 'summary') {
      const res = await docsDb('rpc/docs_gap_queue_summary', {
        method: 'POST',
        body: '{}',
      });
      if (!res.ok) throw new Error();
      const rows = await res.json();
      const [row] = Array.isArray(rows) ? rows : [rows];
      return json({
        approvedUnclaimed: Number(row?.approved_unclaimed ?? 0),
        claimed: Number(row?.claimed ?? 0),
        prOpened: Number(row?.pr_opened ?? 0),
      });
    }

    let name: string;
    let body: object;
    if (action === 'claim') {
      name = 'docs_claim_gap';
      body = {};
    } else if (
      (action === 'pr_opened' || action === 'release') &&
      typeof id === 'string' &&
      typeof token === 'string' &&
      uuid.test(id) &&
      uuid.test(token) &&
      (action === 'release' || (typeof url === 'string' && pr.test(url)))
    ) {
      name = 'docs_finish_gap';
      body = {
        gap_id: id,
        token,
        next_status: action === 'release' ? 'open' : 'pr_opened',
        pull_url: action === 'release' ? null : url,
      };
    } else {
      return json({ error: 'Invalid request.' }, 400);
    }

    const res = await docsDb('rpc/' + name, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error();
    const result = await res.json();

    if (action === 'claim') {
      const [claim] = Array.isArray(result) ? result : [];
      if (!claim) return json(null);

      // Server-side egress guard: block any private content before it can leave for an agent.
      if (hasBlockedEgressContent(claim)) {
        if (
          typeof claim.id === 'string' &&
          typeof claim.token === 'string' &&
          uuid.test(claim.id) &&
          uuid.test(claim.token)
        ) {
          await docsDb('rpc/docs_finish_gap', {
            method: 'POST',
            body: JSON.stringify({
              gap_id: claim.id,
              token: claim.token,
              next_status: 'open',
              pull_url: null,
            }),
          }).catch(() => {});
        }
        return json({ error: 'Gap content failed sanitization check.' }, 422);
      }

      const payload: Record<string, unknown> = {
        id: claim.id,
        token: claim.token,
        reason: claim.reason,
        area: claim.area,
        intent: claim.intent,
        publicDoc: claim.topic_url,
        question: claim.question,
        evidenceRefs: claim.refs,
      };
      if (typeof claim.notes === 'string' && claim.notes.trim()) {
        payload.notes = claim.notes;
      }
      return json(payload);
    }

    return result === true
      ? json({ ok: true })
      : json({ error: 'Claim is unavailable.' }, 409);
  } catch {
    return json({ error: 'Request could not be completed.' }, 400);
  }
}
