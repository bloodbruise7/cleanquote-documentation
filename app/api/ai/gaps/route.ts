import { timingSafeEqual, createHash } from 'node:crypto';
import { readBoundedJson } from '@/lib/brain-input';
import { docsDb } from '@/lib/db';
import { PINNED_REF_RE } from '@/lib/doc-gaps';
import { loadGapPrivateContext, type GapPrivateContext } from '@/lib/gap-access';
import {
  findPrivateContent,
  findPrivateContentInRefs,
} from '@/lib/gap-sanitize';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pr =
  /^https:\/\/github\.com\/bloodbruise7\/cleanquote-documentation\/pull\/[1-9]\d*$/;
// reason/area/intent are enum-checked in SQL; this keeps free text out even if a
// later migration relaxes those checks.
const enumLabel = /^[a-z][a-z_-]{0,39}$/;
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });

/**
 * Server-side egress guard over the exact fields returned to the agent. It re-runs
 * the full approval lint, including verbatim overlap with the gap's private
 * conversation, ticket, replies and triage notes and the customer identifiers, so
 * rows approved by an older guard or written outside the staff route are checked too.
 */
function egressIssues(
  claim: Record<string, unknown>,
  ctx: GapPrivateContext,
): string[] {
  const { question, notes, refs, topic_url: topicUrl } = claim;
  const wellFormed =
    typeof question === 'string' &&
    question.trim().length > 0 &&
    (notes === null || notes === undefined || typeof notes === 'string') &&
    Array.isArray(refs) &&
    refs.length > 0 &&
    refs.length <= 8 &&
    refs.every(
      (ref) => typeof ref === 'string' && ref.length <= 260 && PINNED_REF_RE.test(ref),
    ) &&
    (topicUrl === null ||
      topicUrl === undefined ||
      (typeof topicUrl === 'string' && topicUrl.startsWith('/docs'))) &&
    ['reason', 'area', 'intent'].every(
      (field) => typeof claim[field] === 'string' && enumLabel.test(claim[field] as string),
    );
  if (!wellFormed) return ['shape'];
  const issues = [
    ...findPrivateContent(question, ctx.privateSources, ctx.privateIdentifiers),
    ...(typeof notes === 'string'
      ? findPrivateContent(notes, ctx.privateSources, ctx.privateIdentifiers)
      : []),
    ...findPrivateContentInRefs(refs as string[], ctx.privateIdentifiers),
  ];
  return [...new Set(issues)];
}

function releaseGap(id: string, token: string) {
  return docsDb('rpc/docs_finish_gap', {
    method: 'POST',
    body: JSON.stringify({
      gap_id: id,
      token,
      next_status: 'open',
      pull_url: null,
    }),
  });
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
      if (action === 'release') {
        // An agent releases a gap when the approved evidence is not enough.
        // Send it back to owner review: returning it to the approved queue put
        // it first in line again (claims take the oldest approved gap), so the
        // next claim got the same gap and the queue stalled.
        name = 'docs_return_gap_to_review';
        body = { gap_id: id, token };
      } else {
        name = 'docs_finish_gap';
        body = { gap_id: id, token, next_status: 'pr_opened', pull_url: url };
      }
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

      const leased =
        typeof claim.id === 'string' &&
        typeof claim.token === 'string' &&
        uuid.test(claim.id) &&
        uuid.test(claim.token);

      let ctx: GapPrivateContext | null = null;
      if (leased) {
        try {
          ctx = await loadGapPrivateContext(claim.id);
        } catch {
          // Transient: the guard could not run, so nothing leaves. Hand the lease back.
          await releaseGap(claim.id, claim.token).catch(() => {});
          return json({ error: 'Request could not be completed.' }, 503);
        }
      }

      // Server-side egress guard: block any private content before it can leave for an agent.
      const issues = ctx?.found ? egressIssues(claim, ctx) : ['shape'];
      if (issues.length > 0) {
        // Send the gap back to owner review. Releasing it to the approved queue would
        // make every later claim pick the same (oldest) gap and fail again.
        if (leased) {
          await docsDb('rpc/docs_return_gap_to_review', {
            method: 'POST',
            body: JSON.stringify({ gap_id: claim.id, token: claim.token }),
          }).catch(() => {});
        }
        console.error(
          JSON.stringify({
            event: 'doc_gap_egress_blocked',
            gap: leased ? claim.id : null,
            categories: issues,
          }),
        );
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
