# Article inventory and Gemini content backlog

## Published-source inventory

The repository contains one index plus 140 published-source guides: 8 root setup guides and 132 guides in 12 category folders. “In source” means present in the build. Public availability also depends on the launch gate and the Worker version serving the domain.

Every category guide was written against the CleanQuote app at commit `db60cccc9bbb29375c0578ae535cb3ee41c6475d` in a read-only clone, fact-checked by an independent reviewer folder by folder, and then reconciled across folders. The root setup guides were re-verified against the same commit. Re-verify a guide against the current app before extending it.

### Root setup guides

| Guide | Coverage in the current MDX |
| --- | --- |
| [Set up your cleaning business](../content/docs/quickstart.mdx) | Business profile, single vs. multi-location addresses, target hourly rate wizard (including skip and re-run paths), and next setup tasks. |
| [Import customers from Jobber or a CSV](../content/docs/import-customers.mdx) | File preparation, preset selection, matching columns, preview and batch confirmation. |
| [Configure service areas and business hours](../content/docs/service-area-and-hours.mdx) | Location-level distance/ZIP coverage (including limits, defaults, and owner permissions) and operating schedule. The guide does not document a tax workflow. |
| [Invite office and cleaning staff](../content/docs/invite-staff.mdx) | Choosing roles, sending an invitation and checking the result. |
| [Connect Stripe for card and bank payments](../content/docs/connect-stripe.mdx) | Connecting Stripe, ACH availability and the documented 1% platform fee. Check the article's scope before extending a fee statement to another payment path. |
| [Configuring Residential House Cleaning Rates (Initial, Recurring, Deep & Move-Out)](../content/docs/residential-cleaning-rates.mdx) | Per-location residential hourly rates, built-in service curves and soil levels, $5 rounding, automatic calibration, and service descriptions/custom add-ons. |
| [Embedding the Instant Quote & Self-Booking Widget on Your Website](../content/docs/website-quote-widget.mdx) | Multi-location widget pinning, embed snippets, automatic delivery vs. draft review, SMS opt-in, quote approval and self-booking flow, and GA4/Google Ads conversion tracking. |
| [Connecting ChatGPT, Claude, or Codex to Your Business via CleanQuote MCP](../content/docs/connect-ai-mcp.mdx) | OAuth and bearer-token setup, standard and optional operator permissions, Phone Voice Agent and AI Booking Link separation, and revoking access. |

### Category folders

| Category | Guides | Coverage |
| --- | --- | --- |
| [Start here: lead to paid](../content/docs/workflow/) | 10 | The seven-step path from first call to paid invoice: capturing a lead, the calculator, the quote, converting to a job with visits, the crew working the visit, invoicing, payment and follow-up, plus floating notes and running a recurring client. |
| [Getting started](../content/docs/getting-started/) | 9 | Home dashboard, branding and terms, multiple locations, installing the app on a phone, checklists, specialty calculators, search and Quick Create, email notifications, and API keys, Zapier and webhooks. |
| [Clients and leads](../content/docs/clients/) | 9 | Client profiles, multiple properties, the sales pipeline, scheduling preferences, the Customer Portal (including customer reschedule and cancel), merging duplicates, contacts, tags and notes, and communication preferences and Do Not Disturb. |
| [Quotes and pricing](../content/docs/quotes/) | 18 | Residential and specialty calculators (carpet, window, pressure washing), line items and service times, sending and tracking, customer approval and booking, deposits, approving on a client's behalf, calibration and scope drift, Customer Portal quotes, coverage and booking rules, and quote presentations. |
| [Jobs and scheduling](../content/docs/scheduling/) | 15 | One-off and recurring jobs, the Schedule calendar, rescheduling and skipping visits, the Schedule Organizer and why client preferences matter, Smart Schedule, locks and crew exceptions, pausing and closing jobs, booking confirmations, customer change requests for booked work, tasks and the AI Booking Link. |
| [Cleaners in the field](../content/docs/field-work/) | 8 | The cleaner's mobile schedule, visit timers, On My Way texts, directions, checklists and photos, completing a visit, field expenses and staff work texts. |
| [Team, timesheets and payroll](../content/docs/team-and-payroll/) | 12 | Roles and permissions, availability and home base, teams, break, lunch and pay-period rules, general time, team timesheets, pay rates, payroll, expenses and reimbursements, and why accurate time tracking matters. |
| [Invoices and payments](../content/docs/invoices-payments/) | 12 | Creating and sending invoices, online payment, charging a card on file and recording payments, saved payment methods, monthly invoicing, overdue reminders, prepaid balances and automatic overpayment credit, card surcharging, Stripe payouts, disputes and QuickBooks export. |
| [Messaging, reviews and marketing](../content/docs/communication-marketing/) | 16 | The Communications Hub add-on and A2P registration, texting, calls and voicemail, call routing and recordings, message templates, automations, ratings and Google reviews, and the Marketing suite (audiences, templates, campaigns, automated campaigns, sender and results, referrals). |
| [Reports and insights](../content/docs/reports/) | 8 | Business Insights and the reports hub, transactions and payouts, receivables and unbilled visits, recurring revenue and retention, cleaner performance and service quality, job profitability and expenses, quotes, lead sources and lifetime value, visit data, capacity, cancellations and expiring cards. |
| [AI, website and integrations](../content/docs/ai-and-integrations/) | 7 | How the AI tools fit together, the Phone Voice Agent, AI usage limits, using AI assistants for office work, outbound webhooks, inbound leads from Zapier and forms, and call transcript connections. |
| [Account, security and troubleshooting](../content/docs/account-and-help/) | 8 | Profile, password and Google sign-in, sign-in troubleshooting, subscription and seats, email and text delivery, the Activity Log, timers and data quality, business referrals, and cancelling or deleting a business. |

The [docs index](../content/docs/index.mdx) leads with the lead-to-paid path, and [navigation metadata](../content/docs/meta.json) groups the root guides and Getting started under "Set up CleanQuote" and the rest under "Run your business".

## Known gaps

- Sales tax has no configurable settings workflow in the app at the verified commit, so no guide documents one.
- Platform-admin tools, SIP desk phones and marketing, legal or redirect pages are out of scope for customer guides.
- New questions arrive through the [documentation gap queue](operator-workflows.md#documentation-gap-to-published-guide).

## Add or revise a guide

1. Pick a specific customer question or a staff-approved gap. Identify who can perform the action and the product screen where it starts.
2. Inspect the current CleanQuote implementation at a known commit. Trace the screen, role checks, backend write and success or failure state. Verify plan, financial and integration claims independently. Treat uncertain tax, import history, payroll, reward and pricing claims as open questions.
3. Write customer-facing MDX in [content/docs](../content/docs). Include a descriptive title and description in frontmatter and stable section headings. Use the actual product labels and steps. Link to relevant existing guides. Add the article slug to the appropriate [navigation metadata](../content/docs/meta.json).
4. Use local fictional data for screenshots. Keep credentials, customer identifiers, business records, private source contents and raw support conversations out of this public repository.
5. Run `npm run verify` and `npm run build:worker`. Open the article, test its heading links and search terms, and inspect its layout at narrow widths. The generated manifest carries the new sections into the deployable artifact.
6. Open a documentation PR for review. A staff-reviewed queue item can supply a sanitized question and commit-pinned evidence paths. [Queue workflow](operator-workflows.md#documentation-gap-to-published-guide)
7. After the approved release, verify the article on the intended origin, confirm the deployed index matches its manifest, and update any associated gap from the staff portal.
