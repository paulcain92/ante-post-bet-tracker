const STORAGE_KEY = 'accaTracker.bets.v1';

let bets = loadBets();
let draggedSelectionBlock = null; // the .selection-block currently being dragged to reorder, in the Add/Edit form
let currentPage = 1;
let pageSize = 20;
const PAGE_SIZE_OPTIONS = [20, 50, 100];
// Set when the Add/Edit modal is opened from a Top Selections drill-down row, so closing,
// saving, or deleting that bet drops back into the same drill-down list instead of just closing.
let topSelectionsReturnContext = null;
// Same idea for the Hedging view: set when a bet is opened from a selection's accumulator list there.
let hedgingReturnContext = null;
// True once the user has actually changed something in the open Add/Edit form — reset each
// time the modal opens, so Cancel/X can warn before discarding in-progress work.
let modalDirty = false;

// If saved data can't be read, the app starts empty — and the next save would overwrite the
// unreadable data for good. So a copy is kept under a separate key first (once per distinct
// copy), and the user is told, so nothing is ever silently lost.
function keepUnreadableCopy(key, raw, what) {
  const prefix = key + '.unreadable-';
  let alreadyKept = false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(prefix) && localStorage.getItem(k) === raw) { alreadyKept = true; break; }
    }
    if (!alreadyKept) localStorage.setItem(prefix + Date.now(), raw);
  } catch (e) {
    console.error('Could not keep a copy of the unreadable data', e);
  }
  alert(`Your saved ${what} couldn't be read, so the tracker has started empty.\n\nNothing has been deleted: a copy of the unreadable data has been kept in this browser. Please don't add anything new until it's been recovered — import a backup file instead if you have one.`);
}

function loadBets() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Saved bets are not a list');
    return parsed;
  } catch (e) {
    console.error('Failed to load bets', e);
    if (raw) keepUnreadableCopy(STORAGE_KEY, raw, 'bets');
    return [];
  }
}

function saveBets() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(bets));
}

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

function totalStake(bet) {
  return (Number(bet.winStake) || 0) + (bet.betType === 'each-way' ? (Number(bet.eachWayStake) || 0) : 0);
}

// A free bet's stake was never the user's own money — it shouldn't count as money at risk
// for P&L purposes, even though the bookmaker's own slip still displays it as "Stake".
function stakeCost(bet) {
  return bet.freeBet ? 0 : totalStake(bet);
}

// Each-way places for a selection chip, e.g. " (3 places)", or " (Win only)" for a selection
// in an each-way bet that has no place terms. Empty for win-only bets or selections with
// nothing entered.
function ewTermsSuffix(bet, s) {
  if (bet.betType !== 'each-way') return '';
  if (isWinOnlyFraction(s.ewFraction)) return ' (Win only)';
  if (!s.ewPlaces) return '';
  return ` (${escapeHtml(s.ewPlaces)} ${Number(s.ewPlaces) === 1 ? 'place' : 'places'})`;
}

// What an open each-way bet pays if every selection places but not all of them win (any mix of
// wins and places): only the place part pays, so the win stake is lost. Null when there are no
// place terms to calculate from (win-only bets, or manually-priced total odds).
function placeOnlyReturn(bet) {
  if (bet.betType !== 'each-way' || !bet.placeOdds || !bet.eachWayStake) return null;
  const ew = Number(bet.eachWayStake);
  return bet.freeBet ? ew * (bet.placeOdds - 1) : ew * bet.placeOdds;
}

function money(n) {
  if (n === null || n === undefined || n === '' || isNaN(n)) return '—';
  const rounded = Math.round(Number(n) * 100) / 100;
  return '£' + (Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(2));
}

const FOLD_NAMES = { 1: 'Single', 2: 'Double', 3: 'Treble' };
function formatFoldLabel(n) {
  return FOLD_NAMES[n] || `${n}-fold`;
}

// Converts stored decimal odds (e.g. 109.69, from multiplying several selection prices
// together) into UK fractional odds rounded to a whole number (e.g. "109/1") — an exact
// fraction like 10869/100 is technically accurate but not how anyone reads combined odds.
function decimalToFraction(decimalOdds) {
  const n = Number(decimalOdds);
  if (!isFinite(n) || n <= 1) return null;
  return `${Math.round(n) - 1}/1`;
}

// `rawOdds`, if present, is exactly what was typed into the total-odds field for a
// manually-priced bet — shown as-is rather than reconstructed from the decimal, since
// that's a real bookmaker fraction the user chose, not something the site computed.
function formatOdds(x, rawOdds) {
  if (rawOdds) return escapeHtml(rawOdds);
  if (x === null || x === undefined || x === '') return '—';
  const n = Number(x);
  if (isNaN(n)) return escapeHtml(x);
  return decimalToFraction(n) ?? n.toFixed(2);
}

// Parses "7/2" or "3.5" into decimal odds (e.g. 4.5). Returns NaN if invalid.
function parseOddsToDecimal(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length !== 2) return NaN;
    const num = parseFloat(parts[0]);
    const den = parseFloat(parts[1]);
    if (!isFinite(num) || !isFinite(den) || den === 0) return NaN;
    return 1 + num / den;
  }
  const d = parseFloat(s);
  return isFinite(d) ? d : NaN;
}

// Parses "1/4" or "0.25" into a plain multiplier (e.g. 0.25). Returns NaN if invalid.
function isWinOnlyFraction(raw) {
  return String(raw ?? '').trim().toLowerCase() === 'win only';
}

// "Win only" carries the full win price through to the place calculation unreduced
// (mathematically the same as a 1/1 fraction) — it just means this leg has no place terms.
function parseFraction(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (isWinOnlyFraction(s)) return 1;
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length !== 2) return NaN;
    const num = parseFloat(parts[0]);
    const den = parseFloat(parts[1]);
    if (!isFinite(num) || !isFinite(den) || den === 0) return NaN;
    return num / den;
  }
  const d = parseFloat(s);
  return isFinite(d) ? d : NaN;
}

// Combines each selection's price (and, for each-way, its own each-way fraction) into
// accumulator win odds and place odds. NaN means one or more selections are incomplete/invalid.
function computeTotals(selectionsData, betType) {
  if (selectionsData.length === 0) return { winDecimal: NaN, placeDecimal: NaN };

  let winDecimal = 1;
  let placeDecimal = 1;
  let winValid = true;
  let placeValid = betType === 'each-way';

  selectionsData.forEach(s => {
    if (s.void) return; // still part of the bet, but excluded from the odds calculation

    const priceDec = parseOddsToDecimal(s.price);
    if (isNaN(priceDec)) { winValid = false; placeValid = false; return; }
    winDecimal *= priceDec;

    if (betType === 'each-way') {
      const frac = parseFraction(s.ewFraction);
      if (isNaN(frac)) { placeValid = false; return; }
      placeDecimal *= 1 + (priceDec - 1) * frac;
    }
  });

  return {
    winDecimal: winValid ? winDecimal : NaN,
    placeDecimal: placeValid ? placeDecimal : NaN,
  };
}

function computePotentialReturn(totals, betType, winStake, ewStake) {
  if (isNaN(totals.winDecimal)) return NaN;
  if (betType === 'each-way') {
    if (isNaN(totals.placeDecimal)) return NaN;
    return (winStake * totals.winDecimal) + (ewStake * totals.placeDecimal);
  }
  return winStake * totals.winDecimal;
}

// Bookmaker acca boosts apply to the winnings (profit) only, not the stake — e.g. a 20%
// boost on a £2 stake returning £127.66 boosts the £125.66 profit by 20% (+£25.13),
// not the full £127.66 return.
function applyBoost(baseReturn, stake, boostPercent) {
  if (isNaN(baseReturn) || !boostPercent || boostPercent <= 0) return baseReturn;
  const winnings = baseReturn - stake;
  if (winnings <= 0) return baseReturn;
  return baseReturn + winnings * (boostPercent / 100);
}

// Free bets don't pay the stake back as part of the return (only the winnings), since it
// was never the user's own money — so it's excluded before any boost is applied on top.
// Returns both the pre-boost figure (for the "incl. £X boost" note) and the final one.
function computeFinalReturn(baseReturn, stake, freeBet, boostPercent) {
  const rawReturn = freeBet && !isNaN(baseReturn) ? baseReturn - stake : baseReturn;
  const stakeForBoost = freeBet ? 0 : stake;
  return { rawReturn, finalReturn: applyBoost(rawReturn, stakeForBoost, boostPercent) };
}

// Bookmakers aren't a fixed list — everyone uses a different set, so this just grows from
// whatever the user has actually typed in before. Starts empty for a brand-new user/browser.
function getKnownBookmakers() {
  return [...new Set(bets.map(b => b.bookmaker).filter(Boolean))];
}

// Only surfaces a selection/market as an autocomplete suggestion once it's been used more
// than `minCount` times across saved bets — keeps one-off/typo'd entries out of the list.
function getFrequentTerms(field, minCount) {
  const counts = {};
  bets.forEach(b => b.selections.forEach(s => {
    const v = s[field];
    if (v) counts[v] = (counts[v] || 0) + 1;
  }));
  return Object.keys(counts).filter(k => counts[k] > minCount);
}

// Looks at past bets for this exact selection name and returns whichever value of `field`
// (e.g. competition) has been paired with it most often — e.g. "Arsenal" -> "English Premier League".
// Only returns a value once that pairing has occurred at least 5 times, so a one-off entry
// (or a typo) doesn't get treated as an established pattern.
function getMostCommonValueForSelection(field, selectionValue) {
  const counts = {};
  bets.forEach(b => b.selections.forEach(s => {
    if (s.selection && s.selection.toLowerCase() === selectionValue.toLowerCase() && s[field]) {
      counts[s[field]] = (counts[s[field]] || 0) + 1;
    }
  }));
  let best = null, bestCount = 0;
  Object.keys(counts).forEach(k => {
    if (counts[k] > bestCount) { bestCount = counts[k]; best = k; }
  });
  return bestCount >= 5 ? best : null;
}

// Auto-fills Competition from the selection's most common past competition, once the
// selection field has a value and Competition hasn't already been filled in.
function autofillCompetitionFromSelection(block) {
  const selectionValue = block.querySelector('.sel-selection').value.trim();
  const competitionField = block.querySelector('.sel-competition');
  if (!selectionValue || competitionField.value.trim()) return;
  const competition = getMostCommonValueForSelection('competition', selectionValue);
  if (competition) {
    competitionField.value = competition;
    competitionField.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

// ---------- Filtering / sorting ----------

// The search box takes several terms separated by commas (e.g. "Arsenal, Matt Rush"); a bet
// matches only if every term appears somewhere in it.
function getSearchTerms() {
  return document.getElementById('search-input').value.split(',').map(t => t.trim()).filter(Boolean);
}

// `includeStatus: false` is used by the stats bar, so the status breakdown (Open/Won/Lost/
// Cash out counts) reflects whatever OTHER filters are active (bookmaker, bet type, dates,
// search) without being collapsed down to just the currently-selected status.
function betMatchesFilters(bet, { includeStatus = true } = {}) {
  const searchTerms = getSearchTerms().map(t => t.toLowerCase());
  const status = document.getElementById('filter-status').value;
  const bookmaker = document.getElementById('filter-bookmaker').value;
  const betType = document.getElementById('filter-bet-type').value;
  const freeBetOnly = document.getElementById('filter-free-bet').checked;
  const dateFrom = document.getElementById('filter-date-from').value;
  const dateTo = document.getElementById('filter-date-to').value;

  if (includeStatus && status && bet.status !== status) return false;
  if (bookmaker && bet.bookmaker !== bookmaker) return false;
  if (betType && bet.betType !== betType) return false;
  if (freeBetOnly && !bet.freeBet) return false;
  if (dateFrom && bet.datePlaced < dateFrom) return false;
  if (dateTo && bet.datePlaced > dateTo) return false;

  if (searchTerms.length > 0) {
    const hay = bet.selections.map(s => `${s.selection} ${s.market} ${s.competition}`).join(' ').toLowerCase()
      + ' ' + bet.bookmaker.toLowerCase();
    if (!searchTerms.every(term => hay.includes(term))) return false;
  }

  return true;
}

function getStatsScopedBets() {
  return bets.filter(bet => betMatchesFilters(bet, { includeStatus: false }));
}

function getFilteredSortedBets() {
  const sortBy = document.getElementById('sort-by').value;
  let list = bets.filter(bet => betMatchesFilters(bet, { includeStatus: true }));

  list.sort((a, b) => {
    switch (sortBy) {
      case 'stake-desc': return totalStake(b) - totalStake(a);
      case 'odds-desc': return (Number(b.totalOdds) || 0) - (Number(a.totalOdds) || 0);
      case 'potential-return-desc': return (Number(b.potentialReturn) || 0) - (Number(a.potentialReturn) || 0);
      case 'actual-return-desc': return (Number(b.actualReturn) || 0) - (Number(a.actualReturn) || 0);
      case 'date-desc':
      default: return b.datePlaced.localeCompare(a.datePlaced) || b.id.localeCompare(a.id);
    }
  });

  return list;
}

// ---------- Rendering ----------

function render() {
  renderBookmakerFilterOptions();
  renderStats();
  renderBetsList();
  saveFilterPrefs();
}

// Bookmaker filter isn't a fixed list either — rebuilt from whatever bookmakers actually
// appear in saved bets, so it starts empty for a new user and grows as they add bets.
function renderBookmakerFilterOptions() {
  const select = document.getElementById('filter-bookmaker');
  const current = select.value;
  const bookmakers = getKnownBookmakers().sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  select.innerHTML = `<option value="">All bookmakers</option>` +
    bookmakers.map(bm => `<option value="${escapeHtml(bm)}">${escapeHtml(bm)}</option>`).join('');
  // Always assign (even back to '') rather than only when `current` is still valid — this goes
  // through attachSelectDropdown's intercepted setter, keeping its proxy text in sync with
  // whatever the rebuilt option list actually resolved the value to.
  select.value = bookmakers.includes(current) ? current : '';
}

function renderStats() {
  const statsBets = getStatsScopedBets();
  const total = statsBets.length;
  const open = statsBets.filter(b => b.status === 'open').length;
  const won = statsBets.filter(b => b.status === 'won').length;
  const lost = statsBets.filter(b => b.status === 'lost').length;
  const cashedOut = statsBets.filter(b => b.status === 'cash-out').length;

  const staked = statsBets.reduce((sum, b) => sum + stakeCost(b), 0);
  const openStaked = statsBets.filter(b => b.status === 'open').reduce((sum, b) => sum + stakeCost(b), 0);

  const settled = statsBets.filter(b => b.status !== 'open');
  let returned = 0;
  settled.forEach(b => {
    if (b.actualReturn !== null && b.actualReturn !== undefined && b.actualReturn !== '') {
      returned += Number(b.actualReturn);
    }
    // lost/cash-out with no actualReturn entered contributes 0
  });
  const settledStaked = settled.reduce((sum, b) => sum + stakeCost(b), 0);
  const pl = returned - settledStaked;

  const currentStatus = document.getElementById('filter-status').value;

  const stats = [
    { label: 'Total bets', value: total, status: '', clearsFilter: true },
    { label: 'Open', value: open, status: 'open' },
    { label: 'Won', value: won, status: 'won' },
    { label: 'Lost', value: lost, status: 'lost' },
    { label: 'Cash out', value: cashedOut, status: 'cash-out' },
    { label: 'Total stakes', value: money(staked), detail: 'totalStaked' },
    { label: 'Open stakes', value: money(openStaked), detail: 'openStaked' },
    { label: 'Total returned', value: money(returned), detail: 'settledReturn' },
    { label: 'Profit / Loss', value: money(pl), cls: pl > 0 ? 'pos' : (pl < 0 ? 'neg' : ''), detail: 'pl' },
  ];

  document.getElementById('stats-bar').innerHTML = stats.map(s => {
    const clickable = s.status !== undefined;
    const active = clickable && currentStatus === s.status;
    const hasDetail = s.detail !== undefined;
    return `
    <div class="stat-card ${clickable ? 'stat-card-clickable' : ''} ${hasDetail ? 'stat-card-clickable' : ''} ${active ? 'active' : ''}"
      ${clickable ? `data-status="${s.status}"` : ''} ${hasDetail ? `data-detail="${s.detail}"` : ''}
      ${clickable || hasDetail ? `role="button" tabindex="0"` : ''}>
      <div class="stat-label">${s.label}</div>
      <div class="stat-value ${s.cls || ''}">${s.value}</div>
    </div>
  `;
  }).join('');

  document.querySelectorAll('.stat-card-clickable').forEach(card => {
    const activate = () => {
      if (card.dataset.detail) {
        openStatDetailModal(card.dataset.detail);
        return;
      }
      document.getElementById('filter-status').value = card.dataset.status;
      currentPage = 1;
      render();
    };
    card.addEventListener('click', activate);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });
}

// Stat cards that open a breakdown view — keyed by the `detail` value set on their stat object
// in renderStats(). Only "Total stakes" is wired up for now; more can be added the same way.
const STAT_DETAIL_METRICS = {
  totalStaked: {
    label: 'Total stakes',
    color: 'var(--accent)',
    getValue: (betsInGroup) => betsInGroup.reduce((sum, b) => sum + stakeCost(b), 0),
  },
  openStaked: {
    label: 'Open stakes',
    color: 'var(--accent)',
    getValue: (betsInGroup) => betsInGroup.filter(b => b.status === 'open').reduce((sum, b) => sum + stakeCost(b), 0),
  },
  settledReturn: {
    label: 'Total returned',
    color: 'var(--accent)',
    getValue: (betsInGroup) => betsInGroup
      .filter(b => b.status !== 'open')
      .reduce((sum, b) => sum + (b.actualReturn !== null && b.actualReturn !== undefined && b.actualReturn !== '' ? Number(b.actualReturn) : 0), 0),
  },
  // Profit/loss additionally gets a cumulative line chart above its bookmaker breakdown — see
  // openStatDetailModal. Open bets are excluded since they haven't settled yet.
  pl: {
    label: 'Profit / Loss',
    color: (v) => v >= 0 ? 'var(--win-green)' : 'var(--red)',
    getValue: (betsInGroup) => betsInGroup.filter(b => b.status !== 'open').reduce((sum, b) => sum + betPl(b), 0),
  },
};

function betPl(b) {
  const actual = b.actualReturn !== null && b.actualReturn !== undefined && b.actualReturn !== '' ? Number(b.actualReturn) : 0;
  return actual - stakeCost(b);
}

// One point per date that has at least one settled bet — "Daily" is that date's own P&L,
// "Total" is the running cumulative P&L up to and including that date.
function getPnlLineSeries() {
  const byDate = {};
  getStatsScopedBets().filter(b => b.status !== 'open').forEach(b => {
    byDate[b.datePlaced] = (byDate[b.datePlaced] || 0) + betPl(b);
  });
  let running = 0;
  return Object.keys(byDate).sort().map(date => {
    running += byDate[date];
    return { label: new Date(date + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }), daily: byDate[date], total: running };
  });
}

function formatMonthLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
}

function groupBetsBy(keyFn) {
  const groups = {};
  getStatsScopedBets().forEach(b => {
    const key = keyFn(b);
    (groups[key] || (groups[key] = [])).push(b);
  });
  return groups;
}

function getMonthlyMetricBreakdown(metricKey) {
  const getValue = STAT_DETAIL_METRICS[metricKey].getValue;
  const byMonth = groupBetsBy(b => b.datePlaced.slice(0, 7));
  return Object.keys(byMonth).sort().map(key => ({ label: formatMonthLabel(key), value: getValue(byMonth[key]) }));
}

function getBookmakerMetricBreakdown(metricKey) {
  const getValue = STAT_DETAIL_METRICS[metricKey].getValue;
  const byBookmaker = groupBetsBy(b => b.bookmaker || 'Unknown');
  return Object.keys(byBookmaker)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map(key => ({ label: key, value: getValue(byBookmaker[key]) }));
}

// Picks a "nice" round step (1/2/5 x a power of ten — e.g. 100, 200, 500, 1000) so axis
// labels land on numbers like 100, 200, 300 rather than whatever the data's actual min/max are.
function computeNiceTicks(minVal, maxVal, targetCount) {
  if (minVal === maxVal) { minVal -= 1; maxVal += 1; }
  const roughStep = (maxVal - minVal) / targetCount;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const residual = roughStep / magnitude;
  const step = (residual > 5 ? 10 : residual > 2 ? 5 : residual > 1 ? 2 : 1) * magnitude;

  const niceMin = Math.floor(minVal / step) * step;
  const niceMax = Math.ceil(maxVal / step) * step;
  const ticks = [];
  for (let v = niceMin; v <= niceMax + step / 2; v += step) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return ticks;
}

// Simple hand-rolled SVG bar chart — no charting library dependency. Bars extend up from (or
// down through) a zero baseline, so metrics that can go negative (e.g. profit/loss) still work.
function renderSingleBarChart(container, groups, color) {
  if (groups.length === 0) {
    container.innerHTML = '<p class="chart-empty">No data yet.</p>';
    return;
  }

  const width = 820, height = 240;
  const marginLeft = 60, marginRight = 16, marginTop = 16, marginBottom = 58;
  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = height - marginTop - marginBottom;

  const dataMax = Math.max(0, ...groups.map(g => g.value));
  const dataMin = Math.min(0, ...groups.map(g => g.value));
  const ticks = computeNiceTicks(dataMin, dataMax, 5);
  const minVal = ticks[0];
  const maxVal = ticks[ticks.length - 1];
  const range = (maxVal - minVal) || 1;
  const yScale = (v) => marginTop + plotHeight - ((v - minVal) / range) * plotHeight;

  const groupWidth = plotWidth / groups.length;
  const barPadding = groupWidth * 0.25;
  const barWidth = groupWidth - barPadding * 2;

  let svg = `<svg viewBox="0 0 ${width} ${height}" class="bar-chart" preserveAspectRatio="xMinYMin meet">`;
  ticks.forEach(v => {
    const y = yScale(v);
    svg += `<line x1="${marginLeft}" y1="${y}" x2="${width - marginRight}" y2="${y}" class="${v === 0 ? 'chart-axis-line' : 'chart-gridline'}" />`;
    svg += `<text x="${marginLeft - 8}" y="${y + 4}" class="chart-axis-label" text-anchor="end">${money(v)}</text>`;
  });

  groups.forEach((g, i) => {
    const groupX = marginLeft + i * groupWidth;
    const y1 = yScale(Math.max(0, g.value));
    const y2 = yScale(Math.min(0, g.value));
    const barH = Math.max(1, Math.abs(y2 - y1));
    const barX = groupX + barPadding;
    const barColor = typeof color === 'function' ? color(g.value) : color;
    svg += `<rect x="${barX.toFixed(1)}" y="${Math.min(y1, y2).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barH.toFixed(1)}" fill="${barColor}"><title>${escapeHtml(g.label)}: ${money(g.value)}</title></rect>`;
    const labelX = (groupX + groupWidth / 2).toFixed(1);
    svg += `<text x="${labelX}" y="${height - marginBottom + 18}" class="chart-axis-label" text-anchor="middle">${escapeHtml(g.label)}</text>`;
    svg += `<text x="${labelX}" y="${height - marginBottom + 32}" class="chart-value-label" text-anchor="middle">${money(g.value)}</text>`;
  });

  svg += `</svg>`;
  container.innerHTML = svg;
}

// Horizontal variant of the bar chart above — used for "by bookmaker" breakdowns where the
// category count can grow unbounded and vertical bars quickly run out of label room. Each
// bookmaker gets its own row, sorted by value descending so the biggest are easiest to scan.
function renderHorizontalBarChart(container, groups, color) {
  if (groups.length === 0) {
    container.innerHTML = '<p class="chart-empty">No data yet.</p>';
    return;
  }

  let sorted = [...groups].sort((a, b) => b.value - a.value);
  const TOP_N = 7;
  if (sorted.length > TOP_N) {
    const top = sorted.slice(0, TOP_N);
    const otherValue = sorted.slice(TOP_N).reduce((sum, g) => sum + g.value, 0);
    sorted = [...top, { label: 'Other', value: otherValue }];
  }

  const width = 820;
  const marginLeft = 140, marginRight = 70, marginTop = 10, marginBottom = 28;
  const rowHeight = 30;
  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = sorted.length * rowHeight;
  const height = marginTop + plotHeight + marginBottom;

  const dataMax = Math.max(0, ...sorted.map(g => g.value));
  const dataMin = Math.min(0, ...sorted.map(g => g.value));
  const ticks = computeNiceTicks(dataMin, dataMax, 4);
  const minVal = ticks[0];
  const maxVal = ticks[ticks.length - 1];
  const range = (maxVal - minVal) || 1;
  const xScale = (v) => marginLeft + ((v - minVal) / range) * plotWidth;

  let svg = `<svg viewBox="0 0 ${width} ${height}" class="bar-chart bar-chart-horizontal" style="aspect-ratio: ${width} / ${height};" preserveAspectRatio="xMinYMin meet">`;

  ticks.forEach(v => {
    const x = xScale(v);
    svg += `<line x1="${x.toFixed(1)}" y1="${marginTop}" x2="${x.toFixed(1)}" y2="${marginTop + plotHeight}" class="${v === 0 ? 'chart-axis-line' : 'chart-gridline'}" />`;
    svg += `<text x="${x.toFixed(1)}" y="${marginTop + plotHeight + 18}" class="chart-axis-label" text-anchor="middle">${money(v)}</text>`;
  });

  sorted.forEach((g, i) => {
    const rowY = marginTop + i * rowHeight;
    const barY = rowY + rowHeight * 0.2;
    const barH = rowHeight * 0.6;
    const barX1 = xScale(Math.max(0, g.value));
    const barX2 = xScale(Math.min(0, g.value));
    const barLeft = Math.min(barX1, barX2);
    const barW = Math.max(1, Math.abs(barX2 - barX1));
    const barColor = typeof color === 'function' ? color(g.value) : color;
    svg += `<rect x="${barLeft.toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" fill="${barColor}"><title>${escapeHtml(g.label)}: ${money(g.value)}</title></rect>`;
    const labelY = (rowY + rowHeight / 2 + 4).toFixed(1);
    svg += `<text x="${marginLeft - 8}" y="${labelY}" class="chart-axis-label" text-anchor="end">${escapeHtml(g.label)}</text>`;
    const valueX = g.value >= 0 ? barX1 + 6 : barX1 - 6;
    svg += `<text x="${valueX.toFixed(1)}" y="${labelY}" class="chart-value-label" text-anchor="${g.value >= 0 ? 'start' : 'end'}">${money(g.value)}</text>`;
  });

  svg += `</svg>`;
  container.innerHTML = svg;
}

// Line chart of cumulative Total P&L over time, plotted against the same nice-rounded Y axis
// as the bar charts.
function renderLineChart(container, series) {
  if (series.length === 0) {
    container.innerHTML = '<p class="chart-empty">No data yet.</p>';
    return;
  }

  const width = 820, height = 240;
  const marginLeft = 60, marginRight = 16, marginTop = 16, marginBottom = 44;
  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = height - marginTop - marginBottom;

  const allValues = series.map(p => p.total);
  const ticks = computeNiceTicks(Math.min(0, ...allValues), Math.max(0, ...allValues), 5);
  const minVal = ticks[0], maxVal = ticks[ticks.length - 1];
  const range = (maxVal - minVal) || 1;
  const yScale = (v) => marginTop + plotHeight - ((v - minVal) / range) * plotHeight;

  const n = series.length;
  const xScale = (i) => n === 1 ? marginLeft + plotWidth / 2 : marginLeft + (i / (n - 1)) * plotWidth;

  let svg = `<svg viewBox="0 0 ${width} ${height}" class="bar-chart" preserveAspectRatio="xMinYMin meet">`;
  ticks.forEach(v => {
    const y = yScale(v);
    svg += `<line x1="${marginLeft}" y1="${y}" x2="${width - marginRight}" y2="${y}" class="${v === 0 ? 'chart-axis-line' : 'chart-gridline'}" />`;
    svg += `<text x="${marginLeft - 8}" y="${y + 4}" class="chart-axis-label" text-anchor="end">${money(v)}</text>`;
  });

  const points = series.map((p, i) => `${xScale(i).toFixed(1)},${yScale(p.total).toFixed(1)}`).join(' ');
  svg += `<polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="2" />`;

  series.forEach((p, i) => {
    const x = xScale(i).toFixed(1);
    const y = yScale(p.total).toFixed(1);
    const tooltip = `<title>${escapeHtml(p.label)} — Total: ${money(p.total)}</title>`;
    // A larger invisible circle sits behind the visible dot purely to make hovering easy —
    // the tiny visible dot alone is a hard target to land the mouse on.
    svg += `<circle cx="${x}" cy="${y}" r="10" fill="transparent">${tooltip}</circle>`;
    svg += `<circle cx="${x}" cy="${y}" r="3.5" fill="var(--accent)" pointer-events="none">${tooltip}</circle>`;
  });

  // Up to ten date labels spread evenly from the first point to the latest one, so the gaps
  // between them are all the same and the first and latest dates are always shown. (Spacing
  // them in steps from the start left a short or oversized gap before the last label.)
  // Where the number of gaps divides exactly (e.g. 84 gaps into 7 labels' worth of 12) that
  // count is used so the spacing is perfectly equal; otherwise ten labels, rounded to the
  // nearest point.
  let labelCount = Math.min(n, 10);
  if (n > 10) {
    for (let candidate = 10; candidate >= 6; candidate--) {
      if ((n - 1) % (candidate - 1) === 0) { labelCount = candidate; break; }
    }
  }
  const labelIndexes = [];
  for (let j = 0; j < labelCount; j++) {
    labelIndexes.push(labelCount === 1 ? 0 : Math.round(j * (n - 1) / (labelCount - 1)));
  }
  labelIndexes.forEach(i => {
    svg += `<text x="${xScale(i).toFixed(1)}" y="${height - marginBottom + 18}" class="chart-axis-label" text-anchor="middle">${escapeHtml(series[i].label)}</text>`;
  });

  svg += `</svg>`;

  container.innerHTML = `<div class="chart-wrap">${svg}</div>`;
}

function openStatDetailModal(metricKey) {
  const metric = STAT_DETAIL_METRICS[metricKey];
  if (!metric) return;
  document.getElementById('stat-detail-title').textContent = metric.label;
  const body = document.getElementById('stat-detail-body');

  if (metricKey === 'pl') {
    body.innerHTML = `
      <div class="chart-block"><div id="pl-line-chart"></div></div>
      <div class="chart-block">
        <h3>By bookmaker</h3>
        <div class="chart-wrap" id="pl-bookmaker-chart"></div>
      </div>
    `;
    renderLineChart(document.getElementById('pl-line-chart'), getPnlLineSeries());
    renderHorizontalBarChart(document.getElementById('pl-bookmaker-chart'), getBookmakerMetricBreakdown('pl'), metric.color);
  } else {
    body.innerHTML = `
      <div class="chart-block">
        <h3>By month</h3>
        <div class="chart-wrap" id="stat-detail-monthly-chart"></div>
      </div>
      <div class="chart-block">
        <h3>By bookmaker</h3>
        <div class="chart-wrap" id="stat-detail-bookmaker-chart"></div>
      </div>
    `;
    renderSingleBarChart(document.getElementById('stat-detail-monthly-chart'), getMonthlyMetricBreakdown(metricKey), metric.color);
    renderHorizontalBarChart(document.getElementById('stat-detail-bookmaker-chart'), getBookmakerMetricBreakdown(metricKey), metric.color);
  }

  document.getElementById('stat-detail-backdrop').hidden = false;
}

// Counts each distinct (selection, market, competition) combo across every OPEN, non-void
// selection in every bet — regardless of the current filters, since this is meant as a global
// "what am I most exposed to right now" view, not scoped to whatever's on screen.
function getTopOpenSelections(limit) {
  const counts = {};
  bets.filter(b => b.status === 'open').forEach(b => {
    (b.selections || []).forEach(s => {
      if (!isUndecidedSelection(s)) return; // already won/placed/lost legs are no longer open
      const key = `${s.selection}|||${s.market}|||${s.competition}`;
      if (!counts[key]) counts[key] = { selection: s.selection, market: s.market, competition: s.competition, count: 0, priceSum: 0, priced: 0 };
      const row = counts[key];
      row.count++;
      // Bets entered with a manual total price have no per-selection price — leave those out.
      const dec = parseOddsToDecimal(s.price);
      if (!isNaN(dec) && dec > 1) {
        row.priceSum += dec;
        row.priced++;
        if (!row.maxDecimal || dec > row.maxDecimal) { row.maxDecimal = dec; row.maxPrice = String(s.price).trim(); }
      }
    });
  });
  return Object.values(counts)
    .map(r => ({ ...r, avgDecimal: r.priced ? r.priceSum / r.priced : null }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

function getOpenBetsForSelection(selection, market, competition) {
  return bets.filter(b => b.status === 'open' && (b.selections || []).some(s =>
    isUndecidedSelection(s) && s.selection === selection && s.market === market && s.competition === competition
  ));
}

function renderTopSelectionsRanking() {
  document.getElementById('btn-top-selections-back').hidden = true;
  document.getElementById('top-selections-title').textContent = 'Top 10 Open Selections';
  const top = getTopOpenSelections(10);
  const container = document.getElementById('top-selections-list');
  if (top.length === 0) {
    container.innerHTML = '<p class="chart-empty">No open selections yet.</p>';
    return;
  }
  container.innerHTML = top.map((item, i) => `
    <div class="top-selection-row top-selection-row-clickable" data-selection="${escapeHtml(item.selection)}" data-market="${escapeHtml(item.market)}" data-competition="${escapeHtml(item.competition)}" role="button" tabindex="0">
      <span class="top-selection-rank">${i + 1}</span>
      <div class="top-selection-info">
        <b>${escapeHtml(item.selection)}</b>
        <span class="chip-market">${escapeHtml(item.market)}${item.competition ? ' · ' + escapeHtml(item.competition) : ''}</span>
        <small class="top-selection-price">${hedgePriceLine(item)}</small>
      </div>
      <span class="top-selection-count">${item.count} bet${item.count === 1 ? '' : 's'}</span>
    </div>
  `).join('');

  container.querySelectorAll('.top-selection-row-clickable').forEach(row => {
    const activate = () => renderTopSelectionsDrilldown(row.dataset.selection, row.dataset.market, row.dataset.competition);
    row.addEventListener('click', activate);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } });
  });
}

// Read-only version of the main list's chips — no tick buttons, since this is just a quick
// look at what's in the accumulator, not a place to record results.
function buildReadOnlyChips(bet) {
  return bet.selections.map(s => {
    const result = s.result || 'pending';
    const resultClass = s.void ? 'chip-void' : result === 'won' ? 'chip-won' : result === 'placed' ? 'chip-placed' : result === 'lost' ? 'chip-lost' : '';
    return `<span class="chip ${resultClass}">
              <b>${escapeHtml(s.selection)}</b> <span class="chip-market">— ${escapeHtml(s.market)}${s.competition ? ' · ' + escapeHtml(s.competition) : ''}${s.price ? ' @ ' + escapeHtml(s.price) : ''}${s.void ? ' · Void' : ''}</span>
            </span>`;
  }).join('');
}

// Drills into whichever open bets contain this exact (selection, market, competition) combo —
// clicking a row expands its full selection list inline, rather than jumping into editing.
function renderTopSelectionsDrilldown(selection, market, competition) {
  document.getElementById('btn-top-selections-back').hidden = false;
  document.getElementById('top-selections-title').textContent = selection;
  const matches = getOpenBetsForSelection(selection, market, competition);
  const container = document.getElementById('top-selections-list');
  renderDrilldownBets(container, matches, (bet) => {
    document.getElementById('top-selections-backdrop').hidden = true;
    openModal(bet, { fromTopSelections: { selection, market, competition } });
  });
  if (matches.length) {
    addSettleSelectionShortcut(container, { selection, market: market || '', competition: competition || '' }, 'top-selections-backdrop');
  }
}

// Shared by Top Selections and Hedging: lists the given bets as rows that expand to show the
// whole accumulator, each with an Edit button that calls `onEdit(bet)`.
function renderDrilldownBets(container, matches, onEdit) {
  container.innerHTML = matches.map(b => `
    <div class="drilldown-bet-block">
      <div class="drilldown-bet-row" data-id="${b.id}" role="button" tabindex="0">
        <div class="drilldown-bet-info">
          <span class="date">${formatDate(b.datePlaced)}</span>
          <span class="bookmaker">${escapeHtml(b.bookmaker)}</span>
          <span>${formatFoldLabel(b.selections.length)}${b.betType === 'each-way' ? '<span class="ew-badge">EW</span>' : ''}${b.boostPercent ? `<span class="boost-badge">${b.boostPercent}% Boost</span>` : ''}${b.freeBet ? '<span class="free-bet-badge">Free Bet</span>' : ''}</span>
        </div>
        <div class="drilldown-bet-figures">
          <span>Odds <b>${formatOdds(b.totalOdds, b.totalOddsRaw)}</b></span>
          <span>Stake <b>${money(totalStake(b))}</b></span>
          <span>Potential <b>${money(b.potentialReturn)}</b></span>
        </div>
      </div>
      <div class="drilldown-bet-detail" hidden>
        <div class="selections-chips">${buildReadOnlyChips(b)}</div>
        <button type="button" class="btn-drilldown-edit" data-id="${b.id}">✏️ Edit bet</button>
      </div>
    </div>
  `).join('');

  container.querySelectorAll('.drilldown-bet-row').forEach(row => {
    const toggle = () => {
      const detail = row.nextElementSibling;
      detail.hidden = !detail.hidden;
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  });

  container.querySelectorAll('.btn-drilldown-edit').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const bet = bets.find(b => b.id === btn.dataset.id);
      if (!bet) return;
      onEdit(bet);
    });
  });
}

function openTopSelectionsModal() {
  renderTopSelectionsRanking();
  document.getElementById('top-selections-backdrop').hidden = false;
}

// ---------- Hedging: who else have you backed in the same market? ----------

const HEDGE_COLORS = ['#6fb0c9', '#c98d79', '#f0c93a', '#a597cf', '#7bc79a', '#e08a8a', '#8fa0d6'];
const HEDGE_TOP_N = 7;
const HEDGE_MIN_BETS = 10;
// The order competitions are listed in. A competition matches an entry if its name starts with
// it (so "UEFA Champions League 2026/27" still lands on "UEFA Champions League"); anything not
// listed follows, busiest first.
const HEDGE_COMPETITION_ORDER = [
  'English Premier League',
  'English Championship',
  'English League 1',
  'English League 2',
  'English National League',
  'Scottish Premiership',
  'Scottish Championship',
  'Scottish League 2',
  'La Liga',
  'Serie A',
  'Ligue 1',
  'UEFA Champions League',
  'UEFA Europa League',
];

function hedgeCompetitionRank(name) {
  const lower = (name || '').trim().toLowerCase();
  const idx = HEDGE_COMPETITION_ORDER.findIndex(entry => lower.startsWith(entry.toLowerCase()));
  return idx === -1 ? HEDGE_COMPETITION_ORDER.length : idx;
}
const hedgingOpenCompetitions = new Set();
// What the ‹ arrow does from the current Hedging screen (market -> list, accumulators -> market).
let hedgingBackAction = null;

// Only selections that are still undecided count: a leg already ticked won/placed/lost has
// finished, and void legs are ignored, so a finished market never shows up as something you're
// still exposed to.
function isUndecidedSelection(s) {
  return !s.void && !!s.selection && (!s.result || s.result === 'pending');
}

// Like Top Selections, this looks at every OPEN bet regardless of the current filters. A
// "market" is a competition + market pair, e.g. "UEFA Champions League 2026/27 · Top
// goalscorer". Stakes are money at risk, so free bets count as £0.
// Returned grouped by competition (e.g. "English Premier League"), biggest first, each with
// its markets biggest first. Competition totals count each bet once, even if it has several
// selections in that competition.
function getHedgingCompetitions() {
  const competitions = {};
  bets.filter(b => b.status === 'open').forEach(b => {
    (b.selections || []).forEach(s => {
      if (!isUndecidedSelection(s)) return;
      const compName = s.competition || '';
      if (!competitions[compName]) competitions[compName] = { competition: compName, betIds: new Set(), stake: 0, markets: {} };
      const c = competitions[compName];
      if (!c.betIds.has(b.id)) { c.betIds.add(b.id); c.stake += stakeCost(b); }
      const marketName = s.market || '';
      if (!c.markets[marketName]) c.markets[marketName] = { competition: compName, market: marketName, betIds: new Set(), selectionNames: new Set(), stake: 0 };
      const m = c.markets[marketName];
      m.selectionNames.add(s.selection);
      if (!m.betIds.has(b.id)) { m.betIds.add(b.id); m.stake += stakeCost(b); }
    });
  });
  const bySize = (a, b) => b.betCount - a.betCount || b.stake - a.stake;
  return Object.values(competitions).map(c => ({
    competition: c.competition,
    betCount: c.betIds.size,
    stake: c.stake,
    markets: Object.values(c.markets)
      .map(m => ({ competition: m.competition, market: m.market, betCount: m.betIds.size, selectionCount: m.selectionNames.size, stake: m.stake }))
      .sort(bySize),
  })).sort(bySize);
}

// One row per selection in the market: how many open bets include it, and the combined stake
// of those bets (the whole ticket's stake, not a share of it).
function getHedgingBreakdown(competition, market) {
  const bySelection = {};
  bets.filter(b => b.status === 'open').forEach(b => {
    const counted = new Set();
    (b.selections || []).forEach(s => {
      if (!isUndecidedSelection(s) || (s.competition || '') !== competition || (s.market || '') !== market) return;
      if (counted.has(s.selection)) return;
      counted.add(s.selection);
      if (!bySelection[s.selection]) bySelection[s.selection] = { selection: s.selection, bets: 0, stake: 0, priceSum: 0, priced: 0 };
      bySelection[s.selection].bets++;
      bySelection[s.selection].stake += stakeCost(b);
      // Bets entered with a manual total price have no per-selection price — leave those out.
      const dec = parseOddsToDecimal(s.price);
      if (!isNaN(dec) && dec > 1) {
        const row = bySelection[s.selection];
        row.priceSum += dec;
        row.priced++;
        if (!row.maxDecimal || dec > row.maxDecimal) { row.maxDecimal = dec; row.maxPrice = String(s.price).trim(); }
      }
    });
  });
  return Object.values(bySelection).map(r => ({ ...r, avgDecimal: r.priced ? r.priceSum / r.priced : null }))
    .sort((a, b) => b.bets - a.bets || b.stake - a.stake);
}

// Prices a bookmaker would actually offer, as fractions. An average is snapped to the nearest
// of these so it never shows something that isn't a real price (e.g. 17/16).
const COMMON_FRACTIONAL_PRICES = [
  '1/100', '1/50', '1/33', '1/25', '1/20', '1/16', '1/14', '1/12', '1/10', '1/9', '1/8', '2/15',
  '1/7', '2/13', '1/6', '2/11', '1/5', '2/9', '1/4', '2/7', '3/10', '1/3', '4/11', '8/25', '3/8',
  '2/5', '4/9', '5/11', '1/2', '8/15', '4/7', '8/13', '3/5', '5/8', '4/6', '8/11', '4/5', '5/6',
  '10/11', '20/21', '1/1', '11/10', '6/5', '5/4', '11/8', '6/4', '13/8', '7/4', '15/8',
  '2/1', '9/4', '5/2', '11/4', '3/1', '10/3', '7/2', '4/1', '9/2', '5/1', '11/2', '6/1', '13/2',
  '7/1', '15/2', '8/1', '17/2', '9/1', '19/2', '10/1', '11/1', '12/1', '14/1', '16/1', '18/1',
  '20/1', '22/1', '25/1', '28/1', '33/1', '40/1', '50/1', '66/1', '80/1', '100/1',
].map(label => {
  const [n, d] = label.split('/').map(Number);
  return { label, value: n / d };
});

// Average price as the nearest common fractional price, e.g. "17/2".
function formatAvgPrice(dec) {
  if (dec === null || dec === undefined || !isFinite(dec)) return '';
  const f = dec - 1;
  if (f > 100) return `${Math.round(f / 50) * 50}/1`;
  let best = COMMON_FRACTIONAL_PRICES[0];
  for (const p of COMMON_FRACTIONAL_PRICES) {
    if (Math.abs(p.value - f) < Math.abs(best.value - f)) best = p;
  }
  return best.label;
}

// The small line under a selection's bet count. Bets entered with a manual total price have no
// individual selection price, so say so rather than silently leaving the line out. Bets without
// a price are left out of the average and biggest price.
function hedgePriceLine(r) {
  if (!r.priced) return 'No individual prices entered';
  const biggest = r.maxPrice.includes('/') ? r.maxPrice : formatAvgPrice(r.maxDecimal);
  return `Average price ${formatAvgPrice(r.avgDecimal)} · Biggest price ${escapeHtml(biggest)}`;
}

function renderHedgingMarketList() {
  document.getElementById('btn-hedging-back').hidden = true;
  document.getElementById('hedging-title').textContent = 'Hedging';
  // Hedging only makes sense where you've backed more than one selection in a market, and
  // only busy markets (HEDGE_MIN_BETS+ open bets) are worth tracking, so everything else is
  // left out everywhere (including the filter); competitions left with none vanish.
  const competitions = getHedgingCompetitions()
    .map(c => ({ ...c, markets: c.markets.filter(m => m.betCount >= HEDGE_MIN_BETS && m.selectionCount >= 2) }))
    .filter(c => c.markets.length > 0)
    .sort((a, b) => hedgeCompetitionRank(a.competition) - hedgeCompetitionRank(b.competition));
  const body = document.getElementById('hedging-body');
  if (competitions.length === 0) {
    body.innerHTML = `<p class="chart-empty">No markets with ${HEDGE_MIN_BETS}+ open bets across more than one selection yet.</p>`;
    return;
  }
  body.innerHTML = `
    <p class="hedge-note">Pick a market to see the list of selections. Only markets with ${HEDGE_MIN_BETS}+ open bets across more than one selection are shown.</p>
    <input type="text" id="hedging-search" class="hedging-search" placeholder="Filter markets...">
    <div id="hedging-market-list"></div>
  `;
  const list = document.getElementById('hedging-market-list');
  const fill = () => {
    const q = document.getElementById('hedging-search').value.trim().toLowerCase();
    // Every qualifying competition is listed (collapsed, busiest first); filtering opens the
    // matches so the results are visible straight away.
    const groups = competitions
      .map(c => ({ ...c, markets: c.markets.filter(m => !q || `${m.market} ${m.competition}`.toLowerCase().includes(q)) }))
      .filter(c => c.markets.length > 0);
    list.innerHTML = groups.length === 0 ? '<p class="chart-empty">No markets match.</p>' : groups.map(c => `
      <details class="hedge-competition" data-competition="${escapeHtml(c.competition)}" ${q || hedgingOpenCompetitions.has(c.competition) ? 'open' : ''}>
        <summary class="hedge-competition-head">
          <span>${escapeHtml(c.competition || '(no competition)')}</span>
        </summary>
        ${c.markets.map(m => `
          <div class="top-selection-row top-selection-row-clickable" data-competition="${escapeHtml(m.competition)}" data-market="${escapeHtml(m.market)}" role="button" tabindex="0">
            <div class="top-selection-info"><b>${escapeHtml(m.market || '(no market)')}</b></div>
            <span class="top-selection-count">${m.betCount} bet${m.betCount === 1 ? '' : 's'} · ${moneyWithCommas(m.stake)}</span>
          </div>
        `).join('')}
      </details>
    `).join('');
    // Remember which competitions are open so they're still open after coming back from a market.
    if (!q) {
      list.querySelectorAll('details.hedge-competition').forEach(d => {
        d.addEventListener('toggle', () => {
          if (d.open) hedgingOpenCompetitions.add(d.dataset.competition);
          else hedgingOpenCompetitions.delete(d.dataset.competition);
        });
      });
    }
    list.querySelectorAll('.top-selection-row-clickable').forEach(row => {
      const activate = () => renderHedgingMarket(row.dataset.competition, row.dataset.market);
      row.addEventListener('click', activate);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } });
    });
  };
  document.getElementById('hedging-search').addEventListener('input', fill);
  fill();
}

function renderHedgingMarket(competition, market, selected) {
  document.getElementById('btn-hedging-back').hidden = false;
  document.getElementById('hedging-title').textContent = 'Hedging';
  const body = document.getElementById('hedging-body');
  const rows = getHedgingBreakdown(competition, market);
  if (rows.length === 0) {
    body.innerHTML = '<p class="chart-empty">No open bets in this market any more.</p>';
    return;
  }

  // Shares are of the bet counts across all selections in the market, so they add up to 100%.
  const total = rows.reduce((sum, r) => sum + r.bets, 0);
  const shown = rows.slice(0, HEDGE_TOP_N).map((r, i) => ({ ...r, color: HEDGE_COLORS[i] }));
  if (rows.length > HEDGE_TOP_N) {
    const rest = rows.slice(HEDGE_TOP_N);
    shown.push({
      selection: `Other (${rest.length} selections)`,
      bets: rest.reduce((sum, r) => sum + r.bets, 0),
      stake: rest.reduce((sum, r) => sum + r.stake, 0),
      color: 'var(--gray)',
      isOther: true,
    });
  }
  // The selections grouped under "Other". Clicking that row lists them underneath, each one
  // opening its accumulators like any other selection.
  const others = rows.slice(HEDGE_TOP_N).map(r => ({ ...r, color: 'var(--gray)' }));
  // Only highlighted when coming back from that selection's accumulators, so there's no
  // misleading "selected" row on first opening. If it was one of the "Other" selections, that
  // list is opened again so you land where you were.
  const otherWasOpen = !!selected && others.some(r => r.selection === selected);
  const pct = (n) => (n / total * 100).toFixed(1);
  const rowHtml = (r, extraClass = '') => `
        <div class="hedge-row ${extraClass} ${selected && !r.isOther && r.selection === selected ? 'selected' : ''} ${r.isOther ? 'hedge-row-other' : 'hedge-row-clickable'}" ${r.isOther ? `aria-expanded="${otherWasOpen}"` : `data-selection="${escapeHtml(r.selection)}"`} role="button" tabindex="0">
          <span class="hedge-dot" style="background:${r.color}"></span>
          <span class="hedge-name">${escapeHtml(r.selection)}${r.isOther ? '<span class="hedge-chevron" aria-hidden="true">▸</span>' : ''}</span>
          <span class="hedge-count">${r.bets} bet${r.bets === 1 ? '' : 's'} · ${pct(r.bets)}%${r.isOther ? '' : `<small class="hedge-avg">${hedgePriceLine(r)}</small>`}</span>
          <span class="hedge-stake"><b>${moneyWithCommas(r.stake)}</b><small>staked</small></span>
        </div>`;

  body.innerHTML = `
    <div class="hedge-head">
      <div class="hedge-eyebrow">${escapeHtml(competition || '(no competition)')} · ${escapeHtml(market || '(no market)')}</div>
      <h3 class="hedge-question">Selections</h3>
      <p class="hedge-note">Statistics are found beside each selection. Click a selection to see open accumulators.</p>
    </div>
    <div class="hedge-bar">
      ${shown.map(r => `<span class="hedge-bar-seg" style="width:${(r.bets / total * 100).toFixed(2)}%;background:${r.color}" title="${escapeHtml(r.selection)}: ${pct(r.bets)}%"></span>`).join('')}
    </div>
    <div class="hedge-rows">
      ${shown.map(r => rowHtml(r)).join('')}
      ${others.length ? `<div class="hedge-other-list" ${otherWasOpen ? '' : 'hidden'}>${others.map(r => rowHtml(r, 'hedge-row-sub')).join('')}</div>` : ''}
    </div>
  `;

  hedgingBackAction = renderHedgingMarketList;
  body.querySelectorAll('.hedge-row-clickable').forEach(row => {
    const activate = () => renderHedgingSelectionBets(competition, market, row.dataset.selection);
    row.addEventListener('click', activate);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } });
  });
  const otherRow = body.querySelector('.hedge-row-other');
  if (otherRow) {
    const otherList = body.querySelector('.hedge-other-list');
    const toggle = () => {
      otherList.hidden = !otherList.hidden;
      otherRow.setAttribute('aria-expanded', String(!otherList.hidden));
      if (!otherList.hidden) otherList.scrollIntoView({ block: 'nearest' });
    };
    otherRow.addEventListener('click', toggle);
    otherRow.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  }
}

// The open accumulators behind one selection's row, in the same expandable list Top Selections
// uses. Matches the counts on the Hedging rows: only bets where that leg is still undecided.
function renderHedgingSelectionBets(competition, market, selection) {
  document.getElementById('btn-hedging-back').hidden = false;
  document.getElementById('hedging-title').textContent = 'Hedging';
  hedgingBackAction = () => renderHedgingMarket(competition, market, selection);
  const matches = bets.filter(b => b.status === 'open' && (b.selections || []).some(s =>
    isUndecidedSelection(s) && s.selection === selection && (s.competition || '') === competition && (s.market || '') === market
  ));
  const row = getHedgingBreakdown(competition, market).find(r => r.selection === selection);
  const total = getHedgingBreakdown(competition, market).reduce((sum, r) => sum + r.bets, 0);
  const body = document.getElementById('hedging-body');
  body.innerHTML = `
    <div class="hedge-selection-head">
      <b>${escapeHtml(selection)}</b>
      <span>${escapeHtml(competition || '(no competition)')} · ${escapeHtml(market || '(no market)')}</span>
      ${row ? `<span>${row.bets} open bet${row.bets === 1 ? '' : 's'} · ${(row.bets / total * 100).toFixed(1)}% of the market · ${moneyWithCommas(row.stake)} staked</span>` : ''}
    </div>
    <div id="hedging-bets-list"></div>
  `;
  const list = document.getElementById('hedging-bets-list');
  if (matches.length === 0) {
    list.innerHTML = '<p class="chart-empty">No open bets include this selection any more.</p>';
    return;
  }
  renderDrilldownBets(list, matches, (bet) => {
    document.getElementById('hedging-backdrop').hidden = true;
    openModal(bet, { fromHedging: { competition, market, selection } });
  });
  addSettleSelectionShortcut(list, { selection, market, competition }, 'hedging-backdrop');
}

function openHedgingModal() {
  // Opening Hedging afresh starts with every competition collapsed. (Going into a market and
  // back keeps them as they were, since that doesn't come through here.)
  hedgingOpenCompetitions.clear();
  renderHedgingMarketList();
  document.getElementById('hedging-backdrop').hidden = false;
}

// ---------- Settle a selection across every bet ----------

// When a selection's market is decided, mark it once and every bet that includes it is updated
// (and settled where that decides the whole bet), instead of ticking each card by hand.

// A single lost leg kills the whole accumulator; every leg won means it has won outright.
// Only open bets are ever settled — ticks on lost or cashed-out bets are record-keeping and
// must never change their status or return. Shared by the tick circles and bulk settling.
function autoSettleFromResults(bet) {
  if (bet.status !== 'open') return;
  if (bet.selections.some(s => s.result === 'lost')) {
    bet.status = 'lost';
    if (bet.actualReturn === null || bet.actualReturn === undefined) bet.actualReturn = 0;
  } else if (bet.selections.every(s => s.result === 'won')) {
    bet.status = 'won';
    bet.actualReturn = bet.potentialReturn;
  }
}

function isSameSelection(s, key) {
  return s.selection === key.selection && (s.market || '') === key.market && (s.competition || '') === key.competition;
}

// What "placed" means depends on each bet's own terms: finishing 4th is a place on a 4-places
// bet but a loser on a 3-places one, and on any win-only bet it's simply a loser. Returns null
// when an each-way bet has no number of places recorded, so it can't be decided here.
function legResultFor(bet, sel, outcome, position) {
  if (outcome !== 'placed') return outcome;
  if (bet.betType !== 'each-way' || isWinOnlyFraction(sel.ewFraction)) return 'lost';
  if (!Number(sel.ewPlaces)) return null;
  return position <= Number(sel.ewPlaces) ? 'placed' : 'lost';
}

// Works out every change without touching the saved bets, so the window can show exactly what
// will happen before anything is applied.
function planSelectionSettle(key, outcome, position, includeSettled) {
  const updates = new Map();
  const stats = { ticked: 0, wins: 0, winReturn: 0, winsWithoutReturn: 0, loses: 0, staysOpen: 0, needsSettle: 0, recordOnly: 0, unknownPlaces: 0, legs: { won: 0, placed: 0, lost: 0 } };
  bets.forEach(bet => {
    const isOpen = bet.status === 'open';
    if (!isOpen && !(includeSettled && (bet.status === 'lost' || bet.status === 'cash-out'))) return;
    if (!(bet.selections || []).some(s => isUndecidedSelection(s) && isSameSelection(s, key))) return;
    const copy = JSON.parse(JSON.stringify(bet));
    let changed = null;
    let unknown = false;
    copy.selections.forEach(s => {
      if (!isUndecidedSelection(s) || !isSameSelection(s, key)) return;
      const result = legResultFor(copy, s, outcome, position);
      if (result === null) { unknown = true; return; }
      s.result = result;
      changed = result;
    });
    if (unknown) stats.unknownPlaces++;
    if (!changed) return;
    stats.ticked++;
    stats.legs[changed]++;
    if (!isOpen) {
      stats.recordOnly++;
    } else {
      autoSettleFromResults(copy);
      if (copy.status === 'won') {
        stats.wins++;
        if (copy.actualReturn === null || copy.actualReturn === undefined) stats.winsWithoutReturn++;
        else stats.winReturn += Number(copy.actualReturn);
      } else if (copy.status === 'lost') {
        stats.loses++;
      } else if (copy.selections.some(s => isUndecidedSelection(s))) {
        stats.staysOpen++;
      } else {
        // Everything is decided but not every leg won (e.g. an each-way place, or a void leg),
        // so the return can't be assumed.
        stats.needsSettle++;
      }
    }
    updates.set(bet.id, copy);
  });
  return { updates, stats };
}

// Every selection still waiting to be marked — in open bets, and in lost or Cash Out bets where
// it can still be recorded — with a count of each. Those in the most open bets come first.
function getUndecidedSelectionList() {
  const list = new Map();
  bets.filter(b => b.status === 'open' || b.status === 'lost' || b.status === 'cash-out').forEach(b => {
    const counted = new Set();
    (b.selections || []).forEach(s => {
      if (!isUndecidedSelection(s)) return;
      const key = { selection: s.selection, market: s.market || '', competition: s.competition || '' };
      const id = JSON.stringify(key);
      if (counted.has(id)) return;
      counted.add(id);
      if (!list.has(id)) list.set(id, { ...key, open: 0, settled: 0 });
      if (b.status === 'open') list.get(id).open++;
      else list.get(id).settled++;
    });
  });
  return [...list.values()].sort((a, b) => b.open - a.open || b.settled - a.settled || a.selection.localeCompare(b.selection));
}

// e.g. "81 open · 61 Lost or Cash Out"
function bulkCountBreakdown(open, settled) {
  return settled ? `${open.toLocaleString()} open · ${settled.toLocaleString()} Lost or Cash Out` : `${open.toLocaleString()} open`;
}

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const selectionContext = (key) => [key.market, key.competition].filter(Boolean).map(escapeHtml).join(' · ');

function renderBulkPicker(query = '') {
  document.getElementById('bulk-title').textContent = 'Settle a selection';
  document.getElementById('btn-bulk-back').hidden = true;
  const body = document.getElementById('bulk-body');
  const all = getUndecidedSelectionList();
  if (all.length === 0) {
    body.innerHTML = '<p class="chart-empty">No selections left to settle.</p>';
    return;
  }
  body.innerHTML = `
    <p class="hedge-note">Choose the selection that has a result. It will automatically settle all bets with this selection. You will see what will change before it is saved.</p>
    <input type="text" id="bulk-search" class="hedging-search" placeholder="Search by selection, market or competition..." autocomplete="off">
    <div id="bulk-list"></div>
  `;
  const input = document.getElementById('bulk-search');
  const listEl = document.getElementById('bulk-list');
  const fill = () => {
    const words = input.value.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
    const found = all.filter(r => {
      const text = `${r.selection} ${r.market} ${r.competition}`.toLowerCase();
      return words.every(w => text.includes(w));
    });
    // Like Top Selections, only the top ten are listed. Searching looks through every
    // selection (listing up to 50 matches), so any of them can still be found.
    const shown = found.slice(0, words.length ? 50 : 10);
    listEl.innerHTML = shown.length === 0 ? '<p class="chart-empty">No selections match.</p>' : shown.map((r, i) => `
      <div class="top-selection-row top-selection-row-clickable" data-index="${i}" role="button" tabindex="0">
        <div class="top-selection-info"><b>${escapeHtml(r.selection)}</b><span class="chip-market">${selectionContext(r)}</span></div>
        <span class="top-selection-count bulk-count">${plural(r.open + r.settled, 'bet')}<small>${bulkCountBreakdown(r.open, r.settled)}</small></span>
      </div>
    `).join('') + (found.length > shown.length ? `<p class="chart-empty">${words.length ? `Showing 50 of ${found.length.toLocaleString()} matches. Add to your search to narrow them down.` : 'Showing the top 10. Search to find others.'}</p>` : '');
    listEl.querySelectorAll('.top-selection-row-clickable').forEach(row => {
      const activate = () => {
        const r = shown[Number(row.dataset.index)];
        renderBulkOutcome({ selection: r.selection, market: r.market, competition: r.competition }, input.value);
      };
      row.addEventListener('click', activate);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } });
    });
  };
  input.value = query;
  input.addEventListener('input', fill);
  fill();
  input.focus();
}

function renderBulkOutcome(key, query = '') {
  document.getElementById('bulk-title').textContent = 'Settle a selection';
  const back = document.getElementById('btn-bulk-back');
  back.hidden = false;
  back.onclick = () => renderBulkPicker(query);

  const countWith = (statuses) => bets.filter(b => statuses.includes(b.status)
    && (b.selections || []).some(s => isUndecidedSelection(s) && isSameSelection(s, key))).length;
  const openCount = countWith(['open']);
  const settledCount = countWith(['lost', 'cash-out']);

  const body = document.getElementById('bulk-body');
  body.innerHTML = `
    <div class="hedge-selection-head">
      <b>${escapeHtml(key.selection)}</b>
      <span>${selectionContext(key)}</span>
      <span>${plural(openCount + settledCount, 'bet')}: ${bulkCountBreakdown(openCount, settledCount)}</span>
    </div>
    <p class="bulk-question">What was the result?</p>
    <div class="settle-options bulk-options">
      <button type="button" data-outcome="won">Won</button>
      <button type="button" data-outcome="placed">Placed</button>
      <button type="button" data-outcome="lost">Lost</button>
    </div>
    <label class="bulk-position" hidden>Finishing position
      <select id="bulk-position">
        <option value="">Choose...</option>
        ${[2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option value="${n}">${n}${n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}</option>`).join('')}
      </select>
    </label>
    ${settledCount ? `<label class="bulk-check"><input type="checkbox" id="bulk-include-settled" checked>
      Also mark it on ${plural(settledCount, 'Lost or Cash Out bet')} (their status and return don't change)</label>` : ''}
    <div id="bulk-preview"></div>
    <div class="import-actions">
      <button type="button" class="btn btn-ghost" id="bulk-cancel">Cancel</button>
      <button type="button" class="btn btn-primary" id="bulk-apply" disabled>Apply</button>
    </div>
  `;

  let outcome = null;
  const positionWrap = body.querySelector('.bulk-position');
  const positionSelect = document.getElementById('bulk-position');
  const includeBox = document.getElementById('bulk-include-settled');
  const preview = document.getElementById('bulk-preview');
  const applyBtn = document.getElementById('bulk-apply');

  const currentPlan = () => {
    if (!outcome || (outcome === 'placed' && !positionSelect.value)) return null;
    return planSelectionSettle(key, outcome, Number(positionSelect.value), !!includeBox?.checked);
  };

  const update = () => {
    positionWrap.hidden = outcome !== 'placed';
    const plan = currentPlan();
    applyBtn.disabled = !plan || plan.stats.ticked === 0;
    applyBtn.textContent = plan && plan.stats.ticked ? `Apply to ${plural(plan.stats.ticked, 'bet')}` : 'Apply';
    if (!plan) { preview.innerHTML = ''; return; }
    const s = plan.stats;
    const lines = [];
    if (outcome === 'placed') lines.push(`Marked <b>placed</b> on ${plural(s.legs.placed, 'bet')} and <b>lost</b> on ${plural(s.legs.lost, 'bet')} (based on each bet's own places)`);
    if (s.wins) lines.push(`<b>${s.wins.toLocaleString()}</b> will be settled as <b>Won</b>, returning ${moneyWithCommas(s.winReturn)} in total${s.winsWithoutReturn ? ` (${s.winsWithoutReturn} have no potential return recorded)` : ''}`);
    if (s.loses) lines.push(`<b>${s.loses.toLocaleString()}</b> will be settled as <b>Lost</b>`);
    if (s.staysOpen) lines.push(`<b>${s.staysOpen.toLocaleString()}</b> will stay open, with other selections still to be decided`);
    if (s.needsSettle) lines.push(`<b>${s.needsSettle.toLocaleString()}</b> will have every selection decided but not all won (e.g. each-way places). They stay open for you to enter the return with Settle`);
    if (s.recordOnly) lines.push(`<b>${s.recordOnly.toLocaleString()}</b> already Lost or Cash Out ${s.recordOnly === 1 ? 'bet' : 'bets'} will have the selection settled, keeping ${s.recordOnly === 1 ? 'its' : 'their'} status and return`);
    if (s.unknownPlaces) lines.push(`<b>${s.unknownPlaces.toLocaleString()}</b> each-way ${s.unknownPlaces === 1 ? 'bet has' : 'bets have'} no number of places recorded, so ${s.unknownPlaces === 1 ? 'it' : 'they'} won't be changed`);
    preview.innerHTML = `<p class="bulk-preview-title">What will happen</p><ul class="import-summary">${lines.map(l => `<li>${l}</li>`).join('') || '<li>Nothing to change.</li>'}</ul>`;
  };

  body.querySelectorAll('.bulk-options button').forEach(btn => {
    btn.addEventListener('click', () => {
      outcome = btn.dataset.outcome;
      body.querySelectorAll('.bulk-options button').forEach(b => b.classList.toggle('active', b === btn));
      update();
    });
  });
  positionSelect.addEventListener('change', update);
  includeBox?.addEventListener('change', update);
  document.getElementById('bulk-cancel').addEventListener('click', closeBulkModal);

  applyBtn.addEventListener('click', () => {
    const plan = currentPlan();
    if (!plan || !plan.stats.ticked) return;
    const snapshot = JSON.stringify(bets);
    bets = bets.map(b => plan.updates.get(b.id) || b);
    saveBets();
    closeBulkModal();
    render();
    const s = plan.stats;
    const settledBits = [s.wins ? `${s.wins} won` : '', s.loses ? `${s.loses} lost` : ''].filter(Boolean).join(', ');
    showUndoToast(`${key.selection} marked on ${plural(s.ticked, 'bet')}${settledBits ? ` (settled: ${settledBits})` : ''}.`, snapshot);
  });
}

function openBulkModal(key) {
  document.getElementById('bulk-backdrop').hidden = false;
  if (key) renderBulkOutcome(key);
  else renderBulkPicker();
}

function closeBulkModal() {
  document.getElementById('bulk-backdrop').hidden = true;
}

// The shortcut shown above a selection's accumulators in Top Selections and Hedging.
function addSettleSelectionShortcut(container, key, fromBackdropId) {
  const bar = document.createElement('div');
  bar.className = 'bulk-shortcut';
  bar.innerHTML = '<button type="button" class="btn btn-primary">Settle this selection in all bets</button>';
  bar.querySelector('button').addEventListener('click', () => {
    document.getElementById(fromBackdropId).hidden = true;
    openBulkModal(key);
  });
  container.prepend(bar);
}

document.getElementById('btn-bulk').addEventListener('click', () => openBulkModal());
document.getElementById('btn-close-bulk').addEventListener('click', closeBulkModal);

function moneyWithCommas(n) {
  if (n === null || n === undefined || n === '' || isNaN(n)) return '—';
  const rounded = Math.round(Number(n) * 100) / 100;
  const fixed = Number.isInteger(rounded) ? Math.abs(rounded).toFixed(0) : Math.abs(rounded).toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '£' + (rounded < 0 ? '-' : '') + withCommas + (decPart ? '.' + decPart : '');
}

// ---------- Undo ----------

// After a change that's easy to regret (settling, deleting, importing) a message appears for a
// few seconds with an Undo button. The undo works from a copy of every bet taken just before
// the change, so it restores things exactly as they were.
const UNDO_DURATION_MS = 10000;
let undoTimer = null;
let undoRemaining = UNDO_DURATION_MS;
let undoStartedAt = 0;

function hideUndoToast() {
  clearTimeout(undoTimer);
  document.getElementById('undo-toast').hidden = true;
}

function startUndoTimer(ms) {
  clearTimeout(undoTimer);
  undoRemaining = ms;
  undoStartedAt = Date.now();
  undoTimer = setTimeout(hideUndoToast, ms);
}

function showUndoToast(message, snapshot) {
  const toast = document.getElementById('undo-toast');
  document.getElementById('undo-toast-text').textContent = message;
  const undoBtn = document.getElementById('undo-toast-btn');
  undoBtn.onclick = () => {
    bets = JSON.parse(snapshot);
    saveBets();
    hideUndoToast();
    render();
  };
  toast.hidden = false;
  // Replay the slide-up and the countdown line from the start for every new message.
  toast.classList.remove('undo-toast-in');
  const bar = toast.querySelector('.undo-toast-bar');
  bar.style.animation = 'none';
  void toast.offsetWidth;
  bar.style.animation = '';
  toast.classList.add('undo-toast-in');
  startUndoTimer(UNDO_DURATION_MS);
}

// While the pointer is over the message (or a button in it has keyboard focus) the countdown
// holds, then carries on from where it stopped.
{
  const toast = document.getElementById('undo-toast');
  const pause = () => {
    if (toast.hidden || !undoTimer) return;
    clearTimeout(undoTimer);
    undoTimer = null;
    undoRemaining = Math.max(0, undoRemaining - (Date.now() - undoStartedAt));
    toast.classList.add('undo-toast-paused');
  };
  const resume = () => {
    if (toast.hidden || undoTimer) return;
    toast.classList.remove('undo-toast-paused');
    startUndoTimer(undoRemaining);
  };
  toast.addEventListener('mouseenter', pause);
  toast.addEventListener('mouseleave', resume);
  toast.addEventListener('focusin', pause);
  toast.addEventListener('focusout', resume);
}

document.getElementById('undo-toast-close').addEventListener('click', hideUndoToast);

// ---------- Quick settle ----------

// A small popover on open bets for settling without opening the full edit form: choose Won,
// Cash out or Lost, confirm the return where one applies, and the bet moves to that status.
let settlePopover = null;

function closeSettlePopover() {
  if (settlePopover) { settlePopover.remove(); settlePopover = null; }
}

function settleBet(bet, outcome, amount) {
  const snapshot = JSON.stringify(bets);
  if (outcome === 'won') {
    bet.status = 'won';
    bet.actualReturn = amount;
    // Same as ticking every selection won: colour them all, except voided ones.
    bet.selections.forEach(s => { if (!s.void) s.result = 'won'; });
  } else if (outcome === 'cash-out') {
    bet.status = 'cash-out';
    bet.actualReturn = amount;
  } else {
    bet.status = 'lost';
    if (bet.actualReturn === null || bet.actualReturn === undefined) bet.actualReturn = 0;
  }
  saveBets();
  render();
  showUndoToast(`Bet settled as ${outcome === 'cash-out' ? 'Cash Out' : outcome}.`, snapshot);
}

function openSettlePopover(bet, anchor) {
  const wasThisBet = settlePopover && settlePopover.dataset.betId === bet.id;
  closeSettlePopover();
  if (wasThisBet) return; // clicking the same button again just closes it

  const pop = document.createElement('div');
  pop.className = 'settle-popover';
  pop.dataset.betId = bet.id;
  const potential = bet.potentialReturn !== null && bet.potentialReturn !== undefined ? Number(bet.potentialReturn) : null;
  pop.innerHTML = `
    <div class="settle-title">Settle this bet</div>
    <div class="settle-options">
      <button type="button" data-outcome="won">Won</button>
      <button type="button" data-outcome="cash-out">Cash Out</button>
      <button type="button" data-outcome="lost">Lost</button>
    </div>
    <div class="settle-amount" hidden>
      <label><span class="settle-amount-label">Return</span>
        <span class="money-field"><span class="money-prefix">£</span><input type="number" step="0.01" min="0" class="settle-amount-input"></span>
      </label>
    </div>
    <div class="settle-error" role="alert" hidden></div>
    <div class="settle-actions">
      <button type="button" class="btn btn-ghost settle-cancel">Cancel</button>
      <button type="button" class="btn btn-primary settle-confirm" disabled>Confirm</button>
    </div>
  `;
  document.body.appendChild(pop);
  settlePopover = pop;

  // Sit just under the button, kept inside the screen.
  const rect = anchor.getBoundingClientRect();
  const width = pop.offsetWidth;
  pop.style.top = `${window.scrollY + rect.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(window.scrollX + rect.right - width, window.scrollX + document.documentElement.clientWidth - width - 8))}px`;

  let outcome = null;
  const amountWrap = pop.querySelector('.settle-amount');
  const amountInput = pop.querySelector('.settle-amount-input');
  const errorEl = pop.querySelector('.settle-error');
  const confirmBtn = pop.querySelector('.settle-confirm');

  pop.querySelectorAll('.settle-options button').forEach(btn => {
    btn.addEventListener('click', () => {
      outcome = btn.dataset.outcome;
      // Lost needs no amount, so there's nothing to confirm: choosing it settles the bet.
      if (outcome === 'lost') {
        closeSettlePopover();
        settleBet(bet, 'lost', null);
        return;
      }
      pop.querySelectorAll('.settle-options button').forEach(b => b.classList.toggle('active', b === btn));
      errorEl.hidden = true;
      confirmBtn.disabled = false;
      amountWrap.hidden = false;
      pop.querySelector('.settle-amount-label').textContent = outcome === 'won' ? 'Return' : 'Cash Out amount';
      // A win is pre-filled with the potential return (change it for a part-win such as an
      // each-way place only); a cash-out has no way to be guessed, so starts empty.
      amountInput.value = outcome === 'won' && potential !== null ? potential : '';
      amountInput.focus();
    });
  });

  const submit = () => {
    if (!outcome) return;
    let amount = null;
    if (outcome !== 'lost') {
      amount = amountInput.value === '' ? NaN : Number(amountInput.value);
      if (isNaN(amount) || amount < 0) {
        errorEl.textContent = outcome === 'won' ? 'Enter the return for this bet.' : 'Enter the amount you cashed out for.';
        errorEl.hidden = false;
        amountInput.classList.add('invalid');
        amountInput.focus();
        return;
      }
    }
    closeSettlePopover();
    settleBet(bet, outcome, amount);
  };
  confirmBtn.addEventListener("click", submit);
  amountInput.addEventListener('input', () => { amountInput.classList.remove('invalid'); errorEl.hidden = true; });
  amountInput.addEventListener('keydown', (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
  pop.querySelector('.settle-cancel').addEventListener('click', closeSettlePopover);
}

// Clicking anywhere else closes the settle popover.
document.addEventListener('mousedown', (e) => {
  if (settlePopover && !e.target.closest('.settle-popover') && !e.target.closest('.btn-settle')) closeSettlePopover();
});

// The page controls sit below the list. They're shown whenever there are more
// bets than the smallest page size, so the "per page" choice can always be changed back.
function renderPagination(totalBets, totalPages) {
  const show = totalBets > PAGE_SIZE_OPTIONS[0];
  const html = `
    <button type="button" class="btn btn-ghost" data-page-action="first" ${currentPage === 1 ? 'disabled' : ''}>« First</button>
    <button type="button" class="btn btn-ghost" data-page-action="prev" ${currentPage === 1 ? 'disabled' : ''}>‹ Prev</button>
    <span class="pagination-info">Page ${currentPage} of ${totalPages}</span>
    <button type="button" class="btn btn-ghost" data-page-action="next" ${currentPage === totalPages ? 'disabled' : ''}>Next ›</button>
    <button type="button" class="btn btn-ghost" data-page-action="last" ${currentPage === totalPages ? 'disabled' : ''}>Last »</button>
    <label class="pagination-extra">Go to page
      <input type="number" class="page-jump" min="1" max="${totalPages}" value="${currentPage}" aria-label="Go to page number">
    </label>
    <label class="pagination-extra">Per page
      <select class="page-size-select" aria-label="Bets per page">
        ${PAGE_SIZE_OPTIONS.map(n => `<option value="${n}" ${n === pageSize ? 'selected' : ''}>${n}</option>`).join('')}
      </select>
    </label>
  `;
  const el = document.getElementById('pagination');
  el.hidden = !show;
  if (show) el.innerHTML = html;
}

// After changing page, jump right back to the top of the page (header, stats and filters
// included) rather than wherever the page button happened to be on screen.
function scrollToListTop() {
  window.scrollTo(0, 0);
}

function goToPage(page) {
  currentPage = page;
  render();
  scrollToListTop();
}

{
  const paginationEl = document.getElementById('pagination');
  paginationEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-page-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.pageAction;
    goToPage(action === 'first' ? 1 : action === 'prev' ? currentPage - 1 : action === 'next' ? currentPage + 1 : Infinity);
  });
  paginationEl.addEventListener('change', (e) => {
    if (e.target.matches('.page-jump')) {
      const n = Math.floor(Number(e.target.value));
      goToPage(isFinite(n) && n >= 1 ? n : currentPage);
    } else if (e.target.matches('.page-size-select')) {
      pageSize = Number(e.target.value) || 20;
      goToPage(1);
    }
  });
  paginationEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.page-jump')) { e.preventDefault(); e.target.blur(); }
  });
}

function renderBetsList() {
  const fullList = getFilteredSortedBets();
  const container = document.getElementById('bets-list');
  const emptyState = document.getElementById('empty-state');

  if (fullList.length === 0) {
    container.innerHTML = '';
    emptyState.hidden = false;
    renderPagination(0, 1);
    return;
  }
  emptyState.hidden = true;

  const totalPages = Math.max(1, Math.ceil(fullList.length / pageSize));
  currentPage = Math.min(Math.max(1, currentPage), totalPages);
  const list = fullList.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  renderPagination(fullList.length, totalPages);

  const searchQuery = getSearchTerms();

  container.innerHTML = list.map(bet => {
    const stake = totalStake(bet);
    // Lost and cashed-out bets stay tickable so their selections can still be marked won or
    // lost, to see how the accumulator would have finished. Ticking never changes their status
    // or return.
    const canTrackResults = bet.status === 'open' || bet.status === 'lost' || bet.status === 'cash-out';
    const chips = bet.selections.map((s, selIndex) => {
      const result = s.result || 'pending';
      const resultClass = s.void ? 'chip-void' : result === 'won' ? 'chip-won' : result === 'placed' ? 'chip-placed' : result === 'lost' ? 'chip-lost' : '';
      const tickIcon = result === 'won' ? '✓' : result === 'placed' ? 'P' : result === 'lost' ? '✗' : '';
      const tickTitle = result === 'won' ? 'Won — click to change' : result === 'placed' ? 'Placed (each-way) — click to change' : result === 'lost' ? 'Lost — click to change' : 'Mark as won';
      return `<span class="chip ${resultClass}">
                ${canTrackResults && !s.void ? `<button type="button" class="chip-tick" data-bet-id="${bet.id}" data-sel-index="${selIndex}" title="${tickTitle}">${tickIcon}</button>` : ''}
                <b>${highlightMatch(s.selection, searchQuery)}</b> <span class="chip-market">— ${highlightMatch(s.market, searchQuery)}${s.competition ? ' · ' + highlightMatch(s.competition, searchQuery) : ''}${s.price ? ' @ ' + escapeHtml(s.price) : ''}${ewTermsSuffix(bet, s)}${s.void ? ' · Void' : ''}</span>
              </span>`;
    }).join('');

    return `
      <div class="bet-card" data-id="${bet.id}">
        <div class="bet-card-top">
          <div class="bet-meta">
            <span class="date">${formatDate(bet.datePlaced)}</span>
            <span class="bookmaker">${escapeHtml(bet.bookmaker)}</span>
            <span class="status-badge status-${bet.status}">${bet.status.replace('-', ' ')}</span>
            ${bet.betType === 'each-way' || bet.boostPercent || bet.freeBet ? `<span class="bet-badges">${bet.betType === 'each-way' ? '<span class="ew-badge">EW</span>' : ''}${bet.boostPercent ? `<span class="boost-badge">${bet.boostPercent}% Boost</span>` : ''}${bet.freeBet ? '<span class="free-bet-badge">Free Bet</span>' : ''}</span>` : ''}
          </div>
          <div class="bet-figures">
            <span>Odds <b>${formatOdds(bet.totalOdds, bet.totalOddsRaw)}</b></span>
            <span>Stake <b>${bet.betType === 'each-way' && Number(bet.winStake) > 0 && Number(bet.winStake) === Number(bet.eachWayStake) ? `${money(bet.winStake)} E/W` : money(stake)}</b></span>
            ${bet.status !== 'won' ? `<span>Potential <b>${money(bet.potentialReturn)}</b></span>` : '<span></span>'}
            ${bet.status === 'open' && placeOnlyReturn(bet) !== null ? `<span class="if-placed" title="Return if every selection places but not all win">If placed <b>${money(placeOnlyReturn(bet))}</b></span>` : '<span></span>'}
            ${bet.status === 'won' || bet.status === 'cash-out' ? `<span>Return <b>${money(bet.actualReturn)}</b></span>` : '<span></span>'}
          </div>
          <div class="bet-actions">
            <button class="btn-edit" title="Edit">✏️</button>
            <button class="btn-duplicate" title="Duplicate">⧉</button>
            ${bet.status === 'open' ? '<button class="btn-settle" title="Settle bet (won / cash out / lost)">Settle</button>' : ''}
            <button class="btn-delete" title="Delete">🗑️</button>
          </div>
        </div>
        <div class="selections-chips">${chips}</div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.chip-tick').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetBet = bets.find(b => b.id === btn.dataset.betId);
      if (!targetBet) return;
      const sel = targetBet.selections[Number(btn.dataset.selIndex)];
      if (!sel) return;
      const states = targetBet.betType === 'each-way' ? ['pending', 'won', 'placed', 'lost'] : ['pending', 'won', 'lost'];
      const nextIndex = (states.indexOf(sel.result || 'pending') + 1) % states.length;
      const wasLost = sel.result === 'lost';
      sel.result = states[nextIndex];

      if (targetBet.status === 'lost' && wasLost && !targetBet.selections.some(s => s.result === 'lost')) {
        // The lost selection has been un-ticked and no other leg is lost, so the bet is no longer
        // dead — put it back to open and clear the 0 return that settling as lost gave it.
        targetBet.status = 'open';
        if (Number(targetBet.actualReturn) === 0) targetBet.actualReturn = null;
      } else {
        autoSettleFromResults(targetBet);
      }

      saveBets();
      render();
    });
  });

  container.querySelectorAll('.btn-edit').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.target.closest('.bet-card').dataset.id;
      openModal(bets.find(b => b.id === id));
    });
  });

  container.querySelectorAll('.btn-duplicate').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.target.closest('.bet-card').dataset.id;
      openModal(bets.find(b => b.id === id), { duplicate: true });
    });
  });

  container.querySelectorAll('.btn-settle').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = e.target.closest('.bet-card').dataset.id;
      const targetBet = bets.find(b => b.id === id);
      if (targetBet) openSettlePopover(targetBet, btn);
    });
  });

  container.querySelectorAll('.btn-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.target.closest('.bet-card').dataset.id;
      if (confirm('Delete this bet?')) {
        const snapshot = JSON.stringify(bets);
        bets = bets.filter(b => b.id !== id);
        saveBets();
        render();
        showUndoToast('Bet deleted.', snapshot);
      }
    });
  });
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Wraps every occurrence of `query` inside `text` in a <mark>, escaping each segment
// separately so HTML-escaping never desyncs from where the match actually is.
function highlightMatch(text, terms) {
  const str = String(text ?? '');
  if (!terms || terms.length === 0) return escapeHtml(str);
  // Longest terms first so a short term can't cut a longer overlapping one in half.
  const pattern = [...terms].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  const re = new RegExp('(' + pattern + ')', 'ig');
  return str.split(re).map((part, i) =>
    i % 2 === 1 ? `<mark class="search-highlight">${escapeHtml(part)}</mark>` : escapeHtml(part)
  ).join('');
}

// ---------- Modal / form ----------

const modalBackdrop = document.getElementById('modal-backdrop');
const betForm = document.getElementById('bet-form');
const selectionsEditor = document.getElementById('selections-editor');

function openModal(bet, options = {}) {
  topSelectionsReturnContext = options.fromTopSelections || null;
  hedgingReturnContext = options.fromHedging || null;
  document.getElementById('btn-modal-back').hidden = !options.fromTopSelections && !options.fromHedging;
  const isDuplicate = options.duplicate === true;
  betForm.reset();

  if (bet) {
    document.getElementById('modal-title').textContent = isDuplicate ? 'Duplicate Bet' : 'Edit Bet';
    document.getElementById('bet-id').value = isDuplicate ? '' : bet.id;
    document.getElementById('f-date').value = isDuplicate ? new Date().toISOString().slice(0, 10) : bet.datePlaced;
    document.getElementById('f-bookmaker').value = bet.bookmaker;
    document.getElementById('f-status').value = isDuplicate ? 'open' : bet.status;
    document.getElementById('f-bet-type').value = bet.betType;
    document.getElementById('f-win-stake').value = bet.winStake;
    mirrorEwStakeFromWinStake();
    document.getElementById('f-actual-return').value = isDuplicate ? '' : (bet.actualReturn ?? '');
    // A duplicate is meant for editing selections, so odds always recompute live from
    // whatever's in the price fields — never carried over frozen from a manually-entered total.
    document.getElementById('f-manual-odds').checked = isDuplicate ? false : !!bet.oddsManual;
    document.getElementById('f-boost-applied').checked = !!bet.boostPercent;
    document.getElementById('f-boost-percent').value = bet.boostPercent || '';
    document.getElementById('boost-percent-wrap').hidden = !bet.boostPercent;
    document.getElementById('f-free-bet').checked = !!bet.freeBet;
    document.getElementById('btn-delete-bet').hidden = isDuplicate;

    selectionsEditor.innerHTML = '';
    bet.selections.forEach(s => addSelectionRow(s));
    // Remember which saved selection each row came from, so its won/placed/lost result
    // survives the row being edited (e.g. fixing a spelling mistake in the name).
    [...selectionsEditor.querySelectorAll('.selection-block')].forEach((block, i) => { block.dataset.origIndex = i; });

    updateEwFieldsVisibility();
    updateOddsMode();
    if (bet.oddsManual && !isDuplicate) {
      document.getElementById('f-odds').value = bet.totalOddsRaw || (bet.totalOdds != null ? Number(bet.totalOdds).toFixed(2) : '');
      document.getElementById('f-potential-return').value = bet.potentialReturn != null ? money(bet.potentialReturn) : '';
    }
    updateActualReturnMode();
  } else {
    document.getElementById('modal-title').textContent = 'Add Bet';
    document.getElementById('bet-id').value = '';
    document.getElementById('f-date').value = new Date().toISOString().slice(0, 10);
    document.getElementById('f-status').value = 'open';
    document.getElementById('f-bet-type').value = 'win';
    document.getElementById('f-manual-odds').checked = false;
    document.getElementById('f-boost-applied').checked = false;
    document.getElementById('f-boost-percent').value = '';
    document.getElementById('boost-percent-wrap').hidden = true;
    document.getElementById('f-free-bet').checked = false;
    document.getElementById('btn-delete-bet').hidden = true;

    selectionsEditor.innerHTML = '';
    addSelectionRow();
    addSelectionRow();

    updateEwFieldsVisibility();
    updateOddsMode();
  }

  modalDirty = false;
  modalBackdrop.hidden = false;
}

function closeModal() {
  modalBackdrop.hidden = true;
  if (topSelectionsReturnContext) {
    const { selection, market, competition } = topSelectionsReturnContext;
    topSelectionsReturnContext = null;
    renderTopSelectionsDrilldown(selection, market, competition);
    document.getElementById('top-selections-backdrop').hidden = false;
  }
  if (hedgingReturnContext) {
    const { competition, market, selection } = hedgingReturnContext;
    hedgingReturnContext = null;
    renderHedgingSelectionBets(competition, market, selection);
    document.getElementById('hedging-backdrop').hidden = false;
  }
}

// Cancel/X/Back should warn before discarding in-progress work — saving or deleting calls
// closeModal() directly instead, bypassing this, since there's nothing to lose at that point.
function closeModalWithConfirm() {
  if (modalDirty && !confirm('Are you sure you wish to exit? Any unsaved changes will be lost.')) return;
  closeModal();
}

betForm.addEventListener('input', () => { modalDirty = true; });
betForm.addEventListener('change', () => { modalDirty = true; });

// Win stake / actual return spin by whole £1 rather than the native default of a single
// penny — the native spinner can't do this itself without also blocking decimal typing
// (e.g. £4.50), so this replaces it with custom buttons and matching keyboard arrows.
function stepMoneyField(field, direction) {
  const current = field.value === '' ? 0 : Number(field.value);
  const next = Math.max(0, direction === 'up' ? current + 1 : current - 1);
  field.value = next;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
betForm.addEventListener('click', (e) => {
  const btn = e.target.closest('.money-spin-up, .money-spin-down');
  if (!btn) return;
  e.preventDefault();
  const field = document.getElementById(btn.dataset.target);
  stepMoneyField(field, btn.classList.contains('money-spin-up') ? 'up' : 'down');
  field.focus();
});
betForm.addEventListener('keydown', (e) => {
  if (!e.target.matches('#f-win-stake, #f-actual-return')) return;
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  stepMoneyField(e.target, e.key === 'ArrowUp' ? 'up' : 'down');
});

function updateEwFieldsVisibility() {
  const isEw = document.getElementById('f-bet-type').value === 'each-way';
  const manual = isManualOddsMode();
  document.getElementById('ew-stake-wrap').hidden = !isEw;
  document.getElementById('f-ew-stake').required = isEw;
  selectionsEditor.querySelectorAll('.ew-fields').forEach(el => { el.hidden = !isEw || manual; });
}

function isManualOddsMode() {
  return document.getElementById('f-manual-odds').checked;
}

function isBoostApplied() {
  return document.getElementById('f-boost-applied').checked;
}

function getBoostPercent() {
  if (!isBoostApplied()) return 0;
  return parseFloat(document.getElementById('f-boost-percent').value) || 0;
}

function isFreeBet() {
  return document.getElementById('f-free-bet').checked;
}

function updateBoostFieldVisibility() {
  const applied = isBoostApplied();
  document.getElementById('boost-percent-wrap').hidden = !applied;
  const percentField = document.getElementById('f-boost-percent');
  if (applied && percentField.value === '') percentField.value = '10';
  recalcModalTotals();
}

function updateBoostNote(baseReturn, boostedReturn, boostPercent) {
  const note = document.getElementById('f-boost-note');
  if (!boostPercent || isNaN(baseReturn) || isNaN(boostedReturn) || boostedReturn <= baseReturn) {
    note.hidden = true;
    return;
  }
  note.hidden = false;
  note.textContent = `incl. ${money(boostedReturn - baseReturn)} boost`;
}

function updateOddsMode() {
  const manual = isManualOddsMode();
  const oddsField = document.getElementById('f-odds');
  const potentialField = document.getElementById('f-potential-return');

  oddsField.readOnly = !manual;
  potentialField.readOnly = true;
  oddsField.placeholder = '—';
  potentialField.placeholder = '—';

  selectionsEditor.querySelectorAll('.sel-price').forEach(el => {
    el.required = !manual && !el.disabled;
    el.hidden = manual;
    if (manual) el.value = '';
  });
  selectionsEditor.querySelectorAll('.void-toggle').forEach(el => { el.hidden = manual; });

  const isEw = document.getElementById('f-bet-type').value === 'each-way';
  selectionsEditor.querySelectorAll('.ew-fields').forEach(el => {
    el.hidden = !isEw || manual;
    if (manual) {
      el.querySelector('.sel-ew-fraction').value = '';
      el.querySelector('.sel-ew-places').value = '';
      el.querySelector('.places-field').hidden = false;
    }
  });

  if (manual) {
    document.getElementById('f-place-odds-note').hidden = true;
    recalcManualPotentialReturn();
  } else {
    oddsField.value = '';
    potentialField.value = '';
    recalcModalTotals();
  }
}

function getSelectionRowsData() {
  return [...selectionsEditor.querySelectorAll('.selection-block')].map(block => ({
    selection: block.querySelector('.sel-selection').value.trim(),
    market: block.querySelector('.sel-market').value.trim(),
    competition: block.querySelector('.sel-competition').value.trim(),
    price: block.querySelector('.sel-price').value.trim(),
    ewFraction: block.querySelector('.sel-ew-fraction').value.trim(),
    ewPlaces: block.querySelector('.sel-ew-places').value.trim(),
    void: block.querySelector('.sel-void').checked,
    origIndex: block.dataset.origIndex,
  }));
}

function recalcManualPotentialReturn() {
  const winStake = parseFloat(document.getElementById('f-win-stake').value) || 0;
  const totalOddsDecimal = parseOddsToDecimal(document.getElementById('f-odds').value);
  const potentialField = document.getElementById('f-potential-return');
  const baseReturn = isNaN(totalOddsDecimal) ? NaN : winStake * totalOddsDecimal;
  const boostPercent = getBoostPercent();
  const { rawReturn, finalReturn } = computeFinalReturn(baseReturn, winStake, isFreeBet(), boostPercent);
  potentialField.value = isNaN(finalReturn) ? '' : money(finalReturn);
  updateBoostNote(rawReturn, finalReturn, boostPercent);
  updateActualReturnMode();
}

function recalcModalTotals() {
  if (isManualOddsMode()) {
    recalcManualPotentialReturn();
    return;
  }
  const betType = document.getElementById('f-bet-type').value;
  const winStake = parseFloat(document.getElementById('f-win-stake').value) || 0;
  const ewStake = parseFloat(document.getElementById('f-ew-stake').value) || 0;
  const selectionsData = getSelectionRowsData();

  const totals = computeTotals(selectionsData, betType);
  const potential = computePotentialReturn(totals, betType, winStake, ewStake);
  const stake = winStake + (betType === 'each-way' ? ewStake : 0);
  const boostPercent = getBoostPercent();
  const { rawReturn, finalReturn } = computeFinalReturn(potential, stake, isFreeBet(), boostPercent);

  document.getElementById('f-odds').value = isNaN(totals.winDecimal) ? '' : totals.winDecimal.toFixed(2);

  const placeNote = document.getElementById('f-place-odds-note');
  if (betType === 'each-way' && !isNaN(totals.placeDecimal)) {
    placeNote.hidden = false;
    placeNote.textContent = `Place odds: ${totals.placeDecimal.toFixed(2)}`;
  } else {
    placeNote.hidden = true;
  }

  document.getElementById('f-potential-return').value = isNaN(finalReturn) ? '' : money(finalReturn);
  updateBoostNote(rawReturn, finalReturn, boostPercent);
  updateActualReturnMode();
}

function addSelectionRow(sel) {
  const isEw = document.getElementById('f-bet-type').value === 'each-way';
  const manual = isManualOddsMode();
  const block = document.createElement('div');
  block.className = 'selection-block';
  block.innerHTML = `
    <div class="selection-row-top">
      <span class="drag-handle" draggable="true" title="Drag to reorder">⠿</span>
      <input type="text" placeholder="Selection" class="sel-selection" value="${escapeHtml(sel?.selection)}" required>
      <input type="text" placeholder="Competition" class="sel-competition" value="${escapeHtml(sel?.competition)}">
      <input type="text" placeholder="Market" class="sel-market" value="${escapeHtml(sel?.market)}" required>
      <button type="button" title="Remove selection">&times;</button>
    </div>
    <div class="selection-row-bottom">
      <input type="text" placeholder="Price" class="sel-price" value="${escapeHtml(sel?.price)}" ${manual ? 'hidden' : (sel?.void ? 'disabled' : 'required')}>
      <label class="void-toggle" ${manual ? 'hidden' : ''}>
        <input type="checkbox" class="sel-void" ${sel?.void ? 'checked' : ''}> Void
      </label>
      <div class="ew-fields" ${isEw && !manual ? '' : 'hidden'}>
        <input type="text" placeholder="Place Odds" class="sel-ew-fraction" value="${escapeHtml(sel?.ewFraction)}" readonly>
        <div class="places-field" ${isWinOnlyFraction(sel?.ewFraction) ? 'hidden' : ''}>
          <input type="text" placeholder="Places" class="sel-ew-places" value="${escapeHtml(sel?.ewPlaces)}" readonly>
        </div>
      </div>
    </div>
  `;
  block.querySelector('.selection-row-top button').addEventListener('click', () => {
    if (selectionsEditor.children.length > 1) {
      modalDirty = true;
      block.remove();
      recalcModalTotals();
    }
  });
  const handle = block.querySelector('.drag-handle');
  handle.addEventListener('dragstart', (e) => {
    draggedSelectionBlock = block;
    e.dataTransfer.effectAllowed = 'move';
    block.classList.add('dragging');
  });
  handle.addEventListener('dragend', () => {
    block.classList.remove('dragging');
    draggedSelectionBlock = null;
  });
  attachAutocomplete(block.querySelector('.sel-selection'), () => getFrequentTerms('selection', 10), () => autofillCompetitionFromSelection(block));
  attachCompetitionAutocomplete(block.querySelector('.sel-competition'));
  attachAutocomplete(block.querySelector('.sel-market'), () => getFrequentTerms('market', 10));
  attachFixedDropdown(block.querySelector('.sel-ew-fraction'), EW_FRACTION_OPTIONS);
  attachFixedDropdown(block.querySelector('.sel-ew-places'), PLACES_OPTIONS);
  selectionsEditor.appendChild(block);
}

// Custom dropdown for the competition field — native <datalist> matches anywhere in the
// text (so typing "C" would suggest "FIFA World Cup"), and that can't be configured away.
// This only ever suggests terms that start with what's been typed.
function attachCompetitionAutocomplete(input) {
  attachAutocomplete(input, getCompetitionSuggestions);
}

const EW_FRACTION_OPTIONS = ['1/1', '1/2', '1/3', '1/4', '1/5'];
const PLACES_OPTIONS = ['1', '2', '3', '4', '5'];

// Read-only themed dropdown for a small fixed set of options (EW fraction) — reuses the exact
// same autocomplete-list/autocomplete-item styling as the search-driven fields (selection,
// market, competition) so all four dropdowns look identical, but opens showing every option
// immediately on click since there's nothing to type or filter.
function attachFixedDropdown(input, options) {
  input.readOnly = true;
  const wrap = document.createElement('div');
  wrap.className = 'autocomplete-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);

  const list = document.createElement('div');
  list.className = 'autocomplete-list';
  list.hidden = true;
  wrap.appendChild(list);

  let activeIndex = -1;

  function updateActive() {
    [...list.children].forEach((el, i) => el.classList.toggle('active', i === activeIndex));
  }

  function close() {
    list.hidden = true;
    list.innerHTML = '';
    activeIndex = -1;
  }

  function open() {
    activeIndex = Math.max(0, options.indexOf(input.value));
    list.innerHTML = options.map((v, i) => `<div class="autocomplete-item ${i === activeIndex ? 'active' : ''}" data-index="${i}">${escapeHtml(v)}</div>`).join('');
    list.hidden = false;
  }

  function accept(index) {
    if (index < 0 || index >= options.length) return;
    input.value = options[index];
    close();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  input.addEventListener('mousedown', (e) => {
    e.preventDefault();
    input.focus();
    if (list.hidden) open(); else close();
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = Math.min(activeIndex + 1, options.length - 1);
      updateActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = Math.max(activeIndex - 1, 0);
      updateActive();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      accept(activeIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault(); // closes just this list, not the whole window behind it
      close();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  list.addEventListener('mousedown', (e) => {
    const itemEl = e.target.closest('.autocomplete-item');
    if (itemEl) { e.preventDefault(); accept(Number(itemEl.dataset.index)); }
  });
}

// Fully themed replacement for a native <select> with a small fixed option list (status, bet
// type) — the underlying <select> keeps working exactly as before (same id, value, required,
// 'change' event) for the rest of the code, since a native <select>'s own open dropdown can't
// be fully themed cross-browser. Only its visual rendering is replaced with a clickable proxy
// that opens the same autocomplete-list widget used everywhere else.
function attachSelectDropdown(select) {
  select.tabIndex = -1;
  const parent = select.parentNode;
  const wrap = document.createElement('div');
  wrap.className = 'autocomplete-wrap select-dropdown-wrap';
  parent.insertBefore(wrap, select);
  if (parent.tagName === 'LABEL') {
    // Move the real <select> out of the <label> entirely, rather than leaving it nested inside
    // (just hidden) — a label's default action on click is to focus/activate whichever form
    // control it contains, which would otherwise fight this proxy for focus on every click and
    // close the list almost as soon as it opens. It stays in the form (just relocated) so
    // `.value` reads/writes and the 'change' event keep working everywhere else in the code.
    parent.parentNode.insertBefore(select, parent.nextSibling);
  } else {
    wrap.appendChild(select);
  }
  select.hidden = true;

  const proxy = document.createElement('div');
  proxy.className = 'select-dropdown-proxy';
  proxy.tabIndex = 0;
  wrap.appendChild(proxy);

  const list = document.createElement('div');
  list.className = 'autocomplete-list';
  list.hidden = true;
  wrap.appendChild(list);

  const getOptions = () => [...select.options].filter(o => !o.disabled);

  function syncProxyText() {
    const opt = select.options[select.selectedIndex];
    proxy.textContent = opt ? opt.textContent : '';
  }

  let activeIndex = -1;

  function updateActive() {
    [...list.children].forEach((el, i) => el.classList.toggle('active', i === activeIndex));
  }

  function close() {
    list.hidden = true;
    list.innerHTML = '';
    activeIndex = -1;
  }

  function open() {
    const opts = getOptions();
    activeIndex = Math.max(0, opts.findIndex(o => o.value === select.value));
    list.innerHTML = opts.map((o, i) => `<div class="autocomplete-item ${i === activeIndex ? 'active' : ''}" data-index="${i}">${escapeHtml(o.textContent)}</div>`).join('');
    list.hidden = false;
  }

  function accept(index) {
    const opts = getOptions();
    if (index < 0 || index >= opts.length) return;
    select.value = opts[index].value;
    close();
    syncProxyText();
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  proxy.addEventListener('mousedown', (e) => {
    e.preventDefault();
    proxy.focus();
    if (list.hidden) open(); else close();
  });
  // The proxy sits inside a <label>, and a label's default action on 'click' (a separate event
  // from 'mousedown') is to focus/activate its associated form control — here, that's the real
  // (hidden) <select>, not this proxy. Left unchecked, that steals focus straight back off the
  // proxy the instant it's clicked, firing the blur-close handler below almost immediately.
  proxy.addEventListener('click', (e) => e.preventDefault());
  proxy.addEventListener('keydown', (e) => {
    if (list.hidden) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = Math.min(activeIndex + 1, getOptions().length - 1);
      updateActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = Math.max(activeIndex - 1, 0);
      updateActive();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      accept(activeIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault(); // closes just this list, not the whole window behind it
      close();
    }
  });
  proxy.addEventListener('blur', () => setTimeout(close, 150));
  list.addEventListener('mousedown', (e) => {
    const itemEl = e.target.closest('.autocomplete-item');
    if (itemEl) { e.preventDefault(); accept(Number(itemEl.dataset.index)); }
  });

  select.addEventListener('change', syncProxyText);
  // Existing code elsewhere sets `.value` directly (e.g. loading a bet into the edit form) —
  // that doesn't fire a 'change' event, so intercept the setter itself to keep the proxy text
  // in sync no matter how the value gets changed. betForm.reset() bypasses even that (native
  // form reset doesn't go through the IDL setter), so also resync on the form's 'reset' event.
  const nativeValueDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(select, 'value', {
    get() { return nativeValueDescriptor.get.call(select); },
    set(v) { nativeValueDescriptor.set.call(select, v); syncProxyText(); },
    configurable: true,
  });
  if (select.form) select.form.addEventListener('reset', () => syncProxyText());
  syncProxyText();
}

// Generic themed autocomplete dropdown — used for competition, selection, market, and
// bookmaker so they all get the site's own styling instead of the browser's unthemed native
// popup. `showAllWhenEmpty` makes clicking into an empty field browse every known value
// immediately (like the old bookmaker <select> did), instead of waiting for the first keystroke
// — appropriate for short lists like bookmakers, not for selection/market which can grow large.
function attachAutocomplete(input, getSuggestions, onAccept, { showAllWhenEmpty = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'autocomplete-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);

  const list = document.createElement('div');
  list.className = 'autocomplete-list';
  list.hidden = true;
  wrap.appendChild(list);

  let items = [];
  let activeIndex = -1;

  function updateActive() {
    [...list.children].forEach((el, i) => el.classList.toggle('active', i === activeIndex));
    list.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }

  function close() {
    list.hidden = true;
    list.innerHTML = '';
    items = [];
    activeIndex = -1;
  }

  // `force` is used when the user presses ArrowDown on a closed list, so the keyboard can
  // open the suggestions even for an empty selection/market field.
  function render(force = false) {
    const query = input.value.trim().toLowerCase();
    if (!query) {
      if (!showAllWhenEmpty && force !== true) { close(); return; }
      items = getSuggestions(input).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })).slice(0, 20);
    } else {
      items = getSuggestions(input)
        .filter(v => v.toLowerCase().startsWith(query) && v.toLowerCase() !== query)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
        .slice(0, 8);
    }
    if (items.length === 0) { close(); return; }
    activeIndex = 0;
    list.innerHTML = items.map((v, i) => `<div class="autocomplete-item ${i === 0 ? 'active' : ''}" data-index="${i}">${escapeHtml(v)}</div>`).join('');
    list.hidden = false;
  }

  function accept(index) {
    if (index < 0 || index >= items.length) return;
    input.value = items[index];
    close();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (onAccept) onAccept();
  }

  input.addEventListener('input', render);
  if (showAllWhenEmpty) {
    // Listening for 'focus' alone isn't enough — if the field happens to already be focused
    // (e.g. the browser auto-focuses the first empty required field when the modal opens),
    // clicking it again fires no new focus event, so the list would never open.
    input.addEventListener('focus', render);
    input.addEventListener('click', render);
  }
  input.addEventListener('keydown', (e) => {
    if (list.hidden) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        render(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = Math.min(activeIndex + 1, items.length - 1);
      updateActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = Math.max(activeIndex - 1, 0);
      updateActive();
    } else if (e.key === 'Enter') {
      if (activeIndex >= 0) {
        e.preventDefault();
        accept(activeIndex);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault(); // closes just this list, not the whole window behind it
      close();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  list.addEventListener('mousedown', (e) => {
    const itemEl = e.target.closest('.autocomplete-item');
    if (itemEl) { e.preventDefault(); accept(Number(itemEl.dataset.index)); }
  });
}

// Competition: only suggest terms that have been used at least five times in saved bets,
// merged with whatever's already been typed into other selection rows in this open form,
// so a competition typed on row 1 can still be auto-suggested while typing row 2 even on
// its very first use — before the bet is saved and it becomes part of bet history.
// `excludeInput` is passed so the field currently being typed into never suggests its own
// in-progress text back to itself.
function getCompetitionSuggestions(excludeInput) {
  const frequentCompetitions = getFrequentTerms('competition', 4);
  const liveCompetitions = [...selectionsEditor.querySelectorAll('.sel-competition')]
    .filter(el => el !== excludeInput)
    .map(el => el.value.trim())
    .filter(Boolean);
  return [...new Set([...frequentCompetitions, ...liveCompetitions])];
}


betForm.addEventListener('submit', (e) => {
  e.preventDefault();

  const id = document.getElementById('bet-id').value || makeId();
  const existingBet = bets.find(b => b.id === id);
  const status = document.getElementById('f-status').value;
  const betType = document.getElementById('f-bet-type').value;
  const winStake = Number(document.getElementById('f-win-stake').value) || 0;
  const ewStake = betType === 'each-way' ? (Number(document.getElementById('f-ew-stake').value) || 0) : null;
  const manualOdds = isManualOddsMode();
  const boostPercent = getBoostPercent();
  const freeBet = isFreeBet();

  const selectionsData = getSelectionRowsData();
  const selections = selectionsData
    .filter(s => s.selection)
    .map(s => {
      // Carry over the won/placed tick from the existing bet's matching selection, so
      // editing a bet (e.g. fixing a price) doesn't wipe out progress tracked on open bets.
      // Rows loaded from the saved bet are matched by position, so editing the name/market/
      // competition keeps the result; only brand-new rows fall back to matching on the text.
      const priorMatch = s.origIndex !== undefined
        ? existingBet?.selections[Number(s.origIndex)]
        : existingBet?.selections.find(old =>
            old.selection === s.selection && old.market === s.market && old.competition === s.competition
          );
      // Settling a bet as Won manually (rather than ticking each selection individually)
      // should still colour every non-void selection the same way the tick would have. And
      // reverting a bet back to Open (e.g. undoing an accidental lost/won tick) should clear
      // every selection's result too, rather than leaving a stale won/placed/lost mark behind.
      // That clear only applies when the bet's status actually changes back to Open in this
      // edit — a bet that was already Open keeps the selections ticked won so far.
      const revertedToOpen = status === 'open' && existingBet && existingBet.status !== 'open';
      const result = revertedToOpen ? null : (status === 'won' && !s.void) ? 'won' : (priorMatch?.result || null);
      return {
        selection: s.selection,
        market: s.market,
        competition: s.competition,
        price: s.price,
        ewFraction: betType === 'each-way' ? s.ewFraction : '',
        ewPlaces: betType === 'each-way' && s.ewPlaces !== '' ? Number(s.ewPlaces) : null,
        result,
        void: s.void,
      };
    });

  if (selections.length === 0) {
    alert('Add at least one selection.');
    return;
  }

  let totalOdds, totalOddsRaw, placeOdds, potentialReturn;

  if (manualOdds) {
    totalOddsRaw = document.getElementById('f-odds').value.trim();
    totalOdds = parseOddsToDecimal(totalOddsRaw);
    if (isNaN(totalOdds)) {
      alert('Enter valid total odds (e.g. 250.0 or 249/1).');
      return;
    }
    placeOdds = null;
    const rawPotential = document.getElementById('f-potential-return').value.trim();
    potentialReturn = rawPotential === '' ? null : Number(rawPotential.replace(/[£,\s]/g, ''));
    if (rawPotential !== '' && isNaN(potentialReturn)) {
      alert('Enter a valid potential return.');
      return;
    }
  } else {
    const totals = computeTotals(selectionsData, betType);
    if (isNaN(totals.winDecimal)) {
      alert('Enter a valid price for every selection (e.g. 7/2 or 3.5), or tick "enter total odds manually".');
      return;
    }
    if (betType === 'each-way' && isNaN(totals.placeDecimal)) {
      alert('Enter valid each-way terms (fraction) for every selection.');
      return;
    }
    totalOdds = totals.winDecimal;
    totalOddsRaw = null;
    placeOdds = betType === 'each-way' ? totals.placeDecimal : null;
    const stake = winStake + (betType === 'each-way' ? (ewStake || 0) : 0);
    potentialReturn = computeFinalReturn(computePotentialReturn(totals, betType, winStake, ewStake || 0), stake, freeBet, boostPercent).finalReturn;
    if (isNaN(potentialReturn)) potentialReturn = null;
  }

  const bet = {
    id,
    datePlaced: document.getElementById('f-date').value,
    bookmaker: document.getElementById('f-bookmaker').value.trim(),
    status,
    betType,
    winStake,
    eachWayStake: ewStake,
    oddsManual: manualOdds,
    totalOdds: Number(totalOdds.toFixed(2)),
    totalOddsRaw: totalOddsRaw || null,
    placeOdds: placeOdds !== null ? Number(placeOdds.toFixed(2)) : null,
    boostPercent: boostPercent > 0 ? boostPercent : null,
    freeBet,
    potentialReturn: potentialReturn === null ? null : Number(potentialReturn.toFixed(2)),
    actualReturn: document.getElementById('f-actual-return').value === '' ? null : Number(document.getElementById('f-actual-return').value),
    selections,
  };

  const existingIndex = bets.findIndex(b => b.id === id);
  if (existingIndex >= 0) {
    bets[existingIndex] = bet;
  } else {
    bets.push(bet);
    currentPage = 1;
  }

  saveBets();
  closeModal();
  render();
});

// Each-way bets always stake the same amount win and each-way — the field is readonly and
// just mirrors the win stake, rather than being independently editable.
function mirrorEwStakeFromWinStake() {
  if (document.getElementById('f-bet-type').value !== 'each-way') return;
  document.getElementById('f-ew-stake').value = document.getElementById('f-win-stake').value;
}

document.getElementById('f-bet-type').addEventListener('change', () => {
  updateEwFieldsVisibility();
  mirrorEwStakeFromWinStake();
  recalcModalTotals();
});
document.getElementById('f-manual-odds').addEventListener('change', updateOddsMode);
document.getElementById('f-boost-applied').addEventListener('change', updateBoostFieldVisibility);
document.getElementById('f-boost-percent').addEventListener('input', recalcModalTotals);
document.getElementById('f-free-bet').addEventListener('change', recalcModalTotals);
document.getElementById('f-win-stake').addEventListener('input', () => {
  mirrorEwStakeFromWinStake();
  recalcModalTotals();
});
document.getElementById('f-odds').addEventListener('input', recalcModalTotals);
// For a win-only bet marked Won, actual return can only ever equal potential return —
// so rather than a one-off copy (which could freeze in a stale value from mid-typing),
// this keeps the field locked and continuously mirrored while that's true.
function updateActualReturnMode() {
  const status = document.getElementById('f-status').value;
  const betType = document.getElementById('f-bet-type').value;
  const actualReturnField = document.getElementById('f-actual-return');
  const isWonWinOnly = status === 'won' && betType === 'win';

  actualReturnField.readOnly = isWonWinOnly;

  if (isWonWinOnly) {
    const rawPotential = document.getElementById('f-potential-return').value.trim();
    const potentialNum = rawPotential === '' ? NaN : Number(rawPotential.replace(/[£,\s]/g, ''));
    actualReturnField.value = isNaN(potentialNum) ? '' : potentialNum;
  } else if (status === 'lost' && actualReturnField.value === '') {
    actualReturnField.value = 0;
  } else if (status === 'open') {
    // Actual return has no meaning until a bet is settled — clear any value left over
    // from a previous status (e.g. reverting a bet that was marked lost by mistake).
    actualReturnField.value = '';
  }
}

document.getElementById('f-status').addEventListener('change', updateActualReturnMode);
attachAutocomplete(document.getElementById('f-bookmaker'), getKnownBookmakers, null, { showAllWhenEmpty: true });
attachSelectDropdown(document.getElementById('f-status'));
attachSelectDropdown(document.getElementById('f-bet-type'));
attachSelectDropdown(document.getElementById('filter-bookmaker'));
attachSelectDropdown(document.getElementById('filter-bet-type'));
attachSelectDropdown(document.getElementById('sort-by'));
selectionsEditor.addEventListener('input', (e) => {
  if (e.target.matches('.sel-price, .sel-ew-fraction, .sel-ew-places')) recalcModalTotals();

  if (e.target.matches('.sel-ew-fraction')) {
    const placesField = e.target.closest('.ew-fields').querySelector('.places-field');
    const winOnly = isWinOnlyFraction(e.target.value);
    placesField.hidden = winOnly;
    if (winOnly) placesField.querySelector('.sel-ew-places').value = '';
  }
});
// Covers typing a selection name out in full and tabbing/clicking away, rather than picking
// it from the dropdown (which triggers the same auto-fill via attachAutocomplete's onAccept).
selectionsEditor.addEventListener('focusout', (e) => {
  if (!e.target.matches('.sel-selection')) return;
  autofillCompetitionFromSelection(e.target.closest('.selection-block'));
});
selectionsEditor.addEventListener('change', (e) => {
  if (!e.target.matches('.sel-void')) return;
  const block = e.target.closest('.selection-block');
  const isVoid = e.target.checked;
  const priceField = block.querySelector('.sel-price');
  priceField.disabled = isVoid;
  priceField.required = !isVoid && !isManualOddsMode();
  const ewFields = block.querySelector('.ew-fields');
  if (ewFields) ewFields.querySelectorAll('input').forEach(inp => { inp.disabled = isVoid; });
  recalcModalTotals();
});
selectionsEditor.addEventListener('dragover', (e) => {
  if (!draggedSelectionBlock) return;
  e.preventDefault();
  const targetBlock = e.target.closest('.selection-block');
  if (!targetBlock || targetBlock === draggedSelectionBlock) return;
  const rect = targetBlock.getBoundingClientRect();
  const isBelowMidpoint = e.clientY > rect.top + rect.height / 2;
  selectionsEditor.insertBefore(draggedSelectionBlock, isBelowMidpoint ? targetBlock.nextSibling : targetBlock);
});
document.getElementById('btn-add').addEventListener('click', () => openModal(null));
document.getElementById('btn-close-stat-detail').addEventListener('click', () => {
  document.getElementById('stat-detail-backdrop').hidden = true;
});
document.getElementById('btn-top-selections').addEventListener('click', openTopSelectionsModal);
document.getElementById('btn-top-selections-back').addEventListener('click', renderTopSelectionsRanking);
document.getElementById('btn-close-top-selections').addEventListener('click', () => {
  document.getElementById('top-selections-backdrop').hidden = true;
});

document.getElementById('btn-hedging').addEventListener('click', openHedgingModal);
document.getElementById('btn-hedging-back').addEventListener('click', () => {
  if (hedgingBackAction) hedgingBackAction();
});
document.getElementById('btn-close-hedging').addEventListener('click', () => {
  document.getElementById('hedging-backdrop').hidden = true;
});

document.getElementById('btn-close-modal').addEventListener('click', closeModalWithConfirm);
document.getElementById('btn-modal-back').addEventListener('click', closeModalWithConfirm);
document.getElementById('btn-cancel').addEventListener('click', closeModalWithConfirm);
document.getElementById('btn-add-selection').addEventListener('click', () => { modalDirty = true; addSelectionRow(); recalcModalTotals(); });

document.getElementById('btn-delete-bet').addEventListener('click', () => {
  const id = document.getElementById('bet-id').value;
  if (id && confirm('Delete this bet?')) {
    const snapshot = JSON.stringify(bets);
    bets = bets.filter(b => b.id !== id);
    saveBets();
    closeModal();
    render();
    showUndoToast('Bet deleted.', snapshot);
  }
});

// ---------- Filters ----------

['search-input', 'filter-status', 'filter-bookmaker', 'filter-bet-type', 'filter-free-bet', 'filter-date-from', 'filter-date-to', 'sort-by'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => { currentPage = 1; render(); });
  document.getElementById(id).addEventListener('change', () => { currentPage = 1; render(); });
});

document.getElementById('btn-clear-filters').addEventListener('click', () => {
  document.getElementById('search-input').value = '';
  document.getElementById('filter-status').value = '';
  document.getElementById('filter-bookmaker').value = '';
  document.getElementById('filter-bet-type').value = '';
  document.getElementById('filter-free-bet').checked = false;
  document.getElementById('filter-date-from').value = '';
  document.getElementById('filter-date-to').value = '';
  document.getElementById('sort-by').value = 'date-desc';
  currentPage = 1;
  render();
});

// ---------- Export / Import ----------

const LAST_EXPORT_KEY = 'accaTracker.lastExport.v1';
const BACKUP_SNOOZE_KEY = 'accaTracker.backupSnooze.v1';
const BACKUP_MAX_AGE_DAYS = 7;

function getLastExportDate() {
  try {
    const raw = localStorage.getItem(LAST_EXPORT_KEY);
    const d = raw ? new Date(raw) : null;
    return d && !isNaN(d.getTime()) ? d : null;
  } catch (e) {
    return null;
  }
}

function describeDaysAgo(days) {
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

// Shows when the last backup was in the footer, and a banner at the top when there's no
// backup on record or the last one is a week or more old (unless snoozed until tomorrow).
function renderBackupReminder() {
  const last = getLastExportDate();
  const days = last ? Math.max(0, Math.floor((Date.now() - last.getTime()) / 86400000)) : null;
  document.getElementById('last-backup-info').textContent = last ? `Last backup: ${describeDaysAgo(days)}.` : 'No backup recorded yet.';

  let snoozedToday = false;
  try { snoozedToday = localStorage.getItem(BACKUP_SNOOZE_KEY) === new Date().toISOString().slice(0, 10); } catch (e) {}
  const overdue = days === null || days >= BACKUP_MAX_AGE_DAYS;
  document.getElementById('backup-banner-text').textContent = days === null
    ? "You haven't exported a backup yet. Your bets only exist in this browser."
    : `Your last backup was ${days} days ago. Export a fresh one to keep your history safe.`;
  document.getElementById('backup-banner').hidden = !(overdue && !snoozedToday);
}

function exportBackup() {
  const payload = { app: 'acca-tracker', version: 2, exportedAt: new Date().toISOString(), bets };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `acca-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  try { localStorage.setItem(LAST_EXPORT_KEY, new Date().toISOString()); } catch (e) {}
  renderBackupReminder();
}

document.getElementById('btn-export').addEventListener('click', exportBackup);
document.getElementById('btn-banner-export').addEventListener('click', exportBackup);
document.getElementById('btn-banner-snooze').addEventListener('click', () => {
  try { localStorage.setItem(BACKUP_SNOOZE_KEY, new Date().toISOString().slice(0, 10)); } catch (e) {}
  renderBackupReminder();
});

document.getElementById('btn-import').addEventListener('click', () => {
  document.getElementById('import-file').click();
});

// A bet from a file is only used if it has the basics every screen relies on — anything else
// would crash the list — so unreadable entries are counted and skipped rather than imported.
function isUsableBet(b) {
  return b && typeof b === 'object' && Array.isArray(b.selections)
    && typeof b.datePlaced === 'string' && typeof b.bookmaker === 'string' && typeof b.status === 'string';
}

// Importing is a two-step choice in a proper window (not a pop-up where "Cancel" secretly means
// "replace everything"): see what's in the file, then Add the new bets, Replace everything
// (with its own confirmation), or Cancel. Every outcome can be undone straight afterwards.
function openImportDialog(fileBets, unreadableCount) {
  const backdrop = document.getElementById('import-backdrop');
  const body = document.getElementById('import-body');
  const existingIds = new Set(bets.map(b => b.id));
  const usable = fileBets.filter(isUsableBet);
  const unreadable = unreadableCount + (fileBets.length - usable.length);
  const newBets = usable.filter(b => !b.id || !existingIds.has(b.id));
  const alreadyHere = usable.length - newBets.length;
  const withIds = list => list.map(b => (b.id ? b : { ...b, id: makeId() }));
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

  const showChoices = () => {
    document.getElementById('import-title').textContent = 'Import backup';
    body.innerHTML = `
      <p class="import-lead">This file has <b>${plural(fileBets.length + unreadableCount, 'bet')}</b>. You currently have <b>${plural(bets.length, 'bet')}</b>.</p>
      <ul class="import-summary">
        <li><b>${newBets.length.toLocaleString()}</b> ${newBets.length === 1 ? 'is' : 'are'} new</li>
        <li><b>${alreadyHere.toLocaleString()}</b> ${alreadyHere === 1 ? 'is' : 'are'} already in your tracker and will be skipped</li>
        ${unreadable ? `<li><b>${unreadable.toLocaleString()}</b> couldn't be read and will be skipped</li>` : ''}
      </ul>
      <div class="import-actions">
        <button type="button" class="btn btn-primary" data-import="merge" ${newBets.length === 0 ? 'disabled' : ''}>${newBets.length === 0 ? 'Nothing new to add' : `Add the ${plural(newBets.length, 'new bet')}`}</button>
        <button type="button" class="btn btn-ghost" data-import="replace" ${usable.length === 0 ? 'disabled' : ''}>Replace all my bets…</button>
        <button type="button" class="btn btn-ghost" data-import="cancel">Cancel</button>
      </div>`;
  };

  const showReplaceConfirm = () => {
    document.getElementById('import-title').textContent = 'Replace all bets?';
    body.innerHTML = `
      <p class="import-lead">This will remove your current <b>${plural(bets.length, 'bet')}</b> and replace them with the <b>${plural(usable.length, 'bet')}</b> in this file.</p>
      <p class="import-note">Anything that isn't in the file will be gone. You'll get a few seconds to undo, but if you're not sure, go back and export a backup first.</p>
      <div class="import-actions">
        <button type="button" class="btn btn-danger" data-import="replace-confirm">Replace all bets</button>
        <button type="button" class="btn btn-ghost" data-import="back">Go back</button>
      </div>`;
  };

  body.onclick = (e) => {
    const action = e.target.closest('[data-import]')?.dataset.import;
    if (!action) return;
    if (action === 'cancel') { backdrop.hidden = true; return; }
    if (action === 'replace') { showReplaceConfirm(); return; }
    if (action === 'back') { showChoices(); return; }
    const snapshot = JSON.stringify(bets);
    if (action === 'merge') {
      bets.push(...withIds(newBets));
      showUndoToast(`Added ${plural(newBets.length, 'bet')}.`, snapshot);
    } else if (action === 'replace-confirm') {
      const before = bets.length;
      bets = withIds(usable);
      showUndoToast(`Replaced ${plural(before, 'bet')} with ${plural(usable.length, 'bet')}.`, snapshot);
    }
    backdrop.hidden = true;
    saveBets();
    currentPage = 1;
    render();
  };

  showChoices();
  backdrop.hidden = false;
}

document.getElementById('btn-close-import').addEventListener('click', () => {
  document.getElementById('import-backdrop').hidden = true;
});

document.getElementById('import-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      // Older backups are just a list of bets; newer ones wrap the list in an object (and
      // backups made while the P&L Tracker existed also carry its data, which is ignored).
      const imported = Array.isArray(parsed) ? parsed : parsed?.bets;
      if (!Array.isArray(imported)) throw new Error('Invalid file format');
      openImportDialog(imported, 0);
    } catch (err) {
      alert('Could not import file: ' + err.message);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

// ---------- Closing windows with Escape or a click outside ----------

// Checked in this order, so Escape always closes whichever window is on top.
const CLOSABLE_WINDOWS = [
  { backdrop: 'bulk-backdrop', close: () => closeBulkModal() },
  { backdrop: 'import-backdrop', close: () => { document.getElementById('import-backdrop').hidden = true; } },
  { backdrop: 'modal-backdrop', close: () => closeModalWithConfirm() },
  { backdrop: 'hedging-backdrop', close: () => { document.getElementById('hedging-backdrop').hidden = true; } },
  { backdrop: 'top-selections-backdrop', close: () => { document.getElementById('top-selections-backdrop').hidden = true; } },
  { backdrop: 'stat-detail-backdrop', close: () => { document.getElementById('stat-detail-backdrop').hidden = true; } },
];

document.addEventListener('keydown', (e) => {
  // Skip when something else already handled Escape (e.g. an open dropdown list closing itself).
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (settlePopover) { closeSettlePopover(); return; }
  const open = CLOSABLE_WINDOWS.find(w => !document.getElementById(w.backdrop).hidden);
  if (open) open.close();
});

// Only a click that both starts and ends on the dark backdrop counts, so dragging to select
// text inside a window and releasing outside it doesn't close it by accident.
CLOSABLE_WINDOWS.forEach(w => {
  const backdrop = document.getElementById(w.backdrop);
  let pressedOnBackdrop = false;
  backdrop.addEventListener('mousedown', (e) => { pressedOnBackdrop = e.target === backdrop; });
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && pressedOnBackdrop) w.close();
    pressedOnBackdrop = false;
  });
});

// ---------- Remembering filters between visits ----------

const FILTER_PREFS_KEY = 'accaTracker.filters.v1';
const FILTER_FIELDS = ['search-input', 'filter-status', 'filter-bookmaker', 'filter-bet-type', 'filter-date-from', 'filter-date-to', 'sort-by'];

function saveFilterPrefs() {
  try {
    const prefs = { pageSize, freeBet: document.getElementById('filter-free-bet').checked };
    FILTER_FIELDS.forEach(id => { prefs[id] = document.getElementById(id).value; });
    localStorage.setItem(FILTER_PREFS_KEY, JSON.stringify(prefs));
  } catch (e) { /* remembering filters is a convenience — never worth an error */ }
}

function restoreFilterPrefs() {
  try {
    const prefs = JSON.parse(localStorage.getItem(FILTER_PREFS_KEY) || 'null');
    if (!prefs || typeof prefs !== 'object') return;
    if (PAGE_SIZE_OPTIONS.includes(prefs.pageSize)) pageSize = prefs.pageSize;
    renderBookmakerFilterOptions(); // the bookmaker list has to exist before it can be selected
    FILTER_FIELDS.forEach(id => {
      if (typeof prefs[id] === 'string') document.getElementById(id).value = prefs[id];
    });
    document.getElementById('filter-free-bet').checked = prefs.freeBet === true;
  } catch (e) { /* ignore unreadable preferences */ }
}

// ---------- Init ----------

restoreFilterPrefs();
render();
renderBackupReminder();
