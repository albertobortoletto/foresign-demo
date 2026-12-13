/* Foresign demo front end. Plain JavaScript, no build step.
   All data comes from the Python engine in engine/, run in the browser by Pyodide. */
"use strict";

const S = {
  horizon: 6,
  model: "bn",
  meta: null,          // /api/about
  ward: null,
  patient: null,
  before: null,        // forecast before a new measurement (task screen)
  checked: {},         // patient id -> titles of bedside checks done
  openForm: null,      // "call" | "dismiss" | null
  route: null,
};

// NEWS2 chart order: respiration, saturation, blood pressure, pulse, temperature.
const ORDER = ["rr", "spo2", "sbp", "hr", "temp"];
const HZ = [3, 6, 12];
const STATUS = {
  alert: "Alert now",
  called: "Physician called",
  measure: "Measure again",
  dismissed: "Alert dismissed",
  continue: "Continue",
};

/* ---------- icons (inline SVG, shape carries the status, not only colour) ---------- */
const IC = {
  alert: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14H1z" fill="currentColor"/><path d="M8 6v3.6M8 11.6v.1" stroke="var(--paper)" stroke-width="1.7" stroke-linecap="round"/></svg>',
  measure: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 4.6V8l2.4 1.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  called: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 1.8h2.4l1.2 3-1.6 1.1a8 8 0 0 0 4.9 4.9l1.1-1.6 3 1.2v2.4c0 .8-.6 1.4-1.4 1.4A11.6 11.6 0 0 1 1.8 3.2c0-.8.6-1.4 1.4-1.4z" fill="currentColor"/></svg>',
  dismissed: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.6 12.4 12.4 3.6" stroke="currentColor" stroke-width="1.6"/></svg>',
  continue: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m5.2 8.2 1.9 1.9 3.8-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 18 18" aria-hidden="true"><rect x="2" y="2" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  judge: '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 16c.8-3.2 3.2-4.8 6-4.8s5.2 1.6 6 4.8" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  back: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chev: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  record: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2" width="10" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 6h5M5.5 9h5" stroke="currentColor" stroke-width="1.4"/></svg>',
  pen: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 13 1-3.5L11 2.5 13.5 5l-7 7z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
};
const chip = (status) => `<span class="tag ${status}">${IC[status]}${STATUS[status]}</span>`;

/* ---------- formatting ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function hhmm(t) {
  const m = Math.round((((t % 24) + 24) % 24) * 60);
  const h = Math.floor(m / 60) % 24, mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
function fmtT(t) {
  if (t == null) return "never";
  if (t >= 0) return hhmm(t);
  if (t >= -24) return `yesterday ${hhmm(t)}`;
  return `${Math.ceil(-t / 24)} days ago ${hhmm(t)}`;
}
function ago(h) {
  if (h == null) return "no measurement";
  const m = Math.round(h * 60);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const hh = Math.floor(m / 60), mm = m % 60;
  return mm && hh < 6 ? `${hh} h ${mm} min ago` : `${Math.round(h)} h ago`;
}
function pct(p) {
  if (p == null) return "–";
  if (p < 0.01) return "<1%";
  if (p > 0.99) return ">99%";
  return `${Math.round(p * 100)}%`;
}
const V = (k) => S.meta.vitals[k];
function fv(k, v) {
  if (v == null || Number.isNaN(v)) return "–";
  return k === "temp" ? v.toFixed(1) : String(Math.round(v));
}
function thresholdSide(k, v) {
  const a = V(k).alert;
  if (a.low == null) return "high";
  if (a.high == null) return "low";
  if (v && v.dir > 0) return "high";
  if (v && v.dir < 0) return "low";
  if (k === "temp") return "high";
  const last = v ? v.last : null;
  if (last == null) return "low";
  return Math.abs(last - a.high) < Math.abs(last - a.low) ? "high" : "low";
}
function thr(k, v) {
  const side = thresholdSide(k, v);
  const x = V(k).alert[side];
  return { side, value: x, text: `${side === "low" ? "≤" : "≥"}${fv(k, x)}` };
}
const arrow = (d) => (d > 0 ? "↑" : d < 0 ? "↓" : "→");
const dirWord = (k, d) => (d > 0 ? "rising" : d < 0 ? "falling" : "steady");

/* ---------- API ---------- */
/* No server on GitHub Pages: the Python engine (engine/*.py, the same code as
   `python app.py`) runs in the browser with Pyodide, and api() calls it directly. */
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/";
const ENGINE = ["app.py", "forecast.py", "gp_core.py", "patients.py", "risk.py", "web_api.py"];
let enginePromise = null;

function loadScript(src) {
  return new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => ko(new Error("Cannot download the Python engine. Check the internet connection, then try again."));
    document.head.appendChild(s);
  });
}

function engine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      if (!window.loadPyodide) await loadScript(PYODIDE + "pyodide.js");
      const py = await loadPyodide({ indexURL: PYODIDE });
      await py.loadPackage("numpy");
      py.FS.mkdirTree("/engine");
      for (const f of ENGINE) {
        const r = await fetch("engine/" + f);
        if (!r.ok) throw new Error(`Cannot load engine/${f}.`);
        py.FS.writeFile("/engine/" + f, await r.text());
      }
      py.runPython("import sys; sys.path.insert(0, '/engine')");
      return py.pyimport("web_api").handle;
    })().catch((e) => { enginePromise = null; throw e; });
  }
  return enginePromise;
}

async function api(path, body) {
  const handle = await engine();
  await new Promise((r) => setTimeout(r, 0)); // let the page paint before the computation
  const out = handle(body ? "POST" : "GET", path, body ? JSON.stringify(body) : null);
  const [status, text] = out.toJs();
  out.destroy();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* not JSON */ }
  if (status >= 400) throw new Error((data && data.error) || `The engine answered ${status}.`);
  return data;
}

/* ---------- shell ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
const main = () => $("#main");

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 2600);
}

function renderShell(w) {
  $("#clock").textContent = hhmm(w.clock);
  $("#shift-name").textContent = `${w.shift.name} ${hhmm(w.shift.start)}–${hhmm(w.shift.end)}`;
  const used = w.alerts_used, b = w.budget;
  const pips = Array.from({ length: Math.max(b, used) }, (_, i) => `<i class="pip ${i < used ? (i >= b ? "over" : "on") : ""}"></i>`).join("");
  const over = used > b;
  $("#budget").className = `budget${over ? " over" : ""}`;
  $("#budget").innerHTML = `<span class="pips" aria-hidden="true">${pips}</span><span><b class="num">${used} of ${b}</b> alerts used${over ? ", over budget" : ""}</span>`;
  $("#budget").title = over
    ? "More alerts than the ward's budget for this shift. They are still shown; review the threshold with the nursing coordinator."
    : "Alerts raised this shift against the budget agreed with the ward.";
  document.querySelectorAll("#demo [data-adv]").forEach((btn) => (btn.disabled = w.clock >= w.demo_end - 1e-6));
}

function setNav(name) {
  document.querySelectorAll("[data-nav]").forEach((a) => {
    if (a.dataset.nav === name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

function showError(err, retry) {
  main().innerHTML = `<div class="banner error" role="alert"><div><b>Something went wrong.</b> ${esc(err.message)}</div></div>
    <p><button class="btn secondary" id="retry" type="button">Try again</button></p>`;
  $("#retry").onclick = retry;
}

function skeleton(rows = 6) {
  return `<div class="pagehead"><div><div class="skel" style="width:220px;height:28px"></div><div class="skel" style="width:320px;margin-top:8px"></div></div></div>
  <div class="board" aria-busy="true">${Array.from({ length: rows }, (_, i) => `<div class="row"><div class="skel" style="width:${55 + ((i * 17) % 35)}%"></div></div>`).join("")}</div>`;
}

/* ---------- driver lines ---------- */
function driver(r, h) {
  const hs = String(h);
  if (r.status === "measure" && r.stale) {
    const k = r.worry[0] || r.widest, v = r.vitals[k], at = v.at[hs];
    return {
      main: `Last measured ${ago(r.hours_since)}`,
      sub: `Too uncertain to call: ${V(k).short} could be ${fv(k, at.lo)} to ${fv(k, at.hi)} ${V(k).unit} by +${h} h.`,
    };
  }
  if (!r.worry.length) {
    const k = ORDER.slice().sort((a, b) => r.vitals[b].p_watch["12"] - r.vitals[a].p_watch["12"])[0];
    const v = r.vitals[k];
    if (v.p_watch["12"] < 0.3) return { main: "All five signs in their usual range", sub: "No threshold expected within 12 h." };
    return { main: `${V(k).short} ${fv(k, v.last)}${V(k).unit === "%" ? "%" : " " + V(k).unit}, ${dirWord(k, v.dir)}`, sub: "Stays below the alert threshold over 12 h." };
  }
  const k = r.worry[0], v = r.vitals[k], at = v.at[hs], t = thr(k, v);
  const step = { hr: 4, sbp: 4, rr: 1, spo2: 0.8, temp: 0.12 }[k], dd = at.mean - v.last;
  const main = `${V(k).short} ${fv(k, v.last)} ${arrow(Math.abs(dd) > step ? dd : 0)} ${fv(k, at.mean)} by +${h} h`;
  let sub = v.p_alert[hs] >= 0.05
    ? `${pct(v.p_alert[hs])} chance of reaching ${t.text} within ${h} h.`
    : `Likely range ${fv(k, at.lo)} to ${fv(k, at.hi)} ${V(k).unit}.`;
  if (r.worry[1]) {
    const k2 = r.worry[1];
    sub += ` ${V(k2).short} ${dirWord(k2, r.vitals[k2].dir)}.`;
  }
  return { main, sub };
}

/* ---------- ward list ---------- */
async function viewWard() {
  setNav("ward");
  if (!S.ward) main().innerHTML = skeleton(10);
  let w;
  try { w = await api(`/api/ward?h=${S.horizon}`); } catch (e) { return showError(e, viewWard); }
  S.ward = w;
  renderShell(w);
  const h = S.horizon;
  const n = w.patients.length;
  const count = (s) => w.patients.filter((p) => p.status === s).length;
  const top = w.patients[0];
  const parts = [];
  if (count("alert")) parts.push(`${count("alert")} to check now, starting with bed ${top.bed}`);
  if (count("measure")) parts.push(`${count("measure")} to measure again`);
  const summaryLine = parts.length ? `${parts.join(", ")}.` : "No open alerts and no measurements due.";

  // consecutive patients with the same status form one group: the order of the queue is the order of the groups
  const groups = [];
  w.patients.forEach((r) => {
    const g = groups[groups.length - 1];
    if (g && g.status === r.status) g.rows.push(r); else groups.push({ status: r.status, rows: [r] });
  });

  main().innerHTML = `
    <div class="pagehead">
      <div><h1>Ward list</h1><p>${n} patients, most urgent first. ${esc(summaryLine)}</p></div>
      <div class="ctl"><span id="hz-l">Risk within</span>
        <div class="seg" role="group" aria-labelledby="hz-l">${HZ.map((x) => `<button type="button" data-h="${x}" aria-pressed="${x === h}">${x} h</button>`).join("")}</div></div>
    </div>
    ${n === 0 ? `<div class="state"><h2>No patients on this ward</h2><p>Patients appear here when the hospital record lists them in this unit.</p></div>` : `
    <div class="ledger">
      <div class="ledger-head cols" aria-hidden="true"><span>Bed</span><span>Patient</span><span>Reason</span><span>Last measured</span><span>Risk within ${h} h</span></div>
      ${groups.map((g, gi) => `<section class="group ${g.status}" aria-labelledby="g-${gi}">
        <div class="group-h"><h2 id="g-${gi}">${STATUS[g.status]}</h2><span class="count">${g.rows.length === 1 ? "1 patient" : `${g.rows.length} patients`}</span></div>
        <div role="list">${g.rows.map((r) => wardRow(r, h, w.clock)).join("")}</div>
      </section>`).join("")}
    </div>`}
    <p class="footnote">Risk is the chance of an unplanned ICU return, cardiac arrest or death within ${h} h, from a Bayesian network with illustrative parameters. It is not a validated prediction. The ward's budget is ${w.budget} alerts per shift.</p>`;
  main().querySelectorAll("[data-h]").forEach((b) => (b.onclick = () => { S.horizon = +b.dataset.h; viewWard(); }));
}

function wardRow(r, h, clock) {
  const d = driver(r, h);
  const p = r.p[String(h)];
  const href = r.status === "measure" ? `#/task/${r.id}` : `#/patient/${r.id}`;
  let when;
  if (r.status === "measure" && r.task) {
    const late = clock > r.task.due + 1e-6;
    when = late
      ? `<span class="overdue">Overdue since <b>${hhmm(r.task.due)}</b></span>`
      : `<span class="due">Measure by <b>${hhmm(r.task.due)}</b></span>`;
  } else if (r.status === "called" && r.alert) {
    when = `Called at <b>${hhmm(r.alert.t_closed)}</b>`;
  } else {
    when = `<b>${fmtT(r.last_t)}</b>${ago(r.hours_since)}`;
  }
  const hist = [r.prior_af ? "prior AF" : "", r.diabetes ? "diabetes" : ""].filter(Boolean).join(", ");
  return `<a class="row cols ${r.status}" role="listitem" href="${href}" aria-label="Bed ${esc(r.bed)}, ${STATUS[r.status]}. ${esc(d.main)}. Risk within ${h} h ${pct(p)}">
    <span class="c-bed bed">${esc(r.bed)}</span>
    <span class="c-who who"><b>${esc(r.initials)}</b>, ${esc(r.age_band)}, day ${Math.floor(r.hours_since_icu / 24) + 1} after ICU<br>${esc(r.surgery)}${hist ? `, ${hist}` : ""}</span>
    <span class="c-driver driver"><b>${esc(d.main)}</b><span class="sub">${esc(d.sub)}</span></span>
    <span class="c-when when">${when}</span>
    <span class="c-risk risk">${pct(p)}</span>
  </a>`;
}

/* ---------- chart ---------- */
function niceTicks(lo, hi, n = 3) {
  const span = hi - lo, raw = span / n;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n + 0.5) || mag * 10;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

function drawChart(svg, k, p, opts = {}) {
  const W = Math.max(260, svg.clientWidth || svg.parentNode.clientWidth || 600), H = 120;
  const m = { l: 34, r: 20, t: 12, b: 20 };
  const clock = p.clock, x0 = clock - 24, x1 = clock + 12;
  const curve = p.curves[k], meas = p.measurements.filter((x) => x.t >= x0);
  const v = p.vitals[k], t = thr(k, v);
  const ys = [];
  curve.t.forEach((tt, i) => { if (tt >= x0) ys.push(curve.lo[i], curve.hi[i]); });
  meas.forEach((x) => ys.push(x[k]));
  if (opts.ghost) opts.ghost.t.forEach((tt, i) => { if (tt >= clock) ys.push(opts.ghost.lo[i], opts.ghost.hi[i]); });
  let lo = Math.min(...ys), hi = Math.max(...ys);
  lo = Math.min(lo, t.value); hi = Math.max(hi, t.value);
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  if (k === "spo2") hi = Math.min(hi, 101);
  const X = (x) => m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r);
  const Y = (y) => m.t + (1 - (y - lo) / (hi - lo)) * (H - m.t - m.b);
  const xn = X(clock);

  const path = (ts, vs) => ts.map((tt, i) => `${i ? "L" : "M"}${X(tt).toFixed(1)},${Y(vs[i]).toFixed(1)}`).join("");
  const area = (ts, l, u) => `${path(ts, u)}L${ts.slice().reverse().map((tt, i) => `${X(tt).toFixed(1)},${Y(l[l.length - 1 - i]).toFixed(1)}`).join("L")}Z`;
  const idx = curve.t.map((tt, i) => i).filter((i) => curve.t[i] >= x0);
  const past = idx.filter((i) => curve.t[i] <= clock + 1e-9), fut = idx.filter((i) => curve.t[i] >= clock - 1e-9);
  const pick = (arr, ii) => ii.map((i) => arr[i]);

  let g = "";
  // NEWS2 score zones, shaded as on the ward's observation chart
  const yTop = m.t, yBot = H - m.b, step = k === "temp" ? 0.1 : 1;
  (S.meta.news2[k] || []).forEach(([blo, bhi, pts]) => {
    if (!pts) return;
    const a = blo == null ? -1e9 : blo - step / 2, b = bhi == null ? 1e9 : bhi + step / 2;
    const ya = Math.min(yBot, Math.max(yTop, Y(a))), yb = Math.min(yBot, Math.max(yTop, Y(b)));
    if (ya - yb < 1) return;
    g += `<rect x="${m.l}" y="${yb}" width="${W - m.l - m.r}" height="${ya - yb}" fill="var(--z${pts})"/>`;
    if (ya - yb >= 11) g += `<text class="zone-label" x="${W - m.r + 4}" y="${(ya + yb) / 2 + 4}">${pts}</text>`;
  });
  g += `<rect x="${xn}" y="${m.t}" width="${W - m.r - xn}" height="${H - m.t - m.b}" fill="var(--future)"/>`;
  const yt = Y(t.value);
  niceTicks(lo, hi, 3).forEach((tv) => {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(tv)}" y2="${Y(tv)}" stroke="var(--grid)" stroke-width="1"/>`;
    g += `<text x="${m.l - 6}" y="${Y(tv) + 4}" text-anchor="end">${fv(k, tv)}</text>`;
  });
  // time axis: clock times every 6 h in the past, horizons in the future
  for (let tt = Math.ceil(x0 / 6) * 6; tt < clock - 1; tt += 6) {
    g += `<text x="${X(tt)}" y="${H - 5}" text-anchor="middle">${hhmm(tt)}</text>`;
  }
  HZ.forEach((hh) => {
    g += `<line x1="${X(clock + hh)}" x2="${X(clock + hh)}" y1="${H - m.b}" y2="${H - m.b + 4}" stroke="var(--ink-3)"/>`;
    g += `<text x="${Math.min(X(clock + hh), W - m.r - 12)}" y="${H - 5}" text-anchor="middle">+${hh} h</text>`;
  });
  // bands
  if (past.length > 1) g += `<path d="${area(pick(curve.t, past), pick(curve.lo, past), pick(curve.hi, past))}" fill="var(--band-past)"/>`;
  g += `<path d="${area(pick(curve.t, fut), pick(curve.lo, fut), pick(curve.hi, fut))}" fill="var(--band)"/>`;
  if (opts.ghost) {
    const gi = opts.ghost.t.map((tt, i) => i).filter((i) => opts.ghost.t[i] >= clock - 1e-9);
    g += `<path d="${area(pick(opts.ghost.t, gi), pick(opts.ghost.lo, gi), pick(opts.ghost.hi, gi))}" fill="none" stroke="var(--ink-3)" stroke-width="1" stroke-dasharray="4 3"/>`;
  }
  // the alert edge: a thin solid line where the top-scoring zone begins
  if (yt > m.t && yt < H - m.b) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${yt}" y2="${yt}" stroke="var(--alert)" stroke-width="1" stroke-opacity="0.7"/>`;
  // mean lines
  if (past.length > 1) g += `<path d="${path(pick(curve.t, past), pick(curve.mean, past))}" fill="none" stroke="var(--fc-line)" stroke-width="1.25" stroke-opacity="0.55"/>`;
  g += `<path d="${path(pick(curve.t, fut), pick(curve.mean, fut))}" fill="none" stroke="var(--fc-line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  // now
  g += `<line x1="${xn}" x2="${xn}" y1="${m.t - 4}" y2="${H - m.b}" stroke="var(--ink-2)" stroke-width="1"/>`;
  g += `<text class="now-label" x="${xn + 4}" y="${m.t - 2}">Now ${hhmm(clock)}</text>`;
  // horizon markers on the forecast
  HZ.forEach((hh) => {
    const a = v.at[String(hh)];
    g += `<circle cx="${X(clock + hh)}" cy="${Y(a.mean)}" r="3.5" fill="var(--fc-line)" stroke="var(--paper)" stroke-width="1.5"/>`;
  });
  // next measurement (amber, as in the logo): only for a measure-again task
  if (opts.due != null) {
    const xd = X(opts.due), i = curve.t.findIndex((tt) => tt >= opts.due - 1e-6);
    const yd = i >= 0 ? Y(curve.mean[i]) : Y(v.last);
    g += `<line x1="${xd}" x2="${xd}" y1="${m.t}" y2="${H - m.b}" stroke="var(--amber)" stroke-width="1.5"/>`;
    g += `<circle cx="${xd}" cy="${yd}" r="5" fill="var(--amber)" stroke="var(--paper)" stroke-width="2"/>`;
  }
  // measurements
  meas.forEach((x) => {
    g += `<circle cx="${X(x.t)}" cy="${Y(x[k])}" r="${x.source === "nurse" ? 4.5 : 3.5}" fill="var(--dot)" stroke="var(--paper)" stroke-width="1.5"/>`;
  });
  g += `<line class="xh" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" stroke="var(--ink-2)" stroke-width="1" visibility="hidden"/>`;
  g += `<rect class="hit" x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent"/>`;

  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = g;

  // hover: crosshair + tooltip
  const tip = $("#tip"), xh = $(".xh", svg), hit = $(".hit", svg);
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const tt = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
    let html;
    const near = meas.reduce((b, x) => (Math.abs(x.t - tt) < Math.abs((b ? b.t : 1e9) - tt) ? x : b), null);
    if (near && Math.abs(X(near.t) - px) < 10) {
      html = `<b>${fmtT(near.t)}</b>, measured ${fv(k, near[k])} ${V(k).unit}<br>${near.source === "nurse" ? "Entered by the nurse" : "From the hospital record"}`;
      xh.setAttribute("x1", X(near.t)); xh.setAttribute("x2", X(near.t));
    } else {
      let i = 0, best = 1e9;
      curve.t.forEach((c, j) => { if (Math.abs(c - tt) < best) { best = Math.abs(c - tt); i = j; } });
      const c = curve.t[i];
      const rel = c > clock + 0.01 ? ` (+${(c - clock).toFixed(c - clock < 1 ? 2 : 1).replace(/\.0+$/, "")} h)` : "";
      html = `<b>${fmtT(c)}${rel}</b><br>${c > clock ? "Forecast" : "Fit"} ${fv(k, curve.mean[i])} ${V(k).unit}<br>90% band ${fv(k, curve.lo[i])}–${fv(k, curve.hi[i])}`;
      xh.setAttribute("x1", X(c)); xh.setAttribute("x2", X(c));
    }
    xh.setAttribute("visibility", "visible");
    tip.innerHTML = html; tip.hidden = false;
    const tx = Math.min(window.innerWidth - 250, ev.clientX + 14);
    tip.style.left = `${tx}px`; tip.style.top = `${ev.clientY - 56}px`;
  };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerdown", move);
  hit.addEventListener("pointerleave", () => { tip.hidden = true; xh.setAttribute("visibility", "hidden"); });
}

function vitalRow(p, k, opts = {}) {
  const v = p.vitals[k], t = thr(k, v);
  const worry = p.worry.includes(k) && ["alert", "called", "dismissed"].concat(p.stale ? [] : ["measure"]).includes(p.status);
  const lastM = p.measurements.filter((x) => x[k] != null).slice(-1)[0];
  const rows = HZ.map((hh) => {
    const a = v.at[String(hh)], pa = v.p_alert[String(hh)];
    return `<tr class="${pa >= 0.2 ? "hot" : ""}"><td>+${hh} h</td><td class="v">${fv(k, a.mean)}</td><td class="b">${fv(k, a.lo)}–${fv(k, a.hi)}</td><td class="r">${pct(pa)}</td></tr>`;
  }).join("");
  const unsure = p.stale && (k === p.widest || worry);
  return `<div class="vital ${worry ? "worry" : ""}" data-k="${k}">
    <div class="vhead">
      <div><div class="vname">${V(k).label} <span class="unit-s">${V(k).unit}</span></div>
      <div class="vlast">${fv(k, v.last)}<small>${lastM ? (lastM.source === "nurse" ? "entered at " : "at ") + fmtT(lastM.t) : "no value"}</small></div></div>
      ${worry ? `<span class="vtag">Driving the risk</span>` : unsure ? `<span class="vtag unsure">Band too wide to call</span>` : ""}
    </div>
    <svg class="chart" role="img" aria-label="${V(k).label}: last ${fv(k, v.last)} ${V(k).unit}, forecast ${fv(k, v.at["6"].mean)} at +6 h, 90% band ${fv(k, v.at["6"].lo)} to ${fv(k, v.at["6"].hi)}. Alert threshold ${t.text}."></svg>
    <table class="ftab"><thead><tr><th></th><th>Forecast</th><th>90% band</th><th class="r" title="Chance of reaching the alert threshold by then">Reaches ${t.text}</th></tr></thead><tbody>${rows}</tbody></table>
  </div>`;
}

function drawAllCharts(p, opts = {}) {
  document.querySelectorAll(".vital").forEach((el) => {
    const k = el.dataset.k;
    drawChart($("svg.chart", el), k, p, { ghost: opts.ghost ? opts.ghost[k] : null, due: opts.due });
  });
}

/* ---------- patient screen ---------- */
// Signs driving the risk first, the rest in NEWS2 chart order.
function vitalOrder(p) {
  const hot = p.status === "continue" ? [] : ORDER.filter((k) => p.worry.includes(k));
  return hot.concat(ORDER.filter((k) => !hot.includes(k)));
}
function verdict(p) {
  const w = p.worry[0];
  if (p.status === "alert" || p.status === "called" || p.status === "dismissed") {
    let s = "";
    if (w) {
      const v = p.vitals[w], t = thr(w, v);
      const hh = HZ.find((x) => v.p_alert[String(x)] >= 0.5) || 12;
      s = `${V(w).label} is forecast to reach ${t.text} ${V(w).unit} within ${hh} h (${pct(v.p_alert[String(hh)])}).`;
      if (p.worry[1]) s += ` ${V(p.worry[1]).label} ${dirWord(p.worry[1], p.vitals[p.worry[1]].dir)}.`;
    }
    if (p.status === "alert") s += ` Alert raised at ${hhmm(p.alert.t)}${p.alert.over_budget ? ", over the shift budget" : ""}.`;
    if (p.status === "called") s += ` Physician called at ${hhmm(p.alert.t_closed)}. The forecast keeps updating with each measurement.`;
    if (p.status === "dismissed") s += ` Dismissed at ${hhmm(p.alert.t_closed)}: ${p.alert.reason}${p.alert.note ? ` (“${p.alert.note}”)` : ""}. It comes back if new measurements still point to an alert.`;
    return s.trim();
  }
  if (p.status === "measure") {
    const k = w || p.widest, v = p.vitals[k], t = thr(k, v);
    if (p.stale) return `Last measured ${ago(p.hours_since)}. The forecast is too uncertain to say whether ${V(k).label.toLowerCase()} reaches ${t.text} ${V(k).unit}. Measure by ${hhmm(p.task.due)}.`;
    return `Risk sits in the grey zone (${pct(p.p["12"])} within 12 h). A measurement by ${hhmm(p.task.due)} will settle it.`;
  }
  return p.p["12"] < 0.05 ? "No sign is forecast to reach its alert threshold within 12 h. Continue the routine round." : `Below the alert level (${pct(p.p["12"])} within 12 h). Continue the routine round.`;
}

async function viewPatient(id, keepForm) {
  setNav("ward");
  if (!S.patient || S.patient.id !== id) main().innerHTML = skeleton(5);
  let p;
  try {
    [p] = await Promise.all([api(`/api/patient/${id}`), refreshShell()]);
  } catch (e) { return showError(e, () => viewPatient(id)); }
  if (!keepForm) S.openForm = null;
  S.patient = p;
  renderPatient(p);
}

async function refreshShell() {
  const w = await api(`/api/ward?h=${S.horizon}`);
  S.ward = w;
  renderShell(w);
  return w;
}

function renderPatient(p) {
  const canAct = p.status === "alert" || p.status === "called";
  const head = `<a class="back" href="#/ward">${IC.back} Ward list</a>
  <section class="phead ${p.status}">
    <div class="bedbig"><small>Bed</small>${esc(p.bed)}</div>
    <div>
      <div class="ptitle">${chip(p.status)}<h1>${esc(p.initials)}, ${esc(p.age_band)}, ${esc(p.surgery.charAt(0).toLowerCase() + p.surgery.slice(1))}</h1></div>
      <div class="facts"><span>Out of ICU <b>${Math.round(p.hours_since_icu)} h</b> (day ${Math.floor(p.hours_since_icu / 24) + 1})</span><span>Prior AF <b>${p.prior_af ? "yes" : "no"}</b></span><span>Diabetes <b>${p.diabetes ? "yes" : "no"}</b></span><span>Last measured <b>${fmtT(p.last_t)}</b>, ${ago(p.hours_since)}</span></div>
      <p class="verdict">${esc(verdict(p))}</p>
    </div>
    <div class="acts">
      ${canAct ? `<button class="btn ${p.status === "alert" ? "primary" : "secondary"}" type="button" data-form="call" aria-expanded="${S.openForm === "call"}">${IC.called} ${p.status === "alert" ? "Call the physician" : "Log another call"}</button>
      <button class="btn secondary" type="button" data-form="dismiss" aria-expanded="${S.openForm === "dismiss"}">Dismiss alert</button>` : ""}
      ${p.status === "measure" ? `<a class="btn measure" href="#/task/${p.id}">${IC.measure} Measure by ${hhmm(p.task.due)}</a>` : `<a class="btn secondary" href="#/task/${p.id}">Enter measurements</a>`}
    </div>
  </section>`;

  const unsure = p.stale ? `<div class="banner unsure">${IC.measure.replace("<svg", '<svg width="18" height="18"')}<div><b>Too uncertain to say.</b> The last measurement is from ${fmtT(p.last_t)}, so the bands are wide. One new measurement narrows them.</div></div>` : "";
  const vitals = `<section class="obs" aria-labelledby="vit-h">
    <div class="obs-head"><h2 id="vit-h">Vital signs: last 24 hours and the next 12</h2>
      <div class="legend"><span><i class="lg-dot"></i>Measured</span><span><i class="lg-line"></i>Forecast</span><span><i class="lg-band"></i>90% band</span><span><span class="lg-zone"><i></i><i></i><i></i></span>NEWS2 points 1, 2, 3</span></div></div>
    ${unsure}
    ${vitalOrder(p).map((k) => vitalRow(p, k)).join("")}
  </section>`;

  main().innerHTML = `${head}<div class="pgrid"><div>${vitals}</div><div class="side">${actionPanel(p)}${checksPanel(p)}${riskPanel(p)}${logPanel(p)}</div></div>`;
  drawAllCharts(p, { due: p.status === "measure" ? p.task.due : null });
  bindPatient(p);
}

function actionPanel(p) {
  if (!S.openForm) return "";
  if (S.openForm === "call") {
    return `<section class="panel" aria-labelledby="call-h"><h2 id="call-h">Call the physician</h2>
      <form id="call-form" class="actform">
        <div class="field"><label for="call-to">Who you called</label>
          <select id="call-to"><option value="ward">Ward physician</option><option value="on-call">On-call cardiac surgeon</option><option value="outreach">Critical care outreach</option></select></div>
        <div class="field"><label for="call-note">Note <span class="hint">optional, goes in the handover</span></label><textarea id="call-note" maxlength="280" placeholder="What you found at the bedside"></textarea></div>
        <div class="formrow"><button class="btn primary" type="submit">Log the call</button><button class="btn secondary" type="button" data-cancel>Cancel</button></div>
        <p class="note">The physician decides on treatment, outside Foresign.</p>
        <p class="err" id="call-err" role="alert" hidden></p>
      </form></section>`;
  }
  return `<section class="panel" aria-labelledby="dis-h"><h2 id="dis-h">Dismiss the alert</h2>
    <form id="dis-form" class="actform">
      <fieldset><legend class="field">Reason <span class="hint">required</span></legend>
        <label class="radio"><input type="radio" name="reason" value="known-cause"> Explained by a known cause (pain, mobilising)</label>
        <label class="radio"><input type="radio" name="reason" value="measurement-error"> Measurement error, rechecked</label>
        <label class="radio"><input type="radio" name="reason" value="physician-aware"> Physician already aware</label>
        <label class="radio"><input type="radio" name="reason" value="other"> Other</label></fieldset>
      <div class="field"><label for="dis-note">Details <span class="hint">required for Other</span></label><textarea id="dis-note" maxlength="280"></textarea></div>
      <div class="formrow"><button class="btn primary" type="submit">Dismiss alert</button><button class="btn secondary" type="button" data-cancel>Cancel</button></div>
      <p class="err" id="dis-err" role="alert" hidden></p>
    </form></section>`;
}

function riskPanel(p) {
  const h = String(S.horizon), bn = S.model === "bn";
  const probs = bn ? p.p : p.p_lr, other = bn ? p.p_lr : p.p;
  let weights;
  if (bn) {
    const ws = p.bn_weights[h], mx = Math.max(0.01, ...ws.map((x) => x.delta));
    weights = ws.map((x, i) => `<li class="${i === 0 && x.delta > 0.01 ? "top" : ""}"><span>${esc(x.label)}</span><span class="bar"><i style="width:${Math.max(0, (x.delta / mx) * 100).toFixed(1)}%"></i></span><span class="val">${x.delta >= 0.005 ? "+" + Math.round(x.delta * 100) : "0"} pts</span></li>`).join("");
  } else {
    const ws = p.lr_parts[h], mx = Math.max(0.05, ...ws.map((x) => x.contribution));
    weights = ws.map((x, i) => `<li class="${i === 0 && x.contribution > 0.3 ? "top" : ""}"><span>${esc(x.label)}</span><span class="bar"><i style="width:${Math.max(0, (x.contribution / mx) * 100).toFixed(1)}%"></i></span><span class="val">+${x.contribution.toFixed(1)}</span></li>`).join("");
  }
  return `<section class="panel" aria-labelledby="risk-h">
    <h2 id="risk-h">Risk of ICU return, arrest or death</h2>
    <div class="seg" role="group" aria-label="Model">
      <button type="button" data-model="bn" aria-pressed="${bn}">Bayesian network</button>
      <button type="button" data-model="lr" aria-pressed="${!bn}">Logistic baseline</button></div>
    <table class="rtab"><thead><tr><th>Within</th><th>Chance</th></tr></thead>
      <tbody>${HZ.map((x) => `<tr class="${String(x) === h ? "sel" : ""}"><td>${x} hours</td><td class="p">${pct(probs[String(x)])}</td></tr>`).join("")}</tbody></table>
    <p class="cmp">The ${bn ? "logistic baseline" : "Bayesian network"} gives <b class="num">${pct(other[h])}</b> within ${h} h on the same inputs.</p>
    <h3>${bn ? `What weighs most within ${h} h` : `Contribution to the log-odds within ${h} h`}</h3>
    <ul class="weights">${weights}</ul>
    <p class="illus">${bn ? "Points: how much the risk would drop if that input were at its harmless level." : "Coefficient times input."} Illustrative parameters, to be learned and validated. Not a validated prediction.</p>
  </section>`;
}

function checksPanel(p) {
  return `<section class="panel" aria-labelledby="chk-h"><h2 id="chk-h">What to check at the bedside</h2>
    <ul class="checks">${p.checks.map((c, i, a) => i === a.length - 1
      ? `<li class="last">${IC.judge}<div><b>${esc(c.title)}</b><span>${esc(c.detail)}</span></div></li>`
      : `<li><input type="checkbox" id="chk-${i}" data-check="${esc(c.title)}" ${(S.checked[p.id] || []).includes(c.title) ? "checked" : ""}><label for="chk-${i}"><b>${esc(c.title)}</b><span>${esc(c.detail)}</span></label></li>`).join("")}</ul>
    <p class="note">What you tick is saved with the call or the dismissal.</p>
  </section>`;
}

function logLine(e) {
  if (e.kind === "alert") return `Alert raised${e.over_budget ? " (over budget)" : ""}`;
  const chk = e.checked && e.checked.length ? ` Checked: ${e.checked.map(esc).join(", ").toLowerCase()}.` : "";
  if (e.kind === "call") return `Called the ${esc(e.to).toLowerCase()}.${e.note ? ` Note: “${esc(e.note)}”.` : ""}${chk}`;
  if (e.kind === "dismiss") return `Alert dismissed: ${esc(e.reason).toLowerCase()}.${e.note ? ` Note: “${esc(e.note)}”.` : ""}${chk}`;
  if (e.kind === "measure") return `Measurements entered: ${ORDER.map((k) => `${V(k).short} ${fv(k, e.values[k])}`).join(", ")}`;
  if (e.kind === "task") return `Measure-again task, due ${hhmm(e.due)}`;
  return esc(e.text);
}

function logPanel(p) {
  const items = p.log.slice().sort((a, b) => b.t - a.t);
  return `<section class="panel" aria-labelledby="log-h"><h2 id="log-h">This shift</h2>
    ${items.length ? `<ul class="plog">${items.map((e) => `<li><time>${fmtT(e.t)}</time><span>${logLine(e)}</span></li>`).join("")}</ul>` : `<p class="muted">Nothing logged for this patient yet.</p>`}
  </section>`;
}

function bindPatient(p) {
  main().querySelectorAll("[data-form]").forEach((b) => (b.onclick = () => {
    S.openForm = S.openForm === b.dataset.form ? null : b.dataset.form;
    renderPatient(p);
    const first = main().querySelector(".side select, .side input");
    if (first) first.focus();
  }));
  main().querySelectorAll("[data-cancel]").forEach((b) => (b.onclick = () => { S.openForm = null; renderPatient(p); }));
  main().querySelectorAll("[data-model]").forEach((b) => (b.onclick = () => { S.model = b.dataset.model; renderPatient(p); }));
  main().querySelectorAll("[data-check]").forEach((c) => (c.onchange = () => {
    const set = new Set(S.checked[p.id] || []);
    if (c.checked) set.add(c.dataset.check); else set.delete(c.dataset.check);
    S.checked[p.id] = [...set];
  }));
  const cf = $("#call-form");
  if (cf) cf.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const np = await api(`/api/patient/${p.id}/call`, { to: $("#call-to").value, note: $("#call-note").value, checked: S.checked[p.id] || [] });
      S.openForm = null; S.patient = np; await refreshShell(); renderPatient(np);
      toast(`Call logged at ${hhmm(np.clock)}`);
    } catch (e) { const er = $("#call-err"); er.textContent = e.message; er.hidden = false; }
  };
  const df = $("#dis-form");
  if (df) df.onsubmit = async (ev) => {
    ev.preventDefault();
    const r = df.querySelector("input[name=reason]:checked");
    const er = $("#dis-err");
    if (!r) { er.textContent = "Choose a reason to dismiss the alert."; er.hidden = false; return; }
    if (r.value === "other" && !$("#dis-note").value.trim()) { er.textContent = "Write the reason when you choose Other."; er.hidden = false; $("#dis-note").focus(); return; }
    try {
      const np = await api(`/api/patient/${p.id}/dismiss`, { reason: r.value, note: $("#dis-note").value, checked: S.checked[p.id] || [] });
      S.openForm = null; S.patient = np; await refreshShell(); renderPatient(np);
      toast(`Alert dismissed at ${hhmm(np.clock)}`);
    } catch (e) { er.textContent = e.message; er.hidden = false; }
  };
}

/* ---------- measure-again task ---------- */
async function viewTask(id) {
  setNav("ward");
  if (!S.patient || S.patient.id !== id) main().innerHTML = skeleton(4);
  let p;
  try { [p] = await Promise.all([api(`/api/patient/${id}`), refreshShell()]); } catch (e) { return showError(e, () => viewTask(id)); }
  S.patient = p;
  if (!S.before || S.before.id !== id) S.before = null;
  renderTask(p);
}

function taskReason(p) {
  const k = p.worry[0] || p.widest, v = p.vitals[k], t = thr(k, v), a = v.at["3"];
  if (p.stale) return `Last measured ${ago(p.hours_since)}, at ${fmtT(p.last_t)}. In 3 hours the ${V(k).label.toLowerCase()} could be anywhere from ${fv(k, a.lo)} to ${fv(k, a.hi)} ${V(k).unit}, too wide to tell whether it reaches ${t.text}. One measurement now narrows it.`;
  return `${V(k).label} is drifting toward ${t.text} ${V(k).unit} (${pct(v.p_alert["12"])} within 12 h) and the overall risk is in the grey zone. A new measurement decides between alert and continue.`;
}

function renderTask(p) {
  const hasTask = p.status === "measure" && p.task;
  const b = S.before;
  const focusK = (b ? b.focus : null) || (p.worry.length ? p.worry : [p.widest]).slice(0, 2);
  const last = (k) => { const m = p.measurements.slice().reverse().find((x) => x[k] != null); return m ? `${fv(k, m[k])} at ${fmtT(m.t)}` : "none"; };

  const head = hasTask
    ? `<section class="taskhead"><div class="due"><small>Measure by</small>${hhmm(p.task.due)}</div>
        <div><h1>Bed ${esc(p.bed)}, ${esc(p.initials)}: measure all five signs</h1><p>${esc(taskReason(p))}</p></div></section>`
    : `<section class="phead ${p.status}"><div class="bedbig"><small>Bed</small>${esc(p.bed)}</div><div>
        <div class="ptitle">${chip(p.status)}<h1>${esc(p.initials)}: ${b ? "measurements saved" : "enter measurements"}</h1></div>
        <p class="verdict">${b ? "Saved. The forecast and the ward list are updated." : "No measure-again task is open for this patient. You can still enter a set of vital signs."}</p></div></section>`;

  const form = `<section class="panel" aria-labelledby="f-h"><h2 id="f-h">${b ? "Enter another set" : "New measurements"} at ${hhmm(p.clock)}</h2>
    <form id="mform" novalidate>
      <div class="vform">${ORDER.map((k) => `<div class="vin"><label for="in-${k}">${V(k).short} <span>${V(k).unit}</span></label>
        <input id="in-${k}" name="${k}" inputmode="decimal" autocomplete="off" required>
        <div class="hint">Last ${last(k)}</div></div>`).join("")}</div>
      <p class="err" id="m-err" role="alert" hidden></p>
      <div class="formacts"><button class="btn primary" type="submit">Save measurements</button>
        <button class="btn demo-fill" type="button" id="fill">Fill with simulated reading (demo)</button>
        <a class="btn secondary" href="#/patient/${p.id}">Patient screen</a></div>
    </form></section>`;

  let result = "";
  if (b) {
    const rows = ORDER.map((k) => {
      const before = b.half[k], after = p.vitals[k].at["3"].half, mx = Math.max(before, after);
      return `<div class="shrink-row"><span>${V(k).short}</span><span class="shrink-bars" aria-hidden="true"><i class="before" style="width:${(before / mx) * 100}%"></i><i class="after" style="width:${(after / mx) * 100}%"></i></span>
        <span>±${fv(k, before)} → <b>±${fv(k, after)}</b> ${V(k).unit}</span></div>`;
    }).join("");
    result = `<section class="panel" aria-labelledby="r-h" aria-live="polite"><h2 id="r-h">What changed</h2>
      <div class="result-status">${chip(b.status)} <span aria-hidden="true">→</span> ${chip(p.status)}</div>
      <p class="cmp">Risk within 12 h went from ${pct(b.p12)} to <b>${pct(p.p["12"])}</b>.</p>
      <h3>How wide the forecast is at +3 h (± half of the 90% band)</h3>
      <div class="shrink">${rows}</div></section>`;
  }

  const charts = `<section class="obs" aria-labelledby="tv-h"><div class="obs-head"><h2 id="tv-h">${b ? "The same signs, after your measurement" : "The signs that are too uncertain"}</h2>
      <div class="legend"><span><i class="lg-dot"></i>Measured</span><span><i class="lg-band"></i>90% band</span>${b ? '<span><i class="lg-ghost"></i>Band before</span>' : '<span><i class="lg-due"></i>Measure by</span>'}<span><span class="lg-zone"><i></i><i></i><i></i></span>NEWS2 points</span></div></div>
      ${focusK.map((k) => vitalRow(p, k)).join("")}</section>`;

  main().innerHTML = `<a class="back" href="#/ward">${IC.back} Ward list</a>${head}<div class="task">${result ? `<div class="task-after">${result}${charts}</div>${form}` : form + charts}</div>`;
  drawAllCharts(p, { ghost: b ? b.curves : null, due: hasTask ? p.task.due : null });

  $("#fill").onclick = async () => {
    try {
      const r = await api(`/api/demo/reading/${p.id}`);
      ORDER.forEach((k) => ($(`#in-${k}`).value = fv(k, r[k])));
    } catch (e) { const er = $("#m-err"); er.textContent = e.message; er.hidden = false; }
  };
  $("#mform").onsubmit = async (ev) => {
    ev.preventDefault();
    const er = $("#m-err"), vals = {};
    let bad = null;
    ORDER.forEach((k) => {
      const el = $(`#in-${k}`), raw = el.value.replace(",", ".").trim(), x = parseFloat(raw);
      const ok = raw !== "" && Number.isFinite(x);
      el.setAttribute("aria-invalid", ok ? "false" : "true");
      if (!ok && !bad) bad = k;
      vals[k] = x;
    });
    if (bad) { er.textContent = `Enter a number for ${V(bad).label.toLowerCase()}.`; er.hidden = false; $(`#in-${bad}`).focus(); return; }
    const before = {
      id: p.id, status: p.status, p12: p.p["12"], focus: focusK,
      curves: Object.fromEntries(ORDER.map((k) => [k, p.curves[k]])),
      half: Object.fromEntries(ORDER.map((k) => [k, p.vitals[k].at["3"].half])),
    };
    try {
      const np = await api(`/api/patient/${p.id}/measure`, vals);
      S.before = before; S.patient = np;
      await refreshShell();
      renderTask(np);
      toast(`Saved at ${hhmm(np.clock)}. Forecast updated.`);
    } catch (e) { er.textContent = e.message; er.hidden = false; }
  };
}

/* ---------- handover ---------- */
async function viewHandover() {
  setNav("handover");
  main().innerHTML = skeleton(6);
  let hd;
  try { [hd] = await Promise.all([api("/api/handover"), refreshShell()]); } catch (e) { return showError(e, viewHandover); }
  const L = hd.log, bed = (pid) => hd.beds[pid];
  const n = (k) => L.filter((e) => e.kind === k).length;
  const watch = hd.watch.slice().sort((a, b) => ["alert", "called", "dismissed", "measure"].indexOf(a.status) - ["alert", "called", "dismissed", "measure"].indexOf(b.status));
  const watchRows = watch.map((r) => {
    const d = driver(r, 12);
    let extra = "";
    if (r.status === "called") extra = `Physician called at ${hhmm(r.alert.t_closed)}.`;
    if (r.status === "dismissed") extra = `Alert dismissed at ${hhmm(r.alert.t_closed)}: ${esc(r.alert.reason).toLowerCase()}.`;
    if (r.status === "measure") extra = `Measure by ${hhmm(r.task.due)}${hd.clock > r.task.due ? ", overdue" : ""}.`;
    if (r.status === "alert") extra = `Alert open since ${hhmm(r.alert.t)}, nobody has acted on it yet.`;
    return `<tr><td class="bd">${esc(r.bed)}</td><td class="st">${chip(r.status)}</td>
      <td><span class="watch-main">${esc(d.main)}.</span> <span class="watch-sub">${esc(d.sub)} ${extra} Risk within 12 h: ${pct(r.p["12"])}.</span></td></tr>`;
  }).join("");

  const kindIcon = { alert: IC.alert, call: IC.called, dismiss: IC.dismissed, measure: IC.pen, record: IC.record, task: IC.measure, "task-done": IC.continue, resolved: IC.continue };
  const rows = L.filter((e) => e.t >= hd.shift.start - 1e-6).map((e) => `<tr class="k-${e.kind}"><td class="t">${fmtT(e.t)}</td><td class="bd">${esc(bed(e.pid))}</td><td class="e"><span class="kind">${kindIcon[e.kind] || ""}<span>${logLine(e)}</span></span></td></tr>`).join("");

  const plural = (x, one, many) => `<b>${x === 0 ? "no" : x}</b> ${x === 1 ? one : many}`;
  const tally = `So far this shift: ${plural(hd.alerts_used, "alert", "alerts")} raised against a budget of ${hd.budget}, ${plural(n("call"), "call", "calls")} to the physician, ${plural(n("dismiss"), "alert", "alerts")} dismissed and ${plural(n("measure"), "set of measurements", "sets of measurements")} entered by hand.`;

  main().innerHTML = `
    <div class="pagehead"><div><h1>Handover</h1><p>${hd.shift.name} ${hhmm(hd.shift.start)}–${hhmm(hd.shift.end)}, up to ${hhmm(hd.clock)}.</p></div></div>
    <p class="tally">${tally}</p>
    <section class="sheet" aria-labelledby="w-h"><h2 id="w-h">Patients to hand over</h2>
      ${watchRows ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Bed</th><th>Status</th><th>What to know</th></tr></thead><tbody>${watchRows}</tbody></table></div>` : `<p class="empty">Every patient is on Continue. Nothing to hand over beyond the routine round.</p>`}
    </section>
    <section class="sheet" aria-labelledby="l-h"><h2 id="l-h">Shift log</h2>
      ${rows ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Time</th><th>Bed</th><th>Event</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="empty">Nothing logged yet this shift.</p>`}
    </section>`;
}

/* ---------- about ---------- */
function aboutHtml() {
  const m = S.meta;
  const news = [
    ["Respiration rate (per min)", ["≤8", "", "9–11", "12–20", "", "21–24", "≥25"]],
    ["SpO₂ scale 1 (%)", ["≤91", "92–93", "94–95", "≥96", "", "", ""]],
    ["Systolic BP (mmHg)", ["≤90", "91–100", "101–110", "111–219", "", "", "≥220"]],
    ["Pulse (per min)", ["≤40", "", "41–50", "51–90", "91–110", "111–130", "≥131"]],
    ["Temperature (°C)", ["≤35.0", "", "35.1–36.0", "36.1–38.0", "38.1–39.0", "≥39.1", ""]],
  ];
  const pts = [3, 2, 1, 0, 1, 2, 3];
  const newsTable = `<table class="news"><thead><tr><th scope="col">Parameter</th>${pts.map((x) => `<th scope="col">${x}</th>`).join("")}</tr></thead><tbody>${news.map(([n, c]) => `<tr><th scope="row">${n}</th>${c.map((x, i) => `<td class="${x ? "p" + pts[i] : ""}">${x}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const vit = ORDER.map((k) => `<tr><td>${m.vitals[k].label}</td><td>${m.vitals[k].sigma}</td><td>${m.vitals[k].ell} h</td><td>${m.vitals[k].s}/h</td><td>${m.vitals[k].noise}</td><td>${[m.vitals[k].alert.low != null ? "≤" + m.vitals[k].alert.low : "", m.vitals[k].alert.high != null ? "≥" + m.vitals[k].alert.high : ""].filter(Boolean).join(" or ")}</td></tr>`).join("");
  const link = ORDER.map((k) => `<tr><td>${m.vitals[k].short}</td><td>${m.link[k].drifting}</td><td>${m.link[k].crossing}</td><td>${m.logit.w[k]}</td></tr>`).join("");
  const bnSvg = `<svg viewBox="0 0 640 230" role="img" aria-label="Bayesian network: age band, prior atrial fibrillation and diabetes feed a history risk node; history risk and the five forecast nodes feed the event node.">
    ${[["Age band", 20], ["Prior AF", 80], ["Diabetes", 140]].map(([t, y]) => `<rect class="nd" x="10" y="${y}" width="110" height="34" rx="6"/><text x="65" y="${y + 21}" text-anchor="middle">${t}</text><path class="ed" d="M120 ${y + 17} C150 ${y + 17}, 150 97, 176 97"/>`).join("")}
    <rect class="nd" x="176" y="80" width="120" height="34" rx="6"/><text x="236" y="101" text-anchor="middle">History risk</text>
    <path class="ed" d="M296 97 C380 97, 400 130, 470 130"/>
    ${ORDER.map((k, i) => { const y = 8 + i * 44; return `<rect class="nd" x="330" y="${y}" width="120" height="32" rx="6"/><text x="390" y="${y + 20}" text-anchor="middle">${m.vitals[k].short} forecast</text><path class="ed" d="M450 ${y + 16} C462 ${y + 16}, 462 130, 476 130"/>`; }).join("")}
    <rect class="nd ev" x="476" y="106" width="150" height="48" rx="6"/><text class="ev-t" x="551" y="127" text-anchor="middle">Event within h</text><text class="ev-t" x="551" y="144" text-anchor="middle" style="font-weight:400;font-size:11px">ICU return, arrest, death</text>
    <text x="390" y="228" text-anchor="middle" style="fill:var(--ink-3);font-size:11px">each one: stable, drifting or crossing (soft evidence from the GP)</text>
  </svg>`;
  return `
  <section><h3>What is real and what is illustrative</h3>
    <div class="realgrid">
      <div><h4>Real computation</h4><ul>
        <li>A Gaussian Process per vital sign, refitted on every new measurement (our <code>gp_core.py</code>: Matérn 3/2 kernel plus a linear trend).</li>
        <li>The 90% band and the forecast at +3, +6 and +12 h are the GP posterior.</li>
        <li>The chance of reaching a threshold is a first-passage probability from ${m.samples.toLocaleString("en")} posterior samples on a 15-minute grid.</li>
        <li>Bayesian network inference by full enumeration, and the logistic baseline, on those inputs.</li></ul></div>
      <div><h4>Illustrative, not validated</h4><ul>
        <li>All ten patients are synthetic, generated by code with a fixed seed.</li>
        <li>GP hyperparameters are set by hand, not learned.</li>
        <li>Network probabilities, logistic coefficients, alert levels and the budget of ${m.budget} per shift are values we chose. They will be learned on data and agreed with clinicians.</li>
        <li>No accuracy figures exist for Foresign yet, so none are shown.</li></ul></div>
    </div></section>
  <section><h3>Thresholds: NEWS2</h3>
    <p>Charts shade the NEWS2 zones that score 1, 2 and 3 points, as on the paper observation chart, and draw a thin line at the alert edge, where the 3-point zone starts (temperature: the 2-point zone, its highest). The forecast also uses the 2-point edge (temperature: 1 point) to tell “drifting” from “stable”. Consciousness and supplemental oxygen are not modelled in this demo.</p>
    <div class="tablewrap">${newsTable}</div>
    <p class="cite">Royal College of Physicians. National Early Warning Score (NEWS) 2: Standardising the assessment of acute-illness severity in the NHS. Updated report of a working party. London: RCP, 2017.</p></section>
  <section><h3>Forecast layer</h3>
    <p>Fit on the last ${m.window} h of ward measurements. The prior mean is the patient's recent level and the trend is anchored at the current time, so a worsening patient is not pulled back to an average.</p>
    <div class="tablewrap"><table class="params"><thead><tr><th>Vital sign</th><th>Matérn σ</th><th>Length scale</th><th>Trend σ</th><th>Noise σ</th><th>Alert threshold</th></tr></thead><tbody>${vit}</tbody></table></div></section>
  <section class="bn"><h3>Risk layer: Bayesian network and logistic baseline</h3>
    <p>Each forecast node takes the GP's probabilities for its three levels as soft evidence, so a wide band spreads belief across levels instead of picking one. The event node is a noisy-OR with a leak of ${m.leak} over 12 h; shorter horizons scale the links by ${m.horizon_scale["3"]} (3 h) and ${m.horizon_scale["6"]} (6 h). The logistic baseline uses the same inputs (expected level of each sign, age band, prior AF, diabetes). We keep the network only if, at equal alerts per shift, it finds at least as many events, is as well calibrated and is easier to explain.</p>
    ${bnSvg}
    <div class="tablewrap"><table class="params"><thead><tr><th>Input</th><th>Link if drifting</th><th>Link if crossing</th><th>Logistic weight</th></tr></thead><tbody>${link}
      <tr><td>History high</td><td colspan="2">${m.link_history}</td><td>age ${m.logit.age}/band, AF ${m.logit.prior_af}, diabetes ${m.logit.diabetes}</td></tr></tbody></table></div>
    <p><b>Decision.</b> Alert now if the network gives at least ${pct(m.alert_at["3"])} within 3 h, ${pct(m.alert_at["6"])} within 6 h or ${pct(m.alert_at["12"])} within 12 h. If the last measurement is ${m.stale_after} h old or more, a measurement comes first unless the risk is high anyway. Measure again also covers the grey zone from ${pct(m.grey_from)} within 12 h. All illustrative parameters, to be learned and validated.</p></section>
  <section><h3>What Foresign does not do</h3><ul>
    <li>It never recommends treatment. The same fall in blood pressure can come from bleeding or from vasodilation, which are treated in opposite ways.</li>
    <li>It reads data the hospital already records and needs no device of its own. This demo has no login and no hospital connection.</li></ul></section>`;
}

/* ---------- router and boot ---------- */
async function route() {
  const h = location.hash.replace(/^#\/?/, "") || "ward";
  const [name, id] = h.split("/");
  $("#tip").hidden = true;
  if (S.route !== h) window.scrollTo(0, 0);
  S.route = h;
  if (name === "patient" && id) await viewPatient(id);
  else if (name === "task" && id) { if (!S.before || S.before.id !== id) S.before = null; await viewTask(id); }
  else if (name === "handover") await viewHandover();
  else await viewWard();
}

async function rerender() {
  const h = location.hash.replace(/^#\/?/, "") || "ward";
  const [name, id] = h.split("/");
  if (name === "patient" && id) await viewPatient(id, true);
  else if (name === "task" && id) await viewTask(id);
  else if (name === "handover") await viewHandover();
  else await viewWard();
}

async function loadLogo() {
  try {
    const svg = await (await fetch("img/foresign_logo.svg")).text();
    $("#logo").innerHTML = svg
      .replace(/<\?xml[^>]*>/, "")
      .replace(/rgb\(7\.058716%, 20\.783997%, 35\.68573%\)/g, "var(--logo-navy)")
      .replace(/rgb\(10\.586548%, 54\.116821%, 56\.077576%\)/g, "var(--logo-teal)")
      .replace(/width="[\d.]+" height="[\d.]+"/, 'height="34"');
  } catch (e) {
    $("#logo").textContent = "Foresign";
  }
}

function initTheme() {
  let t = null;
  try { t = localStorage.getItem("foresign-theme"); } catch (e) { /* storage blocked */ }
  if (t) document.documentElement.dataset.theme = t;
  $("#theme").onclick = () => {
    const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("foresign-theme", next); } catch (e) { /* ignore */ }
    rerender();
  };
}

function initDemo() {
  document.querySelectorAll("[data-adv]").forEach((b) => (b.onclick = async () => {
    try {
      const r = await api("/api/demo/advance", { minutes: +b.dataset.adv });
      toast(`Clock moved to ${hhmm(r.clock)}. New rounds from the record are in.`);
      await rerender();
    } catch (e) { toast(e.message); }
  }));
  $("#demo-reset").onclick = async () => {
    try {
      await api("/api/demo/reset", {});
      S.before = null; S.openForm = null; S.horizon = 6; S.model = "bn";
      toast("Scenario reset to 08:00");
      if (location.hash !== "#/ward") location.hash = "#/ward"; else await viewWard();
    } catch (e) { toast(e.message); }
  };
}

function initAbout() {
  const dlg = $("#about");
  $("#open-about").onclick = () => { $("#about-body").innerHTML = aboutHtml(); dlg.showModal(); };
  $("#close-about").onclick = () => dlg.close();
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
}

let resizeT;
window.addEventListener("resize", () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (!S.patient || !document.querySelector(".vital")) return;
    const onTask = location.hash.startsWith("#/task/");
    drawAllCharts(S.patient, {
      ghost: onTask && S.before ? S.before.curves : null,
      due: S.patient.status === "measure" && S.patient.task ? S.patient.task.due : null,
    });
  }, 120);
});

(async function boot() {
  initTheme(); initDemo(); initAbout(); loadLogo();
  try { S.meta = await api("/api/about"); } catch (e) { return showError(e, boot); }
  window.addEventListener("hashchange", route);
  route();
})();
