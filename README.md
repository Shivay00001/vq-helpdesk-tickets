# VQ Helpdesk — Support Ticketing for Small Teams

Built by [VisionQuantech](https://visionquantech.com) — AI agents, apps & tools for small businesses.

A Freshdesk-style helpdesk / ticketing app with Help Scout's email-like agent workspace UX. Single-page web app, **no backend, no paid APIs, works fully offline**. All data persists in the browser's `localStorage`.

Built by VisionQuantech · $0 stack: HTML + CSS + vanilla JS.

## Run

```bash
cd vq-helpdesk-tickets
python3 -m http.server 8071
# open http://localhost:8071
```

Or just double-click `index.html` — it runs from `file://` too (localStorage still works).

## Features

- **Ticket intake** — New Ticket form (name, email, subject, description, priority, assignee) → auto number (`VQ-1001…`), status `New`
- **Priorities** — Low / Medium / High / Urgent on every ticket
- **Assignment** — one-click assign in the right rail, plus bulk assign from the ticket list
- **Status pipeline** — New → Open → Pending → Resolved → Closed, one-click pills
- **Customer replies + private staff notes** — notes are 🔒 staff-only and never shown in the customer portal
- **Collision detection** — "X is replying to this ticket" banner via cross-tab presence (open the same ticket in two tabs to see it)
- **SLA tracking** — per-priority first-response + resolution timers; tickets turn red and raise a banner when breached; per-priority targets editable in Settings
- **Canned responses** — templates with `{{name}}` / `{{agent}}` placeholders, one-click insert into replies
- **Knowledge base** — help articles, expandable, linkable into replies
- **Customer portal** — sign in with email, see your tickets + status timeline + public thread only, reply as customer, create tickets
- **Dashboard** — open/breached counts, avg first-response time, by-status / by-priority tables, per-agent load, breached-ticket list
- **Ticket list** — filter by status / Unassigned / Breached, priority, assignee, search, sort by recency or priority, unread badges
- **Demo data** — ships with 5 tickets (2 already SLA-breached), 3 agents, 3 canned replies, 4 KB articles. Reset anytime from Settings.

## Tests

Domain logic is covered by `node /tmp/vq-helpdesk-test.mjs` (26 assertions: ticket creation, assignment, private-note visibility, SLA breach detection, canned/KB, status pipeline, filters).

## Pricing note (for the sales page)

Industry standard is per-agent/month ($7–25). This build ships as a **pay-once local tool** (Hesk-style) — one flat price, unlimited tickets, your data stays in your browser.