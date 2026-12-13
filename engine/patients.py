"""Synthetic patients for the demo. Nothing here is real patient data.

Each patient has a hidden "true" course for every vital sign (a baseline plus
ramps that start at set times) and a measurement schedule. A measurement is the
true value plus seeded noise, rounded the way a nurse records it. Measurements
after the demo clock are hidden until the clock passes them, as if they arrived
from the hospital record.

Time is in hours from 00:00 today. The demo clock starts at 08:00 (t = 8).
"""
import math

import numpy as np

DEMO_START = 8.0
SHIFT = dict(name="Morning shift", start=7.0, end=14.0)
NOISE_SD = dict(hr=3.0, sbp=4.0, rr=1.0, spo2=0.6, temp=0.1)
ROUNDING = dict(hr=0, sbp=0, rr=0, spo2=0, temp=1)


def _round_value(key, v):
    if key == "spo2":
        v = min(v, 100.0)
    return round(v, ROUNDING[key]) if ROUNDING[key] else float(int(round(v)))


# Ramps: (vital, start time, slope per hour, end time or None, curve)
# curve "lin" is linear; "step" adds `slope` at once at start and then stays.
SCENARIOS = [
    dict(id="p01", bed="1", initials="G.F.", age_band="50–59", prior_af=False, diabetes=False,
         surgery="CABG ×3", icu_out=-40.0, rounds=[0, 6, 12, 18],
         base=dict(hr=72, sbp=128, rr=15, spo2=97, temp=36.8), ramps=[],
         story="Stable"),
    dict(id="p02", bed="2", initials="L.M.", age_band="60–69", prior_af=True, diabetes=False,
         surgery="Mitral valve repair", icu_out=-52.0, rounds=[0, 6, 12, 18],
         base=dict(hr=96, sbp=118, rr=17, spo2=96, temp=37.0), ramps=[],
         story="Mild tachycardia, steady"),
    dict(id="p03", bed="3", initials="A.B.", age_band="70–79", prior_af=False, diabetes=False,
         surgery="Aortic valve replacement", icu_out=-30.0, rounds=[2, 6, 10, 14, 18, 22], extra=[7.67],
         base=dict(hr=78, sbp=124, rr=16, spo2=96, temp=37.0),
         ramps=[("hr", 3.0, 36.0, None, "step"), ("hr", 3.0, 1.8, None, "lin"),
                ("sbp", 3.0, -3.2, 9.0, "lin"), ("sbp", 9.0, -1.0, None, "lin"),
                ("rr", 4.0, 0.5, 12.0, "lin")],
         story="New atrial fibrillation: HR jumps and keeps rising, SBP falls"),
    dict(id="p04", bed="4", initials="R.C.", age_band="60–69", prior_af=False, diabetes=True,
         surgery="CABG ×4", icu_out=-28.0, rounds=[0, 6, 12, 18],
         base=dict(hr=76, sbp=131, rr=16, spo2=96, temp=36.9),
         ramps=[("sbp", -20.0, -1.3, None, "lin"), ("hr", -20.0, 1.05, None, "lin"),
                ("rr", -10.0, 0.15, None, "lin")],
         story="Slow bleed: SBP drifts down, HR drifts up"),
    dict(id="p05", bed="5", initials="E.T.", age_band="70–79", prior_af=False, diabetes=False,
         surgery="CABG ×2", icu_out=-46.0, rounds=[0, 6, 12, 18],
         base=dict(hr=84, sbp=126, rr=18, spo2=94.6, temp=36.9), ramps=[],
         story="SpO2 low but steady"),
    dict(id="p06", bed="6", initials="M.D.", age_band="80+", prior_af=False, diabetes=True,
         surgery="Aortic valve replacement", icu_out=-50.0, rounds=[0, 6, 10, 14, 18, 22],
         base=dict(hr=86, sbp=122, rr=16, spo2=96, temp=37.0),
         ramps=[("temp", -14.0, 0.066, None, "lin"), ("rr", -14.0, 0.30, None, "lin"),
                ("hr", -12.0, 0.7, None, "lin"), ("spo2", -6.0, -0.12, None, "lin")],
         story="Rising temperature and breathing rate"),
    dict(id="p07", bed="7", initials="S.P.", age_band="70–79", prior_af=True, diabetes=False,
         surgery="Mitral valve replacement", icu_out=-25.0, rounds=[11, 23], extra=[-23.5],
         base=dict(hr=91, sbp=114, rr=18, spo2=95, temp=37.2), ramps=[],
         story="Few, old measurements: forecast too wide to call"),
    dict(id="p08", bed="8", initials="F.R.", age_band="60–69", prior_af=False, diabetes=False,
         surgery="CABG ×3", icu_out=-60.0, rounds=[0, 6, 12, 18],
         base=dict(hr=101, sbp=120, rr=19, spo2=95, temp=37.9),
         ramps=[("hr", -36.0, -0.5, -4.0, "lin"), ("temp", -36.0, -0.025, -4.0, "lin"),
                ("rr", -36.0, -0.09, -4.0, "lin"), ("spo2", -36.0, 0.05, -4.0, "lin")],
         story="Improving after a febrile first day"),
    dict(id="p09", bed="9", initials="C.V.", age_band="70–79", prior_af=False, diabetes=True,
         surgery="CABG ×2", icu_out=-36.0, rounds=[0, 6, 12, 18],
         base=dict(hr=74, sbp=152, rr=16, spo2=97, temp=36.7), ramps=[],
         story="High SBP, steady"),
    dict(id="p10", bed="10", initials="P.G.", age_band="80+", prior_af=False, diabetes=False,
         surgery="Aortic valve replacement", icu_out=-26.0, rounds=[0, 6, 12, 18],
         base=dict(hr=89, sbp=116, rr=20, spo2=95, temp=37.1),
         ramps=[("rr", -18.0, 0.02, None, "lin")],
         story="Breathing rate at the top of normal"),
]


def true_value(sc, key, t):
    v = float(sc["base"][key])
    for k, t_start, slope, t_end, curve in sc["ramps"]:
        if k != key or t < t_start:
            continue
        if curve == "step":
            v += slope
        else:
            v += slope * ((min(t, t_end) if t_end is not None else t) - t_start)
    # small daily rhythm: temperature and heart rate a little higher in the evening
    phase = math.sin(2 * math.pi * (t - 10.0) / 24.0)
    if key == "temp":
        v += 0.15 * phase
    elif key == "hr":
        v += 2.0 * phase
    return v


def _schedule(sc, t_from, t_to):
    times = []
    day = math.floor(t_from / 24.0) - 1
    while day * 24 <= t_to:
        for r in sc["rounds"]:
            t = day * 24 + r
            if t_from < t <= t_to and t not in sc.get("skip", []):
                times.append(float(t))
        day += 1
    times += [float(t) for t in sc.get("extra", []) if t_from < t <= t_to]
    return sorted(set(times))


def build_patients(seed=7):
    """All measurements from ICU discharge until the end of the shift + 12 h.
    Each carries `t`; the app reveals those with t <= clock."""
    patients = []
    for i, sc in enumerate(SCENARIOS):
        rng = np.random.default_rng(seed * 100 + i)
        times = _schedule(sc, sc["icu_out"], SHIFT["end"] + 12.0)
        meas = []
        for t in times:
            vals = {k: _round_value(k, true_value(sc, k, t) + rng.normal(0, NOISE_SD[k])) for k in NOISE_SD}
            meas.append(dict(t=t, source="record", **vals))
        patients.append(dict(
            id=sc["id"], bed=sc["bed"], initials=sc["initials"], age_band=sc["age_band"],
            prior_af=sc["prior_af"], diabetes=sc["diabetes"], surgery=sc["surgery"],
            icu_out=sc["icu_out"], story=sc["story"], measurements=meas,
        ))
    return patients


def simulated_reading(pid, t, seed=11):
    """Demo helper: what a bedside measurement would read at time t."""
    i = next(j for j, sc in enumerate(SCENARIOS) if sc["id"] == pid)
    sc = SCENARIOS[i]
    rng = np.random.default_rng(seed * 1000 + i * 37 + int(round(t * 4)))
    return {k: _round_value(k, true_value(sc, k, t) + rng.normal(0, NOISE_SD[k])) for k in NOISE_SD}
