import { NextResponse } from 'next/server';
import {
  configuredOrigin,
  getSupportSession,
  isSameOrigin,
  privateHeaders,
} from '@/lib/auth';
import { PINNED_REF_RE } from '@/lib/doc-gaps';
import { isBoundOwner, loadGapPrivateContext } from '@/lib/gap-access';
import {
  findPrivateContent,
  findPrivateContentInRefs,
} from '@/lib/gap-sanitize';
import { hasPublishedDocPage } from '@/lib/doc-pages';
import { rows, rpc, staffFor, TicketError, uuid } from '@/lib/tickets';

const ACTIONS = new Set([
  'approve',
  'note',
  'revoke',
  'reopen',
  'ignore',
  'ignore_related',
  'published',
]);

const OWNER_ONLY_ACTIONS = new Set(['approve', 'revoke', 'reopen']);

export async function POST(request: Request) {
  if (!isSameOrigin(request))
    return new Response('Invalid origin', {
      status: 403,
      headers: privateHeaders,
    });
  const user = await getSupportSession();
  const staff = user ? await staffFor(user) : null;
  if (!user || !staff)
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
  const form = new URLSearchParams(body);
  const id = form.get('gap') ?? '';
  const action = form.get('action') ?? '';
  if (!uuid.test(id) || !ACTIONS.has(action))
    return new Response('Invalid form', {
      status: 400,
      headers: privateHeaders,
    });

  const redirectWithError = (error: string, category?: string) => {
    dest.searchParams.set('gap', id);
    dest.searchParams.set('error', error);
    if (category) dest.searchParams.set('category', category);
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  };

  if (OWNER_ONLY_ACTIONS.has(action)) {
    try {
      if (!(await isBoundOwner(staff))) {
        return redirectWithError('forbidden');
      }
    } catch {
      return redirectWithError('unavailable');
    }
  }

  if (action === 'published') {
    const article = form.get('article')?.trim() ?? '';
    if (
      form.get('confirmed') !== 'on' ||
      !/^\/docs(?:\/[a-zA-Z0-9_-]+)+$/.test(article)
    ) {
      return redirectWithError('invalid');
    }
    let articleExists: boolean;
    try {
      articleExists = await hasPublishedDocPage(article);
    } catch {
      return redirectWithError('unavailable');
    }
    if (!articleExists) {
      return redirectWithError('invalid');
    }
    try {
      await rpc('support_review_gap', {
        p_agent: user.userId,
        p_gap: id,
        p_action: 'published',
        p_question: '',
        p_refs: [],
        p_article: article,
        p_notes: null,
      });
    } catch (err) {
      return redirectWithError(
        err instanceof TicketError ? err.code : 'unavailable',
      );
    }
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  }

  if (action === 'approve') {
    const question = form.get('question')?.trim() ?? '';
    const notes = form.get('notes')?.trim() ?? '';
    const refs = [
      ...new Set(
        (form.get('refs') ?? '')
          .split(/\r?\n/)
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    ];
    if (
      form.get('reviewed') !== 'on' ||
      question.length < 10 ||
      question.length > 400 ||
      notes.length > 1200 ||
      refs.length < 1 ||
      refs.length > 8 ||
      refs.some((v) => v.length > 260 || !PINNED_REF_RE.test(v))
    ) {
      return redirectWithError('invalid');
    }

    let ctx;
    try {
      ctx = await loadGapPrivateContext(id);
    } catch {
      return redirectWithError('unavailable');
    }
    if (!ctx.found) {
      return redirectWithError('missing');
    }

    const questionIssues = findPrivateContent(
      question,
      ctx.privateSources,
      ctx.privateIdentifiers,
    );
    const notesIssues = notes
      ? findPrivateContent(notes, ctx.privateSources, ctx.privateIdentifiers)
      : [];
    const refIssues = findPrivateContentInRefs(refs, ctx.privateIdentifiers);
    const allIssues = [...questionIssues, ...notesIssues, ...refIssues];
    if (allIssues.length > 0) {
      return redirectWithError('private_content', allIssues[0]);
    }

    try {
      await rpc('support_review_gap', {
        p_agent: user.userId,
        p_gap: id,
        p_action: 'approve',
        p_question: question,
        p_refs: refs,
        p_article: null,
        p_notes: notes || null,
      });
    } catch (err) {
      return redirectWithError(
        err instanceof TicketError ? err.code : 'unavailable',
      );
    }
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  }

  if (action === 'note') {
    const triageNotes = form.get('triage_notes')?.trim() ?? '';
    if (triageNotes.length > 2000) {
      return redirectWithError('invalid');
    }
    try {
      await rpc('support_review_gap', {
        p_agent: user.userId,
        p_gap: id,
        p_action: 'note',
        p_question: null,
        p_refs: null,
        p_article: null,
        p_notes: triageNotes || null,
      });
    } catch (err) {
      return redirectWithError(
        err instanceof TicketError ? err.code : 'unavailable',
      );
    }
    dest.searchParams.set('gap', id);
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  }

  if (action === 'revoke') {
    try {
      await rpc('support_review_gap', {
        p_agent: user.userId,
        p_gap: id,
        p_action: 'revoke',
        p_question: null,
        p_refs: null,
        p_article: null,
        p_notes: null,
      });
    } catch (err) {
      return redirectWithError(
        err instanceof TicketError ? err.code : 'unavailable',
      );
    }
    dest.searchParams.set('gap', id);
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  }

  if (action === 'reopen') {
    if (form.get('confirmed') !== 'on') {
      return redirectWithError('invalid');
    }
    try {
      await rpc('support_review_gap', {
        p_agent: user.userId,
        p_gap: id,
        p_action: 'reopen',
        p_question: null,
        p_refs: null,
        p_article: null,
        p_notes: null,
      });
    } catch (err) {
      return redirectWithError(
        err instanceof TicketError ? err.code : 'unavailable',
      );
    }
    dest.searchParams.set('gap', id);
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  }

  if (action === 'ignore_related') {
    try {
      const [current] = await rows<{ conversation_id: string | null }>(
        'doc_gaps',
        {
          id: 'eq.' + id,
          select: 'conversation_id',
          limit: '1',
        },
      );
      if (!current) return redirectWithError('missing');
      if (current.conversation_id) {
        const siblings = await rows<{ id: string }>('doc_gaps', {
          conversation_id: 'eq.' + current.conversation_id,
          status: 'eq.open',
          reviewed_at: 'is.null',
          id: 'neq.' + id,
          select: 'id',
          limit: '50',
        });
        for (const sibling of siblings) {
          await rpc('support_review_gap', {
            p_agent: user.userId,
            p_gap: sibling.id,
            p_action: 'ignore',
            p_question: '',
            p_refs: [],
            p_article: null,
            p_notes: null,
          });
        }
      }
    } catch (err) {
      return redirectWithError(
        err instanceof TicketError ? err.code : 'unavailable',
      );
    }
    dest.searchParams.set('gap', id);
    return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
  }

  // action === 'ignore'
  try {
    await rpc('support_review_gap', {
      p_agent: user.userId,
      p_gap: id,
      p_action: 'ignore',
      p_question: '',
      p_refs: [],
      p_article: null,
      p_notes: null,
    });
  } catch (err) {
    return redirectWithError(
      err instanceof TicketError ? err.code : 'unavailable',
    );
  }
  return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
}
