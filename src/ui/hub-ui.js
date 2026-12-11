(function () {
  'use strict';
  // v2.9.0: the hub on screen. Settings, Connected apps: the hub code and how each app's feed stands. Health shows From Live, Job
  // search shows From Work, People shows From Ppl, and (v2.11.0) Podcasts shows From Pardesi Connections and From Thinkers Dilemma. Everything here is read only: it is logged in the app it came from.
  // c is the context app.js passes in: { h, btn, field, openDialog, commit, setNotice, render, stat, chipEl, act, today }
  var L = globalThis.LifeOS;
  var H = function () { return L.hub; };
  var NAMES = { live: 'Live', work: 'Work', ppl: 'Ppl', pardesi: 'Pardesi Connections', thinkers: 'Thinkers Dilemma' };
  var HOW = {
    live: 'In Live, open More, Feed Dashboard, paste the hub code and turn it on.',
    work: 'In Work, open Settings, Feed Dashboard, paste the hub code and turn it on.',
    ppl: 'In Ppl, open Settings, Feed Dashboard, paste the hub code and turn it on.',
    pardesi: 'On the Pardesi Connections command center, press Dashboard feed, paste the hub code and turn it on.',
    thinkers: 'On the Thinkers Dilemma command center, press Dashboard feed, paste the hub code and turn it on.',
  };

  function hasCode() { var st = L.store.getState(); return !!(st.settings.hub && st.settings.hub.code); }
  function r0(x) { return String(Math.round(x)); }
  function r1(x) { return String(Math.round(x * 10) / 10); }
  function withCommas(x) { return Math.round(x).toLocaleString('en-US'); }
  function editing() { var a = document.activeElement; return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)); }
  function lineFor(id) {
    var st = H().status(id), ago = H().ago;
    if (st.state === 'off') return 'Make a hub code first.';
    if (st.state === 'ok') return 'Updated ' + ago(st.written) + (st.appVersion ? ' (' + NAMES[id] + ' ' + st.appVersion + ')' : '') + '.' + (st.error ? ' ' + st.error : '');
    if (st.state === 'none') return 'No feed yet. ' + HOW[id] + (st.error ? ' ' + st.error : '');
    if (st.state === 'code' || st.state === 'invalid') return st.message + (st.error ? ' ' + st.error : '');
    return st.error || 'Not read yet. Sync with Google Drive to read it.';
  }

  // ---- Settings, Connected apps ----
  function section(c) {
    var h = c.h, st = L.store.getState(), code = (st.settings.hub && st.settings.hub.code) || '';
    var shown = false;
    var codeEl = h('code', { id: 'hub-code', class: 'hubcode', text: code ? '•••• •••• ••••' : '' });
    function saveCode(v) {
      return c.commit(function (x) { x.settings.hub = { code: v }; }, 'hub code').then(function () { H().clear(); return H().loadCached(); }).then(function () { c.render(); });
    }
    function changeDialog(first) {
      var inp = h('input', { type: 'text', id: 'hub-code-new', maxlength: '200', autocomplete: 'off', spellcheck: 'false', value: H().newCode() });
      c.openDialog({
        title: first ? 'Make a hub code' : 'Change the hub code?', yes: 'Save code',
        body: [
          h('p', { class: 'mut', text: first ? 'This code locks what Live, Work, Ppl and the command centers send to Dashboard. Keep the one made here, or type your own (12 characters or more). It is not your Dashboard passphrase.' : 'Each app keeps sending with the old code until you paste the new one there. Until then Dashboard cannot open their feeds.' }),
          c.field('Hub code', inp, 'Saved in your vault, so your other Dashboard devices get it when they sync.'),
        ],
        onYes: function () {
          var v = inp.value.trim(), p = H().codeProblem(v);
          if (p) throw new Error(p);
          return saveCode(v);
        },
      });
    }
    var rows = H().APPS.map(function (a) {
      return h('div', { class: 'item hub-app', 'data-app': a.id }, h('div', null, h('span', { class: 'entry-t', text: a.name }), h('span', { class: 'mut small', text: ' ' + a.what }),
        h('div', { class: 'small hub-line', text: lineFor(a.id) })));
    });
    return h('div', { class: 'card', id: 'hub-card' }, h('h2', { text: 'Connected apps' }),
      h('p', { class: 'mut small', text: 'Live, Work, Ppl and the Pardesi Connections and Thinkers Dilemma command centers each send Dashboard a locked summary through the same hidden Google Drive folder your sync uses. Dashboard only reads them, and shows them in Health, Job search, People and Podcasts. No notes are sent.' }),
      code ? [
        h('div', { class: 'row' }, h('span', { class: 'lbl', text: 'Hub code ' }), codeEl,
          c.btn('Show', function (e) { shown = !shown; codeEl.textContent = shown ? code : '•••• •••• ••••'; e.target.textContent = shown ? 'Hide' : 'Show'; }, 'sm', { id: 'hub-show' }),
          c.btn('Copy', function () {
            var done = function () { c.setNotice('ok', 'Hub code copied. Paste it into each app.'); };
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, function () { c.setNotice('err', 'Could not copy. Press Show and type it instead.'); });
            else c.setNotice('err', 'Could not copy. Press Show and type it instead.');
          }, 'sm', { id: 'hub-copy' }),
          c.btn('Change', function () { changeDialog(false); }, 'sm', { id: 'hub-change' })),
        h('p', { class: 'mut small', text: 'In each app, open Feed Dashboard (Live: More; Work and Ppl: Settings; command centers: the Dashboard feed button), paste this code and turn it on. Each app sends when its data changes.' }),
        rows,
        c.btn('Read the feeds now', function () {
          c.act(function () {
            if (!L.sync.isConnected()) throw new Error('Sync with Google Drive first (Sync and backup, Sync now). The feeds are read with the same sign-in.');
            return H().refresh(true).then(function () { c.render(); });
          });
        }, '', { id: 'hub-refresh' }),
      ] : c.btn('Make a hub code', function () { changeDialog(true); }, 'pri', { id: 'hub-make' }));
  }

  // ---- From Live, on Health ----
  function liveCard(c, s, t) {
    if (!hasCode()) return null;
    var h = c.h, f = H().feed('live');
    if (!f) {
      var st = H().status('live');
      if (st.state === 'unknown' || st.state === 'off') return null;
      return h('div', { class: 'card', id: 'hl-from-live' }, h('h2', null, 'From Live ', c.chipEl('from Live', 'act-from')), h('p', { class: 'mut small', text: lineFor('live') }));
    }
    var lb = !(s.settings.health && s.settings.health.units === 'kg');
    var w = H().liveWeek(f.data, t), tg = w.targets || {};
    function avgOf(x, fmt, unit, target) {
      if (!x) return 'no data';
      return fmt(x.value) + unit + (target ? ' of ' + fmt(target) + unit : '') + (x.days < 7 ? ' (' + x.days + (x.days === 1 ? ' day' : ' days') + ')' : '');
    }
    var water = function (ml) { return lb ? r0(ml / 29.5735) : r1(ml / 1000); };
    var weight = w.weight ? (lb ? r1(w.weight.value * 2.20462) + ' lb' : r1(w.weight.value) + ' kg') + ' on ' + w.weight.d : 'no data';
    return h('div', { class: 'card', id: 'hl-from-live' }, h('h2', null, 'From Live ', c.chipEl('from Live', 'act-from')),
      h('p', { class: 'mut small', text: 'Daily averages for ' + w.from + ' to ' + w.to + ', over the days you logged. Read only: log these in Live.' }),
      h('div', { class: 'stats' },
        c.stat('Calories', avgOf(w.kcal, withCommas, '', tg.kcal), 'lv-kcal'),
        c.stat('Protein', avgOf(w.protein, r0, ' g', tg.protein), 'lv-protein'),
        c.stat('Water', avgOf(w.waterMl, water, lb ? ' oz' : ' L', tg.waterMl), 'lv-water'),
        c.stat('Sleep', avgOf(w.sleepH, r1, ' h', tg.sleepH), 'lv-sleep'),
        c.stat('Steps', avgOf(w.steps, withCommas, '', tg.steps), 'lv-steps'),
        c.stat('Workouts', w.sessions + (w.sessions === 1 ? ' session, ' : ' sessions, ') + w.trainMin + ' min', 'lv-train'),
        c.stat('Weight', weight, 'lv-weight'),
        c.stat('Resting heart rate', w.rhr ? r0(w.rhr.value) + ' bpm on ' + w.rhr.d : 'no data', 'lv-rhr')),
      w.recent.length ? [h('h3', { text: 'Recent workouts' }), w.recent.map(function (x) {
        return h('div', { class: 'item lv-session' }, h('div', null, h('span', { class: 'entry-t', text: x.name }), h('span', { class: 'mut small', text: ' ' + x.d + ', ' + x.min + ' min' + (x.rpe ? ', effort ' + x.rpe + '/10' : '') })));
      })] : null,
      h('p', { class: 'mut small', id: 'lv-updated', text: 'Live sent this ' + H().ago(f.written) + '.' }));
  }

  // ---- From Work, on Job search ----
  function workCard(c, s, t) {
    if (!hasCode()) return null;
    var h = c.h, f = H().feed('work');
    if (!f) {
      var st = H().status('work');
      if (st.state === 'unknown' || st.state === 'off') return null;
      return h('div', { class: 'card', id: 'js-from-work' }, h('h2', null, 'From Work ', c.chipEl('from Work', 'act-from')), h('p', { class: 'mut small', text: lineFor('work') }));
    }
    var w = H().workCounts(f.data, t);
    return h('div', { class: 'card', id: 'js-from-work' }, h('h2', null, 'From Work ', c.chipEl('from Work', 'act-from')),
      h('p', { class: 'mut small', text: 'The roles in your Work app. Read only: change them in Work. They are not added to the applications below.' }),
      h('div', { class: 'stats' },
        c.stat('Roles tracked', String(w.total), 'wk-total'),
        c.stat('Active', String(w.active), 'wk-active'),
        c.stat('Applied in the last 30 days', String(w.applied30), 'wk-applied30'),
        c.stat('Interviews', String(w.by.Interview), 'wk-interviews'),
        c.stat('Offers', String(w.by.Offer), 'wk-offers')),
      h('p', { class: 'small', id: 'wk-by', text: L.hub.WORK_STATUSES.map(function (k) { return k + ' ' + w.by[k]; }).join(', ') + '.' }),
      w.recent.length ? [h('h3', { text: 'Newest roles' }), w.recent.map(function (j) {
        return h('div', { class: 'item wk-job' }, h('div', null, h('span', { class: 'entry-t', text: j.company + ', ' + j.title }), h('span', { class: 'mut small', text: ' ' + j.status + ', added ' + j.added + (j.applied ? ', applied ' + j.applied : '') })));
      })] : null,
      h('p', { class: 'mut small', id: 'wk-updated', text: 'Work sent this ' + H().ago(f.written) + '.' }));
  }

  // ---- From Ppl, on People ----
  function pplCard(c, s, t) {
    if (!hasCode()) return null;
    var h = c.h, f = H().feed('ppl');
    if (!f) {
      var st = H().status('ppl');
      if (st.state === 'unknown' || st.state === 'off') return null;
      return h('div', { class: 'card', id: 'soc-from-ppl' }, h('h2', null, 'From Ppl ', c.chipEl('from Ppl', 'act-from')), h('p', { class: 'mut small', text: lineFor('ppl') }));
    }
    var p = H().pplCounts(f.data, t), out = Object.keys(p.outcomes);
    return h('div', { class: 'card', id: 'soc-from-ppl' }, h('h2', null, 'From Ppl ', c.chipEl('from Ppl', 'act-from')),
      h('p', { class: 'mut small', text: 'The decisions you logged in Ppl. Read only: log outcomes and follow-ups in Ppl.' }),
      h('div', { class: 'stats' },
        c.stat('Decisions, last 30 days', String(p.last30), 'pp-last30'),
        c.stat('Follow-ups due', String(p.due.length), 'pp-due', p.due.length ? 'bad-t' : '')),
      out.length ? h('p', { class: 'small', id: 'pp-outcomes', text: 'Outcomes, last 30 days: ' + out.map(function (k) { return k + ' ' + p.outcomes[k]; }).join(', ') + '.' }) : null,
      p.due.length ? [h('h3', { text: 'Follow-ups due' }), p.due.slice(0, 5).map(function (x) {
        return h('div', { class: 'item pp-due' }, h('div', null, h('span', { class: 'entry-t', text: (x.person || 'Someone') + (x.principle ? ', ' + x.principle : '') }), h('span', { class: 'mut small', text: ' due ' + x.followUp })));
      })] : null,
      p.recent.length ? [h('h3', { text: 'Latest decisions' }), p.recent.map(function (x) {
        return h('div', { class: 'item pp-decision' }, h('div', null, h('span', { class: 'entry-t', text: x.d + (x.person ? ', ' + x.person : '') + (x.principle ? ', ' + x.principle : '') }), h('span', { class: 'mut small', text: ' ' + x.outcome }),
          x.summary ? h('div', { class: 'mut small', text: x.summary }) : null));
      })] : null,
      h('p', { class: 'mut small', id: 'pp-updated', text: 'Ppl sent this ' + H().ago(f.written) + '.' }));
  }

  // ---- v2.11.0: From the command centers, on Podcasts ----
  var CC_LABEL = { todo: 'To do', doing: 'Doing', blocked: 'Blocked', done: 'Done' };
  function ccCard(id) {
    return function (c, s, t) {
      if (!hasCode()) return null;
      var h = c.h, f = H().feed(id), name = NAMES[id], cid = 'pc-from-' + id;
      if (!f) {
        var st = H().status(id);
        if (st.state === 'unknown' || st.state === 'off') return null;
        return h('div', { class: 'card', id: cid }, h('h2', null, 'From ' + name + ' ', c.chipEl('from ' + name, 'act-from')), h('p', { class: 'mut small', text: lineFor(id) }));
      }
      var k = H().ccCounts(f.data, t);
      var line = function (x, cls) {
        return h('div', { class: 'item ' + cls }, h('div', null, h('span', { class: 'entry-t', text: x.title }),
          h('span', { class: 'mut small', text: ' ' + CC_LABEL[x.status] + (x.due ? ', due ' + x.due : '') + (x.area ? ', ' + x.area : '') })));
      };
      return h('div', { class: 'card', id: cid }, h('h2', null, 'From ' + name + ' ', c.chipEl('from ' + name, 'act-from')),
        h('p', { class: 'mut small', text: 'The tasks on the ' + name + ' command center. Read only: change them there.' }),
        h('div', { class: 'stats' },
          c.stat('Open', String(k.open), id + '-open'),
          c.stat('Overdue', String(k.overdue.length), id + '-overdue', k.overdue.length ? 'bad-t' : ''),
          c.stat('Due in the next 7 days', String(k.dueSoon.length), id + '-soon'),
          c.stat('Blocked', String(k.blocked.length), id + '-blocked', k.blocked.length ? 'bad-t' : ''),
          c.stat('Done in the last 7 days', String(k.doneWeek), id + '-doneweek')),
        k.byArea.length ? h('p', { class: 'small', id: id + '-areas', text: 'Open by area: ' + k.byArea.map(function (a) { return a.area + ' ' + a.open; }).join(', ') + '.' }) : null,
        k.overdue.length ? [h('h3', { text: 'Overdue' }), k.overdue.slice(0, 5).map(function (x) { return line(x, id + '-od'); })] : null,
        k.dueSoon.length ? [h('h3', { text: 'Due in the next 7 days' }), k.dueSoon.slice(0, 5).map(function (x) { return line(x, id + '-due'); })] : null,
        k.blocked.length ? [h('h3', { text: 'Blocked' }), k.blocked.slice(0, 5).map(function (x) { return line(x, id + '-bl'); })] : null,
        h('p', { class: 'mut small', id: id + '-updated', text: name + ' sent this ' + H().ago(f.written) + '.' }));
    };
  }

  function afterUnlock(c) { H().loadCached().then(function (ch) { if (ch && !editing()) c.render(); }, function () {}); }
  function afterSync(c) { return H().refresh(false).then(function (ch) { if (ch && !editing()) c.render(); }, function () {}); }
  function onLock() { H().clear(); }

  L.hubUI = { section: section, liveCard: liveCard, workCard: workCard, pplCard: pplCard, pardesiCard: ccCard('pardesi'), thinkersCard: ccCard('thinkers'), afterUnlock: afterUnlock, afterSync: afterSync, onLock: onLock };
})();
