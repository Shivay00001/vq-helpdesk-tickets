/* vq-helpdesk-tickets — UI (single-page, localStorage, offline) */
(function () {
  'use strict';
  var L = window.VQLogic;
  var LS_KEY = 'vqhelpdesk_v1';
  var PRES_KEY = 'vqhelpdesk_presence_v1';

  function loadDb() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) { var d = JSON.parse(raw); if (d && d.tickets) return d; }
    } catch (e) {}
    return null;
  }
  var db = loadDb() || L.seedDb(Date.now());
  function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(db)); } catch (e) {} }

  var ui = {
    view: 'inbox', statusFilter: 'All', prioFilter: 'All', assigneeFilter: 'All',
    q: '', sort: 'updated', selected: null, checked: {},
    replyMode: 'reply', portalEmail: '', portalTicket: null, kbOpen: null, actingPick: null,
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function timeAgo(ts) {
    var d = Date.now() - ts, m = Math.floor(d / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }
  function fmtTime(ts) { return new Date(ts).toLocaleString(); }
  function actingAgent() {
    return L.getAgent(db, db.actingAgentId) || db.agents[0] || null;
  }
  function toast(msg) {
    var t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2600);
  }

  /* ---------- presence / collision detection (works across open tabs) ---------- */
  var presTimer = null;
  function myPresence() {
    try { return JSON.parse(localStorage.getItem(PRES_KEY) || '{}'); } catch (e) { return {}; }
  }
  function startPresence(ticketId) {
    stopPresence();
    var a = actingAgent(); if (!a) return;
    function beat(typing) {
      var all = myPresence();
      all[ticketId] = { agentId: a.id, agentName: a.name, typing: !!typing, ts: Date.now() };
      try { localStorage.setItem(PRES_KEY, JSON.stringify(all)); } catch (e) {}
    }
    beat(false);
    presTimer = setInterval(function () {
      var ta = document.getElementById('replybox');
      beat(ta && document.activeElement === ta && ta.value.length > 0);
    }, 4000);
  }
  function stopPresence() {
    if (presTimer) { clearInterval(presTimer); presTimer = null; }
    if (ui.selected) {
      var all = myPresence();
      if (all[ui.selected]) { delete all[ui.selected]; try { localStorage.setItem(PRES_KEY, JSON.stringify(all)); } catch (e) {} }
    }
  }
  function presenceFor(ticketId) {
    var all = myPresence(), p = all[ticketId];
    if (!p || Date.now() - p.ts > 15000) return null;
    var me = actingAgent();
    if (me && p.agentId === me.id) return null;
    return p;
  }
  setInterval(function () { // live collision + SLA refresh
    if (ui.view === 'inbox') render();
  }, 15000);

  /* ---------- canned template substitution ---------- */
  function fillTemplate(body, ticket) {
    var a = actingAgent();
    return body.replace(/\{\{name\}\}/g, ticket.requester.name)
               .replace(/\{\{agent\}\}/g, a ? a.name : 'Support');
  }

  /* ================= RENDER ================= */
  function render() {
    var root = document.getElementById('app');
    var breached = L.breachedTickets(db, Date.now());
    var html = topbar();
    if (ui.view === 'inbox' && breached.length) {
      html += '<div class="breach-banner">⚠ ' + breached.length + ' ticket' + (breached.length > 1 ? 's' : '') +
        ' breached SLA — ' + esc(breached.slice(0, 3).map(function (t) { return t.number; }).join(', ')) +
        (breached.length > 3 ? '…' : '') +
        ' <button class="btn danger small" onclick="showBreached()">View breached</button></div>';
    }
    if (ui.view === 'inbox') html += inboxView();
    else if (ui.view === 'dashboard') html += dashboardView();
    else if (ui.view === 'kb') html += kbView();
    else if (ui.view === 'canned') html += cannedView();
    else if (ui.view === 'portal') html += portalView();
    else if (ui.view === 'settings') html += settingsView();
    root.innerHTML = html;
    var rb = document.getElementById('replybox');
    if (rb) {
      rb.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') sendReply();
      });
    }
  }

  function topbar() {
    var tabs = [['inbox', 'Inbox'], ['dashboard', 'Dashboard'], ['kb', 'Knowledge Base'], ['canned', 'Canned Replies'], ['portal', 'Customer Portal'], ['settings', 'Settings']];
    var h = '<div class="topbar"><div class="brand">VQ Helpdesk<small>VisionQuantech</small></div>';
    tabs.forEach(function (t) {
      h += '<button class="navbtn' + (ui.view === t[0] ? ' active' : '') + '" onclick="go(\'' + t[0] + '\')">' + t[1] + '</button>';
    });
    h += '<div class="spacer"></div>';
    h += '<div class="acting">Agent: <select onchange="setActing(this.value)">' +
      db.agents.map(function (a) {
        return '<option value="' + a.id + '"' + (db.actingAgentId === a.id ? ' selected' : '') + '>' + esc(a.name) + '</option>';
      }).join('') + '</select></div>';
    h += '<button class="btn" onclick="openNewTicket()">+ New Ticket</button></div>';
    return h;
  }

  /* ---------- inbox ---------- */
  function inboxView() {
    return '<div class="workspace"><div class="ticket-list">' + listTools() + ticketRows() + bulkBar() +
      '</div><div class="conv">' + conversation() + '</div><div class="rail">' + rail() + '</div></div>';
  }

  function statusCounts() {
    var c = { All: db.tickets.length, Unassigned: 0, Breached: 0 };
    L.STATUSES.forEach(function (s) { c[s] = 0; });
    db.tickets.forEach(function (t) {
      c[t.status]++; if (!t.assigneeId) c.Unassigned++;
    });
    c.Breached = L.breachedTickets(db, Date.now()).length;
    return c;
  }

  function listTools() {
    var c = statusCounts();
    var h = '<div class="list-tools"><div class="status-tabs">';
    ['All', 'New', 'Open', 'Pending', 'Resolved', 'Closed', 'Unassigned', 'Breached'].forEach(function (s) {
      h += '<button class="stab' + (ui.statusFilter === s ? ' active' : '') + '" onclick="setFilter(\'status\',\'' + s + '\')">' + s +
        '<span class="n">' + (c[s] || 0) + '</span></button>';
    });
    h += '</div><div class="row2"><input id="searchq" placeholder="Search tickets…" value="' + esc(ui.q) +
      '" oninput="setFilter(\'q\',this.value)">' +
      '<select onchange="setFilter(\'sort\',this.value)">' +
      '<option value="updated"' + (ui.sort === 'updated' ? ' selected' : '') + '>Recent</option>' +
      '<option value="priority"' + (ui.sort === 'priority' ? ' selected' : '') + '>Priority</option></select></div>';
    h += '<div class="row2"><select onchange="setFilter(\'priority\',this.value)">' +
      ['All', 'Urgent', 'High', 'Medium', 'Low'].map(function (p) {
        return '<option' + (ui.prioFilter === p ? ' selected' : '') + '>' + p + '</option>';
      }).join('') + '</select>' +
      '<select onchange="setFilter(\'assignee\',this.value)">' +
      '<option value="All"' + (ui.assigneeFilter === 'All' ? ' selected' : '') + '>All agents</option>' +
      '<option value="unassigned"' + (ui.assigneeFilter === 'unassigned' ? ' selected' : '') + '>Unassigned</option>' +
      db.agents.map(function (a) {
        return '<option value="' + a.id + '"' + (ui.assigneeFilter === a.id ? ' selected' : '') + '>' + esc(a.name) + '</option>';
      }).join('') + '</select></div></div>';
    return h;
  }

  function ticketRows() {
    var list = L.filterTickets(db, {
      status: ui.statusFilter, priority: ui.prioFilter === 'All' ? null : ui.prioFilter,
      assignee: ui.assigneeFilter === 'All' ? null : ui.assigneeFilter, q: ui.q, sort: ui.sort,
    }, Date.now());
    if (!list.length) return '<div class="tickets"><div style="padding:24px;color:var(--muted);text-align:center">No tickets match.</div></div>';
    var h = '<div class="tickets">';
    list.forEach(function (t) {
      var br = L.isBreached(t, db.settings.sla, Date.now());
      var pres = presenceFor(t.id);
      var ag = t.assigneeId ? L.getAgent(db, t.assigneeId) : null;
      h += '<div class="trow' + (ui.selected === t.id ? ' sel' : '') + (br ? ' breached' : '') + '" onclick="selectTicket(\'' + t.id + '\')">' +
        '<input type="checkbox" class="cb" ' + (ui.checked[t.id] ? 'checked' : '') + ' onclick="event.stopPropagation();toggleCheck(\'' + t.id + '\')">' +
        '<div class="main"><div class="subj">' +
        (t.unreadAgent ? '<span class="unread-dot" title="New customer reply"></span> ' : '') +
        (pres ? '<span class="presence-dot" title="' + esc(pres.agentName) + ' is viewing"></span> ' : '') +
        esc(t.subject) + '</div>' +
        '<div class="meta"><span class="pill p-' + t.priority + '">' + t.priority + '</span>' +
        '<span class="pill s-' + t.status + '">' + t.status + '</span>' +
        '<span>#' + t.number + ' · ' + esc(t.requester.name) + '</span>' +
        '<span>' + esc(ag ? ag.name : 'Unassigned') + ' · ' + timeAgo(t.updatedAt) + '</span>' +
        (br ? '<span style="color:var(--urgent);font-weight:700">SLA BREACHED</span>' : '') +
        '</div></div></div>';
    });
    return h + '</div>';
  }

  function bulkBar() {
    var ids = Object.keys(ui.checked).filter(function (k) { return ui.checked[k]; });
    if (!ids.length) return '';
    return '<div class="bulkbar">' + ids.length + ' selected <select id="bulkassign">' +
      '<option value="">Assign to…</option>' +
      db.agents.map(function (a) { return '<option value="' + a.id + '">' + esc(a.name) + '</option>'; }).join('') +
      '</select><button class="btn small" onclick="bulkAssign()">Apply</button>' +
      '<button class="btn ghost small" onclick="clearChecks()">Clear</button></div>';
  }

  function conversation() {
    var t = L.getTicket(db, ui.selected);
    if (!t) return '<div class="empty"><div><h3>No ticket selected</h3><p>Pick a ticket from the list, or create a new one.</p></div></div>';
    var pres = presenceFor(t.id);
    var h = '<div class="conv-head"><h2>#' + t.number + ' — ' + esc(t.subject) + '</h2><div class="status-pills">' +
      L.STATUSES.map(function (s) {
        return '<button class="spill s-' + s + (t.status === s ? ' active' : '') + '" onclick="setStatus(\'' + t.id + '\',\'' + s + '\')">' + s + '</button>';
      }).join('') + '</div></div>';
    if (pres) h += '<div class="collision">👀 <b>' + esc(pres.agentName) + '</b> is ' + (pres.typing ? 'replying to' : 'viewing') + ' this ticket right now — avoid double replies.</div>';
    h += '<div class="thread" id="thread">';
    var msgs = L.visibleMessages(t, 'agent');
    if (!t.description && !msgs.length) h += '<div style="color:var(--muted)">No messages yet.</div>';
    if (t.description) {
      h += '<div class="msg"><div class="who"><b>' + esc(t.requester.name) + '</b> · original request · ' + fmtTime(t.createdAt) + '</div><div class="body">' + esc(t.description) + '</div></div>';
    }
    msgs.forEach(function (m) {
      var cls = m.kind === 'note' ? 'note' : (m.authorType === 'customer' ? '' : 'agent');
      var who = m.kind === 'note'
        ? '🔒 Private note — ' + esc(m.authorName) + ' (staff only)'
        : '<b>' + esc(m.authorName) + '</b> · ' + (m.authorType === 'customer' ? 'customer' : 'agent');
      h += '<div class="msg ' + cls + '"><div class="who">' + who + '</div><div class="body">' + esc(m.body) + '</div><div class="when">' + fmtTime(m.createdAt) + '</div></div>';
    });
    h += '</div>';
    // composer
    var isNote = ui.replyMode === 'note';
    h += '<div class="composer"><div class="mode">' +
      '<button class="btn small' + (!isNote ? '' : ' ghost') + '" onclick="setReplyMode(\'reply\')">💬 Reply</button>' +
      '<button class="btn small' + (isNote ? '' : ' ghost') + '" onclick="setReplyMode(\'note\')">🔒 Private note</button>' +
      (isNote ? '<span style="font-size:12px;color:#8a6d00">Only staff can see this.</span>' : '') + '</div>' +
      '<textarea id="replybox" class="' + (isNote ? 'note-mode' : '') + '" placeholder="' + (isNote ? 'Write a private staff note…' : 'Write a reply to ' + esc(t.requester.name) + '… (Ctrl+Enter to send)') + '"></textarea>' +
      '<div class="tools"><button class="btn" onclick="sendReply()">' + (isNote ? 'Add note' : 'Send reply') + '</button>' +
      '<select onchange="if(this.value)insertCanned(this.value);this.value=\'\'"><option value="">Insert canned response…</option>' +
      db.canned.map(function (c) { return '<option value="' + c.id + '">' + esc(c.title) + '</option>'; }).join('') + '</select>' +
      '<select onchange="if(this.value)insertKb(this.value);this.value=\'\'"><option value="">Link KB article…</option>' +
      db.kb.map(function (k) { return '<option value="' + k.id + '">' + esc(k.title) + '</option>'; }).join('') + '</select></div></div>';
    return h;
  }

  function slaPillHtml(state, label) {
    var cls = state.state === 'breached' ? 'sla-bad' : (state.state === 'breaching' ? 'sla-warn' : 'sla-ok');
    var txt = state.state === 'met' ? 'Met ✓' : (state.state === 'breached' ? 'BREACHED (' + L.formatDur(state.remainingMs) + ' overdue)' : L.formatDur(state.remainingMs) + ' left');
    return '<div class="sla-row"><span>' + label + '</span><span class="' + cls + '">' + txt + '</span></div>';
  }

  function rail() {
    var t = L.getTicket(db, ui.selected);
    if (!t) return '';
    var sla = L.slaFor(t, db.settings.sla, Date.now());
    var custTickets = db.tickets.filter(function (x) { return x.requester.email === t.requester.email && x.id !== t.id; });
    var h = '<h4>Customer</h4><div class="rcard"><div class="big">' + esc(t.requester.name) + '</div>' +
      '<div style="color:var(--muted);font-size:12px">' + esc(t.requester.email) + '</div>' +
      '<div style="font-size:12px;margin-top:6px">' + (custTickets.length + 1) + ' ticket(s) from this customer</div></div>';
    h += '<h4>Assignment</h4><div class="rcard"><select onchange="assignTicket(\'' + t.id + '\',this.value)">' +
      '<option value="">Unassigned</option>' +
      db.agents.map(function (a) {
        return '<option value="' + a.id + '"' + (t.assigneeId === a.id ? ' selected' : '') + '>' + esc(a.name) + '</option>';
      }).join('') + '</select></div>';
    h += '<h4>Priority</h4><div class="rcard"><select onchange="setPriority(\'' + t.id + '\',this.value)">' +
      L.PRIORITIES.map(function (p) {
        return '<option' + (t.priority === p ? ' selected' : '') + '>' + p + '</option>';
      }).join('') + '</select></div>';
    h += '<h4>SLA · ' + t.priority + '</h4><div class="rcard">' +
      slaPillHtml(sla.first, 'First response') + slaPillHtml(sla.resolution, 'Resolution') +
      '<div style="font-size:11px;color:var(--muted);margin-top:6px">Created ' + fmtTime(t.createdAt) + '</div></div>';
    h += '<h4>Customer history</h4><div class="rcard">' +
      (custTickets.length ? custTickets.map(function (x) {
        return '<div class="hist" onclick="selectTicket(\'' + x.id + '\')">#' + x.number + ' · ' + esc(x.subject) + ' <span class="pill s-' + x.status + '">' + x.status + '</span></div>';
      }).join('') : '<div style="font-size:12px;color:var(--muted)">First ticket from this customer.</div>') + '</div>';
    return h;
  }

  /* ---------- dashboard ---------- */
  function dashboardView() {
    var d = L.dashboard(db, Date.now());
    var br = L.breachedTickets(db, Date.now());
    var h = '<div class="page"><h2>Dashboard</h2><div class="cards">' +
      card('Open tickets', d.open, '') +
      card('Breached SLA', d.breached, d.breached ? 'red' : 'green') +
      card('Avg first response', d.avgFirstResponseMs == null ? '—' : L.formatDur(d.avgFirstResponseMs), '') +
      card('Total tickets', d.total, '') + '</div>';
    h += '<div class="sec"><h3>By status</h3><table class="grid"><tr><th>Status</th><th>Count</th></tr>' +
      L.STATUSES.map(function (s) { return '<tr><td><span class="pill s-' + s + '">' + s + '</span></td><td>' + d.byStatus[s] + '</td></tr>'; }).join('') +
      '</table></div>';
    h += '<div class="sec"><h3>By priority</h3><table class="grid"><tr><th>Priority</th><th>Count</th></tr>' +
      L.PRIORITIES.map(function (p) { return '<tr><td><span class="pill p-' + p + '">' + p + '</span></td><td>' + d.byPriority[p] + '</td></tr>'; }).join('') +
      '</table></div>';
    h += '<div class="sec"><h3>Per-agent load (open)</h3><table class="grid"><tr><th>Agent</th><th>Open tickets</th></tr>' +
      d.perAgent.map(function (r) { return '<tr><td>' + esc(r.agent.name) + '</td><td>' + r.open + '</td></tr>'; }).join('') +
      '</table></div>';
    if (br.length) {
      h += '<div class="sec"><h3 style="color:var(--urgent)">⚠ Breached tickets</h3><table class="grid"><tr><th>Ticket</th><th>Subject</th><th>Priority</th><th>Assignee</th></tr>' +
        br.map(function (t) {
          var ag = t.assigneeId ? L.getAgent(db, t.assigneeId) : null;
          return '<tr><td><a href="#" onclick="selectTicket(\'' + t.id + '\');return false">#' + t.number + '</a></td><td>' + esc(t.subject) + '</td><td><span class="pill p-' + t.priority + '">' + t.priority + '</span></td><td>' + esc(ag ? ag.name : 'Unassigned') + '</td></tr>';
        }).join('') + '</table></div>';
    }
    return h + '</div>';
  }
  function card(k, v, cls) {
    return '<div class="card"><div class="k">' + k + '</div><div class="v ' + cls + '">' + v + '</div></div>';
  }

  /* ---------- knowledge base ---------- */
  function kbView() {
    var h = '<div class="page"><h2>Knowledge Base</h2><p style="color:var(--muted)">Public-facing help articles. Link them in replies to deflect tickets.</p>' +
      '<button class="btn" onclick="openKbEditor()">+ New article</button><div class="sec">';
    db.kb.forEach(function (k) {
      var open = ui.kbOpen === k.id;
      h += '<div class="kbart"><div style="display:flex;align-items:center;gap:8px"><b style="flex:1;cursor:pointer" onclick="toggleKb(\'' + k.id + '\')">' + esc(k.title) + '</b>' +
        '<span class="pill s-Open">' + esc(k.category) + '</span>' +
        '<button class="btn ghost small" onclick="openKbEditor(\'' + k.id + '\')">Edit</button>' +
        '<button class="btn ghost small" onclick="deleteKb(\'' + k.id + '\')">Delete</button></div>' +
        (open ? '<div class="kb-body" style="margin-top:10px">' + esc(k.body) + '</div>' : '') + '</div>';
    });
    if (!db.kb.length) h += '<p style="color:var(--muted)">No articles yet.</p>';
    return h + '</div></div>';
  }

  /* ---------- canned ---------- */
  function cannedView() {
    var h = '<div class="page"><h2>Canned Responses</h2><p style="color:var(--muted)">One-click reply templates. Use <code>{{name}}</code> and <code>{{agent}}</code> placeholders.</p>' +
      '<button class="btn" onclick="openCannedEditor()">+ New template</button><div class="sec">';
    db.canned.forEach(function (c) {
      h += '<div class="kbart"><div style="display:flex;align-items:center;gap:8px"><b style="flex:1">' + esc(c.title) + '</b>' +
        '<button class="btn ghost small" onclick="openCannedEditor(\'' + c.id + '\')">Edit</button>' +
        '<button class="btn ghost small" onclick="deleteCanned(\'' + c.id + '\')">Delete</button></div>' +
        '<div class="kb-body" style="margin-top:10px">' + esc(c.body) + '</div></div>';
    });
    if (!db.canned.length) h += '<p style="color:var(--muted)">No templates yet.</p>';
    return h + '</div></div>';
  }

  /* ---------- customer portal ---------- */
  function portalView() {
    if (!ui.portalEmail) {
      return '<div class="portal-login"><h2>Customer Portal</h2><p style="color:var(--muted)">Enter your email to view your support tickets.</p>' +
        '<input id="portalemail" type="email" placeholder="you@company.com" onkeydown="if(event.key===\'Enter\')portalLogin()">' +
        '<button class="btn" style="width:100%" onclick="portalLogin()">View my tickets</button>' +
        '<p style="font-size:12px;color:var(--muted)">Demo: try <b>daniel@acmecorp.com</b> or <b>james@northwind.co</b></p></div>';
    }
    var mine = db.tickets.filter(function (t) { return t.requester.email.toLowerCase() === ui.portalEmail.toLowerCase(); });
    var h = '<div class="page"><div style="display:flex;align-items:center;gap:10px"><h2 style="flex:1">My tickets <span style="font-size:13px;color:var(--muted)">(' + esc(ui.portalEmail) + ')</span></h2>' +
      '<button class="btn" onclick="openNewTicket(true)">+ New ticket</button>' +
      '<button class="btn ghost" onclick="portalLogout()">Sign out</button></div>';
    if (ui.portalTicket) {
      var t = L.getTicket(db, ui.portalTicket);
      if (t) {
        L.markRead(db, t.id, 'customer'); save();
        h += '<div class="kbart"><button class="btn ghost small" onclick="portalBack()">← Back to list</button>' +
          '<h3 style="margin:10px 0 4px">#' + t.number + ' — ' + esc(t.subject) + '</h3>' +
          '<div class="ptimeline">' + L.STATUSES.map(function (s) {
            var done = L.STATUSES.indexOf(s) <= L.STATUSES.indexOf(t.status);
            return '<span class="ptick' + (done ? ' done' : '') + '">' + s + '</span>';
          }).join('') + '</div>' +
          '<div class="kb-body">' + esc(t.description || '(no description)') + '</div>';
        L.visibleMessages(t, 'customer').forEach(function (m) {
          var cls = m.authorType === 'customer' ? '' : 'agent';
          h += '<div class="msg ' + cls + '" style="margin-top:10px;max-width:100%"><div class="who"><b>' + esc(m.authorName) + '</b></div><div class="body">' + esc(m.body) + '</div><div class="when">' + fmtTime(m.createdAt) + '</div></div>';
        });
        h += '<div style="margin-top:12px"><textarea id="portalreply" style="width:100%;min-height:70px;border:1px solid var(--line);border-radius:8px;padding:10px" placeholder="Write a reply…"></textarea>' +
          '<button class="btn" style="margin-top:8px" onclick="portalReply(\'' + t.id + '\')">Send reply</button></div></div>';
        return h + '</div>';
      }
    }
    if (!mine.length) h += '<p style="color:var(--muted)">No tickets found for this email.</p>';
    mine.forEach(function (t) {
      h += '<div class="pticket" onclick="portalOpen(\'' + t.id + '\')"><div style="display:flex;gap:8px;align-items:center">' +
        (t.unreadCustomer ? '<span class="unread-dot" title="New reply from support"></span>' : '') +
        '<b style="flex:1">#' + t.number + ' — ' + esc(t.subject) + '</b>' +
        '<span class="pill s-' + t.status + '">' + t.status + '</span></div>' +
        '<div style="font-size:12px;color:var(--muted);margin-top:4px">Updated ' + timeAgo(t.updatedAt) + ' · ' + L.visibleMessages(t, 'customer').length + ' replies</div></div>';
    });
    return h + '</div>';
  }

  /* ---------- settings ---------- */
  function settingsView() {
    var sla = db.settings.sla;
    var h = '<div class="page"><h2>Settings</h2><div class="sec"><h3>Agents</h3><table class="grid"><tr><th>Name</th><th>Email</th><th></th></tr>' +
      db.agents.map(function (a) {
        return '<tr><td>' + esc(a.name) + '</td><td>' + esc(a.email) + '</td>' +
          '<td><button class="btn ghost small" onclick="removeAgent(\'' + a.id + '\')">Remove</button></td></tr>';
      }).join('') + '</table><div style="display:flex;gap:8px;margin-top:10px">' +
      '<input id="newagentname" placeholder="Agent name" style="border:1px solid var(--line);border-radius:8px;padding:8px">' +
      '<input id="newagentemail" placeholder="email (optional)" style="border:1px solid var(--line);border-radius:8px;padding:8px">' +
      '<button class="btn" onclick="addAgentUi()">Add agent</button></div></div>';
    h += '<div class="sec"><h3>SLA targets (hours)</h3><table class="grid"><tr><th>Priority</th><th>First response</th><th>Resolution</th></tr>' +
      L.PRIORITIES.map(function (p) {
        return '<tr><td><span class="pill p-' + p + '">' + p + '</span></td>' +
          '<td><input type="number" min="1" id="sla-first-' + p + '" value="' + sla[p].first + '" style="width:80px;border:1px solid var(--line);border-radius:6px;padding:6px"></td>' +
          '<td><input type="number" min="1" id="sla-res-' + p + '" value="' + sla[p].resolution + '" style="width:80px;border:1px solid var(--line);border-radius:6px;padding:6px"></td></tr>';
      }).join('') + '</table><button class="btn" style="margin-top:10px" onclick="saveSla()">Save SLA</button></div>';
    h += '<div class="sec"><h3>Data</h3><button class="btn ghost" onclick="resetDemo()">Reset demo data</button> ' +
      '<span style="font-size:12px;color:var(--muted)">Restores the sample workspace. All local data is stored in your browser (localStorage) — works fully offline.</span></div></div>';
    return h;
  }

  /* ================= ACTIONS (global) ================= */
  window.go = function (v) { stopPresence(); ui.view = v; ui.selected = null; render(); };
  window.showBreached = function () { ui.statusFilter = 'Breached'; render(); };
  window.setFilter = function (k, v) {
    if (k === 'status') ui.statusFilter = v;
    if (k === 'priority') ui.prioFilter = v;
    if (k === 'assignee') ui.assigneeFilter = v;
    if (k === 'q') ui.q = v;
    if (k === 'sort') ui.sort = v;
    render();
    var sq = document.getElementById('searchq');
    if (sq && k === 'q') { sq.focus(); sq.setSelectionRange(sq.value.length, sq.value.length); }
  };
  window.selectTicket = function (id) {
    stopPresence();
    ui.selected = id; ui.checked = {};
    L.markRead(db, id, 'agent'); save();
    if (ui.view !== 'inbox') ui.view = 'inbox';
    render();
    startPresence(id);
    var th = document.getElementById('thread');
    if (th) th.scrollTop = th.scrollHeight;
  };
  window.toggleCheck = function (id) { ui.checked[id] = !ui.checked[id]; render(); };
  window.clearChecks = function () { ui.checked = {}; render(); };
  window.bulkAssign = function () {
    var aid = document.getElementById('bulkassign').value;
    if (!aid) { toast('Pick an agent first'); return; }
    Object.keys(ui.checked).filter(function (k) { return ui.checked[k]; }).forEach(function (id) {
      L.assignTicket(db, id, aid);
    });
    save(); ui.checked = {}; render(); toast('Tickets assigned');
  };
  window.assignTicket = function (id, aid) { L.assignTicket(db, id, aid || null); save(); render(); toast(aid ? 'Assigned' : 'Unassigned'); };
  window.setStatus = function (id, s) { L.setStatus(db, id, s); save(); render(); toast('Status → ' + s); };
  window.setPriority = function (id, p) { var t = L.getTicket(db, id); t.priority = p; t.updatedAt = Date.now(); save(); render(); toast('Priority → ' + p); };
  window.setReplyMode = function (m) { ui.replyMode = m; render(); var rb = document.getElementById('replybox'); if (rb) rb.focus(); };
  window.insertCanned = function (cid) {
    var c = db.canned.find(function (x) { return x.id === cid; });
    var t = L.getTicket(db, ui.selected); if (!c || !t) return;
    var rb = document.getElementById('replybox');
    var txt = fillTemplate(c.body, t);
    rb.value = rb.value ? rb.value + '\n' + txt : txt;
    rb.focus(); toast('Canned response inserted');
  };
  window.insertKb = function (kid) {
    var k = db.kb.find(function (x) { return x.id === kid; }); if (!k) return;
    var rb = document.getElementById('replybox');
    var txt = '[KB: ' + k.title + ']\n' + k.body.split('\n').slice(0, 4).join('\n');
    rb.value = rb.value ? rb.value + '\n\n' + txt : txt;
    rb.focus(); toast('KB article inserted');
  };
  window.sendReply = function () {
    var t = L.getTicket(db, ui.selected); if (!t) return;
    var rb = document.getElementById('replybox');
    var body = rb.value.trim();
    if (!body) { toast('Write something first'); return; }
    var a = actingAgent();
    if (ui.replyMode === 'note') {
      L.addMessage(db, t.id, { kind: 'note', authorType: 'agent', authorName: a ? a.name : 'Agent', body: body });
      toast('Private note added (staff only)');
    } else {
      L.addMessage(db, t.id, { kind: 'reply', authorType: 'agent', authorName: a ? a.name : 'Agent', body: body });
      toast('Reply sent to ' + t.requester.email);
    }
    save(); render();
    var th = document.getElementById('thread'); if (th) th.scrollTop = th.scrollHeight;
  };
  window.setActing = function (aid) { db.actingAgentId = aid; save(); render(); };

  /* ---------- modals ---------- */
  function closeModal() { var m = document.getElementById('modal'); if (m) m.remove(); }

  window.openNewTicket = function (fromPortal) {
    var pre = {};
    if (fromPortal && ui.portalEmail) { pre.email = ui.portalEmail; }
    var h = '<div class="overlay" id="modal" onclick="if(event.target===this)closeModal()"><div class="modal">' +
      '<h3>New ticket</h3>' +
      '<label>Requester name</label><input id="nt-name" placeholder="Full name">' +
      '<label>Requester email *</label><input id="nt-email" type="email" placeholder="you@company.com" value="' + esc(pre.email || '') + '">' +
      '<label>Subject *</label><input id="nt-subject" placeholder="Brief summary of the issue">' +
      '<label>Description</label><textarea id="nt-desc" placeholder="What happened? Steps to reproduce…"></textarea>' +
      '<label>Priority</label><select id="nt-prio">' + L.PRIORITIES.map(function (p) {
        return '<option' + (p === 'Medium' ? ' selected' : '') + '>' + p + '</option>';
      }).join('') + '</select>' +
      '<label>Assign to</label><select id="nt-assign"><option value="">Unassigned</option>' +
      db.agents.map(function (a) { return '<option value="' + a.id + '">' + esc(a.name) + '</option>'; }).join('') + '</select>' +
      '<div class="foot"><button class="btn ghost" onclick="closeModal()">Cancel</button>' +
      '<button class="btn" onclick="submitNewTicket(' + !!fromPortal + ')">Create ticket</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', h);
  };
  window.submitNewTicket = function (fromPortal) {
    var name = document.getElementById('nt-name').value;
    var email = document.getElementById('nt-email').value.trim();
    var subject = document.getElementById('nt-subject').value.trim();
    var desc = document.getElementById('nt-desc').value;
    var prio = document.getElementById('nt-prio').value;
    var assign = document.getElementById('nt-assign').value || null;
    if (!email || !subject) { toast('Email and subject are required'); return; }
    var t = L.createTicket(db, { requesterName: name, requesterEmail: email, subject: subject, description: desc, priority: prio, assigneeId: assign });
    save(); closeModal();
    if (fromPortal) { ui.portalEmail = email; ui.portalTicket = t.id; }
    else { ui.view = 'inbox'; ui.statusFilter = 'All'; ui.selected = t.id; startPresence(t.id); }
    render(); toast('Ticket #' + t.number + ' created');
  };

  window.openKbEditor = function (kid) {
    var k = kid ? db.kb.find(function (x) { return x.id === kid; }) : null;
    var h = '<div class="overlay" id="modal" onclick="if(event.target===this)closeModal()"><div class="modal">' +
      '<h3>' + (k ? 'Edit article' : 'New article') + '</h3>' +
      '<label>Title</label><input id="kb-title" value="' + esc(k ? k.title : '') + '">' +
      '<label>Category</label><input id="kb-cat" value="' + esc(k ? k.category : 'General') + '">' +
      '<label>Body</label><textarea id="kb-body" style="min-height:160px">' + esc(k ? k.body : '') + '</textarea>' +
      '<div class="foot"><button class="btn ghost" onclick="closeModal()">Cancel</button>' +
      '<button class="btn" onclick="saveKb(\'' + (k ? k.id : '') + '\')">Save article</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', h);
  };
  window.saveKb = function (kid) {
    var title = document.getElementById('kb-title').value.trim();
    var body = document.getElementById('kb-body').value.trim();
    var cat = document.getElementById('kb-cat').value.trim() || 'General';
    if (!title || !body) { toast('Title and body are required'); return; }
    if (kid) { var k = db.kb.find(function (x) { return x.id === kid; }); k.title = title; k.body = body; k.category = cat; }
    else L.addKb(db, title, body, cat);
    save(); closeModal(); render(); toast('Article saved');
  };
  window.toggleKb = function (kid) { ui.kbOpen = ui.kbOpen === kid ? null : kid; render(); };
  window.deleteKb = function (kid) {
    if (!confirm('Delete this article?')) return;
    db.kb = db.kb.filter(function (x) { return x.id !== kid; });
    save(); render(); toast('Article deleted');
  };

  window.openCannedEditor = function (cid) {
    var c = cid ? db.canned.find(function (x) { return x.id === cid; }) : null;
    var h = '<div class="overlay" id="modal" onclick="if(event.target===this)closeModal()"><div class="modal">' +
      '<h3>' + (c ? 'Edit template' : 'New template') + '</h3>' +
      '<label>Title</label><input id="cr-title" value="' + esc(c ? c.title : '') + '">' +
      '<label>Body <span style="font-weight:400">(use {{name}} and {{agent}})</span></label>' +
      '<textarea id="cr-body" style="min-height:140px">' + esc(c ? c.body : '') + '</textarea>' +
      '<div class="foot"><button class="btn ghost" onclick="closeModal()">Cancel</button>' +
      '<button class="btn" onclick="saveCanned(\'' + (c ? c.id : '') + '\')">Save template</button></div></div></div>';
    document.body.insertAdjacentHTML('beforeend', h);
  };
  window.saveCanned = function (cid) {
    var title = document.getElementById('cr-title').value.trim();
    var body = document.getElementById('cr-body').value.trim();
    if (!title || !body) { toast('Title and body are required'); return; }
    if (cid) { var c = db.canned.find(function (x) { return x.id === cid; }); c.title = title; c.body = body; }
    else L.addCanned(db, title, body);
    save(); closeModal(); render(); toast('Template saved');
  };
  window.deleteCanned = function (cid) {
    if (!confirm('Delete this template?')) return;
    db.canned = db.canned.filter(function (x) { return x.id !== cid; });
    save(); render(); toast('Template deleted');
  };

  /* ---------- portal actions ---------- */
  window.portalLogin = function () {
    var em = document.getElementById('portalemail').value.trim();
    if (!em) { toast('Enter your email'); return; }
    ui.portalEmail = em; ui.portalTicket = null; render();
  };
  window.portalLogout = function () { ui.portalEmail = ''; ui.portalTicket = null; render(); };
  window.portalOpen = function (id) { ui.portalTicket = id; render(); };
  window.portalBack = function () { ui.portalTicket = null; render(); };
  window.portalReply = function (id) {
    var rb = document.getElementById('portalreply');
    var body = rb.value.trim();
    if (!body) { toast('Write something first'); return; }
    var t = L.getTicket(db, id);
    L.addMessage(db, id, { kind: 'reply', authorType: 'customer', authorName: t.requester.name, body: body });
    save(); render(); toast('Reply sent to support');
  };

  /* ---------- settings actions ---------- */
  window.addAgentUi = function () {
    var n = document.getElementById('newagentname').value.trim();
    var e = document.getElementById('newagentemail').value.trim();
    if (!n) { toast('Agent name is required'); return; }
    L.addAgent(db, n, e); save(); render(); toast('Agent added');
  };
  window.removeAgent = function (aid) {
    if (db.agents.length <= 1) { toast('Keep at least one agent'); return; }
    if (!confirm('Remove this agent? Their tickets become unassigned.')) return;
    db.tickets.forEach(function (t) { if (t.assigneeId === aid) t.assigneeId = null; });
    db.agents = db.agents.filter(function (a) { return a.id !== aid; });
    if (db.actingAgentId === aid) db.actingAgentId = db.agents[0].id;
    save(); render(); toast('Agent removed');
  };
  window.saveSla = function () {
    L.PRIORITIES.forEach(function (p) {
      var f = parseInt(document.getElementById('sla-first-' + p).value, 10);
      var r = parseInt(document.getElementById('sla-res-' + p).value, 10);
      if (f > 0) db.settings.sla[p].first = f;
      if (r > 0) db.settings.sla[p].resolution = r;
    });
    save(); render(); toast('SLA targets saved');
  };
  window.resetDemo = function () {
    if (!confirm('Reset all data to the demo workspace?')) return;
    stopPresence();
    db = L.seedDb(Date.now()); save();
    ui.selected = null; ui.checked = {}; ui.portalEmail = ''; ui.portalTicket = null;
    render(); toast('Demo data restored');
  };

  window.closeModal = closeModal;

  /* ---------- boot ---------- */
  save();
  render();
})();
