'use client';
import { clearTicketDrafts } from '@/lib/auth-navigation';

export function SignOut() {
  return (
    <form
      action="/auth/logout"
      method="post"
      onSubmit={() => {
        // Unsent ticket drafts live in this tab's sessionStorage for up to two
        // hours. Remove them so the next person at a shared computer cannot
        // read or send them.
        try {
          clearTicketDrafts(sessionStorage);
        } catch {
          // Storage may be unavailable; signing out must still proceed.
        }
      }}
    >
      <button type="submit" className="underline">Sign out</button>
    </form>
  );
}
