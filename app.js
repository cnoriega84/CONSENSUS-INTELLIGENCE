const DATA_API = 'https://data-api.polymarket.com';

const els = {
  refreshBtn: document.querySelector('#refreshBtn'),
  category: document.querySelector('#category'),
  timePeriod: document.querySelector('#timePeriod'),
  limit: document.querySelector('#limit'),
  minTraders: document.querySelector('#minTraders'),
  minValue: document.querySelector('#minValue'),
  positionMode: document.querySelector('#positionMode'),
  minTraderPnl: document.querySelector('#minTraderPnl'),
  filter: document.querySelector('#filter'),
  status: document.querySelector('#status'),
  stats: document.querySelector('#stats'),
  tbody: document.querySelector('#consensusTable tbody'),
  cards: document.querySelector('#consensusCards'),
  chips: document.querySelector('#traderChips'),
  template: document.querySelector('#rowTemplate')
};

let lastData = null;
let currentRequestId = 0;
const previousConsensus = new Map();

const usd = n => Number(n || 0).toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const pct = n => `${Math.round(Number(n || 0) * 100)}%`;
const signedPct = n => `${Math.round(Number(n || 0) * 100) > 0 ? '+' : ''}${Math.round(Number(n || 0) * 100)}%`;
const short = s => s && s.length > 18 ? `${s.slice(0, 6)}…${s.slice(-4)}` : (s || '');
const tone = n => Number(n) > 0 ? 'positive' : Number(n) < 0 ? 'negative' : 'neutral';
const escapeHtml = s => String(s ?? '').replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch]));

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function clamp(val, min, max) { return Math.min(max, Math.max(min, parseInt(val, 10) || min)); }
function num(x, fallback = 0) { const n = Number(x); return Number.isFinite(n) ? n : fallback; }
function median(values) { const xs = values.map(Number).filter(Number.isFinite).sort((a,b)=>a-b); if (!xs.length) return 0; const mid = Math.floor(xs.length / 2); return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2; }
function stdDev(values) { const xs = values.map(Number).filter(Number.isFinite); if (xs.length < 2) return 0; const mean = xs.reduce((a,b)=>a+b,0) / xs.length; return Math.sqrt(xs.reduce((s,x)=>s + (x - mean) ** 2, 0) / xs.length); }
async function mapLimit(items, limit, fn) { const results = new Array(items.length); let i = 0; async function worker(){ while(i < items.length){ const idx = i++; results[idx] = await fn(items[idx], idx); } } await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker)); return results; }

async function fetchJson(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`Polymarket API ${res.status}`);
    return res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`Polymarket API timeout after ${timeoutMs}ms`);
    throw err;
  } finally { clearTimeout(timer); }
}

function sanitizedInputs() {
  return {
    category: els.category.value,
    timePeriod: els.timePeriod.value,
    limit: clamp(els.limit.value, 1, 50),
    minTraders: clamp(els.minTraders.value, 2, 20),
    minValue: Math.max(0, parseInt(els.minValue.value, 10) || 0),
    positionMode: els.positionMode.value,
    minTraderPnl: Math.max(0, parseInt(els.minTraderPnl.value, 10) || 0)
  };
}

function normalizeLeaderboard(rows) {
  return rows.map((r, idx) => ({
    rank: Number(r.rank || idx + 1),
    wallet: r.proxyWallet || r.user || r.address,
    userName: r.userName || r.name || r.proxyWallet,
    pnl: num(r.pnl),
    vol: num(r.vol),
    profileImage: r.profileImage,
    xUsername: r.xUsername,
    verifiedBadge: Boolean(r.verifiedBadge),
    traderQuality: Math.min(100, Math.max(1, Math.round(Math.log10(Math.max(10, num(r.pnl) + 100)) * 22)))
  })).filter(t => t.wallet);
}

function normalizePosition(p, trader) {
  return {
    traderRank: trader.rank,
    traderName: trader.userName,
    traderWallet: trader.wallet,
    traderPnl: trader.pnl,
    traderLifetimePnl: trader.pnl,
    traderVol: trader.vol,
    traderQuality: trader.traderQuality,
    traderSkillWeight: Math.log10(Math.max(100, num(trader.pnl) + 100)),
    conditionId: p.conditionId,
    asset: p.asset,
    title: p.title || '(untitled market)',
    slug: p.slug,
    eventSlug: p.eventSlug,
    outcome: p.outcome || String(p.outcomeIndex ?? ''),
    outcomeIndex: p.outcomeIndex,
    size: num(p.size),
    avgPrice: num(p.avgPrice),
    curPrice: num(p.curPrice),
    initialValue: num(p.initialValue),
    currentValue: num(p.currentValue),
    cashPnl: num(p.cashPnl),
    realizedPnl: num(p.realizedPnl),
    positionPnl: num(p.cashPnl) + num(p.realizedPnl),
    percentPnl: num(p.percentPnl),
    totalBought: num(p.totalBought),
    endDate: p.endDate,
    icon: p.icon,
    marketUrl: p.slug ? `https://polymarket.com/market/${p.slug}` : (p.eventSlug ? `https://polymarket.com/event/${p.eventSlug}` : null),
    traderUrl: `https://polymarket.com/profile/${trader.wallet}`
  };
}

function scoreConsensus(group, traderCount) {
  const uniqueTraders = group.traders.length;
  const breadth = uniqueTraders / Math.max(1, traderCount);
  const profitableRatio = group.traders.filter(t => t.positionPnl > 0).length / Math.max(1, uniqueTraders);
  const avgTraderSkillWeight = group.avgTraderSkillWeight || 2;
  const skillMultiplier = Math.min(1.18, Math.max(0.9, 0.9 + ((avgTraderSkillWeight - 2) * 0.05)));
  const entryPrice = Math.max(0.01, group.medianAvgPrice);
  const relativePriceMove = Math.max(0, (group.medianCurPrice - group.medianAvgPrice) / entryPrice);
  const priceMoveScore = Math.min(100, relativePriceMove * 100);
  const diversityScore = Math.min(1, stdDev(group.avgPrices) * 10) * 40;
  const totalValue = group.totalCurrentValue;
  const avgPosition = totalValue / Math.max(1, uniqueTraders);
  const concentration = group.topTraderValue / Math.max(1, totalValue);
  const valueWeight = Math.log10(Math.max(10, totalValue + 10));
  const price = group.medianCurPrice;
  const pricePenalty = (price > 0.93 || price < 0.04) ? 0.6 : 1;
  const concentrationPenalty = concentration > 0.7 ? 0.72 : concentration > 0.55 ? 0.86 : 1;
  const tinyPenalty = avgPosition < 50 ? 0.5 : avgPosition < 250 ? 0.75 : 1;
  const daysLeft = group.endDate ? (new Date(group.endDate) - Date.now()) / 86400000 : 999;
  const expiryPenalty = daysLeft < 3 ? 0.3 : daysLeft < 7 ? 0.65 : 1;
  let raw = uniqueTraders * 20 + breadth * 80 + profitableRatio * 70 + priceMoveScore * 0.85 + valueWeight * 15 + diversityScore;
  if (profitableRatio < 0.2 && group.relativePriceMoveFromAvg < -0.25) raw *= 0.4;
  else if (profitableRatio < 0.35 && group.relativePriceMoveFromAvg < -0.15) raw *= 0.65;
  return Math.round(raw * pricePenalty * concentrationPenalty * tinyPenalty * expiryPenalty * skillMultiplier);
}

function buildConsensus(positions, traders, opts = {}) {
  const minValue = num(opts.minValue, 25);
  const filtered = positions.filter(p => p.conditionId && p.outcome !== undefined && p.outcome !== null && p.currentValue >= minValue && p.size > 0);
  const map = new Map();
  for (const p of filtered) {
    const key = `${p.conditionId}::${p.outcome}`;
    if (!map.has(key)) {
      map.set(key, { key, conditionId:p.conditionId, title:p.title, outcome:p.outcome, slug:p.slug, eventSlug:p.eventSlug, icon:p.icon, marketUrl:p.marketUrl, endDate:p.endDate, traders:[], totalCurrentValue:0, totalInitialValue:0, totalCashPnl:0, totalRealizedPnl:0, totalPositionPnl:0, profitableTraderCount:0, traderSkillWeights:[], traderQualityScores:[], traderLifetimePnls:[], prices:[], avgPrices:[], sizes:[] });
    }
    const g = map.get(key);
    g.traders.push(p); g.totalCurrentValue += p.currentValue; g.totalInitialValue += p.initialValue; g.totalCashPnl += p.cashPnl; g.totalRealizedPnl += p.realizedPnl; g.totalPositionPnl += p.positionPnl;
    if (p.positionPnl > 0) g.profitableTraderCount += 1;
    g.traderSkillWeights.push(p.traderSkillWeight); g.traderQualityScores.push(num(p.traderQuality)); g.traderLifetimePnls.push(num(p.traderLifetimePnl)); g.prices.push(p.curPrice); g.avgPrices.push(p.avgPrice); g.sizes.push(p.size);
  }
  return [...map.values()].map(g => {
    g.traders.sort((a,b)=>b.currentValue-a.currentValue);
    g.traderCount = g.traders.length;
    g.topTraderValue = g.traders[0]?.currentValue || 0;
    g.medianCurPrice = median(g.prices);
    g.medianAvgPrice = median(g.avgPrices);
    g.priceMoveFromAvg = g.medianCurPrice - g.medianAvgPrice;
    g.relativePriceMoveFromAvg = g.medianAvgPrice > 0 ? g.priceMoveFromAvg / g.medianAvgPrice : 0;
    g.entryPriceStdDev = stdDev(g.avgPrices);
    g.profitableRatio = g.profitableTraderCount / Math.max(1, g.traderCount);
    g.avgTraderSkillWeight = g.traderSkillWeights.reduce((a,b)=>a+b,0) / Math.max(1, g.traderSkillWeights.length);
    g.avgTraderQuality = Math.round(g.traderQualityScores.reduce((a,b)=>a+b,0) / Math.max(1, g.traderQualityScores.length));
    g.avgTraderLifetimePnl = g.traderLifetimePnls.reduce((a,b)=>a+b,0) / Math.max(1, g.traderLifetimePnls.length);
    g.positionQuality = Math.max(0, Math.min(100, Math.round((g.profitableRatio * 45) + (Math.max(-1, Math.min(1, g.relativePriceMoveFromAvg)) * 30) + (Math.min(1, g.entryPriceStdDev * 10) * 15) + (Math.min(1, Math.log10(Math.max(10, g.totalCurrentValue)) / 6) * 10))));
    g.signalClass = g.profitableRatio < 0.2 && g.relativePriceMoveFromAvg < -0.25 ? 'FAILING' : g.profitableRatio >= 0.7 && g.relativePriceMoveFromAvg > 0.1 ? 'WINNING' : 'WATCH';
    g.totalSize = g.sizes.reduce((a,b)=>a+b,0);
    g.daysLeft = g.endDate ? (new Date(g.endDate) - Date.now()) / 86400000 : null;
    g.consensusScore = scoreConsensus(g, traders.length);
    g.traderNames = g.traders.map(t => t.traderName);
    return g;
  }).filter(g => g.traderCount >= num(opts.minTraders, 2)).sort((a,b)=>b.consensusScore-b.consensusScore || b.totalCurrentValue-a.totalCurrentValue);
}

function applyTrend(consensus) {
  const now = Date.now();
  for (const g of consensus) {
    const previous = previousConsensus.get(g.key);
    const scoreDelta = previous ? g.consensusScore - previous.consensusScore : 0;
    const traderDelta = previous ? g.traderCount - previous.traderCount : 0;
    const valueDelta = previous ? g.totalCurrentValue - previous.totalCurrentValue : 0;
    g.trend = previous ? (scoreDelta > 5 || traderDelta > 0 ? 'up' : scoreDelta < -5 || traderDelta < 0 ? 'down' : 'flat') : 'new';
    g.trendDeltaScore = scoreDelta; g.trendDeltaTraders = traderDelta; g.trendDeltaValue = valueDelta;
    g.momentumScore = Math.max(-20, Math.min(30, scoreDelta + (traderDelta * 10)));
    g.signalStrength = Math.max(0, Math.round(g.consensusScore + g.momentumScore));
    previousConsensus.set(g.key, { consensusScore:g.consensusScore, traderCount:g.traderCount, totalCurrentValue:g.totalCurrentValue, time:now });
  }
  return consensus.sort((a,b)=>b.signalStrength-a.signalStrength || b.consensusScore-a.consensusScore || b.totalCurrentValue-a.totalCurrentValue);
}

async function getSmartMoney(opts) {
  const leaderboardUrl = new URL(`${DATA_API}/v1/leaderboard`);
  leaderboardUrl.searchParams.set('category', opts.category);
  leaderboardUrl.searchParams.set('timePeriod', opts.timePeriod);
  leaderboardUrl.searchParams.set('orderBy', 'PNL');
  leaderboardUrl.searchParams.set('limit', String(Math.min(50, Math.max(1, Number(opts.limit) || 30))));
  leaderboardUrl.searchParams.set('offset', '0');

  const leaderboardRaw = await fetchJson(leaderboardUrl);
  const traders = normalizeLeaderboard(Array.isArray(leaderboardRaw) ? leaderboardRaw : leaderboardRaw.data || []);

  const fetched = await mapLimit(traders, 6, async trader => {
    const url = new URL(`${DATA_API}/positions`);
    url.searchParams.set('user', trader.wallet);
    url.searchParams.set('limit', '500');
    url.searchParams.set('sortBy', 'CURRENT');
    url.searchParams.set('sortDirection', 'DESC');
    try {
      const raw = await fetchJson(url);
      const rows = Array.isArray(raw) ? raw : raw.data || [];
      return rows.map(p => normalizePosition(p, trader));
    } catch (err) {
      return { error: err.message, trader };
    }
  });

  const errors = fetched.filter(x => !Array.isArray(x));
  const positions = fetched.filter(Array.isArray).flat();
  let consensus = applyTrend(buildConsensus(positions, traders, opts));

  const mode = String(opts.positionMode || 'ALL').toUpperCase();
  if (mode === 'WINNING') consensus = consensus.filter(g => g.profitableRatio >= 0.6 && g.relativePriceMoveFromAvg > 0);
  else if (mode === 'LOSING') consensus = consensus.filter(g => g.profitableRatio < 0.35 || g.relativePriceMoveFromAvg < -0.15);

  if (Number(opts.minTraderPnl || 0) > 0) consensus = consensus.filter(g => g.avgTraderLifetimePnl >= Number(opts.minTraderPnl));

  return {
    generatedAt: new Date().toISOString(),
    settings: opts,
    traders,
    positions,
    consensus,
    errors,
    dataQuality: { requestedTraders: traders.length, successfulTraderFetches: fetched.filter(Array.isArray).length, failedTraderFetches: errors.length, incomplete: errors.length > 0 }
  };
}

function renderDataQuality(data) {
  if (!data.dataQuality?.incomplete) return '';
  return `<div class="quality-warning">PARTIAL DATA: ${data.dataQuality.failedTraderFetches} of ${data.dataQuality.requestedTraders} trader position fetches failed. Scores may be incomplete.</div>`;
}
function trendLabel(g) { if (g.trend === 'up') return 'heating up'; if (g.trend === 'down') return 'cooling'; if (g.trend === 'new') return 'new'; return 'flat'; }
function qualityClass(v) { v = Number(v || 0); return v >= 70 ? 'good' : v < 35 ? 'bad' : 'watch'; }

async function load() {
  const requestId = ++currentRequestId;
  els.status.textContent = 'Scanning leaderboard wallets and active positions...';
  els.refreshBtn.disabled = true;
  try {
    const data = await getSmartMoney(sanitizedInputs());
    if (requestId !== currentRequestId) return;
    lastData = data;
    render();
  } catch (err) {
    if (requestId !== currentRequestId) return;
    els.status.innerHTML = `<span class="negative">${escapeHtml(err.message)}. GitHub Pages can only use direct browser fetches. If Polymarket blocks CORS, use the optional server.js backend on Render/Vercel and set API_BASE in app.js.</span>`;
    if (lastData) render();
  } finally {
    if (requestId === currentRequestId) els.refreshBtn.disabled = false;
  }
}

function renderStats(data) {
  const consensusValue = data.consensus.reduce((s,g)=>s+Number(g.totalCurrentValue||0),0);
  els.stats.innerHTML = [['Top traders', data.traders.length], ['Positions scanned', data.positions.length], ['Consensus rows', data.consensus.length], ['Visible value', usd(consensusValue)]].map(([l,v]) => `<div class="stat"><strong>${v}</strong><span>${l}</span></div>`).join('');
}

function rowHtml(g, data) {
  const rel = Number(g.relativePriceMoveFromAvg || 0);
  const posQ = Number(g.positionQuality || 0);
  const traderQ = Number(g.avgTraderQuality || 0);
  const pAndL = g.totalPositionPnl ?? g.totalCashPnl;
  const title = escapeHtml(g.title);
  const outcome = escapeHtml(g.outcome);
  const holders = g.traders.slice(0, 5).map(t => `<div class="holder"><a target="_blank" rel="noopener" href="${t.traderUrl}">${escapeHtml(t.traderName || short(t.traderWallet || t.wallet))}</a><div class="small">${usd(t.currentValue)} · entry ${pct(t.avgPrice)} · now ${pct(t.curPrice)} · P/L <span class="${tone(t.positionPnl ?? t.cashPnl)}">${usd(t.positionPnl ?? t.cashPnl)}</span> · LT ${usd(t.traderLifetimePnl ?? t.traderPnl)}</div></div>`).join('');
  return {
    signal: `<span class="score-badge">${g.signalStrength ?? g.consensusScore}</span><div class="small">${escapeHtml(g.signalClass || trendLabel(g))}<br>${rel > 0 ? 'working' : rel < 0 ? 'underwater' : 'flat'}</div>`,
    score: `<strong>${g.consensusScore}</strong><div class="small">momentum ${(g.momentumScore || 0) > 0 ? '+' : ''}${Math.round(g.momentumScore || 0)}</div>`,
    market: `<div class="market-title">${title}</div><span class="outcome">${outcome}</span><div class="small">Ends: ${g.endDate ? new Date(g.endDate).toLocaleDateString() : 'unknown'}</div>`,
    traderCount: `<strong>${g.traderCount}</strong><div class="small">of ${data.traders.length} scanned</div>`,
    value: `<strong>${usd(g.totalCurrentValue)}</strong><div class="small">P/L: <span class="${tone(pAndL)}">${usd(pAndL)}</span></div>`,
    traderQuality: `<span class="quality-badge good">${traderQ || '—'}</span><div class="small">avg lifetime PnL<br>${usd(g.avgTraderLifetimePnl)}</div>`,
    positionQuality: `<span class="quality-badge ${qualityClass(posQ)}">${posQ}</span><div class="small">${escapeHtml(g.signalClass || 'WATCH')}</div>`,
    profitability: `<strong>${pct(g.profitableRatio)}</strong><div class="small">profitable holders</div>`,
    prices: `<strong>${pct(g.medianAvgPrice)} → ${pct(g.medianCurPrice)}</strong><div class="small">relative move: <span class="${tone(rel)}">${signedPct(rel)}</span></div>`,
    holders,
    links: g.marketUrl ? `<a target="_blank" rel="noopener" href="${g.marketUrl}">Open<br>market</a>` : '—'
  };
}

function renderCards(rows, data) {
  if (!rows.length) { els.cards.innerHTML = '<div class="signal-card empty-state">No positions match your filters.</div>'; return; }
  els.cards.innerHTML = rows.map(g => {
    const r = rowHtml(g, data);
    const rel = Number(g.relativePriceMoveFromAvg || 0);
    const topHolder = g.traders[0];
    return `<article class="signal-card">
      <div class="signal-card-top">
        <div><div class="signal-card-title">${escapeHtml(g.title)}</div><span class="outcome">${escapeHtml(g.outcome)}</span></div>
        <span class="score-badge">${g.signalStrength ?? g.consensusScore}</span>
      </div>
      <div class="signal-meta">
        <div><span>Signal</span><strong>${escapeHtml(g.signalClass || trendLabel(g))}</strong></div>
        <div><span>Traders</span><strong>${g.traderCount} / ${data.traders.length}</strong></div>
        <div><span>Total Value</span><strong>${usd(g.totalCurrentValue)}</strong></div>
        <div><span>P/L</span><strong class="${tone(g.totalPositionPnl)}">${usd(g.totalPositionPnl)}</strong></div>
        <div><span>Entry → Current</span><strong>${pct(g.medianAvgPrice)} → ${pct(g.medianCurPrice)}</strong></div>
        <div><span>Move</span><strong class="${tone(rel)}">${signedPct(rel)}</strong></div>
        <div><span>Trader Quality</span><strong>${g.avgTraderQuality || '—'}</strong></div>
        <div><span>Position Quality</span><strong>${g.positionQuality || 0}</strong></div>
      </div>
      <div class="small">Top holder: ${topHolder ? escapeHtml(topHolder.traderName || short(topHolder.traderWallet)) + ' · ' + usd(topHolder.currentValue) : '—'}</div>
      <div class="card-actions">${g.marketUrl ? `<a target="_blank" rel="noopener" href="${g.marketUrl}">Open market</a>` : ''}${topHolder ? `<a target="_blank" rel="noopener" href="${topHolder.traderUrl}">Top wallet</a>` : ''}</div>
    </article>`;
  }).join('');
}

function renderRows(data) {
  const q = els.filter.value.trim().toLowerCase();
  const rows = data.consensus.filter(g => !q || [g.title, g.outcome, ...(g.traderNames || [])].join(' ').toLowerCase().includes(q));
  els.tbody.innerHTML = '';
  renderCards(rows, data);
  if (rows.length === 0) {
    els.tbody.innerHTML = '<tr><td colspan="11" class="empty-state">No positions match your filters. Try ALL POSITIONS or lower Min Avg Trader PnL.</td></tr>';
    els.status.innerHTML = `${renderDataQuality(data)}No rows shown. Last updated ${new Date(data.generatedAt).toLocaleString()}.`;
    return;
  }
  for (const g of rows) {
    const node = els.template.content.cloneNode(true);
    const r = rowHtml(g, data);
    Object.entries(r).forEach(([cls, html]) => { node.querySelector(`.${cls}`).innerHTML = html; });
    els.tbody.appendChild(node);
  }
  els.status.innerHTML = `${renderDataQuality(data)}${rows.length} consensus row${rows.length !== 1 ? 's' : ''} shown. Last updated ${new Date(data.generatedAt).toLocaleString()}.`;
}

function renderTraders(data) {
  els.chips.innerHTML = data.traders.slice(0, 18).map(t => `<span class="chip">#${t.rank} ${escapeHtml(t.userName || short(t.wallet))} · ${usd(t.pnl)} · Q${t.traderQuality ?? '—'}</span>`).join('');
}
function render() { if (!lastData) return; renderStats(lastData); renderRows(lastData); renderTraders(lastData); }

const debouncedLoad = debounce(load, 350);
els.refreshBtn.addEventListener('click', load);
[els.category, els.timePeriod, els.positionMode].forEach(el => el.addEventListener('change', load));
[els.limit, els.minTraders, els.minValue, els.minTraderPnl].forEach(el => el.addEventListener('input', debouncedLoad));
els.filter.addEventListener('input', render);
window.load = load;
load();
