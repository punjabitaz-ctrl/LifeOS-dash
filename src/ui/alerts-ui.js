(function () {
  'use strict';
  // v2.7.0 due-date alerts (src/core/reminders.js): the Alerts screen, the Overview card and the settings. Reads the main state only, so a
  // private-vault record never shows here or on the phone.
  var L = (globalThis.LifeOS = globalThis.LifeOS || {});
  var R = function () { return L.reminders; };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function short(d) { return Number(d.slice(8, 10)) + ' ' + MONTHS[Number(d.slice(5, 7)) - 1]; }
  function when(x) {
    if (x.status === 'today') return 'today';
    if (x.status === 'late') return -x.days === 1 ? '1 day past ' + short(x.date) : -x.days + ' days past ' + short(x.date);
    return x.days === 1 ? 'tomorrow' : 'in ' + x.days + ' days, ' + short(x.date);
  }
  function itemsOf(c) { try { return R().list(c.mainState(), c.today()); } catch (e) { return []; } }

  function open(c, x) { var s = x.screen || { name: 'dashboard' }; c.go(s.name, s.domain ? { domain: s.domain } : undefined); }
  function snooze(c, x, days, label) {
    c.act(function () {
      return c.commit(function (st) { R().snooze(st, x.key, { today: c.today(), until: c.addDays(c.today(), days) }); }, 'alert snoozed')
        .then(function () { return L.pushUI ? L.pushUI.refresh(c) : null; })
        .then(function () { c.setNotice('ok', x.name + ': quiet until ' + label + '.'); c.render(); });
    });
  }
  function ack(c, x) {
    c.act(function () {
      return c.commit(function (st) { R().ack(st, x.key, { today: c.today() }); }, 'alert dismissed')
        .then(function () { return L.pushUI ? L.pushUI.refresh(c) : null; })
        .then(function () { c.setNotice('ok', x.name + ': no more alerts for the ' + short(x.date) + ' date. If the date changes, Dashboard alerts again.'); c.render(); });
    });
  }
  function row(c, x, i) {
    var h = c.h, idp = 'al-' + i + '-';
    return h('li', { class: 'al-item al-' + x.status, 'data-key': x.key },
      h('p', null, h('strong', { text: x.name }), h('span', { class: 'small mut', text: ' ' + x.label + (x.what ? ', ' + x.what : '') + ', ' + when(x) })),
      h('div', { class: 'row' },
        c.btn('Open', function () { open(c, x); }, 'sm', { id: idp + 'open' }),
        c.btn('Tomorrow', function () { snooze(c, x, 1, 'tomorrow'); }, 'sm', { id: idp + 'snooze' }),
        c.btn('Next week', function () { snooze(c, x, 7, short(c.addDays(c.today(), 7))); }, 'sm', { id: idp + 'week' }),
        c.btn('Got it', function () { ack(c, x); }, 'sm', { id: idp + 'ack', title: 'No more alerts for this date. A new date alerts again.' })));
  }

  // ---- the Alerts screen ----
  function screen(c) {
    var h = c.h, xs = itemsOf(c), st = R().settingsOf(c.mainState()), k = 0;
    var group = function (status, title, id) {
      var g = xs.filter(function (x) { return x.status === status; });
      if (!g.length) return null;
      return h('section', { class: 'card', id: id }, h('h2', { text: title + ' (' + g.length + ')' }), h('ul', { class: 'al-list' }, g.map(function (x) { return row(c, x, k++); })));
    };
    return h('div', { id: 'alerts-screen' },
      h('div', { class: 'row sp pagehead' }, h('h1', { text: 'Alerts' }), c.btn('Alert settings', function () { c.go('settings'); var el = document.getElementById('due-settings'); if (el && el.scrollIntoView) el.scrollIntoView(); }, 'sm', { id: 'al-settings' })),
      st.on === false ? h('p', { class: 'warn', id: 'al-off', text: 'Due-date alerts are off. Turn them on in Settings to see dates here.' }) : null,
      st.on !== false && !xs.length ? h('p', { class: 'mut', id: 'al-none', text: 'Nothing with a date needs you right now.' }) : null,
      group('late', 'Past their date', 'al-late'), group('today', 'Today', 'al-today'), group('soon', 'Coming up', 'al-soon'),
      h('p', { class: 'mut small', text: 'Each date shows here from its heads-up day. Dealing with it in its own screen (paying, renewing, marking done) clears it. Got it stops alerts for that date only.' }));
  }

  // ---- the Overview card: the three most urgent, and a way to all of them ----
  function card(c) {
    var h = c.h, xs = itemsOf(c);
    if (!xs.length) return null;
    var late = xs.filter(function (x) { return x.status === 'late'; }).length, today = xs.filter(function (x) { return x.status === 'today'; }).length, soon = xs.length - late - today;
    var parts = [];
    if (late) parts.push(late + ' past their date');
    if (today) parts.push(today + ' today');
    if (soon) parts.push(soon + ' coming up');
    return h('div', { class: 'card al-card' + (late ? ' al-hot' : ''), id: 'alerts-card' },
      h('div', { class: 'row sp' }, h('h2', { text: 'Dates' }), c.btn('See all', function () { c.go('alerts'); }, 'sm', { id: 'al-all' })),
      h('p', { class: 'small', id: 'al-sum', text: parts.join(', ') + '.' }),
      h('ul', { class: 'al-list' }, xs.slice(0, 3).map(function (x, i) { return row(c, x, 'c' + i); })));
  }
  // The number for the app icon: dates on or past their day.
  function urgent(c) { return itemsOf(c).filter(function (x) { return x.status !== 'soon'; }).length; }

  // ---- settings ----
  function settingsCard(c) {
    var h = c.h, M = R(), st = M.settingsOf(c.mainState()), boxes = {}, leads = {};
    var on = h('input', { type: 'checkbox', id: 'dus-on', checked: st.on !== false });
    var rows = M.AREAS.map(function (a) {
      var y = st.areas[a.id] || { on: true, lead: a.lead };
      boxes[a.id] = h('input', { type: 'checkbox', id: 'dus-' + a.id, checked: y.on !== false });
      var fixed = a.id === 'checks' || a.id === 'backup' || a.id === 'review';
      leads[a.id] = fixed ? null : h('input', { type: 'number', id: 'dus-lead-' + a.id, min: '0', max: String(M.LEAD_MAX), step: '1', value: String(y.lead), class: 'num-sm', 'aria-label': a.label + ' heads-up days' });
      return h('div', { class: 'row sp al-area' }, h('label', { class: 'check' }, boxes[a.id], ' ' + a.label),
        leads[a.id] ? h('label', { class: 'small row' }, leads[a.id], ' days ahead') : h('span', { class: 'small mut', text: 'on the day' }));
    });
    return h('form', { class: 'card', id: 'due-settings', onsubmit: function (e) {
      e.preventDefault();
      c.act(function () {
        var areas = {};
        M.AREAS.forEach(function (a) { areas[a.id] = { on: boxes[a.id].checked }; if (leads[a.id]) areas[a.id].lead = Number(leads[a.id].value); });
        return c.commit(function (x) { M.setSettings(x, { on: on.checked, areas: areas }); }, 'alert settings')
          .then(function () { return L.pushUI ? L.pushUI.refresh(c) : null; })
          .then(function () { c.setNotice('ok', 'Alert settings saved.'); c.render(); });
      });
    } },
      h('h2', { text: 'Due-date alerts' }),
      h('p', { class: 'mut small', text: 'Bills, renewals, documents, tax dates, certifications, home and vehicle tasks, invoices, exams, plans, goals, client check-ins, daily checks, backups and the weekly review. A date shows in Alerts from its heads-up day and alerts that day, the day before, on the day, then 1, 3 and 7 days after and once a week until it is dealt with. On the phone, all of a day\'s dates come as one alert at your first nudge window, never in quiet hours. What that alert names follows Nudges, Phone alerts: with "The name at the decision level" it names up to three items, with the kind setting it says only what kinds they are, and with "Never the name" it gives counts only. Private vault items never alert.' }),
      h('label', { class: 'field check' }, on, ' Due-date alerts on'),
      h('div', { class: 'al-areas' }, rows),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn pri', id: 'dus-save', text: 'Save alert settings' }), c.btn('Open Alerts', function () { c.go('alerts'); }, '', { id: 'dus-open' })));
  }

  L.alertsUI = { screen: screen, card: card, urgent: urgent, settingsCard: settingsCard, when: when };
})();
