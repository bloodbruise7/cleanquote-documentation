import { timingSafeEqual, createHash } from 'node:crypto';
import { docsDb } from '@/lib/db';
import { readBoundedJson } from '@/lib/brain-input';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pr =
  /^https:\/\/github\.com\/bloodbruise7\/cleanquote-documentation\/pull\/[1-9]\d*$/;
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
export async function POST(req: Request) {
  const configured = process.env.DOCS_GAP_AGENT_TOKEN;
  const provided = req.headers.get('authorization')?.replace(/^Bearer /, '');
  const digest = (s: string) => createHash('sha256').update(s).digest();
  if (
    !configured ||
    configured.length < 32 ||
    !provided ||
    !timingSafeEqual(digest(configured), digest(provided))
  )
    return json({ error: 'Unauthorized.' }, 401);
  try {
    const { action, id, token, url } = await readBoundedJson(req, 1600);
    let name: string, body: object;
    if (action === 'claim') {
      name = 'docs_claim_gap';
      body = {};
    } else if (
      (action === 'pr_opened' || action === 'release') &&
      uuid.test(id) &&
      uuid.test(token) &&
      (action === 'release' || pr.test(url))
    ) {
      name = 'docs_finish_gap';
      body = {
        gap_id: id,
        token,
        next_status: action === 'release' ? 'open' : 'pr_opened',
        pull_url: action === 'release' ? null : url,
      };
    } else return json({ error: 'Invalid request.' }, 400);
    const res = await docsDb('rpc/' + name, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error();
    const result = await res.json();
    if (action === 'claim') {
      const [claim] = result;
      return json(
        claim
          ? {
              id: claim.id,
              token: claim.token,
              reason: claim.reason,
              area: claim.area,
              intent: claim.intent,
              publicDoc: claim.topic_url,
              question: claim.question,
              evidenceRefs: claim.refs,
            }
          : null,
      );
    }
    return result === true
      ? json({ ok: true })
      : json({ error: 'Claim is unavailable.' }, 409);
  } catch {
    return json({ error: 'Request could not be completed.' }, 400);
  }
}
