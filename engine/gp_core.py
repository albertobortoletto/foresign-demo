"""Esempio minimo di GP su una sola serie. Dati SIMULATI, iperparametri scelti a mano."""
import numpy as np

def matern32(a, b, sigma, ell):
    d = np.abs(a[:, None] - b[None, :]) / ell
    return sigma**2 * (1 + np.sqrt(3) * d) * np.exp(-np.sqrt(3) * d)

def trend(a, b, s, t0=0.0):
    return s**2 * np.outer(a - t0, b - t0)

def kernel(a, b, con_trend=True):
    if con_trend:
        return trend(a, b, s=0.8) + matern32(a, b, sigma=7.0, ell=6.0)
    return matern32(a, b, sigma=11.0, ell=9.0)

def posterior(t_obs, y_obs, t_new, mean=122.0, noise=3.0, con_trend=True):
    K = kernel(t_obs, t_obs, con_trend) + noise**2 * np.eye(len(t_obs))
    Ks = kernel(t_new, t_obs, con_trend)
    Kss = kernel(t_new, t_new, con_trend)
    L = np.linalg.cholesky(K)
    alpha = np.linalg.solve(L.T, np.linalg.solve(L, y_obs - mean))
    v = np.linalg.solve(L, Ks.T)
    return mean + Ks @ alpha, Kss - v.T @ v

def p_sotto_soglia(mu, cov, t_new, t0, soglia, orizzonte, n=20000, seed=0):
    """Probabilita' di scendere sotto soglia almeno una volta entro l'orizzonte."""
    rng = np.random.default_rng(seed)
    f = rng.multivariate_normal(mu, cov + 1e-6 * np.eye(len(mu)), size=n, method="cholesky")
    idx = t_new <= t0 + orizzonte
    return float((f[:, idx].min(axis=1) < soglia).mean())
