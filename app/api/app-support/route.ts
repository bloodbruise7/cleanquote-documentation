import {
  handleAppSupportGet,
  handleAppSupportPost,
  type AppSupportDeps,
} from '@/lib/app-support';
import { publicApiKey, verifiedMembership } from '@/lib/auth-membership';
import { errorText, rows, rpc, thread, ticketList } from '@/lib/tickets';

export const dynamic = 'force-dynamic';

// Authenticated server-to-server endpoint for the CleanQuote app.
// Verifies the caller's own CleanQuote Bearer token with the existing pinned
// read-only calls in lib/auth-membership.ts (never revoking the app session).
function deps(): AppSupportDeps {
  return {
    verifyMember: async (token) => {
      const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
      if (!key) throw new Error('Sign-in verification unavailable.');
      return verifiedMembership(token, key);
    },
    listTickets: (member, status) => ticketList(member, false, 0, status),
    readThread: (member, ticketId) => thread(member, false, ticketId),
    rpc,
    storedToday: async (member, most) =>
      (
        await rows('docs_conversations', {
          select: 'id',
          tenant_id: 'eq.' + member.tenantId,
          user_id: 'eq.' + member.userId,
          created_at: 'gte.' + new Date(Date.now() - 86_400_000).toISOString(),
          limit: String(most),
        })
      ).length,
    errorText,
    log: (entry) => console.log(JSON.stringify(entry)),
  };
}

export async function GET(request: Request) {
  return handleAppSupportGet(request, deps());
}

export async function POST(request: Request) {
  return handleAppSupportPost(request, deps());
}
