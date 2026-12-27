// streamlearn dashboard — zero deps, vanilla everything.
(function () {
  'use strict';

  // ── SSE counts updater ──────────────────────────────────────────────────
  // The overview page has a <dl id="counts"> with <dt>k</dt><dd>n</dd> pairs.
  // /events emits an `event: counts` frame whenever data_version changes.
  function startSse() {
    if (document.querySelector('[data-learning-epoch]')) return;
    if (window.location.pathname.indexOf('/pages/') !== -1) return;
    if (!document.getElementById('counts') || typeof EventSource === 'undefined') return;
    var es = new EventSource('/events');
    es.addEventListener('counts', function (ev) {
      if (window.location.search.indexOf('replay=1') !== -1) return;
      var dl = document.getElementById('counts');
      if (!dl) return;
      var d; try { d = JSON.parse(ev.data); } catch (_) { return; }
      var pairs = dl.querySelectorAll('dt');
      pairs.forEach(function (dt) {
        var k = dt.textContent;
        if (d[k] === undefined) return;
        var dd = dt.nextElementSibling;
        if (!dd) return;
        var fmt = Number(d[k]).toLocaleString();
        if (dd.textContent !== fmt) {
          dd.textContent = fmt;
          dd.style.transition = 'color .2s';
          dd.style.color = 'var(--green)';
          setTimeout(function () { dd.style.color = ''; }, 600);
        }
      });
    });
    es.onerror = function () {
      // EventSource auto-reconnects; nothing to do.
    };
  }

  // ── GitHub Pages auto-refresh ───────────────────────────────────────────
  function startAutoRefresh() {
    if (document.querySelector('[data-learning-epoch]')) return;
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
    if (window.location.pathname.indexOf('/pages/') === -1) return;
    if (new URLSearchParams(window.location.search || '').get('replay') === '1') return;
    var manifestUrl = new URL('manifest.json', window.location.href);
    var known = '';
    var timer = null;
    var pendingReload = false;

    function manifestId(manifest) {
      if (!manifest || typeof manifest !== 'object') return '';
      return String(manifest.build_id || manifest.batchId || manifest.generatedAt || '');
    }

    function intervalMs() {
      return document.hidden ? 300000 : 60000;
    }

    function schedule(delay) {
      clearTimeout(timer);
      timer = setTimeout(check, delay == null ? intervalMs() : delay);
    }

    function reloadSoon(next) {
      if (pendingReload) return;
      pendingReload = true;
      setTimeout(function () {
        var url = new URL(window.location.href);
        url.searchParams.set('_sv', next || String(Date.now()));
        window.location.replace(url.href);
      }, 15000);
    }

    function check() {
      var url = manifestUrl.href + (manifestUrl.search ? '&' : '?') + '_ts=' + Date.now();
      fetch(url, { cache: 'no-store' })
        .then(function (response) { return response.ok ? response.json() : null; })
        .then(function (manifest) {
          var next = manifestId(manifest);
          if (!next) return;
          if (!known) {
            known = next;
            return;
          }
          if (next !== known) reloadSoon(next);
        })
        .catch(function () {})
        .then(function () {
          if (!pendingReload) schedule();
        });
    }

    document.addEventListener('visibilitychange', function () {
      if (!pendingReload) schedule();
    });
    schedule(5000);
  }

  // ── /search live filter ─────────────────────────────────────────────────
  function startSearch() {
    var inp = document.querySelector('input[data-search]');
    if (!inp) return;
    var results = document.getElementById('results');
    var t = null, ctrl = null;
    var staticMode = window.location.pathname.indexOf('/pages/') !== -1;
    var staticPages = null;
    function loadStaticPages() {
      if (staticPages) return Promise.resolve(staticPages);
      return fetch('manifest.json', { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('manifest'); return r.json(); })
        .then(function (manifest) {
          return Promise.all((manifest.pages || []).filter(function (p) { return p.name !== 'search'; }).map(function (p) {
            return fetch(p.file).then(function (r) { return r.text(); }).then(function (html) {
              var doc = new DOMParser().parseFromString(html, 'text/html');
              return { name: p.name, file: p.file, text: (doc.body && doc.body.textContent || '').replace(/\s+/g, ' ').trim() };
            });
          }));
        })
        .then(function (pages) { staticPages = pages; return pages; });
    }
    function renderStatic(q) {
      loadStaticPages().then(function (pages) {
        var needle = q.trim().toLowerCase();
        var matches = !needle ? pages : pages.filter(function (p) { return p.text.toLowerCase().indexOf(needle) !== -1; });
        results.innerHTML = matches.slice(0, 50).map(function (p) {
          var at = needle ? p.text.toLowerCase().indexOf(needle) : 0;
          var start = Math.max(0, at - 80);
          return '<div class="card"><h3><a href="' + esc(p.file) + '">' + esc(p.name) +
                 '</a></h3><p>' + esc(p.text.slice(start, start + 240)) + '</p></div>';
        }).join('') || '<p class="muted">no static pages matched</p>';
      }).catch(function () { results.innerHTML = '<p class="muted">static search index unavailable</p>'; });
    }
    function fire() {
      var q = inp.value;
      if (staticMode) {
        renderStatic(q);
        history.replaceState(null, '', window.location.pathname + (q ? '?q=' + encodeURIComponent(q) : ''));
        return;
      }
      if (ctrl) ctrl.abort();
      ctrl = new AbortController();
      var url = '/search?q=' + encodeURIComponent(q);
      fetch(url, { headers: { 'HX-Request': 'true' }, signal: ctrl.signal })
        .then(function (r) { return r.text(); })
        .then(function (html) { results.innerHTML = html; })
        .catch(function () {});
      var url2 = window.location.pathname + (q ? '?q=' + encodeURIComponent(q) : '');
      history.replaceState(null, '', url2);
    }
    inp.addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(fire, 200);
    });
  }

  function startOverview() {
    var data = window.__OVERVIEW__;
    if (!data || !document.getElementById('overview-state')) return;
    renderOverview(data);
    startReplay('overview', data, renderOverview);
  }

  function renderOverview(data) {
    var root = document.getElementById('overview-state');
    if (!root || !data) return;
    var params = new URLSearchParams(window.location.search || '');
    var visible = Number(params.get('central') || window.__ENTITY_LIMIT__ || 8);
    visible = Math.max(8, Math.min(16, visible || 8));
    window.__ENTITY_LIMIT__ = visible;
    var counts = data.counts || {}, deltas = data.count_deltas || {};
    var keys = ['items', 'embedded', 'sources', 'clusters', 'triples', 'rules', 'entities', 'bridges'];
    var countHtml = keys.map(function (k) {
      var d = Number(deltas[k] || 0);
      return '<dt>' + esc(k) + '</dt><dd class="cyan">' + fmt(counts[k]) +
             (d ? ' <span class="delta">' + (d > 0 ? '+' : '') + fmt(d) + '</span>' : '') + '</dd>';
    }).join('') + '<dt>pending</dt><dd>' + fmt(data.pending || 0) + '</dd>';
    var pendingHealth = data.pending_health || {};
    if (pendingHealth.horizon_mode) {
      countHtml += '<dt>pending mode</dt><dd>' + esc(pendingHealth.horizon_mode) + '</dd>';
    }
    if (pendingHealth.estimated_minutes_to_zero !== undefined && pendingHealth.estimated_minutes_to_zero !== null) {
      countHtml += '<dt>learning catch-up estimate</dt><dd>' + fmt(pendingHealth.estimated_minutes_to_zero) + ' min</dd>';
    }
    var drifters = (data.drifters || []).slice(0, 10).map(function (r) {
      return '<tr><td><code>L' + esc(r.label) + '</code></td><td>' +
             Number(r.drift || 0).toFixed(3) + '</td><td>' + fmt(r.size || 0) + '</td></tr>';
    }).join('');
    var entities = (data.entities || []).slice(0, visible).map(function (r) {
      return '<tr><td>' + esc(r.rank) + '</td><td>' + esc(r.entity) + '</td><td>' +
             Number(r.score || 0).toFixed(4) + '</td><td>' + esc(r.component) + '</td></tr>';
    }).join('');
    var runs = (data.runs || []).map(function (r) {
      var exitCode = r.last_exit;
      if (exitCode === undefined || exitCode === null) exitCode = r.exit_code;
      var started = r.last_started || r.started_at;
      var ok = exitCode === 0, bad = exitCode !== undefined && exitCode !== null && exitCode !== 0;
      return '<tr><td>' + esc(r.stage) + '</td><td>' + esc(started || '-') +
             '</td><td class="exit-cell"><span class="tag ' + (ok ? 'ok' : bad ? 'bad' : 'warn') + '">' +
             (ok ? 'ok' : bad ? 'fail' : '-') + '</span></td></tr>';
    }).join('');
    root.innerHTML =
      '<div class="overview-grid"><div class="card counts-rail"><h3>counts <span class="live-dot"></span></h3>' +
      '<dl class="kv" id="counts" data-sse="counts">' + countHtml + '</dl>' +
      (data.lifetime && Object.keys(data.lifetime).length
        ? '<p class="muted">Items and embedded are cumulative. The other counts cover the current database. <a href="/learning">How learning works</a></p>' : '') + '</div>' +
      '<div class="overview-main"><div class="card"><h3>top drifters</h3>' +
      (drifters ? table(['cluster', 'drift', 'size'], drifters) : '<p class="muted">no drift yet</p>') +
      '</div><div class="card"><h3>central entities</h3><span class="slider-line">' +
      '<span class="muted">8</span><input type="range" min="8" max="16" value="' + visible +
      '" data-entity-limit="1"><span class="muted">16</span><output data-entity-output="1">' +
      visible + '</output></span>' +
      (entities ? table(['rank', 'entity', 'score', 'component'], entities) : '<p class="muted">no entity graph yet</p>') +
      '</div><div class="card overview-runs"><h3>last runs</h3>' +
      (runs ? table(['stage', 'started', 'exit'], runs) : '<p class="muted">no runs yet</p>') +
      '</div></div></div>';
    var slider = root.querySelector('[data-entity-limit]');
    var out = root.querySelector('[data-entity-output]');
    if (slider) slider.addEventListener('input', function () {
      window.__ENTITY_LIMIT__ = Number(slider.value || 8);
      if (out) out.textContent = String(window.__ENTITY_LIMIT__);
      if (window.history && window.location.search.indexOf('replay=1') === -1) {
        window.history.replaceState(null, '', 'overview.html?central=' + window.__ENTITY_LIMIT__);
      }
      renderOverview(data);
    });
  }

  function startSources() {
    var data = window.__SOURCES__;
    if (!data || !document.getElementById('sources-state')) return;
    renderSources(data);
    startReplay('sources', data, renderSources);
  }

  function renderSources(data) {
    var root = document.getElementById('sources-state');
    if (!root || !data) return;
    var sources = data.sources || [];
    var total = Number(data.total_items || 0);
    var text = sources.reduce(function (a, s) { return a + Number(s.items_with_text || 0); }, 0);
    var enabled = sources.filter(function (s) { return Number(s.enabled || 0); }).length;
    var latest = sources.map(function (s) { return s.last_ts || ''; }).sort().pop() || 'no timestamps';
    var rows = sources.map(function (s) {
      return '<tr><td><a href="sources.html#' + encodeURIComponent(s.name || '') + '">' + esc(s.name || '') + '</a>' +
             '<div class="source-url">' + esc(s.url || '') + '</div></td><td><span class="tag ' +
             (s.enabled ? 'ok' : 'warn') + '">' + (s.enabled ? 'on' : 'off') + '</span></td><td>' +
             fmt(s.items || 0) + '</td><td>' + fmt(s.items_with_text || 0) + '</td><td>' +
             pct(s.corpus_share || 0) + '</td><td>' + esc(s.last_ts || '-') + '</td></tr>';
    }).join('');
    root.innerHTML = '<div class="source-summary"><span>' + enabled + ' enabled</span><span>' +
      sources.length + ' sources</span><span>' + fmt(total) + ' items</span><span>' +
      pct(total ? text / total : 0) + ' text</span><span>' + esc(latest) + '</span></div>' +
      '<div class="card table-card">' + table(['source', 'status', 'items', 'with text', 'corpus', 'latest item'], rows) + '</div>';
  }

  function startSimpleTables() {
    simpleReplay('topics', window.__TOPICS__, renderTopics);
    simpleReplay('clusters', window.__CLUSTERS__, renderClusters);
    simpleReplay('triples', window.__TRIPLES__, renderTriples);
    simpleReplay('rules', window.__RULES__, renderRules);
    simpleReplay('history', window.__HISTORY_PAYLOAD__, renderHistory);
  }

  function simpleReplay(kind, data, render) {
    if (!data || !document.getElementById(kind + '-state')) return;
    render(data);
    startReplay(kind, data, render);
  }

  function renderTopics(data) {
    var root = document.getElementById('topics-state');
    if (!root || !data) return;
    var topics = data.topic_rows || [];
    var series = data.series || [];
    var entities = data.entities || [];
    function topicRows(rows) {
      return rows.map(function (r) {
        return '<tr><td>' + esc(r.day || '') + '</td><td><code>' + esc(r.topic_id || '') +
          '</code></td><td>' + fmt(r.item_n || 0) + '</td><td>' + fmt(r.source_n || 0) +
          '</td><td>' + Number(r.drift || 0).toFixed(3) + '</td></tr>';
      }).join('');
    }
    function entityRows(rows) {
      return rows.map(function (r) {
        return '<tr><td>' + fmt(r.rank || 0) + '</td><td>' + esc(r.entity || '') +
          '</td><td>' + Number(r.score || 0).toFixed(4) + '</td><td>' +
          fmt(r.component || 0) + '</td></tr>';
      }).join('');
    }
    var previewTopics = topicRows(topics.slice(0, 12));
    var previewEntities = entityRows(entities.slice(0, 16));
    var allTopics = topicRows(topics);
    var allEntities = entityRows(entities);
    root.innerHTML =
      '<div class="paired-grid"><div class="primary-panel"><div class="card table-card">' +
      '<h3>topic river</h3><p class="muted">Daily topic movement remains visible at the top of the page; detailed rows continue below.</p>' +
      miniLine(series.map(function (r) { return Number(r.n || 0); }), '#58e6d9') +
      (previewTopics ? table(['day', 'topic', 'items', 'sources', 'drift'], previewTopics) : '<p class="muted">no topic-day index rows yet</p>') +
      '</div></div><div class="secondary-panel"><div class="card table-card">' +
      '<h3>central entities</h3><p class="muted">Top entities stay visible beside the river instead of displacing it.</p>' +
      (previewEntities ? table(['rank', 'entity', 'score', 'component'], previewEntities) : '<p class="muted">no central entities yet</p>') +
      '</div></div><div class="wide card table-card"><h3>recent topic flow</h3>' +
      (allTopics ? table(['day', 'topic', 'items', 'sources', 'drift'], allTopics) : '<p class="muted">no topic-day index rows yet</p>') +
      '</div><div class="wide card table-card"><h3>central entity register</h3>' +
      (allEntities ? table(['rank', 'entity', 'score', 'component'], allEntities) : '<p class="muted">no central entities yet</p>') +
      '</div></div>';
  }

  function renderClusters(data) {
    var root = document.getElementById('clusters-state');
    var html = (data.clusters || []).slice(0, 50).map(function (c) {
      var rows = (c.samples || []).slice(0, 8).map(function (s) {
        return '<tr><td><code>#' + esc(s.id) + '</code></td><td>' + esc(s.text || '') + '</td></tr>';
      }).join('');
      return '<div class="card"><h3>cluster <code>L' + esc(c.label) + '</code> <span class="muted">size ' +
             fmt(c.size || 0) + '</span></h3><table>' + rows + '</table></div>';
    }).join('');
    if (root) root.innerHTML = html || '<div class="empty">no clusters yet</div>';
  }

  function renderTriples(data) {
    var rows = (data.triples || []).map(function (r) {
      return '<tr><td>' + esc(r.subj) + '</td><td><code>' + esc(r.pred) + '</code></td><td>' +
             esc(r.obj) + '</td><td>' + fmt(r.n || 0) + '</td><td>' +
             Number(r.confidence || 0).toFixed(2) + '</td></tr>';
    }).join('');
    var root = document.getElementById('triples-state');
    if (root) root.innerHTML = '<div class="card">' + table(['subj', 'pred', 'obj', 'count', 'conf'], rows) + '</div>';
  }

  function renderRules(data) {
    var rows = (data.rules || []).map(function (r) {
      return '<tr><td>' + esc((r.antecedent || []).join(' & ')) + '</td><td class="muted">-></td><td>' +
             esc((r.consequent || []).join(' & ')) + '</td><td>' +
             esc(r.sample_state || 'observed') + '</td><td>' +
             Number(r.robust_progress || 0).toFixed(2) + '</td><td>' +
             (r.belief_score == null ? '' : Number(r.belief_score || 0).toFixed(2)) +
             '</td><td>' + Number(r.support || 0).toFixed(3) +
             '</td><td>' + Number(r.confidence || 0).toFixed(2) + '</td><td>' +
             Number(r.lift || 0).toFixed(2) + '</td></tr>';
    }).join('');
    var root = document.getElementById('rules-state');
    if (root) root.innerHTML = '<div class="card">' + table(['if', '', 'then', 'state', 'robust', 'score', 'support', 'conf', 'lift'], rows) + '</div>';
  }

  function renderHistory(data) {
    var root = document.getElementById('history-state');
    if (!root || !data) return;
    var s = data.storage || {};
    var frameRows = (data.frames || []).filter(function (r) { return r.kind !== 'ipfs'; }).map(function (r) {
      var isStatic = window.location.pathname.indexOf('/pages/') !== -1;
      var href = isStatic
        ? (r.kind === 'overview' ? 'overview.html' : r.kind + '.html') + '?replay=1&run_id=' + r.run_id
        : (r.kind === 'overview' ? '/?replay=1&run_id=' + r.run_id :
          '/' + r.kind + '?replay=1&run_id=' + r.run_id);
      return '<tr><td>' + esc(r.kind) + '</td><td>' + esc(r.run_id) + '</td><td>' +
             esc(r.ts) + '</td><td>' + fmt(r.bytes || 0) + '</td><td><a href="' + href + '">open</a></td></tr>';
    }).join('');
    var archiveRows = (data.archives || []).map(function (r) {
      return '<tr><td>' + esc(r.year) + '</td><td>' + esc(r.codec) + '</td><td>' +
             esc(r.compression_pass) + '</td><td>' + fmt(r.frame_count || 0) + '</td><td>' +
             fmt(r.bytes || 0) + '</td><td>' + esc(r.packed_at || '') + '</td></tr>';
    }).join('');
    root.innerHTML = '<div class="card"><h3>replay storage</h3><dl class="kv"><dt>history payloads</dt><dd class="cyan">' +
      fmtBytes(s.history_payload_bytes == null ? s.db_bytes : s.history_payload_bytes) +
      '</dd><dt>SQLite reusable pages</dt><dd>' +
      fmtBytes(s.sqlite_reusable_page_bytes == null ? s.free_bytes : s.sqlite_reusable_page_bytes) +
      '</dd><dt>frames</dt><dd>' + fmt(s.history_frame_count || 0) +
      '</dd><dt>history archives</dt><dd>' + fmtBytes(s.history_archive_bytes || 0) +
      '</dd><dt>corpus archives</dt><dd>' + fmtBytes(s.corpus_archive_bytes || 0) +
      '</dd><dt>soft used</dt><dd>' + pct(s.soft_warning_used || 0) +
      '</dd><dt>hard used</dt><dd>' + pct(s.hard_warning_used || 0) + '</dd></dl></div>' +
      '<div class="card"><h3>frames</h3>' + (frameRows ? table(['kind', 'run', 'time', 'bytes', ''], frameRows) : '<p class="muted">no frames yet</p>') +
      '</div><div class="card"><h3>archives</h3>' + (archiveRows ? table(['year', 'codec', 'pass', 'frames', 'bytes', 'packed'], archiveRows) : '<p class="muted">no archives yet</p>') + '</div>';
  }

  function fmtBytes(n) {
    var value = Number(n || 0);
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
    return i === 0 ? String(Math.round(value)) + ' ' + units[i] : value.toFixed(2) + ' ' + units[i];
  }

  // Shared zero-dependency viewport. The authored viewBox is always the
  // fit-to-view baseline; interaction changes only the visible viewBox.
  function svgBox(svg) {
    var values = String(svg.getAttribute('viewBox') || '0 0 1 1')
      .trim().split(/[\s,]+/).map(Number);
    if (values.length !== 4 || values.some(function (v) { return !isFinite(v); }) ||
        values[2] <= 0 || values[3] <= 0) return { x: 0, y: 0, w: 1, h: 1 };
    return { x: values[0], y: values[1], w: values[2], h: values[3] };
  }

  function ensureVizTip(svg, id) {
    var parent = svg && svg.parentElement;
    if (!parent) return null;
    var tip = document.getElementById(id);
    if (!tip) {
      tip = document.createElement('div');
      tip.id = id;
      tip.className = 'viz-tip hidden';
      parent.appendChild(tip);
    }
    if (window.getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    return tip;
  }

  function bindSvgTip(svg, tip) {
    if (!tip || svg._slTipAttached) return;
    svg._slTipAttached = true;
    function hide() { tip.classList.add('hidden'); }
    function show(e) {
      if (svg._slDragging) return hide();
      var target = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!target || !svg.contains(target)) return hide();
      var box = svg.getBoundingClientRect();
      tip.innerHTML = esc(target.getAttribute('data-tip') || '').replace(/\n/g, '<br>');
      tip.style.left = Math.max(0, Math.min(box.width - 260, e.clientX - box.left)) + 'px';
      tip.style.top = Math.max(0, Math.min(box.height - 110, e.clientY - box.top)) + 'px';
      tip.classList.remove('hidden');
    }
    svg.addEventListener('pointermove', show);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('pointerdown', hide);
  }

  function attachSvgViewport(svg, tip) {
    if (!svg) return null;
    if (svg._slViewport) {
      bindSvgTip(svg, tip);
      return svg._slViewport;
    }
    var base = svgBox(svg);
    var view = { x: base.x, y: base.y, w: base.w, h: base.h };
    var scale = 1;
    var points = {};
    var drag = null;
    var pinch = null;
    function clamp(v) { return Math.max(0.5, Math.min(12, v)); }
    function commit() {
      svg.setAttribute('viewBox', [view.x, view.y, view.w, view.h].join(' '));
    }
    function screenPoint(clientX, clientY, box) {
      box = box || svg.getBoundingClientRect();
      return {
        x: view.x + ((clientX - box.left) / Math.max(1, box.width)) * view.w,
        y: view.y + ((clientY - box.top) / Math.max(1, box.height)) * view.h
      };
    }
    function setScale(next, clientX, clientY) {
      next = clamp(Number(next) || 1);
      var box = svg.getBoundingClientRect();
      var sx = clientX === undefined ? box.left + box.width / 2 : clientX;
      var sy = clientY === undefined ? box.top + box.height / 2 : clientY;
      var anchor = screenPoint(sx, sy, box);
      var rx = (sx - box.left) / Math.max(1, box.width);
      var ry = (sy - box.top) / Math.max(1, box.height);
      view.w = base.w / next;
      view.h = base.h / next;
      view.x = anchor.x - rx * view.w;
      view.y = anchor.y - ry * view.h;
      scale = next;
      commit();
    }
    function fit() {
      scale = 1;
      view = { x: base.x, y: base.y, w: base.w, h: base.h };
      commit();
    }
    function rebase(reset) {
      base = svgBox(svg);
      if (reset !== false) fit();
    }
    function pointerList() {
      return Object.keys(points).map(function (key) { return points[key]; });
    }
    function startPinch() {
      var pair = pointerList();
      if (pair.length < 2) return;
      var box = svg.getBoundingClientRect();
      var cx = (pair[0].x + pair[1].x) / 2;
      var cy = (pair[0].y + pair[1].y) / 2;
      pinch = {
        distance: Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) || 1,
        scale: scale,
        anchor: screenPoint(cx, cy, box)
      };
      drag = null;
    }
    svg.style.touchAction = 'none';
    svg.style.cursor = 'grab';
    if (!svg.hasAttribute('tabindex')) svg.setAttribute('tabindex', '0');
    svg.setAttribute('title', 'Drag to pan; wheel or pinch to zoom; double-click or press 0 to fit');
    svg.addEventListener('wheel', function (e) {
      e.preventDefault();
      setScale(scale * (e.deltaY < 0 ? 1.14 : 1 / 1.14), e.clientX, e.clientY);
    }, { passive: false });
    svg.addEventListener('pointerdown', function (e) {
      points[e.pointerId] = { id: e.pointerId, x: e.clientX, y: e.clientY };
      svg._slDragging = true;
      svg.style.cursor = 'grabbing';
      if (svg.setPointerCapture) svg.setPointerCapture(e.pointerId);
      if (pointerList().length > 1) startPinch();
      else drag = { x: e.clientX, y: e.clientY, view: { x: view.x, y: view.y, w: view.w, h: view.h } };
    });
    svg.addEventListener('pointermove', function (e) {
      var point = points[e.pointerId];
      if (!point) return;
      point.x = e.clientX; point.y = e.clientY;
      var pair = pointerList();
      var box = svg.getBoundingClientRect();
      if (pair.length > 1) {
        if (!pinch) startPinch();
        var cx = (pair[0].x + pair[1].x) / 2;
        var cy = (pair[0].y + pair[1].y) / 2;
        var distance = Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) || 1;
        scale = clamp(pinch.scale * distance / pinch.distance);
        view.w = base.w / scale; view.h = base.h / scale;
        view.x = pinch.anchor.x - ((cx - box.left) / Math.max(1, box.width)) * view.w;
        view.y = pinch.anchor.y - ((cy - box.top) / Math.max(1, box.height)) * view.h;
        commit();
      } else if (drag) {
        view.x = drag.view.x - (e.clientX - drag.x) * drag.view.w / Math.max(1, box.width);
        view.y = drag.view.y - (e.clientY - drag.y) * drag.view.h / Math.max(1, box.height);
        commit();
      }
    });
    function endPointer(e) {
      delete points[e.pointerId];
      var pair = pointerList();
      pinch = null;
      if (pair.length === 1) {
        drag = { x: pair[0].x, y: pair[0].y, view: { x: view.x, y: view.y, w: view.w, h: view.h } };
      } else {
        drag = null;
        svg._slDragging = false;
        svg.style.cursor = 'grab';
      }
    }
    svg.addEventListener('pointerup', endPointer);
    svg.addEventListener('pointercancel', endPointer);
    svg.addEventListener('dblclick', function (e) { e.preventDefault(); fit(); });
    svg.addEventListener('keydown', function (e) {
      var handled = true;
      if (e.key === '0' || e.key === 'Home') fit();
      else if (e.key === '+' || e.key === '=') setScale(scale * 1.2);
      else if (e.key === '-' || e.key === '_') setScale(scale / 1.2);
      else if (e.key === 'ArrowLeft') { view.x -= view.w * 0.08; commit(); }
      else if (e.key === 'ArrowRight') { view.x += view.w * 0.08; commit(); }
      else if (e.key === 'ArrowUp') { view.y -= view.h * 0.08; commit(); }
      else if (e.key === 'ArrowDown') { view.y += view.h * 0.08; commit(); }
      else handled = false;
      if (handled) e.preventDefault();
    });
    var api = { fit: fit, rebase: rebase, setScale: setScale };
    svg._slViewport = api;
    bindSvgTip(svg, tip);
    fit();
    return api;
  }

  function startVisualBuild(kind, prepare, render, unavailable) {
    var box = document.querySelector('[data-visual-replay="' + kind + '"]');
    if (!box) return;
    var play = box.querySelector('[data-build-play]');
    var previous = box.querySelector('[data-build-prev]');
    var next = box.querySelector('[data-build-next]');
    var position = box.querySelector('[data-build-position]');
    var final = box.querySelector('[data-build-final]');
    var status = box.querySelector('[data-build-status]');
    if (!play || !previous || !next || !position || !final || !status) return;
    var replay = prepare();
    [play, previous, next, position, final].forEach(function (control) {
      control.disabled = !replay;
    });
    if (!replay) {
      status.textContent = unavailable;
      return;
    }
    var step = replay.steps, timer = null;
    position.min = '0';
    position.max = String(replay.steps);
    position.step = '1';
    function update() {
      position.value = String(step);
      previous.disabled = step === 0;
      next.disabled = step === replay.steps;
      final.disabled = step === replay.steps;
      status.textContent = replay.describe(step);
      position.setAttribute('aria-valuetext', status.textContent);
    }
    function seek(value) {
      step = Math.max(0, Math.min(replay.steps, value));
      render(replay.frame(step), step === replay.steps);
      update();
    }
    function stop() {
      clearTimeout(timer);
      timer = null;
      play.textContent = 'Play build';
    }
    function advance() {
      seek(step + 1);
      if (step === replay.steps) stop();
      else timer = setTimeout(advance, 600);
    }
    play.addEventListener('click', function () {
      if (timer !== null) return stop();
      if (step === replay.steps) seek(0);
      play.textContent = 'Pause build';
      timer = setTimeout(advance, 600);
    });
    previous.addEventListener('click', function () { stop(); seek(step - 1); });
    next.addEventListener('click', function () { stop(); seek(step + 1); });
    final.addEventListener('click', function () { stop(); seek(replay.steps); });
    position.addEventListener('input', function () { stop(); seek(Number(position.value)); });
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); });
    update();
  }

  function visualClusterIdentities(data) {
    var identities = new Map();
    if (Array.isArray(data.identities)) data.identities.forEach(function (identity) {
      if (!identity || !Number.isSafeInteger(identity.label) || typeof identity.concept_id !== 'string' ||
          !/^C[0-9a-f]{24}$/.test(identity.concept_id)) return;
      var short = identity.short_id;
      if (typeof short !== 'string' || !short || short.length > 25) short = identity.concept_id.slice(0, 8);
      identities.set(identity.label, {short: short, full: identity.concept_id, concept: identity.concept_id});
    });
    return identities;
  }

  function scatterBuild(data) {
    if (!data || !Array.isArray(data.pts) || !data.pts.length) return null;
    var perStep = Math.ceil(data.pts.length / 16);
    var steps = Math.ceil(data.pts.length / perStep);
    function pointsAt(step) { return Math.min(data.pts.length, step * perStep); }
    return {
      steps: steps,
      describe: function (step) {
        return 'Recorded projection · ' + fmt(pointsAt(step)) + ' of ' + fmt(data.pts.length) + ' points';
      },
      frame: function (step) {
        if (step === steps) return data;
        var points = data.pts.slice(0, pointsAt(step));
        var counts = new Map();
        points.forEach(function (p) { counts.set(p.k, (counts.get(p.k) || 0) + 1); });
        var clusters = Array.from(counts, function (entry) { return {k: entry[0], n: entry[1]}; });
        clusters.sort(function (a, b) { return b.n - a.n || a.k - b.k; });
        return {pts: points, cluster_counts: clusters, identities: data.identities};
      }
    };
  }

  // ── /scatter — 3D PCA, hand-rolled rotation ─────────────────────────────
  function startScatter() {
    var data = window.__SCATTER__;
    var cv = document.getElementById('scat');
    if (!data || !cv) return;
    var ctx = cv.getContext('2d');
    var tip = document.getElementById('scatter-tip');
    var identities = visualClusterIdentities(data);
    var ax = 0.4, ay = -0.6, autoSpin = true, building = false, raf = null;
    var zoom = 1, panX = 0, panY = 0, spinTimer = null;
    var gesturePoints = {}, pinch = null;
    var hover = null, lastDrawn = [];
    var palette = ['#58e6d9', '#a78bff', '#f0a050', '#5be084', '#e85a7a',
                   '#7ab8ff', '#d8c060', '#a0e0a0'];
    function colorFor(k) { return k < 0 ? '#3a4554' : palette[k % palette.length]; }
    function points() { return Array.isArray(data && data.pts) ? data.pts : []; }
    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var r = cv.getBoundingClientRect();
      cv.width = r.width * dpr; cv.height = r.height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize(); window.addEventListener('resize', resize);
    function project(p) {
      var cx = Math.cos(ax), sx = Math.sin(ax);
      var cy = Math.cos(ay), sy = Math.sin(ay);
      var y1 = p.y * cx - p.z * sx;
      var z1 = p.y * sx + p.z * cx;
      var x2 = p.x * cy + z1 * sy;
      var z2 = -p.x * sy + z1 * cy;
      return { x: x2, y: y1, z: z2, k: p.k, p: p };
    }
    function hideTip() {
      hover = null;
      if (tip) tip.classList.add('hidden');
    }
    function showTip(m, p) {
      if (!tip || !p) return;
      var identity = identities.get(Number(p.k));
      var label = p.k < 0 ? 'unclustered' : (identity ? 'concept ' + identity.full : 'cluster L' + p.k);
      tip.innerHTML = '<b>#' + esc(p.id) + '</b><br>' + esc(label) +
        '<br>source ' + esc(p.source_id) +
        '<br>PC1 ' + Number(p.x || 0).toFixed(3) +
        ' · PC2 ' + Number(p.y || 0).toFixed(3) +
        ' · PC3 ' + Number(p.z || 0).toFixed(3);
      tip.style.left = Math.max(0, Math.min(cv.clientWidth - 220, m.x)) + 'px';
      tip.style.top = Math.max(0, Math.min(cv.clientHeight - 125, m.y)) + 'px';
      tip.classList.remove('hidden');
    }
    function pointer(e) {
      var r = cv.getBoundingClientRect();
      var t = e.touches && e.touches.length ? e.touches[0] : e;
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    }
    function updateHover(e) {
      if (!lastDrawn.length) return hideTip();
      var m = pointer(e), best = null, bestD = 144;
      lastDrawn.forEach(function (q) {
        var dx = q.sx - m.x, dy = q.sy - m.y;
        var d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = q; }
      });
      if (!best) return hideTip();
      hover = best.p;
      showTip(m, best.p);
    }
    function drawLegend(W) {
      var counts = Array.isArray(data.cluster_counts) ? data.cluster_counts.slice(0, 7) : [];
      if (!counts.length) return;
      var x = 14, y = 18;
      ctx.font = '11px JetBrains Mono, monospace';
      counts.forEach(function (r) {
        var k = Number(r.k);
        var identity = identities.get(k);
        var label = (k < 0 ? 'unclustered' : (identity ? identity.short : 'L' + k)) + ' ' + fmt(r.n || 0);
        if (x + ctx.measureText(label).width + 28 > W - 14) { x = 14; y += 18; }
        ctx.fillStyle = colorFor(k);
        ctx.globalAlpha = 0.9;
        ctx.beginPath(); ctx.arc(x + 5, y - 3, 4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#aab3bf';
        ctx.globalAlpha = 0.85;
        ctx.fillText(label, x + 14, y);
        x += ctx.measureText(label).width + 34;
      });
      ctx.globalAlpha = 1;
    }
    function setScatter(next) {
      if (!next) return;
      if (next.identities !== data.identities) identities = visualClusterIdentities(next);
      data = next;
    }
    function draw() {
      if (autoSpin) ay += 0.0028;
      var W = cv.clientWidth, H = cv.clientHeight;
      ctx.clearRect(0, 0, W, H);
      var cx = W * 0.5 + panX, cy = H * 0.5 + panY;
      var scale = Math.min(W, H) * 0.34 * zoom;
      ctx.strokeStyle = 'rgba(120,200,220,0.08)';
      ctx.lineWidth = 1;
      for (var ring = 1; ring <= 3; ring++) {
        ctx.beginPath(); ctx.arc(cx, cy, scale * ring / 3, 0, Math.PI * 2); ctx.stroke();
      }
      // axes
      var axes = [
        { p: { x: 1.1, y: 0, z: 0, k: -2 }, c: 'rgba(232,90,122,0.4)', l: 'PC1' },
        { p: { x: 0, y: 1.1, z: 0, k: -2 }, c: 'rgba(91,224,132,0.4)', l: 'PC2' },
        { p: { x: 0, y: 0, z: 1.1, k: -2 }, c: 'rgba(88,230,217,0.4)', l: 'PC3' },
      ];
      ctx.font = '10px JetBrains Mono, monospace';
      axes.forEach(function (a) {
        var e = project(a.p);
        ctx.strokeStyle = a.c; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + e.x * scale, cy - e.y * scale); ctx.stroke();
        ctx.fillStyle = a.c.replace('0.4', '0.85');
        ctx.fillText(a.l, cx + e.x * scale + 4, cy - e.y * scale - 2);
      });
      var pts = points().map(project);
      pts.sort(function (a, b) { return a.z - b.z; });
      lastDrawn = [];
      pts.forEach(function (q) {
        var px = cx + q.x * scale, py = cy - q.y * scale;
        var depth = (q.z + 1) / 2;
        ctx.fillStyle = colorFor(q.k);
        ctx.globalAlpha = 0.35 + depth * 0.55;
        var radius = (1.4 + depth * 3.2) * Math.min(1.8, Math.sqrt(zoom));
        ctx.beginPath(); ctx.arc(px, py, radius, 0, Math.PI * 2); ctx.fill();
        lastDrawn.push({ sx: px, sy: py, r: radius, p: q.p });
      });
      if (hover) {
        var h = project(hover);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colorFor(hover.k);
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(cx + h.x * scale, cy - h.y * scale, 8, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      drawLegend(W);
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    startReplay('scatter', data, function (next) { setScatter(next); hideTip(); });
    startVisualBuild('scatter', function () { return scatterBuild(data); }, function (next, complete) {
      building = !complete;
      if (building) pauseSpin();
      else resumeSpin();
      setScatter(next);
      hideTip();
    }, 'No recorded projection is available for this epoch.');
    function clampZoom(value) { return Math.max(0.35, Math.min(8, value)); }
    function gestureList() {
      return Object.keys(gesturePoints).map(function (key) { return gesturePoints[key]; });
    }
    function pauseSpin() {
      clearTimeout(spinTimer);
      autoSpin = false;
    }
    function resumeSpin() {
      clearTimeout(spinTimer);
      if (!building) spinTimer = setTimeout(function () { autoSpin = true; }, 1500);
    }
    function resetView() {
      zoom = 1; panX = 0; panY = 0; ax = 0.4; ay = -0.6;
      hideTip();
    }
    function startScatterPinch() {
      var pair = gestureList();
      if (pair.length < 2) return;
      pinch = {
        distance: Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) || 1,
        x: (pair[0].x + pair[1].x) / 2,
        y: (pair[0].y + pair[1].y) / 2,
        zoom: zoom,
        panX: panX,
        panY: panY
      };
    }
    cv.style.touchAction = 'none';
    if (!cv.hasAttribute('tabindex')) cv.setAttribute('tabindex', '0');
    cv.setAttribute('title', 'Drag to rotate; shift-drag to pan; wheel or pinch to zoom; double-click or press 0 to fit');
    cv.addEventListener('pointerdown', function (e) {
      pauseSpin(); hideTip();
      gesturePoints[e.pointerId] = {
        x: e.clientX, y: e.clientY,
        mode: (e.shiftKey || e.button === 1 || e.button === 2) ? 'pan' : 'rotate'
      };
      if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId);
      if (gestureList().length > 1) startScatterPinch();
    });
    cv.addEventListener('pointermove', function (e) {
      var point = gesturePoints[e.pointerId];
      if (!point) return updateHover(e);
      var oldX = point.x, oldY = point.y;
      point.x = e.clientX; point.y = e.clientY;
      var pair = gestureList();
      if (pair.length > 1) {
        if (!pinch) startScatterPinch();
        var centerX = (pair[0].x + pair[1].x) / 2;
        var centerY = (pair[0].y + pair[1].y) / 2;
        var distance = Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) || 1;
        var next = clampZoom(pinch.zoom * distance / pinch.distance);
        var ratio = next / pinch.zoom;
        var rect = cv.getBoundingClientRect();
        var baseCenterX = rect.left + cv.clientWidth / 2 + pinch.panX;
        var baseCenterY = rect.top + cv.clientHeight / 2 + pinch.panY;
        panX = centerX - rect.left - cv.clientWidth / 2 - (pinch.x - baseCenterX) * ratio;
        panY = centerY - rect.top - cv.clientHeight / 2 - (pinch.y - baseCenterY) * ratio;
        zoom = next;
      } else if (point.mode === 'pan') {
        panX += e.clientX - oldX; panY += e.clientY - oldY;
      } else {
        ay += (e.clientX - oldX) * 0.01; ax += (e.clientY - oldY) * 0.01;
      }
    });
    function endScatterPointer(e) {
      delete gesturePoints[e.pointerId];
      pinch = null;
      if (gestureList().length > 1) startScatterPinch();
      if (!gestureList().length) resumeSpin();
    }
    cv.addEventListener('pointerup', endScatterPointer);
    cv.addEventListener('pointercancel', endScatterPointer);
    cv.addEventListener('pointerleave', function () {
      if (!gestureList().length) hideTip();
    });
    cv.addEventListener('wheel', function (e) {
      e.preventDefault(); pauseSpin();
      var m = pointer(e);
      var old = zoom;
      var next = clampZoom(zoom * (e.deltaY < 0 ? 1.14 : 1 / 1.14));
      var centerX = cv.clientWidth / 2 + panX;
      var centerY = cv.clientHeight / 2 + panY;
      panX = m.x - cv.clientWidth / 2 - (m.x - centerX) * next / old;
      panY = m.y - cv.clientHeight / 2 - (m.y - centerY) * next / old;
      zoom = next; resumeSpin();
    }, { passive: false });
    cv.addEventListener('dblclick', function (e) { e.preventDefault(); resetView(); });
    cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    cv.addEventListener('keydown', function (e) {
      var handled = true;
      if (e.key === '0' || e.key === 'Home') resetView();
      else if (e.key === '+' || e.key === '=') zoom = clampZoom(zoom * 1.2);
      else if (e.key === '-' || e.key === '_') zoom = clampZoom(zoom / 1.2);
      else if (e.key === 'ArrowLeft') panX -= 24;
      else if (e.key === 'ArrowRight') panX += 24;
      else if (e.key === 'ArrowUp') panY -= 24;
      else if (e.key === 'ArrowDown') panY += 24;
      else handled = false;
      if (handled) { e.preventDefault(); pauseSpin(); resumeSpin(); }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && raf) { cancelAnimationFrame(raf); raf = null; }
      if (!document.hidden && !raf) raf = requestAnimationFrame(draw);
    });
  }

  function graphContents(data) {
    var nodes = Array.isArray(data.nodes) ? data.nodes.slice(0, 90) : [];
    var keep = new Set(nodes.map(function (node) { return node.id; }));
    var edges = (Array.isArray(data.edges) ? data.edges : [])
      .filter(function (edge) { return keep.has(edge.s) && keep.has(edge.o); }).slice(0, 350);
    return {nodes: nodes, edges: edges};
  }

  function graphBuild(data) {
    var graph = graphContents(data);
    if (!graph.nodes.length || !graph.nodes.every(function (node) {
      return Number.isFinite(node.x) && Number.isFinite(node.y);
    })) return null;
    var nodeSteps = Math.ceil(graph.nodes.length / 12);
    var edgeSteps = Math.ceil(graph.edges.length / 30);
    function frame(step) {
      return {
        nodes: Math.min(graph.nodes.length, step * 12),
        edges: Math.min(graph.edges.length, Math.max(0, step - nodeSteps) * 30)
      };
    }
    return {
      steps: nodeSteps + edgeSteps,
      describe: function (step) {
        var visible = frame(step);
        return 'Recorded layout · ' + visible.nodes + ' of ' + graph.nodes.length + ' nodes · ' +
          visible.edges + ' of ' + graph.edges.length + ' edges';
      },
      frame: frame
    };
  }

  // ── /graph — force layout, PageRank-sized nodes ─────────────────────────
  function startGraph() {
    var data = window.__GRAPH__;
    var svg = document.getElementById('g');
    if (!data || !svg) return;
    drawGraph(data);
    attachSvgViewport(svg, ensureVizTip(svg, 'graph-tip'));
    startReplay('graph', data, drawGraph);
    startVisualBuild('graph', function () { return graphBuild(data); }, function (visible) {
      drawGraph(data, visible);
    }, 'No recorded node positions are available for this epoch.');
  }

  function drawGraph(data, visible) {
    var svg = document.getElementById('g');
    if (!data || !svg) return;
    var W = 1100, H = 600;
    var palette = ['#58e6d9', '#a78bff', '#f0a050', '#5be084', '#e85a7a', '#7ab8ff', '#d8c060'];
    var pos = Object.create(null);
    var seed = 1;
    function rand() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    function shortLabel(s) {
      s = String(s || '');
      return s.length > 28 ? s.slice(0, 25) + '...' : s;
    }
    var graph = graphContents(data);
    var nodes = graph.nodes, edges = graph.edges;
    if (!nodes.length) {
      svg.innerHTML = '<text x="16" y="44" font-family="JetBrains Mono" font-size="12" fill="#aab3bf">graph data unavailable</text>';
      return;
    }
    nodes.forEach(function (n) {
      pos[n.id] = {
        x: n.x === undefined ? rand() * (W - 80) + 40 : Number(n.x),
        y: n.y === undefined ? rand() * (H - 80) + 40 : Number(n.y),
        vx: 0,
        vy: 0
      };
    });
    if (nodes.length && nodes[0].x === undefined) {
      var k = 90;
      for (var it = 0; it < 240; it++) {
        for (var i = 0; i < nodes.length; i++)
          for (var j = i + 1; j < nodes.length; j++) {
            var a = pos[nodes[i].id], b = pos[nodes[j].id];
            var dx = a.x - b.x, dy = a.y - b.y;
            var d = Math.sqrt(dx * dx + dy * dy) || 0.01;
            var f = (k * k) / d;
            a.vx += (dx / d) * f * 0.0006; a.vy += (dy / d) * f * 0.0006;
            b.vx -= (dx / d) * f * 0.0006; b.vy -= (dy / d) * f * 0.0006;
          }
        edges.forEach(function (e) {
          var a = pos[e.s], b = pos[e.o];
          if (!a || !b) return;
          var dx = b.x - a.x, dy = b.y - a.y;
          var d = Math.sqrt(dx * dx + dy * dy) || 0.01;
          var f = (d * d) / k;
          a.vx += (dx / d) * f * 0.001; a.vy += (dy / d) * f * 0.001;
          b.vx -= (dx / d) * f * 0.001; b.vy -= (dy / d) * f * 0.001;
        });
        nodes.forEach(function (n) {
          var p = pos[n.id];
          p.vx += (W / 2 - p.x) * 0.005; p.vy += (H / 2 - p.y) * 0.005;
          p.x += p.vx; p.y += p.vy;
          p.vx *= 0.85; p.vy *= 0.85;
          p.x = Math.max(40, Math.min(W - 40, p.x));
          p.y = Math.max(30, Math.min(H - 30, p.y));
        });
      }
    }
    var maxScore = Math.max.apply(null, nodes.map(function (n) { return Number(n.score || 0); }));
    maxScore = maxScore || 1;
    var maxWeight = Math.max.apply(null, edges.map(function (e) { return Math.log1p(Number(e.w || 0)); }));
    if (!isFinite(maxWeight) || maxWeight <= 0) maxWeight = 1;
    var parts = [];
    parts.push('<rect width="' + W + '" height="' + H + '" fill="#050810"/>');
    parts.push('<circle cx="550" cy="300" r="250" fill="none" stroke="rgba(120,200,220,0.06)"/>');
    parts.push('<circle cx="550" cy="300" r="410" fill="none" stroke="rgba(120,200,220,0.04)"/>');
    (visible ? edges.slice(0, visible.edges) : edges).forEach(function (e) {
      var a = pos[e.s], b = pos[e.o];
      if (!a || !b) return;
      var stroke = e.bridge ? '#f0a050' :
                   e.p === 'is_a' ? 'rgba(167,139,255,0.55)' :
                   e.p === 'uses' ? 'rgba(88,230,217,0.55)' :
                   'rgba(232,90,122,0.45)';
      var w = (e.bridge ? 1.2 : 0.5) + (Math.log1p(Number(e.w || 0)) / maxWeight) * 2.4;
      var tip = e.s + ' - ' + e.p + ' -> ' + e.o + '\nweight ' + Number(e.w || 0).toFixed(2) +
        (e.bridge ? '\nbridge edge' : '');
      parts.push('<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) +
                 '" x2="' + b.x.toFixed(1) + '" y2="' + b.y.toFixed(1) +
                 '" stroke="' + stroke + '" stroke-width="' + w.toFixed(2) +
                 '" stroke-linecap="round" data-tip="' + esc(tip) + '"><title>' +
                 esc(tip) + '</title></line>');
    });
    (visible ? nodes.slice(0, visible.nodes) : nodes).forEach(function (n) {
      var p = pos[n.id];
      var score = Number(n.score || 0);
      var r = 5 + Math.sqrt(score / maxScore) * 21;
      var comp = n.comp === undefined ? n.component : n.comp;
      var col = palette[(Number(comp || 0) % palette.length + palette.length) % palette.length];
      var label = Number(n.rank || 9999) <= 18 || nodes.length <= 32;
      var tip = n.id + '\nrank ' + n.rank + '\nscore ' + score.toFixed(4) +
        '\ncomponent ' + comp;
      parts.push('<g transform="translate(' + p.x.toFixed(1) + ',' + p.y.toFixed(1) + ')" data-tip="' + esc(tip) + '">' +
                 '<circle r="' + (r + 5).toFixed(1) + '" fill="' + col + '" fill-opacity="0.05"/>' +
                 '<circle r="' + r.toFixed(1) + '" fill="' + col + '" fill-opacity="0.18" stroke="' + col +
                 '" stroke-width="1.5" data-tip="' + esc(tip) + '"/>' +
                 (label ? '<text font-family="JetBrains Mono" font-size="9" fill="#e8ecf1" text-anchor="middle" dy="' +
                 (r + 13).toFixed(0) + '" style="paint-order:stroke;stroke:#050810;stroke-width:4px;stroke-linejoin:round">' +
                 esc(shortLabel(n.id)) + '</text>' : '') +
                 '<title>' + esc(tip) + '</title></g>');
    });
    svg.innerHTML = parts.join('');
  }

  // ── /heatmap ────────────────────────────────────────────────────────────
  var heatMode = 'matrix';
  var heatData = null;

  function heatBuild(data) {
    var labels = data.labels, hours = data.hourly_labels, sealed = data.M, seconds = data.bucket_sec;
    if (!Array.isArray(labels) || !labels.length || !Array.isArray(hours) || !hours.length ||
        hours.length !== data.bucket_count || !Number.isSafeInteger(seconds) || seconds <= 0 ||
        !Array.isArray(sealed) || sealed.length !== labels.length) return null;
    var size = labels.length, axis = new Map(), scale = 1;
    for (var i = 0; i < size; i++) {
      if (!Number.isSafeInteger(labels[i]) || axis.has(labels[i]) || !Array.isArray(sealed[i]) ||
          sealed[i].length !== size) return null;
      axis.set(labels[i], i);
      for (var j = 0; j < size; j++) {
        var value = sealed[i][j];
        if (!Number.isSafeInteger(value) || value < 0) return null;
        if (value > scale) scale = value;
      }
    }
    function emptyMatrix() { return labels.map(function () { return Array(size).fill(0); }); }
    var matrix = emptyMatrix(), indices = [], previousTime = -Infinity, at = hours.length;
    function apply(indexes, delta) {
      for (var a = 0; a < indexes.length; a++) {
        for (var b = a + 1; b < indexes.length; b++) {
          matrix[indexes[a]][indexes[b]] += delta;
          matrix[indexes[b]][indexes[a]] += delta;
        }
      }
    }
    for (var h = 0; h < hours.length; h++) {
      var hour = hours[h];
      if (!Array.isArray(hour) || hour.length !== 2 || !Number.isSafeInteger(hour[0]) ||
          hour[0] <= previousTime || hour[0] % seconds !== 0 || Math.abs(hour[0]) > 8640000000000 ||
          !Array.isArray(hour[1])) return null;
      var indexes = hour[1].map(function (label) { return axis.get(label); });
      if (indexes.includes(undefined) || new Set(indexes).size !== indexes.length) return null;
      apply(indexes, 1);
      indices.push(indexes);
      previousTime = hour[0];
    }
    if (matrix.some(function (row, i) {
      return row.some(function (value, j) { return value !== sealed[i][j]; });
    })) return null;
    return {
      steps: hours.length,
      describe: function (step) {
        var unit = seconds === 3600 ? 'hour' : 'window';
        if (!step) return 'Before the first source ' + unit;
        var labelCount = indices[step - 1].length;
        var time = new Date(hours[step - 1][0] * 1000).toISOString();
        return 'Source ' + unit + ' ' + step + ' of ' + hours.length + ' · ' +
          time.replace('T', ' ').replace('.000Z', ' UTC') + ' · ' +
          fmt(labelCount * (labelCount - 1) / 2) + ' pair increments';
      },
      frame: function (step) {
        if (step < at - step) { matrix = emptyMatrix(); at = 0; }
        if (hours.length - step < step - at) {
          matrix = sealed.map(function (row) { return row.slice(); });
          at = hours.length;
        }
        while (at < step) apply(indices[at++], 1);
        while (at > step) apply(indices[--at], -1);
        return step === hours.length ? data : {
          labels: labels, M: matrix, replayScale: scale,
          identities: data.identities, bucket_sec: seconds
        };
      }
    };
  }

  function startHeat() {
    var data = window.__HEAT__;
    var svg = document.getElementById('heat');
    if (!data || !svg) return;
    heatData = data;
    drawHeat(data);
    attachSvgViewport(svg, ensureVizTip(svg, 'heat-tip'));
    attachHeatIdentityControls(svg);
    syncHeatViewport(svg);
    startReplay('heatmap', data, drawHeat);
    startVisualBuild('heatmap', function () { return heatBuild(data); }, function (next) {
      drawHeat(next, true);
    }, 'This epoch has no verified hourly construction data. The sealed heatmap is shown.');
    var zoom = document.getElementById('heat-zoom');
    var output = document.getElementById('heat-zoom-output');
    if (zoom) zoom.addEventListener('input', function () {
      applyHeatZoom(Number(zoom.value || 100), output);
    });
    document.querySelectorAll('[data-heat-mode]').forEach(function (button) {
      button.addEventListener('click', function () {
        heatMode = button.getAttribute('data-heat-mode') || 'matrix';
        document.querySelectorAll('[data-heat-mode]').forEach(function (candidate) {
          candidate.setAttribute('aria-pressed',
            candidate.getAttribute('data-heat-mode') === heatMode ? 'true' : 'false');
        });
        drawHeat(heatData);
      });
    });
  }

  function applyHeatZoom(percent, output) {
    var svg = document.getElementById('heat');
    if (!svg) return;
    svg.style.width = '100%';
    svg.style.height = 'auto';
    if (svg._slViewport) svg._slViewport.setScale(percent / 100);
    if (output) output.textContent = percent + '%';
  }

  function syncHeatViewport(svg) {
    if (svg._slViewport) svg._slViewport.rebase(true);
    var zoom = document.getElementById('heat-zoom');
    applyHeatZoom(Number(zoom && zoom.value || 100), document.getElementById('heat-zoom-output'));
  }

  function heatIdentityControls(entry, tabbable) {
    if (!entry.concept) return '';
    return ' data-heat-concept="' + entry.concept + '" role="button" tabindex="' + (tabbable ? '0' : '-1') +
      '" aria-label="Inspect cluster ' + esc(entry.label) + '" aria-controls="heat-concept-' + entry.concept + '" style="cursor:pointer"';
  }

  function attachHeatIdentityControls(svg) {
    var press = null;
    function control(target) { return target && target.closest && target.closest('[data-heat-concept]'); }
    function inspect(target) {
      if (!target || !svg.contains(target)) return;
      var detail = document.getElementById('heat-concept-' + target.getAttribute('data-heat-concept'));
      if (!detail || !detail.hasAttribute('data-heat-identity')) return;
      detail.open = true;
      detail.scrollIntoView({block: 'nearest'});
      var summary = detail.querySelector('summary');
      if (summary) summary.focus({preventScroll: true});
    }
    function moved(e) { return Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5; }
    // The viewport captures pointers for panning, so retain the original hit target.
    svg.addEventListener('pointerdown', function (e) {
      var target = control(e.target);
      press = target && e.button === 0 && e.isPrimary !== false
        ? {target: target, id: e.pointerId, x: e.clientX, y: e.clientY} : null;
    });
    svg.addEventListener('pointermove', function (e) {
      if (press && press.id === e.pointerId && moved(e)) press = null;
    });
    svg.addEventListener('pointerup', function (e) {
      if (press && press.id === e.pointerId && !moved(e)) inspect(press.target);
      press = null;
    });
    svg.addEventListener('pointercancel', function () { press = null; });
    svg.addEventListener('keydown', function (e) {
      var target = control(e.target);
      if (target && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        inspect(target);
      }
    });
    svg.addEventListener('click', function (e) {
      if (e.detail === 0) inspect(control(e.target));
    });
  }

  function heatLabels(data, labels) {
    var identities = visualClusterIdentities(data);
    return labels.map(function (label) {
      var display = 'L' + label;
      var identity = identities.get(label);
      return identity ? {label: display, full: display + ' · ' + identity.full, concept: identity.concept}
        : {label: display, full: display};
    });
  }

  function heatWindowUnits(count, seconds) {
    if (!Number.isSafeInteger(seconds) || seconds <= 0) return '';
    return ' logical ' + (seconds === 3600 ? 'hour' : 'window') + (count === 1 ? '' : 's');
  }

  function drawHeat(data, preserveViewport) {
    // v5 note: drawHeat is reused by live heatmap and replay frames so the
    // current view and historical loop cannot drift apart visually.
    var svg = document.getElementById('heat');
    if (!data || !svg) return;
    var labels = Array.isArray(data.labels) ? data.labels : [];
    var M = Array.isArray(data.M) ? data.M : [];
    var n = labels.length;
    if (!n || M.length !== n) {
      svg.setAttribute('viewBox', '0 0 320 80');
      svg.innerHTML = '<text x="16" y="44" font-family="JetBrains Mono" font-size="12" fill="#aab3bf">heatmap data unavailable</text>';
      return;
    }
    for (var r0 = 0; r0 < n; r0++) {
      if (!Array.isArray(M[r0]) || M[r0].length !== n) {
        svg.setAttribute('viewBox', '0 0 320 80');
        svg.innerHTML = '<text x="16" y="44" font-family="JetBrains Mono" font-size="12" fill="#aab3bf">heatmap data unavailable</text>';
        return;
      }
    }
    heatData = data;
    var axis = heatLabels(data, labels);
    var hasConcepts = axis.some(function (entry) { return entry.concept; });
    svg.setAttribute('role', hasConcepts ? 'group' : 'img');
    var rebase = !preserveViewport || !svg._slViewport;
    if (heatMode === 'maze') {
      drawHeatMaze(axis, M, data.replayScale, data.bucket_sec, rebase);
      return;
    }
    var cell = n > 180 ? 8 : (n > 120 ? 10 : (n > 60 ? 14 : (n > 36 ? 20 : 36)));
    var pad = n > 120 ? 48 : (n > 60 ? 56 : 64);
    var labelStride = n > 200 ? 8 : (n > 140 ? 6 : (n > 90 ? 4 : (n > 60 ? 2 : 1)));
    var natural = pad + n * cell + 20;
    if (rebase) {
      svg.setAttribute('viewBox', '0 0 ' + natural + ' ' + natural);
      svg.setAttribute('data-natural-width', String(natural));
    }
    var max = data.replayScale || 0;
    if (!max) {
      for (var i = 0; i < n; i++) for (var j = 0; j < n; j++) {
        var mv = Number(M[i][j] || 0);
        if (mv > max) max = mv;
      }
    }
    if (max === 0) max = 1;
    var parts = [];
    for (var i2 = 0; i2 < n; i2++) {
      var entry = axis[i2];
      var labelText = esc(entry.label);
      var tipText = esc(entry.full);
      var title = entry.concept ? ' data-tip="' + tipText + '">' + labelText + '<title>' + tipText + '</title>' : '>' + labelText;
      if (i2 % labelStride === 0) {
        parts.push('<text x="' + (pad - 6) + '" y="' + (pad + i2 * cell + cell / 2 + 4) +
                   '" text-anchor="end" font-family="JetBrains Mono" font-size="9" fill="#aab3bf"' +
                   heatIdentityControls(entry, true) + title + '</text>');
        parts.push('<text x="' + (pad + i2 * cell + cell / 2) + '" y="' + (pad - 6) +
                   '" text-anchor="middle" font-family="JetBrains Mono" font-size="9" fill="#aab3bf"' +
                   heatIdentityControls(entry, false) + title + '</text>');
      }
    }
    for (var i3 = 0; i3 < n; i3++) for (var j3 = 0; j3 < n; j3++) {
      var v = Math.max(0, Number(M[i3][j3] || 0));
      var t = v / max;
      var fill = v === 0 ? '#0a0e14' : 'rgba(88,230,217,' + (0.08 + t * 0.85).toFixed(2) + ')';
      var tip = axis[i3].full + ' ↔ ' + axis[j3].full + '\nco-occurrence ' + v + heatWindowUnits(v, data.bucket_sec);
      parts.push('<rect x="' + (pad + j3 * cell) + '" y="' + (pad + i3 * cell) +
                 '" width="' + (cell - 2) + '" height="' + (cell - 2) +
                 '" fill="' + fill + '" data-tip="' + esc(tip) + '"><title>' + esc(tip) + '</title></rect>');
      if (t > 0.5 && cell >= 20) {
        parts.push('<text x="' + (pad + j3 * cell + cell / 2) + '" y="' + (pad + i3 * cell + cell / 2 + 4) +
                   '" text-anchor="middle" font-family="JetBrains Mono" font-size="9" font-weight="700" fill="#050810" pointer-events="none">' + v + '</text>');
      }
    }
    svg.innerHTML = parts.join('');
    if (rebase) syncHeatViewport(svg);
  }

  function drawHeatMaze(axis, M, replayScale, seconds, rebase) {
    var svg = document.getElementById('heat');
    var n = axis.length;
    var cols = Math.ceil(Math.sqrt(n));
    var rows = Math.ceil(n / cols);
    var cell = n > 180 ? 30 : (n > 100 ? 36 : 48);
    var pad = 36;
    var width = pad * 2 + cols * cell;
    var height = pad * 2 + rows * cell;
    var visited = new Array(n).fill(false);
    var best = new Array(n).fill(-1);
    var parent = new Array(n).fill(-1);
    best[0] = 0;
    for (var step = 0; step < n; step++) {
      var node = -1;
      for (var pick = 0; pick < n; pick++) {
        if (!visited[pick] && (node < 0 || best[pick] > best[node])) node = pick;
      }
      if (node < 0) break;
      visited[node] = true;
      for (var next = 0; next < n; next++) {
        var weight = Number(M[node][next] || 0);
        if (!visited[next] && weight > best[next]) {
          best[next] = weight;
          parent[next] = node;
        }
      }
    }
    function point(index) {
      var row = Math.floor(index / cols);
      var logical = index % cols;
      var col = row % 2 ? cols - logical - 1 : logical;
      return { x: pad + col * cell + cell / 2, y: pad + row * cell + cell / 2 };
    }
    var max = replayScale || Math.max.apply(null, best.concat([1]));
    var parts = [];
    for (var edge = 1; edge < n; edge++) {
      if (replayScale && best[edge] <= 0) continue;
      var predecessor = parent[edge] < 0 ? edge - 1 : parent[edge];
      var from = point(predecessor);
      var to = point(edge);
      var middle = (from.x + to.x) / 2;
      var cooccurrence = Math.max(0, Number(best[edge] || 0));
      var strength = cooccurrence / max;
      var tip = axis[predecessor].full + ' ↔ ' + axis[edge].full + '\nstrength ' +
        cooccurrence + heatWindowUnits(cooccurrence, seconds);
      parts.push('<path d="M' + from.x + ' ' + from.y + 'H' + middle +
                 'V' + to.y + 'H' + to.x + '" fill="none" stroke="' +
                 (strength > 0.5 ? '#58e6d9' : '#536070') +
                 '" stroke-width="' + (1.5 + strength * 4).toFixed(1) +
                 '" stroke-linecap="round" data-tip="' + esc(tip) + '"><title>' +
                 esc(tip) + '</title></path>');
    }
    var stride = n > 160 ? 8 : (n > 80 ? 4 : (n > 40 ? 2 : 1));
    for (var i = 0; i < n; i++) {
      var p = point(i);
      var entry = axis[i];
      var nodeTip = 'cluster ' + entry.full + '\nmaze node ' + (i + 1) + ' of ' + n;
      parts.push('<rect x="' + (p.x - cell * 0.28).toFixed(1) +
                 '" y="' + (p.y - cell * 0.28).toFixed(1) +
                 '" width="' + (cell * 0.56).toFixed(1) +
                 '" height="' + (cell * 0.56).toFixed(1) +
                 '" rx="2" fill="#111923" stroke="' +
                 (i === 0 ? '#5be084' : (i === n - 1 ? '#f0a050' : '#58e6d9')) +
                 '" data-tip="' + esc(nodeTip) + '"' + heatIdentityControls(entry, true) +
                 '><title>' + esc(nodeTip) + '</title></rect>');
      if (i % stride === 0) {
        parts.push('<text x="' + p.x + '" y="' + (p.y + 3) +
                   '" text-anchor="middle" font-family="JetBrains Mono" font-size="8" fill="#e8ecf1" pointer-events="none">' +
                   esc(entry.label) + '</text>');
      }
    }
    svg.innerHTML = parts.join('');
    if (rebase) {
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      svg.setAttribute('data-natural-width', String(width));
      syncHeatViewport(svg);
    }
  }

  // ── /monitor ────────────────────────────────────────────────────────────
  function startMonitor() {
    var data = window.__MONITOR__;
    if (!data || !document.getElementById('monitor-state')) return;
    renderMonitor(data);
    var replayBox = document.querySelector('[data-replay="ingestion"]');
    startReplay(replayBox ? 'ingestion' : 'monitor', data, renderMonitor);
  }

  function renderMonitor(data) {
    drawTimeSeries('monitor-queue', data.queue && data.queue.series || [], [
      { key: 'active', label: 'active', color: '#58e6d9' },
      { key: 'incoming', label: 'incoming', color: '#a78bff' },
      { key: 'processed', label: 'processed', color: '#5be084' }
    ]);
    var qc = data.queue && data.queue.counts || {};
    setMonitorMeta('queue', ['queued ' + fmt(qc.queued || 0), 'done ' + fmt(qc.done || 0),
      'published ' + fmt(qc.published || 0), 'failed ' + fmt(qc.failed || 0)]);
    renderController(data.controller || {}, data.pipeline_policy || {});
    drawBars('monitor-waterfall', data.waterfall || [], 'stage', 'n', '#58e6d9');
    setMonitorMeta('waterfall', (data.waterfall || []).slice(-3).map(function (r) {
      return r.stage + ' ' + fmt(r.n || 0);
    }));
    drawTimeSeries('monitor-velocity', data.velocity || [], [
      { key: 'api', label: 'api', color: '#a78bff' },
      { key: 'ingested', label: 'ingested', color: '#5be084' }
    ]);
    setMonitorMeta('velocity', ['api ' + fmt(sumRows(data.velocity || [], 'api')),
      'ingested ' + fmt(sumRows(data.velocity || [], 'ingested'))]);
    drawTimeSeries('monitor-drift', data.drift && data.drift.series || [], [
      { key: 'avg', label: 'avg', color: '#58e6d9' },
      { key: 'max', label: 'max', color: '#f0a050' }
    ]);
    var driftLast = lastRow(data.drift && data.drift.series || []);
    setMonitorMeta('drift', ['labels ' + fmt(driftLast.labels || 0),
      'avg ' + Number(driftLast.avg || 0).toFixed(3), 'max ' + Number(driftLast.max || 0).toFixed(3)]);
    drawBars('monitor-rules', data.rules && data.rules.score_bins || [], 'label', 'n', '#a78bff');
    setMonitorMeta('rules', ['rules ' + fmt(data.rules && data.rules.rules || 0),
      'beliefs ' + fmt(data.rules && data.rules.beliefs || 0)]);
    drawTimeSeries('monitor-bridges', data.bridges && data.bridges.series || [], [
      { key: 'entities', label: 'entities', color: '#58e6d9' },
      { key: 'components', label: 'components', color: '#a78bff' },
      { key: 'bridges', label: 'bridges', color: '#f0a050' }
    ]);
    var bridgeLast = lastRow(data.bridges && data.bridges.series || []);
    setMonitorMeta('bridges', ['entities ' + fmt(bridgeLast.entities || 0),
      'components ' + fmt(bridgeLast.components || 0), 'bridges ' + fmt(bridgeLast.bridges || 0)]);
    renderMonitorTables(data);
  }

  function renderController(controller, pipeline) {
    var root = document.querySelector('[data-controller-state]');
    if (!root) return;
    var eta = controller.estimated_minutes_to_zero;
    var rows = [
      ['selected', fmt(controller.limit || 0)],
      ['required', fmt(controller.required_limit || 0)],
      ['keep up', fmt(controller.keep_up_cap || 0)],
      ['surplus', fmt(controller.surplus_cap || 0)],
      ['horizon', controller.horizon_mode || 'unknown'],
      ['learning catch-up estimate', eta === null || eta === undefined ? 'insufficient observed learning surplus' : fmt(eta) + ' min'],
      ['observed learning surplus', controller.net_revisions_per_minute == null ? 'unmeasured' : Number(controller.net_revisions_per_minute).toFixed(2) + ' revisions/min'],
      ['learning backlog', controller.learning_backlog == null ? 'unknown' : fmt(controller.learning_backlog)],
      ['unresolved legacy admissions', controller.unresolved_legacy_admissions == null ? 'unknown' : fmt(controller.unresolved_legacy_admissions)],
      ['oldest unresolved source interval', controller.oldest_unresolved_source_interval ? controller.oldest_unresolved_source_interval.source_name + ': ' + (controller.oldest_unresolved_source_interval.since_ts || 'open start') + ' → ' + (controller.oldest_unresolved_source_interval.until_ts || 'open end') : 'none recorded'],
      ['path to zero', controller.has_path_to_zero ? 'observed surplus at current rates' : 'not established']
    ];
    if (pipeline.decision) {
      var decision = pipeline.decision, observed = decision.observed || {};
      var outcomes = pipeline.outcomes || {}, settings = pipeline.settings || {};
      var readable = function (value) { return String(value || 'unknown').replace(/_/g, ' '); };
      rows.unshift(
        ['operating mode', readable(decision.mode)],
        ['limiting condition', readable(decision.reason)],
        ['effective activation limit', outcomes.effective_activation_limit == null ? 'unmeasured' : fmt(outcomes.effective_activation_limit)],
        ['collection interval', settings.collection_interval_minutes == null ? 'unmeasured' : fmt(settings.collection_interval_minutes) + ' min'],
        ['last activation', outcomes.activation_deferred ? readable(outcomes.activation_deferred) :
          (outcomes.activated == null ? 'unmeasured' : fmt(outcomes.activated) + ' revisions')],
        ['observed intake and activation', observed.window_minutes == null ? 'unmeasured' :
          fmt(observed.arrivals) + ' queued and ' + fmt(observed.activated) + ' activated in ' + fmt(observed.window_minutes) + ' min'],
        ['policy observed', pipeline.finished_at || 'unmeasured']
      );
      if (decision.staging_limit_bytes) {
        rows.unshift(['Bloom staging', Math.round(decision.staging_used_bytes * 100 / decision.staging_limit_bytes) + '% used']);
      }
    }
    if (pipeline.publisher && pipeline.publisher.status) {
      var publisher = pipeline.publisher;
      var note = String(publisher.status).replace(/-/g, ' ');
      if (publisher.pages_confirmed) note += ' · verified on Pages';
      if (publisher.scratch_sampled_peak_bytes != null) {
        note += ' · ' + Math.round(publisher.scratch_sampled_peak_bytes / 1048576) + ' MiB scratch';
      }
      rows.push(['public publisher', note]);
    }
    root.innerHTML = rows.map(function (row) {
      return '<dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd>';
    }).join('');
  }

  function startStorage() {
    var data = window.__STORAGE__;
    if (!data || !document.getElementById('storage-state')) return;
    startReplay('storage', data, renderStorage);
  }

  function renderStorage(data) {
    var root = document.getElementById('storage-state');
    if (!root) return;
    var active = data.active_counts || {};
    var activeArchive = data.active_archive || {};
    var queue = data.queue_counts || {};
    var archives = data.archive_manifest || [];
    var rows = archives.map(function (r) {
      return '<tr><td>' + esc(r.year || '') + '</td><td>' + fmt(r.item_count || 0) +
        '</td><td>' + fmt(r.embedding_count || 0) + '</td><td>' +
        esc(r.restore_status || '') + '</td></tr>';
    }).join('');
    root.innerHTML =
      '<div class="cards"><div class="card"><h3>active corpus</h3><dl class="kv">' +
      '<dt>items</dt><dd>' + fmt(active.items || 0) + '</dd>' +
      '<dt>embeddings</dt><dd>' + fmt(active.embeddings || 0) + '</dd>' +
      '<dt>archived items</dt><dd>' + fmt(data.archived_items || 0) + '</dd>' +
      '<dt>archive cells</dt><dd>' + fmt(activeArchive.cell_count || 0) + '</dd>' +
      '<dt>queued</dt><dd>' + fmt(queue.queued || 0) + '</dd></dl></div>' +
      '<div class="card"><h3>storage</h3><dl class="kv">' +
      '<dt>database</dt><dd>' + fmtBytes(data.db_bytes || 0) + '</dd>' +
      '<dt>physical free</dt><dd>' + fmtBytes(data.disk_free_bytes || 0) + '</dd>' +
      '<dt>SQLite reusable</dt><dd>' + fmtBytes(data.sqlite_reusable_bytes || 0) + '</dd>' +
      '<dt>effective free</dt><dd>' + fmtBytes(data.effective_free_bytes == null ? data.disk_free_bytes : data.effective_free_bytes) + '</dd>' +
      '<dt>effective used</dt><dd>' + pct(data.effective_used_ratio == null ? data.disk_used_ratio : data.effective_used_ratio) + '</dd></dl></div></div>' +
      '<div class="card table-card"><h3>corpus archives</h3>' +
      (rows ? table(['year', 'items', 'embeddings', 'restore'], rows) :
        '<p class="muted">no corpus archives yet</p>') + '</div>';
  }

  function fmtBytes(n) {
    var value = Number(n || 0), units = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
    return (i ? value.toFixed(2) : Math.round(value)) + ' ' + units[i];
  }

  function setMonitorMeta(key, parts) {
    var root = document.querySelector('[data-monitor-meta-' + key + ']');
    if (!root) return;
    root.innerHTML = (parts || []).map(function (p) { return '<span>' + esc(p) + '</span>'; }).join('');
  }

  function sumRows(rows, key) {
    return (rows || []).reduce(function (a, r) { return a + Number(r[key] || 0); }, 0);
  }

  function lastRow(rows) {
    return rows && rows.length ? rows[rows.length - 1] : {};
  }

  function canvasCtx(id) {
    var cv = document.getElementById(id);
    if (!cv) return null;
    var ctx = cv.getContext('2d');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var r = cv.getBoundingClientRect();
    cv.width = Math.max(1, Math.floor(r.width * dpr));
    cv.height = Math.max(1, Math.floor(r.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { cv: cv, ctx: ctx, W: r.width, H: r.height };
  }

  function chartFrame(ctx, W, H, titleMax) {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#050810';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(120,200,220,0.08)';
    ctx.lineWidth = 1;
    for (var i = 1; i <= 4; i++) {
      var y = 22 + (H - 48) * i / 4;
      ctx.beginPath(); ctx.moveTo(42, y); ctx.lineTo(W - 16, y); ctx.stroke();
    }
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.fillStyle = '#6b7684';
    ctx.fillText(fmt(titleMax || 0), 8, 28);
    ctx.fillText('0', 26, H - 22);
  }

  function drawLegend(ctx, fields, x, y) {
    ctx.font = '10px JetBrains Mono, monospace';
    fields.forEach(function (f) {
      ctx.fillStyle = f.color;
      ctx.fillRect(x, y - 7, 8, 8);
      ctx.fillStyle = '#aab3bf';
      ctx.fillText(f.label, x + 12, y);
      x += ctx.measureText(f.label).width + 32;
    });
  }

  function drawTimeSeries(id, rows, fields) {
    var c = canvasCtx(id);
    if (!c) return;
    var ctx = c.ctx, W = c.W, H = c.H;
    rows = Array.isArray(rows) ? rows : [];
    var max = 0;
    rows.forEach(function (r) {
      fields.forEach(function (f) { max = Math.max(max, Number(r[f.key] || 0)); });
    });
    max = max || 1;
    chartFrame(ctx, W, H, max);
    var left = 42, right = W - 16, top = 22, bottom = H - 28;
    fields.forEach(function (f) {
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      rows.forEach(function (r, i) {
        var x = left + (right - left) * (rows.length <= 1 ? 0 : i / (rows.length - 1));
        var y = bottom - (bottom - top) * (Number(r[f.key] || 0) / max);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
    drawLegend(ctx, fields, 48, 14);
    if (rows.length) {
      ctx.fillStyle = '#6b7684';
      ctx.font = '10px JetBrains Mono, monospace';
      ctx.fillText(rows[0].t || '', left, H - 8);
      var last = rows[rows.length - 1].t || '';
      ctx.fillText(last, Math.max(left, right - ctx.measureText(last).width), H - 8);
    }
  }

  function drawBars(id, rows, labelKey, valueKey, color) {
    var c = canvasCtx(id);
    if (!c) return;
    var ctx = c.ctx, W = c.W, H = c.H;
    rows = Array.isArray(rows) ? rows : [];
    var max = rows.reduce(function (m, r) { return Math.max(m, Number(r[valueKey] || 0)); }, 0) || 1;
    chartFrame(ctx, W, H, max);
    var left = 42, right = W - 16, bottom = H - 34, top = 24;
    var gap = 8, bw = Math.max(6, ((right - left) - gap * Math.max(0, rows.length - 1)) / Math.max(1, rows.length));
    ctx.font = '10px JetBrains Mono, monospace';
    rows.forEach(function (r, i) {
      var v = Number(r[valueKey] || 0);
      var h = (bottom - top) * (v / max);
      var x = left + i * (bw + gap);
      var y = bottom - h;
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.82;
      ctx.fillRect(x, y, bw, h);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#aab3bf';
      var label = String(r[labelKey] || '');
      if (label.length > 10) label = label.slice(0, 9);
      ctx.save();
      ctx.translate(x + bw / 2, H - 8);
      ctx.rotate(-Math.PI / 8);
      ctx.textAlign = 'center';
      ctx.fillText(label, 0, 0);
      ctx.restore();
    });
  }

  function renderMonitorTables(data) {
    var root = document.getElementById('monitor-runs');
    if (!root) return;
    var stageNames = new Map([['ingest', 'Queue intake'], ['embed', 'Embedding'],
      ['pattern_mine', 'Learning']]);
    var runs = (data.recent_runs || []).map(function (r) {
      var recorded = r.exit_code != null;
      var ok = recorded && Number(r.exit_code) === 0;
      var result = recorded ? (ok ? 'Succeeded' : 'Failed') : 'No result recorded';
      var tone = recorded ? (ok ? 'ok' : 'bad') : 'warn';
      return '<tr><td>' + esc(r.id) + '</td><td>' + esc(stageNames.get(r.stage) || r.stage) + '</td><td>' +
        esc(r.started_at || '') + '</td><td class="exit-cell"><span class="tag ' + tone + '">' +
        result + '</span></td></tr>';
    }).join('');
    var topRules = ((data.rules && data.rules.top) || []).map(function (r) {
      return '<tr><td>' + esc((r.a || []).join(' & ')) + '</td><td>' +
        esc((r.c || []).join(' & ')) + '</td><td>' + Number(r.score || 0).toFixed(2) +
        '</td><td>' + fmt(r.support || 0) + '/' + fmt(r.antecedent || 0) + '</td></tr>';
    }).join('');
    var drift = ((data.drift && data.drift.top) || []).map(function (r) {
      return '<tr><td><code>L' + esc(r.label) + '</code></td><td>' +
        Number(r.drift || 0).toFixed(3) + '</td><td>' + fmt(r.size || 0) + '</td></tr>';
    }).join('');
    var bridges = ((data.bridges && data.bridges.top) || []).map(function (r) {
      return '<tr><td>' + esc(r.subj || '') + '</td><td>' + esc(r.obj || '') + '</td></tr>';
    }).join('');
    root.innerHTML =
      '<div class="cards"><div class="table-card">' + table(['run', 'stage', 'started', 'result'], runs) +
      '</div><div class="table-card">' + table(['if', 'then', 'score', 'evidence'], topRules) +
      '</div><div class="table-card">' + table(['cluster', 'drift', 'size'], drift) +
      '</div><div class="table-card">' + table(['bridge from', 'bridge to'], bridges) + '</div></div>';
  }

  function startReplay(kind, liveData, render) {
    // v5 note: replay is opt-in per view. It fetches compact history frames
    // and never mutates live dashboard data.
    var box = document.querySelector('[data-replay="' + kind + '"]');
    if (!box) return;
    var btnLive = box.querySelector('[data-replay-live]');
    var btnPlay = box.querySelector('[data-replay-play]');
    var scrub = box.querySelector('[data-replay-scrub]');
    var speed = box.querySelector('[data-replay-speed]');
    var status = box.querySelector('[data-replay-status]');
    var liveUrl = box.getAttribute('data-replay-live-url') || ('/' + kind);
    var replayBase = box.getAttribute('data-replay-base-url') || ('/' + kind + '?replay=1&run_id=');
    var currentRun = box.getAttribute('data-replay-current-run');
    var staticMode = window.location.pathname.indexOf('/pages/') !== -1;
    var frames = [], timer = null, idx = 0;
    // inReplay tracks whether the URL is already on a replay state. First
    // transition between live and replay uses pushState so the back button
    // works; subsequent same-mode updates use replaceState so the slider
    // doesn't spam the history stack.
    var inReplay = window.location.search.indexOf('replay=1') !== -1;
    function setStatus(s) { if (status) status.textContent = s; }
    function stop() {
      if (timer) clearInterval(timer);
      timer = null;
      if (btnPlay) btnPlay.textContent = 'play';
    }
    function tick() {
      timer = setInterval(function () {
        showFrame(idx);
        idx = (idx + 1) % frames.length;
      }, Number(speed && speed.value || 1200));
    }
    function showFrame(i) {
      if (!frames.length) return;
      idx = Math.max(0, Math.min(frames.length - 1, i));
      if (scrub) scrub.value = String(idx);
      var f = frames[idx];
      if (staticMode && f.payload) {
        render(f.payload);
        setStatus('batch ' + f.run_id + ' · ' + f.ts);
        if (window.history) {
          window.history.replaceState(null, '', window.location.pathname +
            '?replay=1&run_id=' + encodeURIComponent(f.run_id));
          inReplay = true;
        }
        return;
      }
      fetch('/history/frame?kind=' + encodeURIComponent(kind) + '&run_id=' + encodeURIComponent(f.run_id))
        .then(function (r) {
          // 410 Gone: frame was archived/pruned. Skip ahead instead of stopping.
          if (r.status === 410) {
            setStatus('frame ' + f.run_id + ' gone — skipping');
            idx = (idx + 1) % frames.length;
            return null;
          }
          return r.json();
        })
        .then(function (j) {
          if (!j || !j.payload) return;
          render(j.payload);
          setStatus('run ' + j.run_id + ' · ' + j.ts);
          if (window.history) {
            var url = replayBase + j.run_id;
            if (inReplay) {
              window.history.replaceState(null, '', url);
            } else {
              window.history.pushState(null, '', url);
              inReplay = true;
            }
          }
        })
        .catch(function () { setStatus('replay fetch failed'); stop(); });
    }
    function acceptFrames(nextFrames) {
        frames = nextFrames.slice().reverse();
        if (currentRun) {
          frames.forEach(function (f, i) { if (String(f.run_id) === String(currentRun)) idx = i; });
        } else {
          idx = Math.max(frames.length - 1, 0);
        }
        if (scrub) {
          scrub.max = String(Math.max(frames.length - 1, 0));
          scrub.value = String(idx);
        }
        if (!frames.length) setStatus('no frames yet');
    }
    if (staticMode) {
      Promise.all(['../state/previous.json', '../state/latest.json'].map(function (url) {
        return fetch(url, { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; });
      })).then(function (states) {
        var next = [];
        states.forEach(function (state) {
          if (!state) return;
          (state.views || []).forEach(function (view) {
            if (view.kind === kind) {
              next.push({ run_id: state.batchId, ts: view.ts || state.generatedAt, payload: view.data });
            }
          });
        });
        acceptFrames(next);
      });
    } else {
      fetch('/history/frames?kind=' + encodeURIComponent(kind))
        .then(function (r) { return r.json(); })
        .then(function (j) { acceptFrames(j.frames || []); })
        .catch(function () { setStatus('history unavailable'); });
    }
    if (btnLive) btnLive.addEventListener('click', function () {
      stop();
      if (staticMode) {
        render(liveData);
        setStatus('live');
        if (window.history) window.history.pushState(null, '', window.location.pathname);
        inReplay = false;
        return;
      }
      if (window.location.search.indexOf('replay=1') !== -1) {
        window.location.href = liveUrl;
        return;
      }
      render(liveData);
      setStatus('live');
      if (window.history) {
        if (inReplay) {
          window.history.pushState(null, '', liveUrl);
          inReplay = false;
        } else {
          window.history.replaceState(null, '', liveUrl);
        }
      }
    });
    if (scrub) scrub.addEventListener('input', function () {
      stop();
      showFrame(Number(scrub.value || 0));
    });
    if (btnPlay) btnPlay.addEventListener('click', function () {
      if (!frames.length) return;
      if (timer) { stop(); return; }
      btnPlay.textContent = 'pause';
      tick();
    });
    if (speed) speed.addEventListener('change', function () {
      // Restart the interval directly rather than re-entering the play handler
      // via btnPlay.click() — that round-trip can leak a second interval if
      // the click event is buffered while clearInterval is in flight.
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      tick();
    });
  }

  function fmt(n) { return Number(n || 0).toLocaleString(); }
  function pct(n) { return (Number(n || 0) * 100).toFixed(1) + '%'; }
  function miniLine(values, color) {
    values = (values || []).slice(-80);
    if (!values.length) values = [0];
    var w = 320, h = 92, pad = 10;
    var max = values.reduce(function (m, v) { return Math.max(m, Number(v || 0)); }, 0) || 1;
    var pts = values.map(function (v, i) {
      var x = pad + (w - pad * 2) * (values.length <= 1 ? 0 : i / (values.length - 1));
      var y = h - pad - ((Number(v || 0) / max) * (h - pad * 2));
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    return '<svg class="mini-chart" viewBox="0 0 ' + w + ' ' + h + '" role="img">' +
      '<polyline points="' + pts + '" fill="none" stroke="' + color +
      '" stroke-width="2" vector-effect="non-scaling-stroke"/>' +
      '<line x1="' + pad + '" y1="' + (h - pad) + '" x2="' + (w - pad) +
      '" y2="' + (h - pad) + '" stroke="#3a4554" stroke-width="1"/></svg>';
  }
  function table(headers, rows) {
    return '<table><tr>' + headers.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
           '</tr>' + rows + '</table>';
  }

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  }); }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else { boot(); }

  // 0.9.29: the age of the seal on the page. It grows without a publication, so a stop shows within the hour.
  function startSealAge() {
    var el = document.querySelector('[data-seal-age]');
    var sealed = el ? Date.parse(el.getAttribute('data-seal-age')) : NaN;
    if (isNaN(sealed) || new URLSearchParams(window.location.search || '').get('replay') === '1') return;
    function show() {
      var minutes = Math.max(0, Math.floor((Date.now() - sealed) / 60000));
      var late = minutes >= 60;
      el.textContent = 'Sealed ' + (late ? Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min' : minutes + ' min') +
        ' ago.' + (late ? ' No seal for over an hour: learning may have stopped.' : '');
      el.className = late ? 'tag warn' : 'viz-meta';
    }
    show();
    setInterval(show, 60000);
  }

  function boot() {
    startSealAge();
    startAutoRefresh();
    startSse();
    startSearch();
    startOverview();
    startSources();
    startSimpleTables();
    startScatter();
    startGraph();
    startHeat();
    startMonitor();
    startStorage();
  }
})();
