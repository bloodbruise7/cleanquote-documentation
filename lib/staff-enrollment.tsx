import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { type SupportSession } from '@/lib/auth';

export function NotStaffNotice({ user }: { user: SupportSession }) {
  return (
    <main className="portal-wrap portal-entry">
      <nav>
        <Link href="/support">My support tickets</Link>
        <SignOut />
      </nav>
      <h1>Support administration</h1>
      <p>
        Signed in as {user.email}. This account is not on the support staff
        list. To request access, send this ID to the support owner:{' '}
        <code>{user.userId}</code>
      </p>
    </main>
  );
}
