import { getIdentity } from '@/lib/auth';
import { SignIn, Workspace, type Query } from './workspace';
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'My support tickets',
  robots: { index: false, follow: false },
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const user = await getIdentity();
  if (!user) return <SignIn query={await searchParams} />;
  return <Workspace user={user} member={null} query={await searchParams} />;
}
