const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function returnPath(value: string | undefined | null): string {
  if (typeof value !== 'string' || value.length > 200) return '/docs';
  const [rawPath, search] = value.split('?');
  const path = rawPath.replace(/\/$/, '');
  const ticketId = path.startsWith('/admin/tickets/')
    ? path.slice('/admin/tickets/'.length)
    : null;
  if (ticketId && uuid.test(ticketId)) return '/admin?ticket=' + ticketId;
  if (
    ![
      '/docs',
      '/ask',
      '/support',
      '/admin',
      '/admin/doc-gaps',
      '/admin/settings',
    ].includes(path)
  )
    return '/docs';
  const query = new URLSearchParams(search);
  const keys =
    path === '/support'
      ? ['ticket', 'conversation']
      : path === '/admin'
        ? ['ticket']
        : [];
  for (const key of keys) {
    const id = query.get(key);
    if (id && uuid.test(id)) return path + '?' + key + '=' + id;
  }
  return path;
}

export function readPendingQuestion(raw: string | null, now: number): string {
  if (!raw || raw.length > 2048) return '';
  try {
    const { question, expiresAt } = JSON.parse(raw);
    if (
      typeof question === 'string' &&
      Number.isSafeInteger(expiresAt) &&
      expiresAt > now &&
      expiresAt <= now + 300000
    )
      return question.slice(0, 256);
  } catch {}
  return '';
}
