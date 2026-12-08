# Support email configuration and delivery

Set `SUPPORT_FROM_EMAIL` to a sender authorized for the SendGrid account associated with the server-only `SENDGRID_API_KEY`. This From address is used for staff alerts and customer updates, with the display name "CleanQuote Support".

The committed sender is `support@sending.thecleanquote.com`. SendGrid only accepts a From address on an authenticated domain or a verified single sender. As of December 7, 2026 the account authenticates `sending.thecleanquote.com` and `app.thecleanquote.com`, not the root `thecleanquote.com`, so a root-domain From address would be rejected. The sending subdomain has no mailbox, so `SUPPORT_REPLY_TO_EMAIL` (committed as `brandon@thecleanquote.com`) sets the Reply-To header. Staff alerts go to the support directory's notification recipients. They fall back to `brandon@thecleanquote.com` only while no owner is bound. The owner was bound on December 7, 2026 ([decision](decisions.md#2026-12-07-the-owner-was-bound-by-hand-to-their-cleanquote-admin-account)), so alerts now go to the bound owner's address and to staff who opt in under **Support settings**.

The SendGrid account is shared with the CleanQuote application's own tenant mail. Keep help-center tests rare, addressed to a controlled inbox, and clearly labeled. Preserve the provider receipt for any approved test.

## Enqueue, rendering and dispatch

A ticket creation, permitted reply, assignment, customer close/reopen or applicable status change creates its outbox event in the same database transaction as the ticket action, recording `event_type` (`created`, `received`, `reply`, `status`, `assigned`, `closed`, `reopened`, or `update`) and coalescing multiple pending updates per `(ticket_id, recipient, audience)` into `coalesced_count` until claimed. An `assigned` alert is never downgraded: when a later event coalesces into it, or a retried delivery (drain retry after HTTP 429/5xx, or **Retry delivery** in settings) is folded into a newer pending email for the same recipient, that email keeps `assigned` and adds the folded update count. The unique `(event_key, recipient)` pair suppresses duplicate notifications. Owners manage `receive_ticket_emails` under **Support settings** (`/admin/settings`), which warns if `support_recipient_emails` is empty. Before the designated owner binds a verified account, new-ticket alerts can go to the configured initial owner address. Receiving that email has no effect on permissions.

The Worker scheduler runs every five minutes. While public launch is gated (`PORTAL_LIVE !== 'true'`) it can index articles but skips email dispatch. Once live and configured (`CRON_SECRET` and `SENDGRID_API_KEY` set), the scheduled task authenticates to `/api/tickets/drain` with `CRON_SECRET`. The endpoint claims up to ten due notifications, each with its own lease. Staff eligibility is rechecked before pending staff mail is claimed. Manual GET and POST requests to the drain can send real mail.

Email rendering (`lib/ticket-email.ts`) always sends both `text/plain` and HTML-escaped `text/html` parts with distinct subjects and opening lines per event type (and `"N new updates"` when `coalesced_count > 1`). Every email the help center sends, staff and customer, uses one branded HTML template: a navy CleanQuote header with an orange accent, a summary table, an orange button to the ticket with a plain link under it, and a footer that says why the reader got it. The template uses tables and inline styles only, so email clients render it consistently. Desktop Outlook for Windows ignores `max-width`, so the card also sits in an Outlook-only (`<!--[if mso]>`) 600px table, and the button cell uses `mso-padding-alt` because Outlook drops padding on links. `tests/ticket-drain.test.mjs` checks the template for every audience and event type.

- **Staff alerts** show, in that template, the ticket number, subject, escaped truncated plain-text preview of the latest message (up to 1,000 characters), customer business ID, validated assistant taxonomy (`area`/`intent` matching `^[a-z-]{1,30}$`, dropped otherwise) with message count, and a direct link to `<DOCS_ORIGIN>/admin?ticket=<ticket_id>`.
- **Customer emails** link to `<DOCS_ORIGIN>/support?ticket=<ticket_id>` with a **View ticket** button. Each explains that replying to the email reaches the support inbox but does not add to the ticket, so the customer must sign in to the help center to reply.
  - The **received** email is a receipt. It shows the customer their own ticket: number, subject, status, submission date (the US Eastern calendar day, no time) and first message, escaped and truncated to 2,000 characters. Every received email, receipt or content-free, says "We usually reply within 1 business day." The ticket subject is also added to the email subject line. The drain loads these only when the ticket's `customer_email` equals the recipient (ignoring case). Otherwise, or if the lookup fails, it sends the content-free version.
  - Every other customer email states only the event (for example, support replied, or ticket resolved, closed or reopened).
  - No customer email includes the business ID, the assistant transcript or taxonomy, or staff reply text.

`DOCS_ORIGIN` must be the real HTTPS portal origin so recipients return to the right site.

| Receipt state | Operator interpretation |
| --- | --- |
| `pending` | Waiting for first claim or an eligible retry. Check `next_attempt` and scheduler mode. |
| `sending` | A worker has a time-limited claim. Wait for the provider response or lease reconciliation. |
| `accepted` | SendGrid returned HTTP 202. A provider message ID is retained when supplied. Check provider delivery events or the test mailbox for arrival. |
| `failed` | Permanent rejection or retry limit reached. Check sanitized `last_error`, sender authorization and configuration. |
| `unknown` | A response was lost or a sending lease expired. An email might have been accepted. Reconcile provider activity using the delivery reference before considering another send. |
| `cancelled` | A pending staff delivery lost its eligible recipient before dispatch. |

HTTP 429 and server failures schedule bounded retries with backoff, up to eight attempts. A missing provider receipt takes the uncertain path instead of triggering another automatic send. Owners can review recent `failed` and `unknown` rows in **Support settings** (`/admin/settings`) and use **Retry delivery** (re-queues to `pending` immediately, or merges into an already-pending notification for the same recipient and ticket) or **Dismiss** (marks `cancelled` with `reconciled by owner`) via `support_review_delivery`. Use private provider and outbox records for incident diagnosis.

A count-only read-back avoids exposing email addresses or customer text:

```sql
select state, count(*) as notifications
from public.support_notifications
group by state
order by state;
```

For a separately authorized end-to-end send, agree on a controlled recipient, use fictional ticket content, check the pending event and subscription, and distinguish provider acceptance from actual mailbox delivery. Never use the shared drain to test a single message while unrelated real events are due.
