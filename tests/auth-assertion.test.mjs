import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyAssertion } from '../lib/auth-assertion.ts';

test('requires issuer-signed active tenant membership bound to this browser and portal', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const config = { audience: 'https://docs.example', issuer: 'https://issuer.example', jwk: await crypto.subtle.exportKey('jwk', pair.publicKey) };
  const now = Math.floor(Date.now() / 1000);
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const claims = { iss: config.issuer, aud: config.audience, iat: now, exp: now + 90, sub: crypto.randomUUID(), tenant_id: crypto.randomUUID(), email: 'office@example.org', email_verified: true, active_member: true, nonce };
  async function token(changes = {}, header = { typ: 'cq-docs+jwt', alg: 'ES256' }) {
    const data = [header, { ...claims, ...changes }].map(obj => Buffer.from(JSON.stringify(obj)).toString('base64url')).join('.');
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(data));
    return data + '.' + Buffer.from(sig).toString('base64url');
  }
  assert.deepEqual(await verifyAssertion(await token(), nonce, config), {userId: claims.sub, tenantId: claims.tenant_id, email: claims.email});
  for (const overrides of [{iss: 'other'}, {aud: 'other'}, {nonce: 'other'}, {exp: now}, {exp: now + 3600}, {iat: now+60}, {nbf: now+60}, {email_verified: false}, {active_member: false}, {tenant_id: ''}, {sub: 'user@example.org'}]) {
    await assert.rejects(verifyAssertion(await token(overrides), nonce, config));
  }
  await assert.rejects(verifyAssertion(await token({}, {alg: 'none', typ: 'cq-docs+jwt'}), nonce, config));
  const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  await assert.rejects(verifyAssertion(await token(), nonce, {...config, jwk: await crypto.subtle.exportKey('jwk', other.publicKey)}));
});
