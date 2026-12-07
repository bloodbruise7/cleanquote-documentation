# Article inventory and Gemini content backlog

## Published-source inventory

The repository contains one getting-started index plus eight published-source guides. “In source” means present in the build. Public availability also depends on the launch gate and the Worker version serving the domain.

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

## Proposed coverage

Gemini supplied an editorial outline. These topics are candidates for source investigation. An outline entry does not establish that the product ships a feature or that a business outcome is guaranteed.

| Group | Outline supplied |
| --- | --- |
| Getting Started · 5 | Quickstart, customer import, service area/business hours/tax settings, staff role invitations, Stripe and the 1% fee. The five source articles above cover the verified portions. |
| Pricing Calculators and Website Booking · 6 | Self-calibration, residential pricing, carpet calculators, window/pressure-washing calculators, embedded self-booking, deposits and booking windows. |
| Schedule Organizer and Field Operations · 6 | Priorities 1–3, organizer/review, Google Maps routing, partial matches and unscheduled work, cleaner mobile workflows and live timers, floating call-center notes. |
| Timesheets and Payroll · 3 | Breaks/lunch/pay periods, reviewing and approving timesheets, payroll CSV/Gusto. |
| Communications and Marketing · 6 | Dedicated number, quote/visit/check-in automations, employee 1–10 quality scores, Google reviews and AI replies, email/SMS campaigns, referrals and Visa rewards. |
| AI and MCP · 3 named | Connecting AI clients, MCP head tags/web booking, permissions and revoking tokens. The outline announced four topics but supplied three. The fourth remains unspecified. |

## Add or revise a guide

1. Pick a specific customer question or a staff-approved gap. Identify who can perform the action and the product screen where it starts.
2. Inspect the current CleanQuote implementation at a known commit. Trace the screen, role checks, backend write and success or failure state. Verify plan, financial and integration claims independently. Treat uncertain tax, import history, payroll, reward and pricing claims as open questions.
3. Write customer-facing MDX in [content/docs](../content/docs). Include a descriptive title and description in frontmatter and stable section headings. Use the actual product labels and steps. Link to relevant existing guides. Add the article slug to the appropriate [navigation metadata](../content/docs/meta.json).
4. Use local fictional data for screenshots. Keep credentials, customer identifiers, business records, private source contents and raw support conversations out of this public repository.
5. Run `npm run verify` and `npm run build:worker`. Open the article, test its heading links and search terms, and inspect its layout at narrow widths. The generated manifest carries the new sections into the deployable artifact.
6. Open a documentation PR for review. A staff-reviewed queue item can supply a sanitized question and commit-pinned evidence paths. [Queue workflow](operator-workflows.md#documentation-gap-to-published-guide)
7. After the approved release, verify the article on the intended origin, confirm the deployed index matches its manifest, and update any associated gap from the staff portal.
