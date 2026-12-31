// ============================================================================
// WinGo Lottery Cloudflare Worker (Service Worker format)
// ============================================================================
// - Syncs the public WinGo lottery API every minute (cron trigger).
// - Stores results in Firebase Realtime Database (/win-go).
// - Serves an admin panel (no password) at / and JSON APIs at /api/*.
// ============================================================================

const LOTTERY_API = "https://draw.ar-lottery06.com/WinGo/WinGo_1M/GetHistoryIssuePage.json";
const FIREBASE_DB = "https://data-4862d-default-rtdb.firebaseio.com";
const FIREBASE_PATH = "/win-go";
const FIRST_RUN_COUNT = 10;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nowIso() {
  return new Date().toISOString();
}

function parseColorList(color) {
  if (!color) return [];
  return String(color).split(",").map(function (c) { return c.trim(); }).filter(Boolean);
}

function classifyBigSmall(number) {
  if (number >= 5) return "big";
  return "small";
}

async function fetchJson(url, opts) {
  opts = opts || {};
  var res = await fetch(url, opts);
  if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
  var ct = res.headers.get("content-type") || "";
  if (ct.indexOf("application/json") >= 0) return res.json();
  return res.text();
}

async function firebaseGet() {
  var data = await fetchJson(FIREBASE_DB + FIREBASE_PATH + ".json");
  if (!data || typeof data !== "object") return { data: {}, meta: {} };
  if (!data.data) data.data = {};
  if (!data.meta) data.meta = {};
  return data;
}

async function firebasePut(store) {
  await fetchJson(FIREBASE_DB + FIREBASE_PATH + ".json", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(store),
  });
}

// ---------------------------------------------------------------------------
// Sync logic
// ---------------------------------------------------------------------------

function modeOf(values) {
  if (!values.length) return null;
  var counts = {};
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    counts[v] = (counts[v] || 0) + 1;
  }
  var best = null, bestN = 0;
  for (var j = 0; j < values.length; j++) {
    var vv = values[j];
    if (counts[vv] > bestN) { bestN = counts[vv]; best = vv; }
  }
  return best;
}

function recompute(store) {
  var items = Object.keys(store.data || {}).sort(function (a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }).map(function (issue) { return [issue, store.data[issue]]; });
  var prev = null;
  for (var i = 0; i < items.length; i++) {
    var rec = items[i][1];
    rec.seq = i + 1;
    if (!prev) {
      rec.rel = null;
    } else {
      if (rec.number > prev.number) rec.rel = "big";
      else if (rec.number < prev.number) rec.rel = "small";
      else rec.rel = "same";
    }
    prev = rec;
  }
  var numbers = [];
  var colors = [];
  for (var k = 0; k < items.length; k++) {
    numbers.push(items[k][1].number);
    colors.push(items[k][1].color);
  }
  var last = items.length ? items[items.length - 1][1] : null;
  store.meta = {
    total: items.length,
    modeNumber: modeOf(numbers),
    modeColor: modeOf(colors),
    lastNumber: last ? last.number : null,
    lastRel: last ? last.rel : null,
  };
}

async function syncLottery() {
  var payload = await fetchJson(LOTTERY_API);
  var entries = (payload && payload.data && payload.data.list) || [];
  var store = await firebaseGet();
  var known = Object.keys(store.data || {});

  var newEntries;
  if (!known.length) {
    newEntries = entries.slice(0, FIRST_RUN_COUNT);
  } else {
    newEntries = entries.filter(function (e) { return known.indexOf(e.issueNumber) < 0; });
  }

  var added = [];
  var stamp = nowIso();
  for (var m = 0; m < newEntries.length; m++) {
    var e = newEntries[m];
    var issue = e.issueNumber;
    if (!issue || known.indexOf(issue) >= 0) continue;
    store.data[issue] = {
      number: Number(e.number),
      color: String(e.color),
      premium: Number(e.premium),
      sum: Number(e.sum),
      time: stamp,
    };
    known.push(issue);
    added.push(issue);
  }

  recompute(store);
  await firebasePut(store);
  return { added: added, store: store };
}

// ---------------------------------------------------------------------------
// Admin panel HTML (embedded)
// ---------------------------------------------------------------------------

var ADMIN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>WinGo Lottery Admin Panel</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0f172a; color: #e2e8f0; line-height: 1.5; }
  .container { max-width: 1200px; margin: 0 auto; padding: 24px; }
  header { display: flex; align-items: center; gap: 16px; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #334155; }
  .brand { font-size: 1.5rem; font-weight: 800; letter-spacing: -0.5px; display: flex; align-items: center; gap: 10px; }
  .brand .dot { width: 10px; height: 10px; background: #22d3ee; border-radius: 50%; box-shadow: 0 0 12px #22d3ee; }
  .brand span { color: #22d3ee; }
  .status-bar { display: flex; gap: 12px; align-items: center; font-size: 0.875rem; color: #94a3b8; margin-left: auto; }
  .badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: #1e293b; border: 1px solid #334155; font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; }
  .badge.live { color: #22c55e; border-color: #22c55e; }
  .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
  .stat-card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; }
  .stat-card .label { font-size: 0.75rem; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 8px; font-weight: 700; }
  .stat-card .value { font-size: 1.75rem; font-weight: 800; color: #f8fafc; }
  .stat-card .value.micro { font-size: 1rem; }
  .stat-card .sub { font-size: 0.8rem; color: #94a3b8; margin-top: 4px; }
  .table-wrap { background: #1e293b; border: 1px solid #334155; border-radius: 12px; overflow: hidden; }
  table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
  th { background: #0f172a; color: #94a3b8; text-transform: uppercase; font-size: 0.7rem; letter-spacing: 0.08em; font-weight: 800; text-align: left; padding: 12px 16px; border-bottom: 1px solid #334155; white-space: nowrap; }
  td { padding: 12px 16px; border-bottom: 1px solid #334155; color: #cbd5e1; }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: rgba(34, 211, 238, 0.06); }
  .issue { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700; color: #22d3ee; }
  .number { font-weight: 800; font-size: 1.1rem; }
  .num-red { color: #ef4444; }
  .num-green { color: #22c55e; }
  .num-violet { color: #a855f7; }
  .color-cell { display: flex; gap: 4px; }
  .color-chip { padding: 2px 8px; border-radius: 6px; font-size: 0.7rem; font-weight: 800; text-transform: uppercase; white-space: nowrap; }
  .chip-red { background: #7f1d1d; color: #fca5a5; }
  .chip-green { background: #14532d; color: #bbf7d0; }
  .chip-violet { background: #581c87; color: #e9d5ff; }
  .rel-cell { font-weight: 700; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; }
  .rel-big { color: #fbbf24; }
  .rel-small { color: #60a5fa; }
  .rel-same { color: #a78bfa; }
  .rel-none { color: #64748b; }
  .time { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; color: #94a3b8; }
  .empty { text-align: center; padding: 40px; color: #94a3b8; }
  .refresh-wrap { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 12px; }
  .btn { background: #22d3ee; color: #000; border: none; padding: 8px 16px; border-radius: 8px; font-weight: 800; font-size: 0.85rem; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
  .btn:hover { background: #67e8f9; }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .controls { display: flex; gap: 10px; align-items: center; }
  .hint { font-size: 0.8rem; color: #94a3b8; }
  .prediction-box { background: linear-gradient(135deg, #1e3a8a, #1e293b); border: 1px solid #3b82f6; border-radius: 12px; padding: 20px; margin-bottom: 24px; color: #ffffff; }
  .prediction-box h2 { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em; color: #93c5fd; margin-bottom: 12px; font-weight: 800; }
  .prediction-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 14px; }
  .pred-card { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 10px; padding: 14px; }
  .pred-card .k { font-size: 0.7rem; color: #93c5fd; text-transform: uppercase; font-weight: 800; margin-bottom: 6px; }
  .pred-card .v { font-size: 1.5rem; font-weight: 900; }
  .pred-card .v.micro { font-size: 1rem; }
</style>
</head>
<body>
<div class="container">
  <header>
    <div class="brand"><div class="dot"></div><span>WinGo</span> Admin</div>
    <div class="status-bar">
      <span class="badge live">● live</span>
      <span id="updated">--</span>
      <span id="total">total: --</span>
    </div>
  </header>

  <div class="prediction-box">
    <h2>Prediction &amp; Summary</h2>
    <div class="prediction-row" id="prediction-row"></div>
  </div>

  <div class="refresh-wrap">
    <div class="controls">
      <button class="btn" id="refreshBtn">⟳ Refresh</button>
      <span class="hint">Auto-refreshes every 60s</span>
    </div>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Issue Number</th>
          <th>Number</th>
          <th>Color</th>
          <th>Premium</th>
          <th>Sum</th>
          <th>Big / Small</th>
          <th>Seq</th>
          <th>Saved Time (UTC)</th>
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <div class="empty" id="emptyMsg" style="display:none;">No data yet. Waiting for first sync...</div>
</div>

<script>
var tbody = document.getElementById('tbody');
var emptyMsg = document.getElementById('emptyMsg');
var refreshBtn = document.getElementById('refreshBtn');
var updatedEl = document.getElementById('updated');
var totalEl = document.getElementById('total');
var predRow = document.getElementById('prediction-row');

var COLOR_CLASS = { red: 'num-red', green: 'num-green', violet: 'num-violet' };
var CHIP_CLASS = { red: 'chip-red', green: 'chip-green', violet: 'chip-violet' };
var REL_CLASS = { big: 'rel-big', small: 'rel-small', same: 'rel-same', null: 'rel-none' };

function fmtTime(iso) {
  if (!iso) return '--';
  try { return new Date(iso).toLocaleString('en-IN', { timeZone: 'UTC', hour12: false }); } catch (e) { return iso; }
}

function classify(n) { return n >= 5 ? 'big' : 'small'; }
function parseColor(c) { return String(c || '').split(',').map(function(x){return x.trim();}).filter(Boolean); }

function renderPrediction(store) {
  var m = store.meta || {};
  var data = store.data || {};
  var items = Object.keys(data).sort(function(a, b){ if(a < b) return -1; if(a > b) return 1; return 0; }).map(function(issue){ return [issue, data[issue]]; });
  var big = 0, small = 0;
  var colorCount = { red: 0, green: 0, violet: 0 };
  for (var i = 0; i < items.length; i++) {
    var bs = classify(items[i][1].number);
    if (bs === 'big') big++; else small++;
    var cols = parseColor(items[i][1].color);
    for (var j = 0; j < cols.length; j++) { colorCount[cols[j]] = (colorCount[cols[j]] || 0) + 1; }
  }
  var cards = [
    { k: 'Mode Number', v: m.modeNumber ?? '--', micro: true },
    { k: 'Mode Color', v: m.modeColor ?? '--', micro: true },
    { k: 'Last Number', v: m.lastNumber ?? '--', micro: true },
    { k: 'Last Trend', v: (m.lastRel ? m.lastRel.toUpperCase() : '--'), micro: true },
    { k: 'Big Count', v: big },
    { k: 'Small Count', v: small },
    { k: 'Red', v: colorCount.red },
    { k: 'Green', v: colorCount.green },
    { k: 'Violet', v: colorCount.violet },
  ];
  predRow.innerHTML = cards.map(function(c){ return '<div class="pred-card"><div class="k">'+c.k+'</div><div class="v '+(c.micro?'micro':'')+'">'+c.v+'</div></div>'; }).join('');
}

function renderTable(store) {
  var data = store.data || {};
  var items = Object.keys(data).sort(function(a, b){ if(a < b) return -1; if(a > b) return 1; return 0; }).map(function(issue){ return [issue, data[issue]]; });
  tbody.innerHTML = '';
  if (!items.length) { emptyMsg.style.display = 'block'; tbody.parentElement.style.display = 'none'; return; }
  emptyMsg.style.display = 'none';
  tbody.parentElement.style.display = '';
  for (var i = 0; i < items.length; i++) {
    var issue = items[i][0], r = items[i][1];
    var nums = String(r.color).split(',');
    var chips = nums.map(function(c){ return '<span class="color-chip '+(CHIP_CLASS[c]||'chip-green')+'">'+c+'</span>'; }).join('');
    var numClass = COLOR_CLASS[nums[0]] || 'num-green';
    var relClass = REL_CLASS[r.rel] || 'rel-none';
    var tr = document.createElement('tr');
    tr.innerHTML = '<td><span class="issue">'+escapeHtml(issue)+'</span></td><td><span class="number '+numClass+'">'+r.number+'</span></td><td><div class="color-cell">'+chips+'</div></td><td>'+r.premium+'</td><td>'+r.sum+'</td><td><span class="rel-cell '+relClass+'">'+(r.rel?r.rel.toUpperCase():'-')+'</span></td><td>'+r.seq+'</td><td class="time">'+fmtTime(r.time)+'</td>';
    tbody.appendChild(tr);
  }
}

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }

async function load() {
  try {
    var res = await fetch('/api/data');
    var store = await res.json();
    renderTable(store);
    renderPrediction(store);
    updatedEl.textContent = new Date().toLocaleTimeString('en-IN', { timeZone: 'UTC', hour12: false });
    totalEl.textContent = 'total: ' + ((store.meta && store.meta.total) ? store.meta.total : 0);
  } catch (e) {
    console.error(e);
    tbody.innerHTML = '<tr><td colspan="8" style="color:#ef4444;">Failed to load data.</td></tr>';
  }
}

refreshBtn.addEventListener('click', function() {
  refreshBtn.disabled = true;
  refreshBtn.textContent = 'Refreshing...';
  load().finally(function() { refreshBtn.disabled = false; refreshBtn.textContent = '⟳ Refresh'; });
});

load();
setInterval(load, 60000);
</script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------

async function handleRequest(request) {
  var url = new URL(request.url);
  var path = url.pathname;

  // Admin panel
  if (path === '/' || path === '/index.html') {
    return new Response(ADMIN_HTML, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  }

  // API: full data
  if (path === '/api/data') {
    try {
      var store = await firebaseGet();
      return new Response(JSON.stringify(store), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }

  // API: force sync
  if (path === '/api/sync' && request.method === 'POST') {
    try {
      var result = await syncLottery();
      return new Response(JSON.stringify({ ok: true, added: result.added, total: result.store.meta.total }), {
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: String(err) }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }

  return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
}

addEventListener('fetch', function (event) {
  event.respondWith(handleRequest(event.request));
});

addEventListener('scheduled', function (event) {
  event.waitUntil(syncLottery().then(function (result) {
    console.log('[WinGo] cron sync: added ' + result.added.length + ' issue(s), total ' + result.store.meta.total);
  }).catch(function (err) {
    console.error('[WinGo] cron sync error:', err);
  }));
});
