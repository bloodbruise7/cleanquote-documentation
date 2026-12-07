import { execFileSync } from 'node:child_process';

export const PINNED_REF_RE =
  /^[a-f0-9]{40}:(?:[A-Za-z0-9_@()[\]-]+\/)*[A-Za-z0-9_@()[\]-]+(?:\.[A-Za-z0-9_-]+)+$/;

const UUID_RE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const PR_URL_RE =
  /^https:\/\/github\.com\/bloodbruise7\/cleanquote-documentation\/pull\/[1-9]\d*$/;

const DEFAULT_TIMEOUT_MS = 15_000;

export function parseOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
    throw new Error('Configure an https DOCS_ORIGIN.');
  }
  let parsed;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    throw new Error('DOCS_ORIGIN must be a valid https URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== rawOrigin.trim().replace(/\/$/, '')) {
    throw new Error('DOCS_ORIGIN must be a bare https origin (for example https://documentation.thecleanquote.com).');
  }
  return parsed.origin;
}

export function resolveConfig(options = {}, env = process.env) {
  const origin = parseOrigin(options.origin ?? env.DOCS_ORIGIN);
  const token = String(options.token ?? env.DOCS_GAP_AGENT_TOKEN ?? '');
  if (!token) {
    throw new Error('Configure the scoped DOCS_GAP_AGENT_TOKEN environment variable.');
  }
  const previewSecretRaw = options.previewSecret ?? env.DOCS_PREVIEW_SECRET ?? '';
  const previewSecret = typeof previewSecretRaw === 'string' && previewSecretRaw.trim()
    ? previewSecretRaw.trim()
    : null;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch is unavailable in this Node runtime.');
  }
  return { origin, token, previewSecret, timeoutMs, fetchImpl };
}

async function callQueueApi(payload, options = {}, env = process.env) {
  const { origin, token, previewSecret, timeoutMs, fetchImpl } = resolveConfig(
    options,
    env,
  );
  const endpoint = new URL('/api/ai/gaps', origin);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token,
  };
  if (previewSecret) {
    headers['X-Docs-Preview'] = previewSecret;
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
      body: JSON.stringify(payload),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'NetworkError';
    throw new Error(`Gap API request failed (${reason}).`);
  }

  if (!response.ok) {
    let apiError = '';
    try {
      const body = await response.json();
      if (body && typeof body.error === 'string') {
        apiError = `: ${body.error}`;
      }
    } catch {
      // Ignore non-JSON error bodies.
    }
    throw new Error(`Gap operation failed (${response.status})${apiError}`);
  }

  return response.json();
}

export function claim(options = {}, env = process.env) {
  return callQueueApi({ action: 'claim' }, options, env);
}

export function summary(options = {}, env = process.env) {
  return callQueueApi({ action: 'summary' }, options, env);
}

export function release({ id, token }, options = {}, env = process.env) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new Error('Gap id must be a valid UUID.');
  }
  if (typeof token !== 'string' || !UUID_RE.test(token)) {
    throw new Error('Lease token must be a valid UUID.');
  }
  return callQueueApi({ action: 'release', id, token }, options, env);
}

export function prOpened({ id, token, url }, options = {}, env = process.env) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new Error('Gap id must be a valid UUID.');
  }
  if (typeof token !== 'string' || !UUID_RE.test(token)) {
    throw new Error('Lease token must be a valid UUID.');
  }
  if (typeof url !== 'string' || !PR_URL_RE.test(url)) {
    throw new Error(
      'PR URL must be a canonical https://github.com/bloodbruise7/cleanquote-documentation/pull/<number> URL.',
    );
  }
  return callQueueApi({ action: 'pr_opened', id, token, url }, options, env);
}

export function verifyEvidenceRefs(
  refs,
  { checkoutDir = process.env.CLEANQUOTE_APP_CHECKOUT, execFileSyncImpl = execFileSync } = {},
) {
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new Error('Provide at least one commit-pinned reference (<40-hex-sha>:<path>).');
  }
  if (refs.length > 8) {
    throw new Error('At most 8 evidence references can be verified at once.');
  }
  if (typeof checkoutDir !== 'string' || !checkoutDir.trim()) {
    throw new Error('Configure CLEANQUOTE_APP_CHECKOUT to point at the read-only CleanQuote checkout.');
  }

  const results = [];
  let allValid = true;

  for (const rawRef of refs) {
    const ref = typeof rawRef === 'string' ? rawRef.trim() : '';
    const colon = ref.indexOf(':');
    const filePath = colon === -1 ? '' : ref.slice(colon + 1);
    const hasTraversal = filePath.split('/').some((seg) => seg === '..' || seg === '.');

    if (!ref || ref.length > 260 || !PINNED_REF_RE.test(ref) || hasTraversal) {
      allValid = false;
      results.push({ ref, valid: false, error: 'Invalid commit-pinned reference format.' });
      continue;
    }

    try {
      execFileSyncImpl(
        'git',
        ['-C', checkoutDir.trim(), '-c', 'core.longpaths=true', 'cat-file', '-e', ref],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      results.push({ ref, valid: true });
    } catch {
      allValid = false;
      results.push({ ref, valid: false, error: 'Object not found in CleanQuote checkout.' });
    }
  }

  return { ok: allValid, results };
}

export function createGapClient(options = {}, env = process.env) {
  return {
    claim: () => claim(options, env),
    summary: () => summary(options, env),
    release: (args) => release(args, options, env),
    prOpened: (args) => prOpened(args, options, env),
    verifyEvidenceRefs: (refs, verifyOpts = {}) =>
      verifyEvidenceRefs(refs, {
        checkoutDir: options.checkoutDir ?? env.CLEANQUOTE_APP_CHECKOUT,
        ...verifyOpts,
      }),
  };
}
