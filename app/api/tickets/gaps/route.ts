import { NextResponse } from 'next/server';
import {
  configuredOrigin,
  getSupportSession,
  isSameOrigin,
  privateHeaders,
} from '@/lib/auth';
import { source } from '@/lib/source';
import { rpc, staffFor, uuid } from '@/lib/tickets';
const pinned =
  /^[a-f0-9]{40}:(?:[A-Za-z0-9_@()[\]-]+\/)*[A-Za-z0-9_@()[\]-]+(?:\.[A-Za-z0-9_-]+)+$/;
export async function POST(request: Request) {
  if (!isSameOrigin(request))
    return new Response('Invalid origin', {
      status: 403,
      headers: privateHeaders,
    });
  const user = await getSupportSession();
  if (!user || !(await staffFor(user)))
    return new Response('Forbidden', { status: 403, headers: privateHeaders });
  if (
    request.headers.get('content-type')?.split(';')[0] !==
    'application/x-www-form-urlencoded'
  )
    return new Response('Unsupported form', {
      status: 415,
      headers: privateHeaders,
    });
  const dest = new URL(
    '/admin/doc-gaps',
    configuredOrigin(process.env.DOCS_ORIGIN),
  );
  const body = await request.text();
  if (body.length > 20000)
    return new Response('Form is too large', {
      status: 413,
      headers: privateHeaders,
    });
  const form = new URLSearchParams(body),
    id = form.get('gap') ?? '';
  const action = form.get('action');
  const question = form.get('question')?.trim() ?? '';
  const refs = [
    ...new Set(
      (form.get('refs') ?? '')
        .split(/\r?\n/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  if (
    !uuid.test(id) ||
    !['approve', 'ignore', 'published'].includes(action ?? '')
  )
    return new Response('Invalid form', {
      status: 400,
      headers: privateHeaders,
    });
  const article = form.get('article') ?? '';
  if (
    action === 'published' &&
    (form.get('confirmed') !== 'on' ||
      !/^\/docs(?:\/[a-zA-Z0-9_-]+)+$/.test(article) ||
      !source.getPage(article.slice(6).split('/')))
  ) {
    dest.searchParams.set('gap', id);
    dest.searchParams.set('error', 'invalid');
  } else if (
    action === 'approve' &&
    (form.get('reviewed') !== 'on' ||
      question.length < 10 ||
      question.length > 400 ||
      /https?:|@|\b[\da-f]{8}-[\da-f-]{27,}\b|\b\d[\d ().-]{7,}\d\b/i.test(
        question,
      ) ||
      refs.length < 1 ||
      refs.length > 8 ||
      refs.some((v) => v.length > 260 || !pinned.test(v)))
  ) {
    dest.searchParams.set('gap', id);
    dest.searchParams.set('error', 'invalid');
  } else {
    try {
      await rpc('support_review_gap', {
        p_agent: user.userId,
        p_gap: id,
        p_action: action,
        p_question: question,
        p_refs: refs,
        p_article: action === 'published' ? article : null,
      });
    } catch {
      dest.searchParams.set('error', 'unavailable');
    }
  }
  return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
}
