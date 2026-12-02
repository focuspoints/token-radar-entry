// Token Launch Radar — offline client dashboard renderer.
// Reads window.RADAR_DATA emitted by main.ts into ../data.js (no network calls).

(function initRadarDashboard() {
  'use strict';

  const data = window.RADAR_DATA;
  if (!data || !Array.isArray(data.rows)) {
    document.body.innerHTML = '<div style="padding:32px;font-family:sans-serif;color:#eef4fb">Missing ../data.js payload. Run main.ts first.</div>';
    return;
  }

  const state = {
    view: 'board',
    cohort: 'all',
    search: '',
    category: 'all',
    chain: 'all',
    sortField: 'rank',
    sortDir: 'asc',
    selectedSlug: null,
  };

  const rowsBySlug = new Map(data.rows.map((r) => [r.slug, r]));
  const maxImplied = data.rows.reduce((m, r) => Math.max(m, r.implied_value_usd), 1);

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatUsd(n) {
    if (!Number.isFinite(n)) return '$0';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function formatPct(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
    const sign = n > 0 ? '+' : '';
    return sign + n.toFixed(1) + '%';
  }

  function formatAge(days, imputed) {
    if (days >= 365) {
      const yrs = (days / 365).toFixed(1);
      return yrs + 'y' + (imputed ? '*' : '');
    }
    return days + 'd' + (imputed ? '*' : '');
  }

  function cohortBadgeHtml(row) {
    if (row.on_watchlist) return '<span class="badge badge-emerald">WATCHLIST</span>';
    if (row.cohort === 'ecosystem') return '<span class="badge badge-amber">ECOSYSTEM</span>';
    return '<span class="badge badge-cyan">EARLY &lt;$50M</span>';
  }

  function renderHeaderAndKpis() {
    document.getElementById('meta-asof').textContent = data.as_of;
    const u = data.universe;
    document.getElementById('universe-funnel').innerHTML =
      '<span><strong>' + u.snapshot_total + '</strong> snapshot</span>' +
      '<span class="funnel-sep">/</span>' +
      '<span><strong>' + u.live_token_separated + '</strong> live separated</span>' +
      '<span class="funnel-sep">/</span>' +
      '<span><strong>' + u.excluded_non_farmable + '</strong> wrapped/CEX off</span>' +
      '<span class="funnel-sep">/</span>' +
      '<span><strong>' + u.ranked_total + '</strong> pre-token ranked</span>';

    const s = data.summary;
    const kpiHtml = [
      {
        label: 'Implied Pre-Token Value',
        val: formatUsd(s.total_implied_value_usd),
        cls: 'is-emerald',
        sub: 'Watchlist ' + formatUsd(s.watchlist_implied_value_usd) + ' · Early ' + formatUsd(s.early_implied_value_usd),
      },
      {
        label: 'Watchlist & Early Coverage',
        val: u.watchlist_total + ' / ' + u.watchlist_total + ' (100%)',
        cls: '',
        sub: '+' + u.early_total + ' below-floor early · +' + u.ecosystem_total + ' ecosystem',
      },
      {
        label: 'Tracked Pre-Token TVL',
        val: formatUsd(s.total_ranked_tvl_usd),
        cls: '',
        sub: s.positive_7d_count + ' of ' + u.ranked_total + ' growing 7d · ' + u.live_with_mcap + ' live peers calibrated',
      },
      {
        label: 'Empirical Live Median',
        val: data.global_live_median_multiple.toFixed(2) + 'x TVL',
        cls: '',
        sub: 'Shrunk per category (k=' + data.params.shrinkage_prior_peers + ') · median age ' + data.median_pre_token_age_days + 'd',
      },
    ]
      .map(
        (k) =>
          '<div class="kpi-card">' +
          '<div class="kpi-label">' + esc(k.label) + '</div>' +
          '<div class="kpi-val ' + k.cls + '">' + esc(k.val) + '</div>' +
          '<div class="kpi-sub">' + esc(k.sub) + '</div>' +
          '</div>',
      )
      .join('');

    document.getElementById('kpi-cards').innerHTML = kpiHtml;
  }

  function renderFormulaBanner() {
    const p = data.params;
    document.getElementById('formula-banner').innerHTML =
      '<div class="formula-eq">' +
      '<span>Implied Value</span> = TVL &times; CategoryMult<sub>live</sub> &times; Momentum(7d) &times; Maturity(age) &times; MultiChain' +
      '</div>' +
      '<div class="formula-desc">' +
      'Zero hardcoded names: category multiples calibrated via empirical Bayes (k=' + p.shrinkage_prior_peers +
      ' prior peers at ' + data.global_live_median_multiple.toFixed(2) + 'x global live median), ' +
      '7d momentum tanh-bounded [' + (1 - p.momentum_amplitude).toFixed(2) + 'x–' + (1 + p.momentum_amplitude).toFixed(2) + 'x], ' +
      'tokenless age [' + p.maturity_floor.toFixed(2) + 'x–' + (p.maturity_floor + p.maturity_span).toFixed(2) + 'x].' +
      '</div>';
  }

  function renderRadarScope(filteredRows) {
    const container = document.getElementById('radar-scope');
    const W = 420;
    const H = 116;
    const padL = 34;
    const padR = 14;
    const padT = 10;
    const padB = 20;

    const minLogTvl = Math.log10(5_000_000);
    const maxLogTvl = Math.log10(3_500_000_000);
    const minLogVal = Math.log10(500_000);
    const maxLogVal = Math.log10(Math.max(maxImplied * 1.25, 1_500_000_000));

    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xOf = (tvl) => padL + ((Math.log10(Math.max(tvl, 5_000_000)) - minLogTvl) / (maxLogTvl - minLogTvl)) * plotW;
    const yOf = (val) => padT + (1 - (Math.log10(Math.max(val, 500_000)) - minLogVal) / (maxLogVal - minLogVal)) * plotH;

    const floorX = xOf(data.floor_usd);
    const gridLines = [10e6, 50e6, 250e6, 1e9].map((v) => {
      const gx = xOf(v).toFixed(1);
      const lbl = v >= 1e9 ? '$1B' : '$' + v / 1e6 + 'M';
      return (
        '<line x1="' + gx + '" y1="' + padT + '" x2="' + gx + '" y2="' + (H - padB) + '" stroke="#1c2a42" stroke-dasharray="2 3"/>' +
        '<text x="' + gx + '" y="' + (H - 5) + '" fill="#667b99" font-size="9" text-anchor="middle" font-family="monospace">' + lbl + '</text>'
      );
    });

    const blips = filteredRows
      .slice()
      .reverse()
      .map((r) => {
        const cx = xOf(r.tvl_usd).toFixed(1);
        const cy = yOf(r.implied_value_usd).toFixed(1);
        const fill = r.on_watchlist ? '#22d3a8' : r.cohort === 'ecosystem' ? '#f59e0b' : '#38bdf8';
        const rad = r.rank <= 10 ? 4.2 : r.on_watchlist ? 3.2 : 2.3;
        const opacity = r.on_watchlist ? '0.92' : '0.68';
        return (
          '<circle class="scope-blip" data-slug="' + esc(r.slug) + '" cx="' + cx + '" cy="' + cy + '" r="' + rad + '" fill="' + fill + '" fill-opacity="' + opacity + '" stroke="#070b12" stroke-width="0.7">' +
          '<title>#' + r.rank + ' ' + esc(r.name) + ' · TVL ' + formatUsd(r.tvl_usd) + ' · Implied ' + formatUsd(r.implied_value_usd) + '</title>' +
          '</circle>'
        );
      })
      .join('');

    const svg =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      gridLines.join('') +
      '<line x1="' + floorX.toFixed(1) + '" y1="' + padT + '" x2="' + floorX.toFixed(1) + '" y2="' + (H - padB) + '" stroke="#22d3a8" stroke-opacity="0.45" stroke-dasharray="3 2"/>' +
      '<text x="' + (floorX + 4).toFixed(1) + '" y="' + (padT + 9) + '" fill="#22d3a8" font-size="8.5" font-family="monospace">$50M floor</text>' +
      '<text x="4" y="' + (padT + 8) + '" fill="#667b99" font-size="8.5" font-family="monospace">Implied</text>' +
      '<text x="4" y="' + (H - padB - 2) + '" fill="#667b99" font-size="8.5" font-family="monospace">Low</text>' +
      blips +
      '</svg>';

    container.innerHTML = svg;
    container.querySelectorAll('.scope-blip').forEach((el) => {
      el.addEventListener('click', () => openProtocolDetail(el.getAttribute('data-slug')));
    });
  }

  function populateFilterControls() {
    const u = data.universe;
    const pills = [
      { id: 'all', label: 'All (' + u.ranked_total + ')' },
      { id: 'watchlist', label: 'Watchlist (' + u.watchlist_total + ')' },
      { id: 'early', label: 'Early (' + u.early_total + ')' },
      { id: 'ecosystem', label: 'Ecosystem (' + u.ecosystem_total + ')' },
    ];
    const pillWrap = document.getElementById('cohort-pills');
    pillWrap.innerHTML = pills
      .map(
        (p) =>
          '<button type="button" class="pill-btn' + (state.cohort === p.id ? ' is-active' : '') + '" data-cohort="' + p.id + '">' +
          esc(p.label) +
          '</button>',
      )
      .join('');

    pillWrap.querySelectorAll('.pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.cohort = btn.getAttribute('data-cohort');
        syncControlsAndRender();
      });
    });

    const catSel = document.getElementById('filter-category');
    catSel.innerHTML =
      '<option value="all">All Categories (' + data.summary.top_categories.length + ')</option>' +
      data.summary.top_categories
        .map((c) => '<option value="' + esc(c.name) + '">' + esc(c.name) + ' (' + c.count + ')</option>')
        .join('');

    const chainSel = document.getElementById('filter-chain');
    chainSel.innerHTML =
      '<option value="all">All Chains (' + data.summary.top_chains.length + ')</option>' +
      data.summary.top_chains
        .slice(0, 45)
        .map((c) => '<option value="' + esc(c.name) + '">' + esc(c.name) + ' (' + c.count + ')</option>')
        .join('');
  }

  function filterAndSortRows() {
    const q = state.search.trim().toLowerCase();
    const list = data.rows.filter((r) => {
      if (state.cohort === 'watchlist' && !r.on_watchlist) return false;
      if (state.cohort === 'early' && r.cohort !== 'early') return false;
      if (state.cohort === 'ecosystem' && r.cohort !== 'ecosystem') return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && !r.chains.includes(state.chain)) return false;
      if (q) {
        const hay = (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = state.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (state.sortField === 'rank') return (a.rank - b.rank) * dir;
      if (state.sortField === 'tvl') return (a.tvl_usd - b.tvl_usd) * dir || a.rank - b.rank;
      if (state.sortField === 'change_7d') {
        const av = a.change_7d === null ? -9999 : a.change_7d;
        const bv = b.change_7d === null ? -9999 : b.change_7d;
        return (av - bv) * dir || a.rank - b.rank;
      }
      if (state.sortField === 'age_days') return (a.age_days - b.age_days) * dir || a.rank - b.rank;
      if (state.sortField === 'readiness') return (a.readiness_score - b.readiness_score) * dir || a.rank - b.rank;
      return a.rank - b.rank;
    });

    return list;
  }

  function renderBoardTable(rows) {
    const tbody = document.getElementById('board-tbody');
    const activeBits = [];
    if (state.cohort !== 'all') activeBits.push('cohort: ' + state.cohort);
    if (state.category !== 'all') activeBits.push('category: ' + state.category);
    if (state.chain !== 'all') activeBits.push('chain: ' + state.chain);
    if (state.search.trim()) activeBits.push('query: "' + state.search.trim() + '"');

    const wlInView = rows.filter((r) => r.on_watchlist).length;
    const sumVal = rows.reduce((acc, r) => acc + r.implied_value_usd, 0);
    document.getElementById('results-count').innerHTML =
      'Showing <strong>' + rows.length + '</strong> of ' + data.rows.length + ' pre-token protocols · ' +
      wlInView + ' watchlist · Combined implied value <strong>' + formatUsd(sumVal) + '</strong>' +
      (activeBits.length ? ' · Active filters: ' + esc(activeBits.join(', ')) : '');

    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty-state">No protocols match the current filter combination. Click Reset to restore all ' + data.rows.length + ' ranked protocols.</td></tr>';
      return;
    }

    const html = rows
      .map((r) => {
        const chgCls = r.change_7d === null ? 'flat-chg' : r.change_7d > 0 ? 'pos-chg' : r.change_7d < 0 ? 'neg-chg' : 'flat-chg';
        const v = r.valuation;
        const totalMult = (r.implied_value_usd / Math.max(r.tvl_usd, 1)).toFixed(2);
        const barPct = Math.max(4, Math.min(100, Math.round((Math.log10(r.implied_value_usd) / Math.log10(maxImplied)) * 100)));
        const chainPreview = r.chains.length <= 2 ? r.chains.join(', ') : r.chains.slice(0, 2).join(', ') + ' +' + (r.chains.length - 2);
        return (
          '<tr data-slug="' + esc(r.slug) + '">' +
          '<td class="col-rank"><span class="rank-num' + (r.rank <= 5 ? ' rank-top' : '') + '">#' + r.rank + '</span></td>' +
          '<td>' +
          '<div class="proto-name">' + esc(r.name) + '</div>' +
          '<div class="proto-sub">' + cohortBadgeHtml(r) + '<span class="chain-chip">' + esc(chainPreview) + '</span></div>' +
          '</td>' +
          '<td><span class="badge badge-muted">' + esc(r.category) + '</span></td>' +
          '<td class="col-num">' + formatUsd(r.tvl_usd) + '</td>' +
          '<td class="col-num ' + chgCls + '">' + formatPct(r.change_7d) + '</td>' +
          '<td class="col-num">' + formatAge(r.age_days, v.age_imputed) + '</td>' +
          '<td><span class="mult-pill"><strong>' + totalMult + 'x</strong> (' + v.category_multiple.toFixed(2) + 'x cat)</span></td>' +
          '<td class="col-val"><div class="val-cell"><span class="val-amount">' + formatUsd(r.implied_value_usd) + '</span><div class="val-bar-track"><div class="val-bar-fill" style="width:' + barPct + '%"></div></div></div></td>' +
          '<td><button type="button" class="inspect-btn" data-open="' + esc(r.slug) + '">' + r.farm_plan.length + ' steps &rarr;</button></td>' +
          '</tr>'
        );
      })
      .join('');

    tbody.innerHTML = html;
    tbody.querySelectorAll('tr[data-slug]').forEach((tr) => {
      tr.addEventListener('click', () => openProtocolDetail(tr.getAttribute('data-slug')));
    });
  }

  function renderValuationWaterfall(row, customCatMult) {
    const v = row.valuation;
    const activeCat = customCatMult !== null ? customCatMult : v.category_multiple;
    const baseEst = row.tvl_usd * activeCat;
    const afterMom = baseEst * v.momentum_multiplier;
    const afterMat = afterMom * v.maturity_multiplier;
    const finalVal = Math.max(1, Math.round(afterMat * v.chain_multiplier));

    document.getElementById('detail-implied').textContent = formatUsd(finalVal);

    const peerLbl = v.category_peer_count === 1 ? '1 live peer' : v.category_peer_count + ' live peers';
    document.getElementById('detail-waterfall').innerHTML =
      '<div class="wf-row"><span>1. Snapshot TVL</span><code>' + formatUsd(row.tvl_usd) + '</code></div>' +
      '<div class="wf-row"><span>2. Category Multiple (' + esc(row.category) + ', ' + peerLbl + ')</span><code>&times; ' + activeCat.toFixed(3) + ' &rarr; ' + formatUsd(baseEst) + '</code></div>' +
      '<div class="wf-row"><span>3. 7d Momentum (' + formatPct(row.change_7d) + ', tanh-bounded)</span><code>&times; ' + v.momentum_multiplier.toFixed(3) + ' &rarr; ' + formatUsd(afterMom) + '</code></div>' +
      '<div class="wf-row"><span>4. Tokenless Maturity (' + v.age_days + 'd' + (v.age_imputed ? ' imputed median' : '') + ')</span><code>&times; ' + v.maturity_multiplier.toFixed(3) + ' &rarr; ' + formatUsd(afterMat) + '</code></div>' +
      '<div class="wf-row"><span>5. Multi-Chain Reach (' + v.chain_count + (v.chain_count === 1 ? ' chain' : ' chains') + ')</span><code>&times; ' + v.chain_multiplier.toFixed(3) + '</code></div>' +
      '<div class="wf-row wf-total"><span><strong>Implied Pre-Token Value</strong></span><code>' + formatUsd(finalVal) + '</code></div>';
  }

  function renderFarmPlan(row) {
    document.getElementById('detail-step-count').textContent = row.farm_plan.length + ' Concrete Steps';
    document.getElementById('detail-farm-steps').innerHTML = row.farm_plan
      .map(
        (step, idx) =>
          '<li class="farm-step-item">' +
          '<div class="step-top"><span class="step-num-action">Step ' + (idx + 1) + ' · ' + esc(step.action) + '</span></div>' +
          '<p class="step-desc">' + esc(step.description) + '</p>' +
          '<div class="step-meta-row">' +
          '<span class="meta-chip">Est. Cost: <strong>' + esc(step.estimated_cost_usd) + '</strong></span>' +
          '<span class="meta-chip chip-time">Time: <strong>' + esc(step.time_commitment) + '</strong></span>' +
          '</div>' +
          '</li>',
      )
      .join('');
  }

  function openProtocolDetail(slug) {
    const row = rowsBySlug.get(slug);
    if (!row) return;
    state.selectedSlug = slug;

    document.getElementById('detail-badges').innerHTML =
      '<span class="badge badge-muted">RANK #' + row.rank + '</span>' +
      cohortBadgeHtml(row) +
      '<span class="badge badge-muted">' + esc(row.category) + '</span>' +
      '<span class="badge badge-cyan">' + esc(row.signal_tag) + ' · Readiness ' + row.readiness_score + '/100</span>';

    document.getElementById('detail-title').textContent = row.name;
    document.getElementById('detail-meta').textContent =
      'Slug: ' + row.slug + ' · Records no token on DefiLlama · Chains: ' + row.chains.join(', ');

    document.getElementById('detail-stats').innerHTML =
      '<div class="stat-pair"><span>Snapshot TVL</span><strong>' + formatUsd(row.tvl_usd) + '</strong></div>' +
      '<div class="stat-pair"><span>7-Day TVL Change</span><strong>' + formatPct(row.change_7d) + '</strong></div>' +
      '<div class="stat-pair"><span>Listed on DefiLlama</span><strong>' + (row.listed_at || 'Unreported') + '</strong></div>' +
      '<div class="stat-pair"><span>Tokenless Runway</span><strong>' + row.age_days + ' days' + (row.valuation.age_imputed ? ' (median)' : '') + '</strong></div>';

    renderValuationWaterfall(row, null);
    renderFarmPlan(row);

    const sensBox = document.getElementById('detail-sensitivity');
    const baseCat = row.valuation.category_multiple;
    sensBox.innerHTML =
      '<div><strong>Interactive Multiple Stress-Test</strong> (override empirical category multiple)</div>' +
      '<div class="sensitivity-row">' +
      '<span>0.10x</span>' +
      '<input id="whatif-slider" type="range" min="0.10" max="1.00" step="0.01" value="' + baseCat.toFixed(2) + '">' +
      '<span id="whatif-readout">' + baseCat.toFixed(2) + 'x</span>' +
      '</div>';

    const slider = document.getElementById('whatif-slider');
    const readout = document.getElementById('whatif-readout');
    slider.addEventListener('input', () => {
      const next = parseFloat(slider.value);
      readout.textContent = next.toFixed(2) + 'x';
      renderValuationWaterfall(row, next);
    });

    document.getElementById('detail-backdrop').classList.remove('is-hidden');
  }

  function closeProtocolDetail() {
    state.selectedSlug = null;
    document.getElementById('detail-backdrop').classList.add('is-hidden');
  }

  function renderModelAndBenchmarks() {
    const p = data.params;
    const u = data.universe;
    document.getElementById('model-explainer').innerHTML =
      '<span class="eyebrow">TRANSPARENT EMPIRICAL METHODOLOGY · ' + esc(data.model_version) + '</span>' +
      '<h2 style="margin:4px 0 8px;font-size:16px">How Every Pre-Token Protocol Is Valued</h2>' +
      '<p style="margin:0;color:var(--text-secondary)">All valuations are computed deterministically from the sealed DefiLlama snapshot (' + esc(data.source_label) + ') with zero hardcoded protocol names. Already-tokenized protocols (' + u.live_token_separated + ') are separated from the ranked board and used solely to calibrate live Market-Cap / TVL multiples by category.</p>' +
      '<div class="formula-block">Implied Value = round( TVL &times; CategoryMult &times; MomentumMult &times; MaturityMult &times; ChainMult )</div>' +
      '<ul class="factor-list">' +
      '<li><strong>Category Multiple (Empirical Bayes):</strong> Each live peer with positive market cap contributes a winsorized MCap/TVL ratio in [' + p.peer_ratio_floor + 'x, ' + p.peer_ratio_cap + 'x]. Category medians shrink toward the snapshot global live median (' + data.global_live_median_multiple.toFixed(3) + 'x) using k=' + p.shrinkage_prior_peers + ' virtual peers, bounded to [' + p.category_multiple_min + 'x, ' + p.category_multiple_max + 'x].</li>' +
      '<li><strong>7-Day Momentum:</strong> <code>1 + ' + p.momentum_amplitude + ' &times; tanh(clamp(change_7d, ' + p.momentum_clamp_min + ', ' + p.momentum_clamp_max + ') / ' + p.momentum_scale_pct + ')</code>. Rewards sustained inflows without letting extreme single-week spikes distort rank.</li>' +
      '<li><strong>Tokenless Maturity:</strong> <code>' + p.maturity_floor + ' + ' + p.maturity_span + ' &times; min(age_days, ' + p.maturity_horizon_days + ') / ' + p.maturity_horizon_days + '</code>. Protocols running longer without a token earn higher launch conviction; missing dates use the pre-token cohort median (' + data.median_pre_token_age_days + ' days).</li>' +
      '<li><strong>Multi-Chain Reach:</strong> <code>1 + ' + p.chain_log_weight + ' &times; min(log2(chains), ' + p.chain_log_cap + ')</code>. Captures modest liquidity distribution breadth across chains (1.00x to 1.18x).</li>' +
      '</ul>';

    document.getElementById('bench-prior-badge').textContent = 'Global Median: ' + data.global_live_median_multiple.toFixed(3) + 'x';
    document.getElementById('category-bench-tbody').innerHTML = data.category_benchmarks
      .map(
        (b) =>
          '<tr>' +
          '<td>' + esc(b.category) + '</td>' +
          '<td class="col-num">' + b.live_peer_count + '</td>' +
          '<td class="col-num">' + (b.raw_median_multiple !== null ? b.raw_median_multiple.toFixed(3) + 'x' : 'prior only') + '</td>' +
          '<td class="col-num" style="color:var(--accent-emerald);font-weight:700">' + b.shrunk_multiple.toFixed(3) + 'x</td>' +
          '</tr>',
      )
      .join('');

    document.getElementById('live-count-badge').textContent = u.live_token_separated + ' separated (' + u.live_with_mcap + ' with mcap)';
    document.getElementById('live-bench-tbody').innerHTML = data.live_benchmarks
      .map((lp) => {
        const chgCls = lp.change_7d === null ? 'flat-chg' : lp.change_7d > 0 ? 'pos-chg' : 'neg-chg';
        return (
          '<tr>' +
          '<td><strong>' + esc(lp.name) + '</strong></td>' +
          '<td><span class="badge badge-muted">' + esc(lp.symbol || '-') + '</span></td>' +
          '<td>' + esc(lp.category) + '</td>' +
          '<td class="col-num">' + formatUsd(lp.tvl_usd) + '</td>' +
          '<td class="col-num">' + formatUsd(lp.mcap_usd) + '</td>' +
          '<td class="col-num" style="color:var(--accent-cyan)">' + lp.mcap_to_tvl.toFixed(2) + 'x</td>' +
          '<td class="col-num ' + chgCls + '">' + formatPct(lp.change_7d) + '</td>' +
          '</tr>'
        );
      })
      .join('');
  }

  function syncControlsAndRender() {
    document.querySelectorAll('.pill-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-cohort') === state.cohort);
    });
    document.getElementById('filter-search').value = state.search;
    document.getElementById('filter-category').value = state.category;
    document.getElementById('filter-chain').value = state.chain;
    document.getElementById('sort-field').value = state.sortField;
    document.getElementById('sort-dir-btn').textContent = state.sortDir.toUpperCase();

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.getAttribute('data-view') === state.view;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.getElementById('view-board').classList.toggle('is-hidden', state.view !== 'board');
    document.getElementById('view-model').classList.toggle('is-hidden', state.view !== 'model');

    const rows = filterAndSortRows();
    renderBoardTable(rows);
    renderRadarScope(rows);
  }

  function applyHashParams() {
    const raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return;
    const params = new URLSearchParams(raw);
    if (params.get('view') === 'model') state.view = 'model';
    if (params.get('cohort')) state.cohort = params.get('cohort');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('search')) state.search = params.get('search');
    if (params.get('sort')) {
      state.sortField = params.get('sort');
      state.sortDir = state.sortField === 'rank' ? 'asc' : 'desc';
    }
    if (params.get('detail')) state.selectedSlug = params.get('detail');
  }

  function bindEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.getAttribute('data-view');
        syncControlsAndRender();
      });
    });

    document.getElementById('filter-search').addEventListener('input', (e) => {
      state.search = e.target.value;
      syncControlsAndRender();
    });

    document.getElementById('filter-category').addEventListener('change', (e) => {
      state.category = e.target.value;
      syncControlsAndRender();
    });

    document.getElementById('filter-chain').addEventListener('change', (e) => {
      state.chain = e.target.value;
      syncControlsAndRender();
    });

    document.getElementById('sort-field').addEventListener('change', (e) => {
      state.sortField = e.target.value;
      state.sortDir = state.sortField === 'rank' ? 'asc' : 'desc';
      syncControlsAndRender();
    });

    document.getElementById('sort-dir-btn').addEventListener('click', () => {
      state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      syncControlsAndRender();
    });

    document.getElementById('clear-filters-btn').addEventListener('click', () => {
      state.cohort = 'all';
      state.search = '';
      state.category = 'all';
      state.chain = 'all';
      state.sortField = 'rank';
      state.sortDir = 'asc';
      syncControlsAndRender();
    });

    document.querySelectorAll('.board-table th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const col = th.getAttribute('data-sort');
        if (state.sortField === col) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortField = col;
          state.sortDir = col === 'rank' ? 'asc' : 'desc';
        }
        syncControlsAndRender();
      });
    });

    document.getElementById('detail-close').addEventListener('click', closeProtocolDetail);
    document.getElementById('detail-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'detail-backdrop') closeProtocolDetail();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeProtocolDetail();
    });
  }

  renderHeaderAndKpis();
  renderFormulaBanner();
  populateFilterControls();
  renderModelAndBenchmarks();
  bindEvents();
  applyHashParams();
  syncControlsAndRender();
  if (state.selectedSlug) openProtocolDetail(state.selectedSlug);
})();
