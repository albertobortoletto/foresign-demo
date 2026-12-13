"""Foresign demo server.

    python app.py            # opens http://localhost:8000
    python app.py --no-browser --port 8010

Standard library HTTP server plus numpy. No internet needed. All patients are
synthetic (patients.py); the state lives in memory and is rebuilt by Reset.
"""
import argparse
import json
import mimetypes
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import forecast as fc
import patients as pts
import risk

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
mimetypes.add_type("font/otf", ".otf")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("text/javascript", ".js")

DISMISS_REASONS = {
    "known-cause": "Explained by a known cause",
    "measurement-error": "Measurement error, rechecked",
    "physician-aware": "Physician already aware",
    "other": "Other",
}
CALL_TO = {
    "ward": "Ward physician",
    "on-call": "On-call cardiac surgeon",
    "outreach": "Critical care outreach",
}


class Ward:
    def __init__(self):
        self.lock = threading.RLock()
        self.reset()

    # ----- state -------------------------------------------------------
    def reset(self):
        self.clock = pts.DEMO_START
        self.all_patients = pts.build_patients()
        self.entered = {p["id"]: [] for p in self.all_patients}  # nurse entries
        self.alerts = []      # dicts: id, pid, t, state, ...
        self.tasks = {}       # pid -> open measure-again task
        self.log = []         # shift events, newest last
        self.cache = {}
        self.seen_counts = {p["id"]: self._n_record(p) for p in self.all_patients}
        self._sync()

    def _n_record(self, p):
        return sum(1 for m in p["measurements"] if m["t"] <= self.clock + 1e-9)

    def visible(self, p):
        rec = [m for m in p["measurements"] if m["t"] <= self.clock + 1e-9]
        return sorted(rec + self.entered[p["id"]], key=lambda m: m["t"])

    def patient(self, pid):
        return next((p for p in self.all_patients if p["id"] == pid), None)

    def compute(self, p):
        meas = self.visible(p)
        key = (p["id"], round(self.clock, 4), len(meas))
        if key in self.cache:
            return self.cache[key]
        i = self.all_patients.index(p)
        fits = {}
        for j, k in enumerate(fc.VITAL_KEYS):
            fits[k] = fc.fit_vital(k, [m["t"] for m in meas], [m[k] for m in meas], self.clock, seed=1000 * i + 10 * j)
        view = dict(p, measurements=meas)
        a = risk.assess(view, fits, self.clock)
        for k in fc.VITAL_KEYS:
            fits[k]["direction"] = risk.direction(fits[k])
        res = dict(fits=fits, a=a, meas=meas)
        self.cache = {k: v for k, v in self.cache.items() if k[1] == key[1]}
        self.cache[key] = res
        return res

    def add_log(self, kind, pid, text, **extra):
        self.log.append(dict(t=self.clock, kind=kind, pid=pid, text=text, **extra))

    def latest_alert(self, pid):
        al = [x for x in self.alerts if x["pid"] == pid]
        return al[-1] if al else None

    def alerts_used(self):
        return sum(1 for x in self.alerts if x["t"] >= pts.SHIFT["start"])

    def _sync(self):
        """After any change: raise or close alerts, open or close tasks."""
        for p in self.all_patients:
            pid = p["id"]
            r = self.compute(p)
            a = r["a"]
            n_meas = len(r["meas"])
            last = self.latest_alert(pid)
            if a["decision"] == "alert":
                need = last is None or last["state"] == "resolved" or (
                    last["state"] == "dismissed" and n_meas > last["n_meas"])
                if need:
                    t_raise = max(pts.SHIFT["start"], a["last_t"] or self.clock)
                    t_raise = min(t_raise, self.clock)
                    over = self.alerts_used() >= risk.ALERT_BUDGET
                    rec = dict(id=len(self.alerts) + 1, pid=pid, t=t_raise, state="open", n_meas=n_meas,
                               p6=a["bn"][6], worry=a["worry"], over_budget=over)
                    self.alerts.append(rec)
                    self.log.append(dict(t=t_raise, kind="alert", pid=pid, text="Alert raised",
                                         worry=a["worry"], p6=a["bn"][6], over_budget=over))
            elif last and last["state"] == "open":
                last["state"] = "resolved"
                last["t_closed"] = self.clock
                self.add_log("resolved", pid, "Alert closed: risk below alert level after new data")

            task = self.tasks.get(pid)
            if a["decision"] == "measure":
                if task is None or n_meas > task["n_meas"]:
                    if task is not None:
                        self.add_log("task-done", pid, "Measure-again task closed")
                    self.tasks[pid] = dict(pid=pid, t=self.clock, due=a["measure_by"], n_meas=n_meas,
                                           reason=a["measure_reason"], worry=a["worry"])
                    if task is None:
                        self.add_log("task", pid, "Measure-again task", due=a["measure_by"], reason=a["measure_reason"])
            elif task is not None:
                del self.tasks[pid]
                if a["decision"] == "alert":
                    self.add_log("task-done", pid, "Measure-again task replaced by an alert")
                elif n_meas > task["n_meas"]:
                    self.add_log("task-done", pid, "Measure-again task closed: forecast settled")

    # ----- views -------------------------------------------------------
    def display_status(self, pid, decision):
        last = self.latest_alert(pid)
        if last and last["state"] in ("open", "called"):
            return "alert" if last["state"] == "open" else "called"
        if last and last["state"] == "dismissed" and decision == "alert":
            return "dismissed"
        return decision

    def summary(self, p, h):
        r = self.compute(p)
        a, fits = r["a"], r["fits"]
        status = self.display_status(p["id"], a["decision"])
        task = self.tasks.get(p["id"])
        last_alert = self.latest_alert(p["id"])
        return dict(
            id=p["id"], bed=p["bed"], initials=p["initials"], age_band=p["age_band"],
            prior_af=p["prior_af"], diabetes=p["diabetes"], surgery=p["surgery"],
            hours_since_icu=self.clock - p["icu_out"],
            decision=a["decision"], status=status,
            p={str(k): v for k, v in a["bn"].items()},
            p_lr={str(k): v for k, v in a["lr"].items()},
            worry=a["worry"], widest=a["widest"], stale=a["stale"],
            last_t=a["last_t"], hours_since=a["hours_since"],
            task=task, alert=last_alert,
            vitals={k: dict(last=f["last_value"], dir=f["direction"],
                            at={str(hh): f["at"][hh] for hh in fc.HORIZONS},
                            p_alert={str(hh): f["p_alert"][hh] for hh in fc.HORIZONS},
                            p_watch={str(hh): f["p_watch"][hh] for hh in fc.HORIZONS},
                            watch_in_h=f["watch_in_h"], n_fit=f["n_fit"])
                    for k, f in fits.items()},
        )

    def ward_view(self, h):
        rows = [self.summary(p, h) for p in self.all_patients]
        rank = {"alert": 0, "called": 1, "measure": 2, "dismissed": 3, "continue": 4}

        def key(r):
            if r["status"] == "measure":
                return (rank["measure"], r["task"]["due"] if r["task"] else 99, -r["p"][str(h)])
            return (rank[r["status"]], 0, -r["p"][str(h)])
        rows.sort(key=key)
        return dict(clock=self.clock, shift=pts.SHIFT, horizon=h, budget=risk.ALERT_BUDGET,
                    alerts_used=self.alerts_used(), patients=rows,
                    ward="Cardiac surgery step-down unit", demo_end=pts.SHIFT["end"])

    def patient_view(self, pid):
        p = self.patient(pid)
        r = self.compute(p)
        a, fits = r["a"], r["fits"]
        s = self.summary(p, 6)
        s.update(
            measurements=[dict(m) for m in r["meas"] if m["t"] >= self.clock - 36],
            curves={k: f["curve"] for k, f in fits.items()},
            fit_window_h=fc.FIT_WINDOW_H,
            bn_weights={str(hh): w for hh, w in a["bn_weights"].items()},
            lr_parts={str(hh): w for hh, w in a["lr_parts"].items()},
            p_history_high=a["p_history_high"],
            checks=risk.what_to_check(a["worry"] or [a["widest"]], fits),
            log=[e for e in self.log if e["pid"] == pid],
            clock=self.clock,
        )
        return s

    def handover(self):
        rows = [self.summary(p, 12) for p in self.all_patients]
        watch = [r for r in rows if r["status"] in ("alert", "called", "measure", "dismissed")]
        beds = {p["id"]: p["bed"] for p in self.all_patients}
        return dict(clock=self.clock, shift=pts.SHIFT, budget=risk.ALERT_BUDGET,
                    alerts_used=self.alerts_used(),
                    log=sorted(self.log, key=lambda e: e["t"]), beds=beds,
                    alerts=self.alerts, watch=watch)

    # ----- actions -----------------------------------------------------
    def advance(self, minutes):
        before = {p["id"]: self._n_record(p) for p in self.all_patients}
        self.clock = min(self.clock + minutes / 60.0, pts.SHIFT["end"])
        for p in self.all_patients:
            new = [m for m in p["measurements"] if self.clock - minutes / 60.0 < m["t"] <= self.clock + 1e-9]
            if self._n_record(p) > before[p["id"]]:
                for m in new:
                    self.log.append(dict(t=m["t"], kind="record", pid=p["id"], text="New measurements from the record"))
        self._sync()

    def enter(self, pid, values):
        p = self.patient(pid)
        m = dict(t=self.clock, source="nurse", **values)
        self.entered[pid].append(m)
        self.add_log("measure", pid, "Measurements entered", values=values)
        self._sync()

    def call(self, pid, to, note, checked=()):
        last = self.latest_alert(pid)
        if last and last["state"] == "open":
            last["state"] = "called"
            last["t_closed"] = self.clock
        self.add_log("call", pid, "Physician called", to=CALL_TO.get(to, to), note=note, checked=list(checked))
        self._sync()

    def dismiss(self, pid, reason, note, checked=()):
        last = self.latest_alert(pid)
        if not last or last["state"] not in ("open", "called"):
            raise ValueError("There is no open alert for this patient.")
        last["state"] = "dismissed"
        last["t_closed"] = self.clock
        last["reason"] = DISMISS_REASONS[reason]
        last["note"] = note
        last["n_meas"] = len(self.visible(self.patient(pid)))
        self.add_log("dismiss", pid, "Alert dismissed", reason=DISMISS_REASONS[reason], note=note, checked=list(checked))
        self._sync()


WARD = Ward()

LIMITS = dict(hr=(20, 250), sbp=(40, 260), rr=(4, 60), spo2=(50, 100), temp=(32.0, 43.0))


class Handler(BaseHTTPRequestHandler):
    server_version = "ForesignDemo/1.0"

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _error(self, msg, code=400):
        self._json(dict(error=msg), code)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        parts = [x for x in u.path.split("/") if x]
        try:
            with WARD.lock:
                if parts[:2] == ["api", "ward"]:
                    h = int(q.get("h", ["6"])[0])
                    if h not in fc.HORIZONS:
                        return self._error("Horizon must be 3, 6 or 12.")
                    return self._json(WARD.ward_view(h))
                if parts[:2] == ["api", "patient"] and len(parts) == 3:
                    if not WARD.patient(parts[2]):
                        return self._error("No such patient.", 404)
                    return self._json(WARD.patient_view(parts[2]))
                if parts[:2] == ["api", "handover"]:
                    return self._json(WARD.handover())
                if parts[:3] == ["api", "demo", "reading"] and len(parts) == 4:
                    return self._json(pts.simulated_reading(parts[3], WARD.clock))
                if parts[:2] == ["api", "about"]:
                    return self._json(about())
        except Exception as e:  # keep the demo alive and show the error on screen
            return self._error(f"Server error: {e}", 500)
        if parts and parts[0] == "api":
            return self._error("Unknown request.", 404)
        return self._static(u.path)

    def do_POST(self):
        u = urlparse(self.path)
        parts = [x for x in u.path.split("/") if x]
        try:
            body = self._body()
            with WARD.lock:
                if parts[:2] == ["api", "demo"] and parts[2:] == ["advance"]:
                    WARD.advance(int(body.get("minutes", 60)))
                    return self._json(dict(ok=True, clock=WARD.clock))
                if parts[:2] == ["api", "demo"] and parts[2:] == ["reset"]:
                    WARD.reset()
                    return self._json(dict(ok=True, clock=WARD.clock))
                if parts[:2] == ["api", "patient"] and len(parts) == 4:
                    pid, action = parts[2], parts[3]
                    if not WARD.patient(pid):
                        return self._error("No such patient.", 404)
                    if action == "measure":
                        vals = {}
                        for k, (lo, hi) in LIMITS.items():
                            try:
                                v = float(body[k])
                            except (KeyError, TypeError, ValueError):
                                return self._error(f"{fc.VITALS[k]['label']} is missing.")
                            if not lo <= v <= hi:
                                return self._error(f"{fc.VITALS[k]['label']} {v:g} is outside {lo}–{hi}. Check the value.")
                            vals[k] = round(v, 1) if k == "temp" else float(round(v))
                        WARD.enter(pid, vals)
                        return self._json(WARD.patient_view(pid))
                    if action == "call":
                        WARD.call(pid, body.get("to", "ward"), (body.get("note") or "").strip()[:280], _checks(body))
                        return self._json(WARD.patient_view(pid))
                    if action == "dismiss":
                        reason = body.get("reason")
                        note = (body.get("note") or "").strip()[:280]
                        if reason not in DISMISS_REASONS:
                            return self._error("Choose a reason to dismiss the alert.")
                        if reason == "other" and not note:
                            return self._error("Write the reason when you choose Other.")
                        WARD.dismiss(pid, reason, note, _checks(body))
                        return self._json(WARD.patient_view(pid))
        except ValueError as e:
            return self._error(str(e))
        except Exception as e:
            return self._error(f"Server error: {e}", 500)
        return self._error("Unknown request.", 404)

    def _static(self, path):
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        f = (STATIC / rel).resolve()
        if STATIC not in f.parents or not f.is_file():
            f = STATIC / "index.html"  # single-page app: unknown paths load the app
        data = f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", (mimetypes.guess_type(f.name)[0] or "application/octet-stream")
                         + ("; charset=utf-8" if f.suffix in (".html", ".css", ".js") else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


def _checks(body):
    c = body.get("checked") or []
    return [str(x)[:60] for x in c if isinstance(x, str)][:12]


def about():
    return dict(
        news2=fc.NEWS2_BANDS,
        vitals={k: dict(label=v["label"], short=v["short"], unit=v["unit"], alert=v["alert"], watch=v["watch"],
                        sigma=v["sigma"], ell=v["ell"], s=v["s"], noise=v["noise"])
                for k, v in fc.VITALS.items()},
        link=risk.LINK, link_history=risk.LINK_HISTORY_HIGH_12H, leak=risk.LEAK_12H,
        horizon_scale=risk.HORIZON_SCALE, history_cpt=risk.HISTORY_CPT, logit=risk.LOGIT,
        alert_at=risk.ALERT_AT, grey_from=risk.GREY_FROM_12H, stale_after=risk.STALE_AFTER_H,
        budget=risk.ALERT_BUDGET, window=fc.FIT_WINDOW_H, samples=fc.N_SAMPLES,
    )


def main():
    ap = argparse.ArgumentParser(description="Foresign demo (synthetic data)")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="127.0.0.1",
                    help="use 0.0.0.0 to open it from a tablet on the same network")
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    srv = None
    for port in range(args.port, args.port + 10):
        try:
            srv = ThreadingHTTPServer((args.host, port), Handler)
            break
        except OSError:
            continue
    if srv is None:
        raise SystemExit(f"No free port between {args.port} and {args.port + 9}.")
    url = f"http://localhost:{srv.server_address[1]}/"
    print(f"Foresign demo running at {url}  (synthetic data, Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
