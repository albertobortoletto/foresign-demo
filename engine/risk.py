"""Risk layer and decision layer.

Every number in this file is an ILLUSTRATIVE parameter set by the team. None of
them is learned from data or validated. They exist so the demo can show how the
layers fit together, and they will be replaced by values learned on INSPIRE and
checked with a clinician.

Bayesian network (written by hand, inference by full enumeration):

    Age band --\
    Prior AF ---> History risk --\
    Diabetes --/                  \
    HR forecast   ----------------->  Event within h
    SBP forecast  ----------------->  (unplanned ICU return,
    RR forecast   ----------------->   cardiac arrest or death)
    SpO2 forecast ----------------->
    Temp forecast ----------------->

Each forecast node has three levels for the chosen horizon: stable, drifting
(reaches the NEWS2 watch band) and crossing (reaches the alert band). The GP
does not give one level: it gives a probability for each, and we set the node
to that distribution (soft evidence, Jeffrey's rule). A wide forecast band
spreads the belief over the levels, so the uncertainty reaches the event node.

The event node is a noisy-OR: each parent in a given level can cause the event
with its own probability, independently, plus a small leak.
"""
import itertools
import math

from forecast import HORIZONS, VITAL_KEYS, VITALS

LEVELS = ("stable", "drifting", "crossing")
AGE_BANDS = ("50–59", "60–69", "70–79", "80+")

# P(history risk = high): noisy-OR of age band, prior AF and diabetes.
HISTORY_CPT = dict(age={"50–59": 0.08, "60–69": 0.15, "70–79": 0.25, "80+": 0.38},
                   prior_af=0.25, diabetes=0.20)

# Noisy-OR link probabilities: chance that a parent in that level causes the
# event within 12 h. Shorter horizons scale them down (see _scale).
LINK = {
    "hr":   dict(stable=0.0, drifting=0.06, crossing=0.30),
    "sbp":  dict(stable=0.0, drifting=0.08, crossing=0.50),
    "rr":   dict(stable=0.0, drifting=0.07, crossing=0.32),
    "spo2": dict(stable=0.0, drifting=0.06, crossing=0.35),
    "temp": dict(stable=0.0, drifting=0.03, crossing=0.12),
}
LINK_HISTORY_HIGH_12H = 0.03
LEAK_12H = 0.004
HORIZON_SCALE = {3: 0.75, 6: 0.88, 12: 1.0}

# Logistic baseline on the same features: expected level of each vital
# (0 stable, 1 drifting, 2 crossing), age band index, prior AF, diabetes.
LOGIT = dict(intercept={3: -6.3, 6: -5.8, 12: -5.2},
             w=dict(hr=1.25, sbp=1.55, rr=1.35, spo2=1.45, temp=0.55),
             age=0.28, prior_af=0.45, diabetes=0.35)

# Decision rule (illustrative): alert if the network's probability passes any
# of these, measure again if the forecast is too uncertain to call or the
# probability sits in the grey zone below them.
ALERT_AT = {3: 0.15, 6: 0.22, 12: 0.32}
GREY_FROM_12H = 0.18
STALE_AFTER_H = 6.0
STALE_ALERT_6H = 0.40
ALERT_BUDGET = 3


def _scale(p, h):
    return p * HORIZON_SCALE[h]


def p_history_high(pt):
    q = 1.0 - HISTORY_CPT["age"][pt["age_band"]]
    if pt["prior_af"]:
        q *= 1.0 - HISTORY_CPT["prior_af"]
    if pt["diabetes"]:
        q *= 1.0 - HISTORY_CPT["diabetes"]
    return 1.0 - q


def bn_event(soft, p_hist, h, clamp=None):
    """P(event within h) by enumeration over the joint of the parents.

    soft: {vital: {level: prob}} from the GP. clamp optionally fixes one input
    (a vital to 'stable' or history to 'low') to measure its weight."""
    dists = {}
    for k in VITAL_KEYS:
        d = soft[k]
        if clamp == k:
            d = dict(stable=1.0, drifting=0.0, crossing=0.0)
        dists[k] = d
    ph = 0.0 if clamp == "history" else p_hist
    leak = _scale(LEAK_12H, h)
    link_hist = _scale(LINK_HISTORY_HIGH_12H, h)
    total = 0.0
    for hist_high in (False, True):
        w_h = ph if hist_high else 1.0 - ph
        if w_h == 0.0:
            continue
        for combo in itertools.product(LEVELS, repeat=len(VITAL_KEYS)):
            w = w_h
            for k, lev in zip(VITAL_KEYS, combo):
                w *= dists[k][lev]
                if w == 0.0:
                    break
            if w == 0.0:
                continue
            q_no = 1.0 - leak
            if hist_high:
                q_no *= 1.0 - link_hist
            for k, lev in zip(VITAL_KEYS, combo):
                q_no *= 1.0 - _scale(LINK[k][lev], h)
            total += w * (1.0 - q_no)
    return total


def bn_weights(soft, p_hist, h):
    """How many probability points each input adds: P(event) minus P(event)
    with that input set to its harmless level."""
    base = bn_event(soft, p_hist, h)
    out = [dict(key=k, label=VITALS[k]["short"], delta=base - bn_event(soft, p_hist, h, clamp=k)) for k in VITAL_KEYS]
    out.append(dict(key="history", label="History", delta=base - bn_event(soft, p_hist, h, clamp="history")))
    return sorted(out, key=lambda d: -d["delta"])


def expected_level(d):
    return d["drifting"] + 2.0 * d["crossing"]


def logistic_event(soft, pt, h):
    z = LOGIT["intercept"][h]
    parts = []
    for k in VITAL_KEYS:
        c = LOGIT["w"][k] * expected_level(soft[k])
        z += c
        parts.append(dict(key=k, label=VITALS[k]["short"], contribution=c))
    c_hist = LOGIT["age"] * AGE_BANDS.index(pt["age_band"]) + LOGIT["prior_af"] * pt["prior_af"] + LOGIT["diabetes"] * pt["diabetes"]
    z += c_hist
    parts.append(dict(key="history", label="History", contribution=c_hist))
    return 1.0 / (1.0 + math.exp(-z)), sorted(parts, key=lambda d: -d["contribution"])


def assess(pt, fits, t_now):
    """Combine the GP fits into probabilities, a decision and explanations."""
    p_hist = p_history_high(pt)
    bn, lr, weights, lr_parts = {}, {}, {}, {}
    for h in HORIZONS:
        soft = {k: fits[k]["status"][h] for k in VITAL_KEYS}
        bn[h] = bn_event(soft, p_hist, h)
        lr[h], lr_parts[h] = logistic_event(soft, pt, h)
        weights[h] = bn_weights(soft, p_hist, h)

    last_t = max((m["t"] for m in pt["measurements"] if m["t"] <= t_now + 1e-9), default=None)
    hours_since = (t_now - last_t) if last_t is not None else None
    n_recent = sum(1 for m in pt["measurements"] if t_now - 24 <= m["t"] <= t_now + 1e-9)
    stale = hours_since is None or hours_since >= STALE_AFTER_H or n_recent < 3

    # Widest band, relative to the distance between watch and alert thresholds.
    def rel_width(k):
        v = VITALS[k]
        span = []
        for side in ("low", "high"):
            if v["alert"][side] is not None and v["watch"][side] is not None:
                span.append(abs(v["watch"][side] - v["alert"][side]))
        return 2 * fits[k]["at"][6]["half"] / max(min(span), 1e-6)
    widest = max(VITAL_KEYS, key=rel_width)

    alert = any(bn[h] >= ALERT_AT[h] for h in HORIZONS)
    # With stale data a measurement comes first, unless the risk is high anyway.
    if alert and stale and bn[6] < STALE_ALERT_6H:
        alert = False
    if alert:
        decision = "alert"
    elif stale and bn[12] >= 0.04:
        decision = "measure"
    elif bn[12] >= GREY_FROM_12H:
        decision = "measure"
    else:
        decision = "continue"

    # Worrying vitals: the network's heaviest inputs at 12 h.
    worry = [w["key"] for w in weights[12] if w["key"] != "history" and w["delta"] >= 0.02][:2]
    if not worry and decision != "continue":
        worry = [widest]

    measure_by = None
    measure_reason = None
    if decision == "measure":
        cands = [fits[k]["watch_in_h"] for k in (worry or VITAL_KEYS) if fits[k]["watch_in_h"] is not None]
        lead = min(cands) if cands else 3.0
        lead = min(max(lead * 0.5, 0.5), 3.0)
        measure_by = math.floor((t_now + lead) * 4) / 4.0
        if stale:
            measure_reason = "stale"
        else:
            measure_reason = "grey"

    return dict(
        bn=bn, lr=lr, bn_weights=weights, lr_parts=lr_parts,
        p_history_high=p_hist, decision=decision, worry=worry, widest=widest,
        hours_since=hours_since, stale=stale, measure_by=measure_by,
        measure_reason=measure_reason, last_t=last_t,
    )


def direction(fit):
    """+1 rising, -1 falling, 0 flat, judged on the mean 3 h ahead vs now."""
    k = fit["key"]
    step = {"hr": 4, "sbp": 4, "rr": 1.0, "spo2": 0.8, "temp": 0.12}[k]
    d = fit["slope_3h"]
    if d > step:
        return 1
    if d < -step:
        return -1
    return 0


def what_to_check(worry, fits):
    """Bedside checks for the worrying vitals. Checks only, never treatment."""
    dirs = {k: direction(fits[k]) for k in fits}
    rising = {k for k, d in dirs.items() if d > 0}
    falling = {k for k, d in dirs.items() if d < 0}
    items = []
    w = set(worry)
    if ("hr" in w or "sbp" in w) and "hr" in rising and "sbp" in falling:
        items.append(("Drains and wound", "Look for fresh blood loss in drains and dressings."))
        items.append(("Haemoglobin", "Check whether today's value is available and how it compares."))
    if "hr" in w:
        items.append(("Pulse", "Count for a full minute. Regular or irregular?"))
        items.append(("Rhythm", "Look at telemetry or an ECG strip if the ward has one."))
    if "sbp" in w:
        items.append(("Blood pressure", "Recheck manually, with the right cuff size."))
        items.append(("Fluid balance", "Urine output and balance since the last shift."))
    if "rr" in w or "temp" in w:
        items.append(("Breathing", "Count breaths for a full minute; note effort."))
        items.append(("Wound and lines", "Look for redness, heat or discharge at the sternal wound and line sites."))
        items.append(("Inflammatory markers", "Check whether recent results are available."))
    if "spo2" in w:
        items.append(("Saturation probe", "Check probe position and the oxygen delivery set-up."))
    seen, out = set(), []
    for t, d in items:
        if t not in seen:
            seen.add(t)
            out.append(dict(title=t, detail=d))
    out.append(dict(title="Your judgement", detail="If the patient looks unwell, escalate by ward protocol whatever this screen says."))
    return out
