"""Forecast layer: one Gaussian Process per vital sign, built on gp_core.py.

gp_core.py (copied unchanged from 08_Soluzione_e_prototipo) holds the kernel
pieces: a Matern 3/2 kernel plus a linear trend. Its own `kernel()` and
`posterior()` are written for systolic blood pressure only, with fixed
hyperparameters. Here the same equations are applied to all five vital signs,
each with its own hyperparameters (chosen by hand, not learned).
check_numbers.py verifies that, with the SBP settings, `posterior()` below gives
exactly the same numbers as gp_core.posterior().

Time is in hours. Thresholds come from the NEWS2 chart (Royal College of
Physicians, National Early Warning Score 2, 2017).
"""
import numpy as np

import gp_core

HORIZONS = (3, 6, 12)
FIT_WINDOW_H = 30.0     # the GP sees the last 30 h of ward measurements
GRID_STEP_H = 0.25      # forecast grid: every 15 minutes
N_SAMPLES = 8000        # posterior samples for the first-passage probability
Z90 = 1.645             # half-width of the 90% band, in standard deviations

# NEWS2 single-parameter bands: (low, high, points). Values are inclusive and
# use the same rounding as the chart (integers, temperature to 0.1 C).
NEWS2_BANDS = {
    "rr":   [(None, 8, 3), (9, 11, 1), (12, 20, 0), (21, 24, 2), (25, None, 3)],
    "spo2": [(None, 91, 3), (92, 93, 2), (94, 95, 1), (96, None, 0)],
    "sbp":  [(None, 90, 3), (91, 100, 2), (101, 110, 1), (111, 219, 0), (220, None, 3)],
    "hr":   [(None, 40, 3), (41, 50, 1), (51, 90, 0), (91, 110, 1), (111, 130, 2), (131, None, 3)],
    "temp": [(None, 35.0, 3), (35.1, 36.0, 1), (36.1, 38.0, 0), (38.1, 39.0, 1), (39.1, None, 2)],
}

# Per vital sign:
#   mean    prior mean if the patient has too few measurements (population value)
#   sigma   Matern amplitude, ell its length scale in hours
#   s       trend amplitude (prior sd of the slope, units per hour)
#   noise   measurement noise sd
#   alert   NEWS2 edge of the 3-point band (temperature: 2-point band, the
#           highest it has); crossing it is the "first passage" we compute
#   watch   NEWS2 edge of the 2-point band (temperature: 1-point band)
# SBP keeps the trend and noise of gp_core.py (s 0.8, noise 3) with a longer
# length scale (10 h instead of 6 h), so that recent measurements count for
# longer and old data visibly widen the band. The others are scaled to each
# sign's usual variability. All hand-set, not learned.
VITALS = {
    "hr": dict(label="Heart rate", short="HR", unit="bpm", decimals=0,
               mean=85.0, sigma=8.5, ell=10.0, s=1.2, noise=3.0,
               alert=dict(low=40, high=131), watch=dict(low=50, high=111),
               axis=(40, 150)),
    "sbp": dict(label="Systolic blood pressure", short="SBP", unit="mmHg", decimals=0,
                mean=122.0, sigma=10.0, ell=10.0, s=0.8, noise=3.0,
                alert=dict(low=90, high=220), watch=dict(low=100, high=None),
                axis=(70, 170)),
    "rr": dict(label="Respiratory rate", short="RR", unit="/min", decimals=0,
               mean=17.0, sigma=2.2, ell=10.0, s=0.2, noise=1.0,
               alert=dict(low=8, high=25), watch=dict(low=11, high=21),
               axis=(6, 34)),
    "spo2": dict(label="Oxygen saturation", short="SpO₂", unit="%", decimals=0,
                 mean=96.0, sigma=1.4, ell=10.0, s=0.1, noise=0.6,
                 alert=dict(low=91, high=None), watch=dict(low=93, high=None),
                 axis=(84, 100)),
    "temp": dict(label="Temperature", short="Temp", unit="°C", decimals=1,
                 mean=37.0, sigma=0.4, ell=10.0, s=0.035, noise=0.1,
                 alert=dict(low=35.0, high=39.1), watch=dict(low=36.0, high=38.1),
                 axis=(35.0, 40.0)),
}
VITAL_KEYS = list(VITALS)


def kernel(a, b, p, t0):
    """Same structure as gp_core.kernel(con_trend=True), with per-vital values."""
    return gp_core.trend(a, b, s=p["s"], t0=t0) + gp_core.matern32(a, b, sigma=p["sigma"], ell=p["ell"])


def posterior(t_obs, y_obs, t_new, p, mean, t0):
    """Same equations as gp_core.posterior()."""
    K = kernel(t_obs, t_obs, p, t0) + p["noise"] ** 2 * np.eye(len(t_obs))
    Ks = kernel(t_new, t_obs, p, t0)
    Kss = kernel(t_new, t_new, p, t0)
    L = np.linalg.cholesky(K)
    alpha = np.linalg.solve(L.T, np.linalg.solve(L, y_obs - mean))
    v = np.linalg.solve(L, Ks.T)
    return mean + Ks @ alpha, Kss - v.T @ v


def passage_prob(mu, cov, t_new, t_now, low, high, horizons, n=N_SAMPLES, seed=0):
    """Probability of crossing `low` (going below or equal) or `high` (above or
    equal) at least once before each horizon. Generalises
    gp_core.p_sotto_soglia(), which handles one lower threshold and one horizon,
    with the same sampling."""
    rng = np.random.default_rng(seed)
    f = rng.multivariate_normal(mu, cov + 1e-6 * np.eye(len(mu)), size=n, method="cholesky")
    out = {}
    for h in horizons:
        idx = t_new <= t_now + h + 1e-9
        hit = np.zeros(n, dtype=bool)
        if low is not None:
            hit |= f[:, idx].min(axis=1) <= low
        if high is not None:
            hit |= f[:, idx].max(axis=1) >= high
        out[h] = float(hit.mean())
    return out, f


def news2_points(key, value):
    if value is None:
        return None
    v = round(value, 1) if key == "temp" else round(value)
    for lo, hi, pts in NEWS2_BANDS[key]:
        if (lo is None or v >= lo) and (hi is None or v <= hi):
            return pts
    return 0


def fit_vital(key, times, values, t_now, seed):
    """Fit one vital sign and forecast up to now + 12 h.

    Returns the chart curve (past fit and forecast), the 90% band at each
    horizon, and the first-passage probabilities for the alert and watch
    thresholds."""
    p = VITALS[key]
    times = np.asarray(times, float)
    values = np.asarray(values, float)
    keep = (times <= t_now + 1e-9) & (times >= t_now - FIT_WINDOW_H)
    t_obs, y_obs = times[keep], values[keep]
    t_start = t_now - FIT_WINDOW_H if len(t_obs) == 0 else min(t_obs.min(), t_now - 1.0)

    # Prior mean: the patient's recent level (mean of the two latest values),
    # the population value if there are none. The trend is anchored at now
    # (t0 = now), so far from the data the forecast follows the patient's own
    # level and slope instead of drifting back to an average.
    mean = float(np.mean(y_obs[np.argsort(t_obs)][-2:])) if len(y_obs) else p["mean"]
    t0 = t_now

    t_fut = t_now + np.arange(0, max(HORIZONS) + 1e-9, GRID_STEP_H)
    t_past = np.arange(t_start, t_now, 0.5)
    t_all = np.concatenate([t_past, t_fut])

    if len(t_obs) == 0:
        mu_all = np.full_like(t_all, mean)
        cov_fut = kernel(t_fut, t_fut, p, t0)
        sd_all = np.sqrt(np.diag(kernel(t_all, t_all, p, t0)))
        mu_fut = np.full_like(t_fut, mean)
    else:
        mu_all, cov_all = posterior(t_obs, y_obs, t_all, p, mean, t0)
        sd_all = np.sqrt(np.clip(np.diag(cov_all), 0, None))
        nf = len(t_fut)
        mu_fut, cov_fut = mu_all[-nf:], cov_all[-nf:, -nf:]

    alert_p, _ = passage_prob(mu_fut, cov_fut, t_fut, t_now, p["alert"]["low"], p["alert"]["high"], HORIZONS, seed=seed)
    watch_p, f_watch = passage_prob(mu_fut, cov_fut, t_fut, t_now, p["watch"]["low"], p["watch"]["high"], HORIZONS, seed=seed + 1)

    sd_fut = sd_all[-len(t_fut):]
    at = {}
    for h in HORIZONS:
        i = int(round(h / GRID_STEP_H))
        at[h] = dict(mean=float(mu_fut[i]), lo=float(mu_fut[i] - Z90 * sd_fut[i]),
                     hi=float(mu_fut[i] + Z90 * sd_fut[i]), half=float(Z90 * sd_fut[i]))

    # Three-level status for the risk layer: stays in the 0-1 point bands,
    # reaches the watch band, or reaches the alert band within the horizon.
    status = {}
    for h in HORIZONS:
        pc = alert_p[h]
        pw = max(watch_p[h], pc)
        status[h] = dict(stable=1.0 - pw, drifting=pw - pc, crossing=pc)

    # Earliest time at which the probability of reaching the watch band passes
    # 10%: used to set "measure by".
    hit = np.zeros(f_watch.shape, dtype=bool)
    if p["watch"]["low"] is not None:
        hit |= np.minimum.accumulate(f_watch, axis=1) <= p["watch"]["low"]
    if p["watch"]["high"] is not None:
        hit |= np.maximum.accumulate(f_watch, axis=1) >= p["watch"]["high"]
    frac = hit.mean(axis=0)
    above = np.nonzero(frac >= 0.10)[0]
    cum_watch_time = float(t_fut[above[0]] - t_now) if len(above) else None

    last_i = int(np.argmax(times)) if len(times) else None
    return dict(
        key=key,
        n_fit=int(len(t_obs)),
        mean_prior=mean,
        curve=dict(t=[round(float(x), 3) for x in t_all],
                   mean=[round(float(x), 2) for x in mu_all],
                   lo=[round(float(x), 2) for x in mu_all - Z90 * sd_all],
                   hi=[round(float(x), 2) for x in mu_all + Z90 * sd_all]),
        at=at,
        p_alert=alert_p,
        p_watch=watch_p,
        status=status,
        watch_in_h=cum_watch_time,
        last_value=float(values[last_i]) if last_i is not None else None,
        last_t=float(times[last_i]) if last_i is not None else None,
        slope_3h=float(at[3]["mean"] - (mu_fut[0])),
    )
