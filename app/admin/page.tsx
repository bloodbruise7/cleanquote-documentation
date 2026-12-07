import { notFound } from 'next/navigation';
import { getSupportSession } from '@/lib/auth';
import { staffFor } from '@/lib/tickets';
import {
  SignIn,
  SignInUnavailable,
  type Query,
} from '../support/workspace';
import { StaffWorkspace } from './staff-workspace';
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
  const query = await searchParams;
  let user;
  try {
    user = await getSupportSession();
  } catch {
    return <SignInUnavailable heading="Support administration" />;
  }
  if (!user) return <SignIn staff query={query} />;
  const staff = await staffFor(user);
  if (!staff) notFound();
  return <StaffWorkspace user={user} member={staff} query={query} />;
}
