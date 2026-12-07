import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getSupportSession } from '@/lib/auth';
import { cloudflareBinding } from '@/lib/cloudflare-env';
import { isBoundOwner, loadOpsSnapshot, statusModel } from '@/lib/ops-status';
import { staffFor } from '@/lib/tickets';
import { StatusView } from './status-view';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Release status',
  robots: { index: false, follow: false },
};

// Owner only: the bound owner (support_owner_binding) whose staff role is
// owner. Everyone else, signed in or not, gets the same 404.
export default async function Page() {
  const user = await getSupportSession();
  const member = user ? await staffFor(user) : null;
  if (!user || member?.role !== 'owner') notFound();
  if (!(await isBoundOwner(user.userId))) notFound();
  const stamped = await headers();
  const model = statusModel({
    result: await loadOpsSnapshot(),
    env: process.env,
    bindings: {
      CF_VERSION_METADATA: cloudflareBinding('CF_VERSION_METADATA'),
      SEMANTIC_RATE_LIMITER: cloudflareBinding('SEMANTIC_RATE_LIMITER'),
      PREVIEW_RATE_LIMITER: cloudflareBinding('PREVIEW_RATE_LIMITER'),
    },
    stamped: {
      manifest: stamped.get('x-docs-manifest'),
      build: stamped.get('x-docs-build'),
      version: stamped.get('x-docs-version'),
    },
    now: Date.now(),
  });
  return <StatusView model={model} />;
}
