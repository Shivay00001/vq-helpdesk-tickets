/* vq-helpdesk-tickets — core domain logic (browser + node compatible) */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.VQLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATUSES = ['New', 'Open', 'Pending', 'Resolved', 'Closed'];
  const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
  const DEFAULT_SLA = {
    Urgent: { first: 1, resolution: 4 },
    High: { first: 4, resolution: 24 },
    Medium: { first: 8, resolution: 48 },
    Low: { first: 24, resolution: 96 },
  };

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function newDb() {
    return {
      seq: 1000,
      agents: [],
      tickets: [],
      canned: [],
      kb: [],
      actingAgentId: null,
      settings: { sla: JSON.parse(JSON.stringify(DEFAULT_SLA)) },
    };
  }

  function addAgent(db, name, email) {
    const a = { id: uid('ag'), name: name, email: email || '' };
    db.agents.push(a);
    if (!db.actingAgentId) db.actingAgentId = a.id;
    return a;
  }

  function createTicket(db, f) {
    if (!f.subject || !String(f.subject).trim()) throw new Error('subject required');
    if (!f.requesterEmail || !String(f.requesterEmail).trim()) throw new Error('requester email required');
    db.seq += 1;
    const t = {
      id: uid('t'),
      number: 'VQ-' + db.seq,
      subject: String(f.subject).trim(),
      description: String(f.description || '').trim(),
      requester: { name: String(f.requesterName || '').trim() || 'Unknown', email: String(f.requesterEmail).trim() },
      priority: PRIORITIES.includes(f.priority) ? f.priority : 'Medium',
      status: 'New',
      assigneeId: f.assigneeId || null,
      createdAt: f.createdAt || Date.now(),
      updatedAt: f.createdAt || Date.now(),
      firstReplyAt: null,
      resolvedAt: null,
      unreadAgent: true,
      unreadCustomer: false,
      messages: [],
    };
    db.tickets.unshift(t);
    return t;
  }

  function getTicket(db, id) { return db.tickets.find(function (t) { return t.id === id; }) || null; }
  function getAgent(db, id) { return db.agents.find(function (a) { return a.id === id; }) || null; }

  function assignTicket(db, ticketId, agentId) {
    const t = getTicket(db, ticketId);
    if (!t) throw new Error('ticket not found');
    if (agentId && !getAgent(db, agentId)) throw new Error('agent not found');
    t.assigneeId = agentId || null;
    if (t.status === 'New') t.status = 'Open';
    t.updatedAt = Date.now();
    return t;
  }

  function setStatus(db, ticketId, status) {
    const t = getTicket(db, ticketId);
    if (!t) throw new Error('ticket not found');
    if (!STATUSES.includes(status)) throw new Error('invalid status');
    t.status = status;
    if (status === 'Resolved' || status === 'Closed') t.resolvedAt = Date.now();
    else t.resolvedAt = null;
    t.updatedAt = Date.now();
    return t;
  }

  /**
   * msg: { kind: 'reply'|'note', authorType: 'agent'|'customer'|'system',
   *        authorName, body, isPrivate (notes default true), createdAt }
   */
  function addMessage(db, ticketId, msg) {
    const t = getTicket(db, ticketId);
    if (!t) throw new Error('ticket not found');
    if (!msg.body || !String(msg.body).trim()) throw new Error('message body required');
    const m = {
      id: uid('m'),
      kind: msg.kind === 'note' ? 'note' : 'reply',
      authorType: msg.authorType === 'customer' ? 'customer' : (msg.authorType === 'system' ? 'system' : 'agent'),
      authorName: String(msg.authorName || (msg.authorType === 'customer' ? t.requester.name : 'Agent')),
      body: String(msg.body).trim(),
      isPrivate: msg.kind === 'note' ? true : !!msg.isPrivate,
      createdAt: msg.createdAt || Date.now(),
    };
    t.messages.push(m);
    t.updatedAt = m.createdAt;
    if (m.authorType === 'agent' && m.kind === 'reply') {
      if (!t.firstReplyAt) t.firstReplyAt = m.createdAt;
      t.unreadAgent = false;
      t.unreadCustomer = true;
      if (t.status === 'New') t.status = 'Open';
    } else if (m.authorType === 'customer') {
      t.unreadAgent = true;
      t.unreadCustomer = false;
      if (t.status === 'Resolved' || t.status === 'Closed') t.status = 'Open'; // reopen on customer reply
    }
    return m;
  }

  function markRead(db, ticketId, viewer) {
    const t = getTicket(db, ticketId);
    if (!t) return;
    if (viewer === 'agent') t.unreadAgent = false;
    else t.unreadCustomer = false;
  }

  // ---- SLA ----
  // returns { first: {state, dueAt, remainingMs}, resolution: {...} }
  // state: 'met' | 'ok' | 'breaching' | 'breached'
  function slaFor(ticket, slaCfg, now) {
    now = now || Date.now();
    const cfg = (slaCfg || DEFAULT_SLA)[ticket.priority] || DEFAULT_SLA.Medium;
    function part(deadlineMs, doneAt) {
      if (doneAt && doneAt <= ticket.createdAt + deadlineMs) return { state: 'met', dueAt: ticket.createdAt + deadlineMs, remainingMs: 0 };
      if (doneAt && doneAt > ticket.createdAt + deadlineMs) return { state: 'breached', dueAt: ticket.createdAt + deadlineMs, remainingMs: ticket.createdAt + deadlineMs - now };
      const dueAt = ticket.createdAt + deadlineMs;
      const remaining = dueAt - now;
      if (remaining <= 0) return { state: 'breached', dueAt: dueAt, remainingMs: remaining };
      if (remaining <= deadlineMs * 0.25) return { state: 'breaching', dueAt: dueAt, remainingMs: remaining };
      return { state: 'ok', dueAt: dueAt, remainingMs: remaining };
    }
    return {
      first: part(cfg.first * 3600e3, ticket.firstReplyAt),
      resolution: part(cfg.resolution * 3600e3, ticket.resolvedAt),
    };
  }

  function isBreached(ticket, slaCfg, now) {
    const s = slaFor(ticket, slaCfg, now);
    return s.first.state === 'breached' || s.resolution.state === 'breached';
  }

  function breachedTickets(db, now) {
    return db.tickets.filter(function (t) { return isBreached(t, db.settings.sla, now); });
  }

  // ---- visibility ----
  function visibleMessages(ticket, viewer) {
    if (viewer === 'customer') return ticket.messages.filter(function (m) { return !m.isPrivate; });
    return ticket.messages.slice();
  }

  // ---- canned / kb ----
  function addCanned(db, title, body) {
    const c = { id: uid('c'), title: String(title).trim(), body: String(body).trim() };
    db.canned.push(c); return c;
  }
  function addKb(db, title, body, category) {
    const k = { id: uid('k'), title: String(title).trim(), body: String(body).trim(), category: String(category || 'General').trim() };
    db.kb.push(k); return k;
  }

  // ---- filters ----
  function filterTickets(db, opts, now) {
    opts = opts || {};
    let list = db.tickets.slice();
    if (opts.status && opts.status !== 'All') {
      if (opts.status === 'Unassigned') list = list.filter(function (t) { return !t.assigneeId; });
      else if (opts.status === 'Breached') list = list.filter(function (t) { return isBreached(t, db.settings.sla, now); });
      else list = list.filter(function (t) { return t.status === opts.status; });
    }
    if (opts.priority && opts.priority !== 'All') list = list.filter(function (t) { return t.priority === opts.priority; });
    if (opts.assignee && opts.assignee !== 'All') {
      if (opts.assignee === 'unassigned') list = list.filter(function (t) { return !t.assigneeId; });
      else list = list.filter(function (t) { return t.assigneeId === opts.assignee; });
    }
    if (opts.q) {
      const q = String(opts.q).toLowerCase();
      list = list.filter(function (t) {
        return t.subject.toLowerCase().indexOf(q) >= 0 || t.number.toLowerCase().indexOf(q) >= 0 ||
          t.requester.email.toLowerCase().indexOf(q) >= 0 || t.requester.name.toLowerCase().indexOf(q) >= 0;
      });
    }
    const prioRank = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
    list.sort(function (a, b) {
      if ((opts.sort || 'updated') === 'priority') {
        const d = prioRank[a.priority] - prioRank[b.priority];
        return d !== 0 ? d : b.updatedAt - a.updatedAt;
      }
      return b.updatedAt - a.updatedAt;
    });
    return list;
  }

  // ---- dashboard ----
  function dashboard(db, now) {
    now = now || Date.now();
    const open = db.tickets.filter(function (t) { return t.status !== 'Closed' && t.status !== 'Resolved'; });
    const byStatus = {}, byPriority = {};
    STATUSES.forEach(function (s) { byStatus[s] = 0; });
    PRIORITIES.forEach(function (p) { byPriority[p] = 0; });
    db.tickets.forEach(function (t) { byStatus[t.status]++; byPriority[t.priority]++; });
    let frSum = 0, frCount = 0;
    db.tickets.forEach(function (t) { if (t.firstReplyAt) { frSum += t.firstReplyAt - t.createdAt; frCount++; } });
    const perAgent = db.agents.map(function (a) {
      return { agent: a, open: db.tickets.filter(function (t) { return t.assigneeId === a.id && t.status !== 'Closed' && t.status !== 'Resolved'; }).length };
    });
    return {
      total: db.tickets.length,
      open: open.length,
      breached: breachedTickets(db, now).length,
      byStatus: byStatus, byPriority: byPriority,
      avgFirstResponseMs: frCount ? Math.round(frSum / frCount) : null,
      perAgent: perAgent,
    };
  }

  function formatDur(ms) {
    const neg = ms < 0; ms = Math.abs(ms);
    const h = Math.floor(ms / 3600e3), m = Math.floor(ms % 3600e3 / 60e3), d = Math.floor(h / 24);
    const hh = h % 24;
    const s = d > 0 ? d + 'd ' + hh + 'h' : (h > 0 ? h + 'h ' + m + 'm' : m + 'm');
    return (neg ? '-' : '') + s;
  }

  // ---- seed ----
  function seedDb(now) {
    now = now || Date.now();
    const H = 3600e3;
    const db = newDb();
    const aria = addAgent(db, 'Aria Sharma', 'aria@visionquantech.com');
    const rohan = addAgent(db, 'Rohan Mehta', 'rohan@visionquantech.com');
    const maya = addAgent(db, 'Maya Iyer', 'maya@visionquantech.com');

    // 1) BREACHED: urgent, 30h old, no agent reply yet
    const t1 = createTicket(db, { requesterName: 'Daniel Kim', requesterEmail: 'daniel@acmecorp.com', subject: 'Login page shows 500 error after deploy', description: 'Since this morning\'s deploy, none of our team can log in. Getting a 500 error on /login. This is blocking our whole sales team.', priority: 'Urgent', assigneeId: aria.id, createdAt: now - 30 * H });
    addMessage(db, t1.id, { kind: 'reply', authorType: 'customer', authorName: 'Daniel Kim', body: 'Still down. We have client demos in 2 hours — please help!', createdAt: now - 26 * H });

    // 2) New, unassigned
    createTicket(db, { requesterName: 'Sofia Reyes', requesterEmail: 'sofia@brightlabs.io', subject: 'Feature request: dark mode for dashboard', description: 'Would love a dark mode option for the analytics dashboard. Our team works late hours.', priority: 'Medium', createdAt: now - 2 * H });

    // 3) Pending, first reply met, resolution approaching (High: 24h res, created 10h ago)
    const t3 = createTicket(db, { requesterName: 'James Carter', requesterEmail: 'james@northwind.co', subject: 'Invoice #4821 charged twice', description: 'Our card was charged twice for invoice #4821 ($349). Please refund the duplicate charge.', priority: 'High', assigneeId: rohan.id, createdAt: now - 10 * H });
    addMessage(db, t3.id, { kind: 'reply', authorType: 'agent', authorName: 'Rohan Mehta', body: 'Hi James, thanks for flagging this. I\'ve confirmed the duplicate charge and asked our billing team to process the refund — it should reflect in 3–5 business days.', createdAt: now - 9 * H });
    addMessage(db, t3.id, { kind: 'note', authorType: 'agent', authorName: 'Rohan Mehta', body: 'INTERNAL: billing ticket BILL-221 opened; follow up if refund not visible by Friday.', createdAt: now - 9 * H });
    setStatus(db, t3.id, 'Pending');

    // 4) Resolved within SLA
    const t4 = createTicket(db, { requesterName: 'Priya Nair', requesterEmail: 'priya@datastack.dev', subject: 'How do I reset my API key?', description: 'I need to rotate the API key for our production integration.', priority: 'Low', assigneeId: maya.id, createdAt: now - 50 * H });
    addMessage(db, t4.id, { kind: 'reply', authorType: 'agent', authorName: 'Maya Iyer', body: 'Hi Priya — you can rotate your key anytime under Settings → API Keys → "Regenerate". The old key stops working immediately, so update your integration right after.', createdAt: now - 49 * H });
    setStatus(db, t4.id, 'Resolved');

    // 5) High, 5h old, no reply → first-response breached (High first = 4h)
    createTicket(db, { requesterName: 'Tom Becker', requesterEmail: 'tom@retailhub.eu', subject: 'CSV export missing last column', description: 'The weekly CSV export is missing the "discount" column since last Tuesday. Our accounting import fails without it.', priority: 'High', assigneeId: rohan.id, createdAt: now - 5 * H });

    addCanned(db, 'Greeting — first reply', 'Hi {{name}},\n\nThanks for reaching out — I\'ve picked up your ticket and I\'m looking into this now. I\'ll update you shortly.\n\nBest,\n{{agent}}');
    addCanned(db, 'Ask for more info', 'Hi {{name}},\n\nCould you please share a screenshot and the exact steps to reproduce this? That will help me resolve it faster.\n\nThanks,\n{{agent}}');
    addCanned(db, 'Resolution confirmation', 'Hi {{name}},\n\nThis should now be resolved on our end. Please try again and let me know if you still see the issue — I\'ll keep this ticket open until you confirm.\n\nBest,\n{{agent}}');

    addKb(db, 'How to reset your API key', '1. Go to Settings → API Keys.\n2. Click "Regenerate" next to the active key.\n3. Copy the new key immediately — it is shown only once.\n4. Update your integration; the old key is revoked instantly.', 'Account');
    addKb(db, 'Understanding your invoice', 'Invoices are generated on the 1st of each month...\nDuplicate charges are refunded within 3–5 business days automatically after review.', 'Billing');
    addKb(db, 'CSV export troubleshooting', 'If a column is missing from your CSV export:\n1. Check the column selector in Reports → Export.\n2. Clear your browser cache and re-export.\n3. Contact support if the issue persists.', 'Troubleshooting');
    addKb(db, 'Enabling dark mode', 'Dark mode is available under Profile → Appearance → Theme. Choose "Dark" to apply it across the dashboard.', 'Features');

    return db;
  }

  return {
    STATUSES: STATUSES, PRIORITIES: PRIORITIES, DEFAULT_SLA: DEFAULT_SLA,
    newDb: newDb, addAgent: addAgent, createTicket: createTicket, getTicket: getTicket, getAgent: getAgent,
    assignTicket: assignTicket, setStatus: setStatus, addMessage: addMessage, markRead: markRead,
    slaFor: slaFor, isBreached: isBreached, breachedTickets: breachedTickets,
    visibleMessages: visibleMessages, addCanned: addCanned, addKb: addKb,
    filterTickets: filterTickets, dashboard: dashboard, formatDur: formatDur, seedDb: seedDb, uid: uid,
  };
});
