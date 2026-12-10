(function () {
  'use strict';
  // v2.10.0: the Follow-through screen and the client mode card on the Overview (SPEC.md "v2.10.0 addendum: Follow-through").
  // Five tabs: client briefs, if-then plans, witness sessions, wins and letters to future you. Every write goes through the app's commit;
  // nothing here sends anything to anyone (the witness line is offered to copy). No network in this file; the co-working link is a plain
  // link the owner opens.
  var L = (globalThis.LifeOS = globalThis.LifeOS || {});
  var F = function () { return L.follow; };
  var TABS = [['briefs', 'Client briefs'], ['plans', 'If-then plans'], ['sessions', 'Witness sessions'], ['wins', 'Wins'], ['letters', 'Future you']];
  var tab = 'briefs', pre = null; // pre: a session form prefilled from a brief ({ task, briefId })

  function onLock() { tab = 'briefs'; pre = null; }
  function nameOf(c) { return F().settingsOf(c.st()).name; }
  function run(c, fn, msg) {
    return c.act(function () {
      var out = null;
      return c.commit(function (x) { out = fn(x); }, 'follow-through').then(function () { c.setNotice('ok', typeof msg === 'function' ? msg(out) : msg); c.render(); });
    });
  }
  function save(c, fn, msg) { return c.commit(fn, 'follow-through').then(function () { c.setNotice('ok', msg); c.render(); }); }
  function inp(c, id, value, max, ph, type) { return c.h('input', { type: type || 'text', id: id, value: value || '', maxlength: max || null, placeholder: ph || null }); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  // keepId: a plan's own brief stays on the list even when it is parked or delivered, so editing the plan keeps the link.
  function briefOptions(c, s, none, keepId) {
    var open = F().openBriefs(s), keep = keepId && !open.some(function (b) { return b.id === keepId; }) ? F().briefById(s, keepId) : null;
    return [{ v: '', t: none }].concat(open.concat(keep ? [keep] : []).map(function (b) { return { v: b.id, t: b.title + (b.status === 'open' ? '' : b.status === 'done' ? ' (delivered)' : ' (parked)') }; }));
  }
  function copy(c, line) {
    var p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(line) : Promise.reject(new Error('no clipboard'));
    p.then(function () { c.setNotice('ok', 'Copied. Paste it into your own message. Dashboard sends nothing.'); }, function () { c.setNotice('ok', 'Copy this line: ' + line); });
  }
  function dueChip(c, b) {
    var h = c.h, st = F().dueState(b, c.today());
    if (!b.due) return null;
    return h('span', { class: 'chip' + (st === 'today' || st === 'soon' ? ' warnchip' : ''), text: st === 'fresh' ? 'Ready for a fresh date' : st === 'today' ? 'Due today' : 'Due ' + b.due });
  }
  function linkOut(c, href, text, id) {
    return c.h('a', { class: 'btn sm', id: id, href: href, target: '_blank', rel: 'noopener noreferrer', text: text });
  }

  // ---- client briefs ----
  function briefFields(c, b, p) {
    var h = c.h, x = b || {};
    var t = inp(c, p + 'title', x.title, F().TITLE_MAX, 'Ship the AYiN case study'), why = inp(c, p + 'why', x.why, F().WHY_MAX, 'Who it is for and what it gets future you');
    var step = inp(c, p + 'step', x.firstStep, F().STEP_MAX, 'Open the draft and write the headline'), done = inp(c, p + 'done', x.doneLooks, F().DONE_MAX, 'Posted and shared with two partners');
    var due = h('input', { type: 'date', id: p + 'due', value: x.due || '' });
    return {
      nodes: [c.field('Deliverable', t), c.field('Why it matters', why, 'Write it the way a client would brief you.'), c.field('First step (two minutes)', step, 'Small enough to start without thinking.'),
        c.field('What done looks like', done), c.field('Due date', due, 'Optional.')],
      read: function () { return { title: t.value, why: why.value, firstStep: step.value, doneLooks: done.value, due: due.value }; },
    };
  }
  function editBriefDialog(c, b) {
    var f = briefFields(c, b, 'fb-e-');
    c.openDialog({ title: 'Edit client brief', yes: 'Save', body: f.nodes, onYes: function () { var v = f.read(); return save(c, function (x) { F().editBrief(x, b.id, v); }, 'Brief saved.'); } });
  }
  function deliveredDialog(c, b) {
    var h = c.h, win = h('input', { type: 'checkbox', id: 'fb-win', checked: true });
    c.openDialog({ title: 'Mark as delivered?', yes: 'Delivered', body: [h('p', { class: 'mut', text: b.title }), h('label', { class: 'row' }, win, h('span', { text: ' Add it to my wins' }))],
      onYes: function () { var w = win.checked; return save(c, function (x) { F().setBriefStatus(x, b.id, 'done', c.today(), { win: w }); }, 'Delivered. Nice work for ' + nameOf(c) + '.'); } });
  }
  function redateDialog(c, b) {
    var h = c.h, d = h('input', { type: 'date', id: 'fb-redate', min: c.today(), value: c.addDays(c.today(), 2) });
    c.openDialog({ title: 'Pick a fresh date', yes: 'Save date', body: [h('p', { class: 'mut', text: b.title }), c.field('New date', d, 'The old date is simply replaced.')],
      onYes: function () { if (!d.value) throw new Error('Pick a date.'); var v = d.value; return save(c, function (x) { F().redate(x, b.id, v); }, 'Fresh date set: ' + v + '.'); } });
  }
  function removeDialog(c, list, id, what, label) {
    c.openDialog({ title: 'Remove this ' + what + '?', yes: 'Remove', danger: true, body: [c.h('p', { class: 'mut', text: label })],
      onYes: function () { return save(c, function (x) { F().remove(x, list, id); }, 'Removed.'); } });
  }
  function startSession(c, b) { pre = { task: b.firstStep || b.title, briefId: b.id }; tab = 'sessions'; if (c.view && c.view().name !== 'follow') c.go('follow'); else c.render(); }
  function briefActions(c, b, p) {
    var btn = c.btn;
    if (b.status === 'open') return [
      btn('Start with a witness', function () { startSession(c, b); }, 'sm pri', { id: p + 'start' }),
      btn('Delivered', function () { deliveredDialog(c, b); }, 'sm', { id: p + 'done' }),
      btn(b.due ? 'Fresh date' : 'Set a date', function () { redateDialog(c, b); }, 'sm', { id: p + 'date' }),
      btn('Edit', function () { editBriefDialog(c, b); }, 'sm', { id: p + 'edit' }),
      btn('Park', function () { run(c, function (x) { F().setBriefStatus(x, b.id, 'parked', c.today()); }, 'Parked. It waits under Parked until you bring it back.'); }, 'sm', { id: p + 'park' })];
    return [btn('Bring back', function () { run(c, function (x) { F().setBriefStatus(x, b.id, 'open', c.today()); }, 'Back on the list.'); }, 'sm', { id: p + 'open' }),
      btn('Remove', function () { removeDialog(c, 'briefs', b.id, 'brief', b.title); }, 'sm', { id: p + 'rm' })];
  }
  function briefCard(c, s, b, lead) {
    var h = c.h, p = 'fb-' + b.id.slice(0, 12) + '-', plans = F().plansFor(s, b.id);
    return h('div', { class: 'card fl-brief' + (lead ? ' fl-lead' : ''), id: lead ? 'fl-top' : null },
      lead ? h('p', { class: 'small mut', text: 'Today for ' + nameOf(c) }) : null,
      h('div', { class: 'row sp' }, h('h3', { text: b.title }), dueChip(c, b)),
      h('p', { class: 'fl-coach', text: F().coachLine(s, b, c.today()) }),
      b.why ? h('p', { class: 'small', text: 'Why: ' + b.why }) : null,
      b.firstStep ? h('p', { class: 'small', text: 'First step: ' + b.firstStep }) : null,
      b.doneLooks ? h('p', { class: 'small mut', text: 'Done looks like: ' + b.doneLooks }) : null,
      plans.length ? h('ul', { class: 'small fl-plans-mini' }, plans.map(function (x) { return h('li', { text: F().planLine(x) }); })) : null,
      h('div', { class: 'row' }, briefActions(c, b, p)));
  }
  function briefsTab(c, s) {
    var h = c.h, open = F().openBriefs(s), all = (F().stateOf(s).briefs || []);
    var done = all.filter(function (b) { return b.status === 'done'; }).sort(function (a, b) { return String(b.doneOn || '').localeCompare(String(a.doneOn || '')); });
    var parked = all.filter(function (b) { return b.status === 'parked'; });
    var f = briefFields(c, null, 'fb-n-');
    var form = h('form', { id: 'fb-form', onsubmit: function (e) { e.preventDefault(); var v = f.read(); run(c, function (x) { return F().addBrief(x, v); }, 'Brief added for ' + nameOf(c) + '.'); } },
      f.nodes, h('button', { type: 'submit', class: 'btn pri', id: 'fb-add', text: 'Save brief' }));
    return h('div', { id: 'fl-briefs' },
      h('p', { class: 'small mut', text: 'You follow through for partners and clients. Here ' + nameOf(c) + ' is the client: write the work as a brief, with a two-minute first step.' }),
      open.length ? open.map(function (b, i) { return briefCard(c, s, b, i === 0); }) : h('p', { class: 'mut', id: 'fb-none', text: 'No open briefs. Write the first one below.' }),
      details(c, 'fb-new', 'Write a client brief', form, !open.length),
      done.length ? details(c, 'fb-delivered', 'Delivered (' + done.length + ')', h('ul', null, done.slice(0, 50).map(function (b) {
        return h('li', { class: 'row sp' }, h('span', null, h('span', { text: b.title }), h('span', { class: 'small mut', text: b.doneOn ? ' on ' + b.doneOn : '' })), h('span', { class: 'row' }, briefActions(c, b, 'fbd-' + b.id.slice(0, 12) + '-')));
      })), false) : null,
      parked.length ? details(c, 'fb-parked', 'Parked (' + parked.length + ')', h('ul', null, parked.map(function (b) {
        return h('li', { class: 'row sp' }, h('span', { text: b.title }), h('span', { class: 'row' }, briefActions(c, b, 'fbp-' + b.id.slice(0, 12) + '-')));
      })), false) : null);
  }
  function details(c, id, title, kids, open) { return c.details(id, title, kids, open); }

  // ---- if-then plans ----
  function planFields(c, s, p0, p) {
    var h = c.h, x = p0 || {};
    var when = inp(c, p + 'when', x.when, F().WHEN_MAX, 'I sit down with my first coffee'), then = inp(c, p + 'then', x.then, F().THEN_MAX, 'I will open the deck and write one slide title');
    var br = c.sel(p + 'brief', briefOptions(c, s, '(not tied to a brief)', x.briefId), x.briefId || '');
    var ob = inp(c, p + 'ob', x.obstacle, F().WHEN_MAX, 'I start scrolling my phone'), obThen = inp(c, p + 'obthen', x.ifObstacle, F().THEN_MAX, 'I will put the phone in the other room');
    return {
      nodes: [c.field('When', when, 'A time, a place or something you already do.'), c.field('Then I will', then), c.field('For brief', br),
        c.field('If this gets in the way', ob, 'Optional: the most likely obstacle.'), c.field('Then I will', obThen, 'Your plan for that obstacle.')],
      read: function () { return { when: when.value, then: then.value, briefId: br.value, obstacle: ob.value, ifObstacle: obThen.value }; },
    };
  }
  function plansTab(c, s) {
    var h = c.h, plans = (F().stateOf(s).plans || []).slice().sort(function (a, b) { return (b.on - a.on) || String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    var f = planFields(c, s, null, 'fp-n-');
    var form = h('form', { id: 'fp-form', onsubmit: function (e) { e.preventDefault(); var v = f.read(); run(c, function (x) { return F().addPlan(x, v); }, 'Plan saved. When the moment comes, the decision is already made.'); } },
      f.nodes, h('button', { type: 'submit', class: 'btn pri', id: 'fp-add', text: 'Save plan' }));
    return h('div', { id: 'fl-plans' },
      h('p', { class: 'small mut', text: 'Decide ahead, so the moment does the deciding: When this happens, then I will do that. Name the obstacle most likely to get in the way, and your plan for it.' }),
      plans.length ? h('div', { id: 'fp-list' }, plans.map(function (x) {
        var p = 'fp-' + x.id.slice(0, 12) + '-', b = x.briefId ? F().briefById(s, x.briefId) : null;
        return h('div', { class: 'card fl-plan' + (x.on ? '' : ' mut') },
          h('p', null, h('strong', { text: F().planLine(x) })),
          F().obstacleLine(x) ? h('p', { class: 'small', text: F().obstacleLine(x) }) : null,
          h('p', { class: 'small mut', text: (b ? 'For ' + b.title + '. ' : '') + (x.uses ? 'Worked ' + plural(x.uses, 'time', 'times') + '.' : '') + (x.on ? '' : ' Paused.') }),
          h('div', { class: 'row' },
            x.on ? c.btn('Did it', function () { run(c, function (y) { F().usedPlan(y, x.id, c.today(), { win: true }); }, 'Counted, and added to your wins.'); }, 'sm pri', { id: p + 'did' }) : null,
            c.btn('Edit', function () { var g = planFields(c, s, x, 'fp-e-'); c.openDialog({ title: 'Edit plan', yes: 'Save', body: g.nodes, onYes: function () { var v = g.read(); return save(c, function (y) { F().editPlan(y, x.id, v); }, 'Plan saved.'); } }); }, 'sm', { id: p + 'edit' }),
            c.btn(x.on ? 'Pause' : 'Turn on', function () { run(c, function (y) { F().setPlanOn(y, x.id, !x.on); }, x.on ? 'Paused.' : 'Back on.'); }, 'sm', { id: p + 'on' }),
            c.btn('Remove', function () { removeDialog(c, 'plans', x.id, 'plan', F().planLine(x)); }, 'sm', { id: p + 'rm' })));
      })) : h('p', { class: 'mut', id: 'fp-none', text: 'No plans yet. One good plan beats five good intentions.' }),
      details(c, 'fp-new', 'Add an if-then plan', form, !plans.length));
  }

  // ---- witness sessions ----
  function sessionsTab(c, s) {
    var h = c.h, set = F().settingsOf(s), planned = F().plannedSessions(s, c.today()), done = F().doneSessions(s, 15), sum = F().summary(s, c.today());
    var p0 = pre || {};
    var task = inp(c, 'fs-task', p0.task || '', F().TASK_MAX, 'Write the first slide'), who = inp(c, 'fs-who', '', F().WHO_MAX, 'A friend, a partner, the co-working room');
    var how = c.sel('fs-how', F().HOWS.map(function (k) { return { v: k, t: F().HOW_LABEL[k] }; }), 'solo');
    var date = h('input', { type: 'date', id: 'fs-date', value: c.today() }), at = h('input', { type: 'time', id: 'fs-at', value: '' });
    var mins = c.sel('fs-min', F().MINUTES.map(function (m) { return { v: String(m), t: m + ' minutes' }; }), String(F().MINUTES.indexOf(set.minutes) >= 0 ? set.minutes : F().DEFAULT_MIN));
    var br = c.sel('fs-brief', briefOptions(c, s, '(not tied to a brief)'), p0.briefId || '');
    function read() { return { task: task.value, withWhom: who.value, how: how.value, date: date.value, at: at.value, minutes: Number(mins.value), briefId: br.value }; }
    var form = h('form', { id: 'fs-form', onsubmit: function (e) { e.preventDefault(); var v = read(); pre = null; run(c, function (x) { return F().planSession(x, v, c.today()); }, function (x) { return 'Session planned. Copy the check-in line and send it to your witness.'; }); } },
      c.field('The one task', task), c.field('With', who, 'Optional. Someone who knows you are doing it.'), c.field('How', how), c.field('Date', date), c.field('Start time', at, 'Optional.'), c.field('Length', mins), c.field('For brief', br),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn pri', id: 'fs-plan', text: 'Plan it' }),
        c.btn('Log it as done', function () { var v = read(); pre = null; run(c, function (x) { return F().logSession(x, v, true, c.today(), { win: true }); }, 'Logged, and added to your wins.'); }, '', { id: 'fs-log' })));
    return h('div', { id: 'fl-sessions' },
      h('p', { class: 'small mut', text: F().witnessTip('sessions', c.today()) }),
      sum.sessionsWeek ? h('p', { class: 'small', id: 'fs-week', text: 'This week: ' + plural(sum.sessionsWeek, 'session', 'sessions') + ', ' + sum.minutesWeek + ' minutes.' }) : null,
      set.coLink ? h('p', null, linkOut(c, set.coLink, 'Open my co-working room', 'fs-room')) : null,
      planned.length ? h('div', { id: 'fs-planned' }, h('h3', { text: 'Planned' }), planned.map(function (x) {
        var p = 'fs-' + x.id.slice(0, 12) + '-';
        return h('div', { class: 'card fl-session' },
          h('p', null, h('strong', { text: x.task }), h('span', { class: 'small mut', text: ' ' + x.date + (x.at ? ' at ' + x.at : '') + ', ' + x.minutes + ' minutes, ' + F().HOW_LABEL[x.how].toLowerCase() + (x.withWhom ? ' with ' + x.withWhom : '') })),
          h('div', { class: 'row' },
            c.btn('Copy check-in line', function () { copy(c, F().witnessLine(s, x)); }, 'sm', { id: p + 'copy' }),
            c.btn('Done', function () { doneDialog(c, x); }, 'sm pri', { id: p + 'done' }),
            c.btn('Remove', function () { removeDialog(c, 'sessions', x.id, 'session', x.task); }, 'sm', { id: p + 'rm' })));
      })) : null,
      details(c, 'fs-new', 'Plan a session', form, !!pre || !planned.length),
      done.length ? details(c, 'fs-done', 'Recent sessions', h('ul', null, done.map(function (x) {
        return h('li', null, h('span', { text: x.task }), h('span', { class: 'small mut', text: ' ' + x.date + ', ' + x.minutes + ' minutes, ' + (x.finished ? 'finished' : 'showed up') }));
      })), false) : null);
  }
  function doneDialog(c, x) {
    var h = c.h, fin = h('input', { type: 'radio', name: 'fs-fin', id: 'fs-fin-yes', checked: true }), part = h('input', { type: 'radio', name: 'fs-fin', id: 'fs-fin-part' });
    var win = h('input', { type: 'checkbox', id: 'fs-win', checked: true });
    c.openDialog({ title: 'How did it go?', yes: 'Save', body: [h('p', { class: 'mut', text: x.task }),
      h('label', { class: 'row' }, fin, h('span', { text: ' Finished the task' })), h('label', { class: 'row' }, part, h('span', { text: ' Showed up and made progress' })),
      h('label', { class: 'row' }, win, h('span', { text: ' Add it to my wins' })), h('p', { class: 'small mut', text: 'Showing up counts either way.' })],
      onYes: function () { var f = fin.checked, w = win.checked; return save(c, function (y) { F().doneSession(y, x.id, f, c.today(), { win: w }); }, f ? 'Finished. Well done.' : 'Showed up. That counts.'); } });
  }

  // ---- wins ----
  function winsTab(c, s) {
    var h = c.h, sum = F().summary(s, c.today()), list = F().recentWins(s, 30);
    var t = inp(c, 'fw-text', '', F().WIN_MAX, 'Sent the follow-up to the partner'), d = h('input', { type: 'date', id: 'fw-date', value: c.today(), max: c.today() });
    var form = h('form', { id: 'fw-form', class: 'row', onsubmit: function (e) { e.preventDefault(); var v = { text: t.value, date: d.value || c.today() }; run(c, function (x) { return F().addWin(x, v); }, 'Win logged.'); } },
      c.field('A win, any size', t), c.field('Day', d), h('button', { type: 'submit', class: 'btn pri', id: 'fw-add', text: 'Save win' }));
    return h('div', { id: 'fl-wins' },
      h('div', { class: 'chips', id: 'fw-sum' },
        h('span', { class: 'chip ok', text: sum.streak ? plural(sum.streak, 'day', 'days') + ' in a row with a win' : 'Log a win to start a run' }),
        h('span', { class: 'chip', text: plural(sum.winsWeek, 'win', 'wins') + ' this week' }),
        sum.best > 1 ? h('span', { class: 'chip', text: 'Best run: ' + plural(sum.best, 'day', 'days') }) : null),
      h('p', { class: 'small mut', text: 'Small wins count: a message sent, a page drafted, ten minutes done. Only wins are counted here.' }),
      form,
      list.length ? h('ul', { id: 'fw-list', class: 'fl-wins' }, list.map(function (w) {
        return h('li', { class: 'row sp' }, h('span', null, h('span', { class: 'small mut', text: w.date + ' ' }), h('span', { text: w.text })),
          c.btn('Remove', function () { removeDialog(c, 'wins', w.id, 'win', w.text); }, 'sm', { id: 'fw-' + w.id.slice(0, 12) + '-rm' }));
      })) : h('p', { class: 'mut', id: 'fw-none', text: 'No wins logged yet. What went right today?' }));
  }

  // ---- letters to future you ----
  function letterFields(c, l, p) {
    var h = c.h, x = l || {};
    var yrs = c.sel(p + 'years', F().YEARS.map(function (y) { return { v: String(y), t: y === 1 ? '1 year from now' : y + ' years from now' }; }), String(x.years || 5));
    var prompt = h('p', { class: 'small mut', id: p + 'prompt', text: F().LETTER_PROMPTS[x.years || 5] });
    yrs.addEventListener('change', function () { prompt.textContent = F().LETTER_PROMPTS[Number(yrs.value)] || ''; });
    var body = h('textarea', { id: p + 'text', rows: 8, maxlength: F().LETTER_MAX, value: x.text || '' });
    var pin = inp(c, p + 'pin', x.pin, F().PIN_MAX, 'I finish what I start for myself, like I do for partners.');
    var reread = h('input', { type: 'date', id: p + 'reread', value: x.rereadOn || '' });
    var pinOn = h('input', { type: 'checkbox', id: p + 'pinon', checked: !!x.pinned });
    return {
      nodes: [c.field('Read it in', yrs), prompt, c.field('Letter', body), c.field('One-line promise', pin, 'Optional. A short line you want to see each day.'),
        h('label', { class: 'row' }, pinOn, h('span', { text: ' Pin the promise on the Overview' })), c.field('Reread it on', reread, 'Optional. It shows here on that day.')],
      read: function () { return { years: Number(yrs.value), text: body.value, pin: pin.value, rereadOn: reread.value, pinned: pinOn.checked }; },
    };
  }
  function lettersTab(c, s) {
    var h = c.h, letters = (F().stateOf(s).letters || []).slice().sort(function (a, b) { return b.written.localeCompare(a.written) || String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    var due = F().rereadDue(s, c.today());
    var f = letterFields(c, null, 'fl-n-');
    var form = h('form', { id: 'fl-form', onsubmit: function (e) { e.preventDefault(); var v = f.read(); run(c, function (x) { return F().addLetter(x, v, c.today()); }, 'Letter saved. Future you will be glad you wrote it.'); } },
      f.nodes, h('button', { type: 'submit', class: 'btn pri', id: 'fl-add', text: 'Save letter' }));
    return h('div', { id: 'fl-letters' },
      h('p', { class: 'small mut', text: 'Write to the ' + nameOf(c) + ' you are building. Picturing that person clearly makes today’s choices easier to make for them.' }),
      due.length ? h('p', { class: 'chip ok', id: 'fl-due', text: due.length === 1 ? 'A letter is ready to reread.' : due.length + ' letters are ready to reread.' }) : null,
      letters.length ? h('div', { id: 'fl-list' }, letters.map(function (l) {
        var p = 'fl-' + l.id.slice(0, 12) + '-';
        return h('details', { class: 'card fold fl-letter', id: p + 'card', open: due.indexOf(l) >= 0 || null },
          h('summary', { text: 'To ' + nameOf(c) + ' in ' + (l.years === 1 ? '1 year' : l.years + ' years') + ', written ' + l.written }),
          l.pin ? h('p', null, h('strong', { text: l.pin })) : null,
          h('p', { class: 'fl-letter-text', text: l.text }),
          h('div', { class: 'row' },
            due.indexOf(l) >= 0 ? c.btn('Mark as read', function () { run(c, function (x) { F().readLetter(x, l.id); }, 'Marked as read.'); }, 'sm pri', { id: p + 'read' }) : null,
            l.pin ? c.btn(l.pinned ? 'Unpin' : 'Pin on Overview', function () { run(c, function (x) { F().pinLetter(x, l.id, !l.pinned); }, l.pinned ? 'Unpinned.' : 'Pinned on the Overview.'); }, 'sm', { id: p + 'pin' }) : null,
            c.btn('Edit', function () { var g = letterFields(c, l, 'fl-e-'); c.openDialog({ title: 'Edit letter', yes: 'Save', body: g.nodes, onYes: function () { var v = g.read(); return save(c, function (x) { F().editLetter(x, l.id, v); if (v.pinned !== !!l.pinned && v.pin) F().pinLetter(x, l.id, v.pinned); }, 'Letter saved.'); } }); }, 'sm', { id: p + 'edit' }),
            c.btn('Remove', function () { removeDialog(c, 'letters', l.id, 'letter', 'Written ' + l.written); }, 'sm', { id: p + 'rm' })));
      })) : h('p', { class: 'mut', id: 'fl-none', text: 'No letters yet.' }),
      details(c, 'fl-new', 'Write a letter', form, !letters.length));
  }

  // ---- settings (on this screen) ----
  function settingsFold(c, s) {
    var h = c.h, set = F().settingsOf(s);
    var name = inp(c, 'ft-name', set.name, F().NAME_MAX), link = inp(c, 'ft-link', set.coLink, F().LINK_MAX, 'https://', 'url');
    var mins = c.sel('ft-min', F().MINUTES.map(function (m) { return { v: String(m), t: m + ' minutes' }; }), String(F().MINUTES.indexOf(set.minutes) >= 0 ? set.minutes : F().DEFAULT_MIN));
    var pin = h('input', { type: 'checkbox', id: 'ft-pin', checked: set.showPin });
    var form = h('form', { id: 'ft-form', onsubmit: function (e) { e.preventDefault(); var v = { name: name.value, coLink: link.value, minutes: Number(mins.value), showPin: pin.checked }; run(c, function (x) { F().setSettings(x, v); }, 'Saved.'); } },
      c.field('Name the client', name, 'Client mode coaches you by this name.'), c.field('Usual session length', mins), c.field('Co-working room link', link, 'Optional. Opens in your browser; Dashboard sends nothing to it.'),
      h('label', { class: 'row' }, pin, h('span', { text: ' Show my pinned promise on the Overview' })),
      h('p', { class: 'small mut', text: 'Alerts for brief due dates are off. To get them, open Alerts and turn on Client briefs.' }),
      h('button', { type: 'submit', class: 'btn', id: 'ft-save', text: 'Save' }));
    return details(c, 'ft-set', 'Follow-through settings', form, false);
  }

  // ---- the screen ----
  function screen(c) {
    var h = c.h, s = c.st(), sum = F().summary(s, c.today()), pin = F().pinned(s), set = F().settingsOf(s);
    if (!TABS.some(function (x) { return x[0] === tab; })) tab = 'briefs';
    var body = tab === 'plans' ? plansTab(c, s) : tab === 'sessions' ? sessionsTab(c, s) : tab === 'wins' ? winsTab(c, s) : tab === 'letters' ? lettersTab(c, s) : briefsTab(c, s);
    return h('div', { id: 'follow' }, c.btn('Back to overview', function () { c.go('dashboard'); }, 'sm back'),
      h('h1', { text: 'Follow-through' }),
      h('p', { class: 'mut small', text: 'Do for ' + set.name + ' what you do for clients: brief the work, plan the moment, bring a witness, count the wins and keep future you in view.' }),
      pin && set.showPin ? h('p', { class: 'fl-pin', id: 'fl-pin', text: pin.pin }) : null,
      h('div', { class: 'chips', id: 'fl-sum' },
        h('span', { class: 'chip', text: plural(sum.open, 'open brief', 'open briefs') }),
        sum.deliveredWeek ? h('span', { class: 'chip ok', text: sum.deliveredWeek + ' delivered this week' }) : null,
        sum.streak ? h('span', { class: 'chip ok', text: plural(sum.streak, 'day', 'days') + ' with a win' }) : null,
        sum.sessionsWeek ? h('span', { class: 'chip', text: plural(sum.sessionsWeek, 'session', 'sessions') + ' this week' }) : null),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Follow-through tools', id: 'fl-tabs' }, TABS.map(function (x) {
        return h('button', { type: 'button', class: 'chipbtn', id: 'fl-tab-' + x[0], 'aria-pressed': tab === x[0] ? 'true' : 'false', onclick: function () { tab = x[0]; c.render(); }, text: x[1] });
      })),
      body,
      settingsFold(c, s));
  }

  // ---- the Overview card (client mode) ----
  function overviewCard(c, s) {
    var h = c.h, b = F().top(s), pin = F().pinned(s), set = F().settingsOf(s), sum = F().summary(s, c.today());
    var t = inp(c, 'ov-fw-text', '', F().WIN_MAX, 'Log a win, any size');
    var quick = h('form', { class: 'row', id: 'ov-fw-form', onsubmit: function (e) { e.preventDefault(); var v = { text: t.value, date: c.today() }; run(c, function (x) { return F().addWin(x, v); }, 'Win logged.'); } },
      t, h('button', { type: 'submit', class: 'btn sm', id: 'ov-fw-add', text: 'Save win' }));
    return h('div', { class: 'card', id: 'ov-follow' },
      h('div', { class: 'row sp' }, h('h2', { text: 'Client: ' + set.name }), sum.streak ? h('span', { class: 'chip ok', text: plural(sum.streak, 'day', 'days') + ' with a win' }) : null),
      pin && set.showPin ? h('p', { class: 'fl-pin small', id: 'ov-fl-pin', text: pin.pin }) : null,
      b ? h('div', { id: 'ov-fl-brief' },
        h('div', { class: 'row sp' }, h('strong', { text: b.title }), dueChip(c, b)),
        h('p', { class: 'small fl-coach', text: F().coachLine(s, b, c.today()) }),
        b.firstStep ? h('p', { class: 'small', text: 'First step: ' + b.firstStep }) : null,
        h('div', { class: 'row' }, c.btn('Start with a witness', function () { startSession(c, b); }, 'sm pri', { id: 'ov-fl-start' }),
          c.btn('Delivered', function () { deliveredDialog(c, b); }, 'sm', { id: 'ov-fl-done' }),
          c.btn(sum.open > 1 ? 'All ' + sum.open + ' briefs' : 'Open Follow-through', function () { tab = 'briefs'; c.go('follow'); }, 'sm', { id: 'ov-fl-open' })))
        : h('div', { id: 'ov-fl-empty' }, h('p', { class: 'small mut', text: 'You follow through for clients. Make ' + set.name + ' one: write your own work as a brief with a two-minute first step.' }),
          c.btn('Write a brief', function () { tab = 'briefs'; c.go('follow'); }, 'sm pri', { id: 'ov-fl-new' })),
      quick);
  }

  L.followUI = { screen: screen, overviewCard: overviewCard, onLock: onLock, tab: function (k) { if (k !== undefined) tab = k; return tab; } };
})();
