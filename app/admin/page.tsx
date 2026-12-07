import { notFound } from 'next/navigation';
import { getSupportSession } from '@/lib/auth';
import { staffFor } from '@/lib/tickets';
import { SignIn, Workspace, type Query } from '../support/workspace';
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Support administration',
  robots: { index: false, follow: false },
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const user = await getSupportSession();
  if (!user) return <SignIn staff query={await searchParams} />;
  const staff = await staffFor(user);
  if (!staff) notFound();
  return <Workspace user={user} member={staff} query={await searchParams} />;
}
