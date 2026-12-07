export async function verifyAssertion(assertion: string, nonce: string, config: { audience: string; issuer: string; jwk: JsonWebKey }) {
  if (assertion.length > 8192 || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) throw new Error('Invalid handoff.');
  const parts = assertion.split('.');
  if (parts.length !== 3 || !parts.every(x => /^[A-Za-z0-9_-]+$/.test(x))) throw new Error('Invalid token.');
  const [header, payload, sig] = parts;
  const head = JSON.parse(Buffer.from(header, 'base64url').toString());
  if (head.alg !== 'ES256' || head.typ !== 'cq-docs+jwt' || head.crit !== undefined) throw new Error('Invalid protected header.');
  const key = await crypto.subtle.importKey('jwk', config.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, new Uint8Array(Buffer.from(sig, 'base64url')), new TextEncoder().encode(header + '.' + payload))) throw new Error('Invalid signature.');
  const c = JSON.parse(Buffer.from(payload, 'base64url').toString());
  const now = Math.floor(Date.now() / 1000);
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  if (c.iss !== config.issuer || c.aud !== config.audience || c.nonce !== nonce ||
      !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || c.iat > now || c.exp <= now || c.exp <= c.iat || c.exp - c.iat > 120 ||
      (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > now)) ||
      typeof c.sub !== 'string' || !uuid.test(c.sub) || typeof c.tenant_id !== 'string' || !uuid.test(c.tenant_id) ||
      c.email_verified !== true || c.active_member !== true || typeof c.email !== 'string' || c.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw new Error('Invalid identity claims.');
  return { userId: c.sub, tenantId: c.tenant_id, email: c.email };
}

