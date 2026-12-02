export const RAD = Math.PI / 180;
export const DEG = 180 / Math.PI;
export const DAY_MS = 86400000;
const SUN_ZENITH_ALT = -0.833;

export const wrap360 = d => ((d % 360) + 360) % 360;
export const wrap180 = d => { const r = wrap360(d + 180) - 180; return r === -180 ? 180 : r; };
export const mod24 = h => ((h % 24) + 24) % 24;
export const wrapAround = (v, c) => v + Math.round((c - v) / 24) * 24;

export function getSolarParameters(utcMs) {
    const T = (utcMs / DAY_MS + 2440587.5 - 2451545.0) / 36525.0;
    const L0 = wrap360(280.46646 + T * (36000.76983 + T * 0.0003032));
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const Mrad = M * RAD, omega = 125.04 - 1934.136 * T;
    const C = Math.sin(Mrad) * (1.914602 - T * (0.004817 + 0.000014 * T))
        + Math.sin(2 * Mrad) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mrad) * 0.000289;
    const appLong = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * RAD);
    const obliqCorr = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(omega * RAD);
    const declRad = Math.asin(Math.max(-1, Math.min(1, Math.sin(obliqCorr * RAD) * Math.sin(appLong * RAD))));
    const y = Math.tan((obliqCorr * RAD) / 2), y2 = y * y, L0rad = L0 * RAD;
    const eqTimeMin = 4 * DEG * (
        y2 * Math.sin(2 * L0rad) - 2 * e * Math.sin(Mrad) + 4 * e * y2 * Math.sin(Mrad) * Math.cos(2 * L0rad)
        - 0.5 * y2 * y2 * Math.sin(4 * L0rad) - 1.25 * e * e * Math.sin(2 * Mrad)
    );
    const utcMinutes = (utcMs - Math.floor(utcMs / DAY_MS) * DAY_MS) / 60000;
    return { declRad, subsolarLat: declRad * DEG, subsolarLng: wrap180(180 - (utcMinutes + eqTimeMin) / 4) };
}

function getSolarAltitudeDeg(utcMs, latDeg, lngDeg) {
    const sp = getSolarParameters(utcMs), latRad = latDeg * RAD, haRad = wrap180(lngDeg - sp.subsolarLng) * RAD;
    return Math.asin(Math.max(-1, Math.min(1, Math.sin(latRad) * Math.sin(sp.declRad) + Math.cos(latRad) * Math.cos(sp.declRad) * Math.cos(haRad)))) * DEG;
}

export function computeSolarDayAroundAnchor(anchorUtcMs, lat, lng) {
    let solarNoonMs = anchorUtcMs;
    for (let i = 0; i < 2; i++) solarNoonMs += (wrap180(getSolarParameters(solarNoonMs).subsolarLng - lng) / 15) * 3600000;
    const spNoon = getSolarParameters(solarNoonMs);
    const tMidPrev = solarNoonMs - 12 * 3600000, tMidNext = solarNoonMs + 12 * 3600000, th = SUN_ZENITH_ALT;
    const altPrev = getSolarAltitudeDeg(tMidPrev, lat, lng), altNoon = getSolarAltitudeDeg(solarNoonMs, lat, lng), altNext = getSolarAltitudeDeg(tMidNext, lat, lng);
    const bisect = (lo, hi, rising) => {
        for (let i = 0; i < 20; i++) {
            const mid = 0.5 * (lo + hi);
            if (rising ? getSolarAltitudeDeg(mid, lat, lng) < th : getSolarAltitudeDeg(mid, lat, lng) > th) lo = mid; else hi = mid;
        }
        return 0.5 * (lo + hi);
    };
    const sunriseMs = (altPrev <= th && altNoon > th) ? bisect(tMidPrev, solarNoonMs, true) : ((altNoon <= th && altNext > th) ? bisect(solarNoonMs, tMidNext, true) : null);
    const sunsetMs = (altNoon > th && altNext <= th) ? bisect(solarNoonMs, tMidNext, false) : ((altPrev > th && altNoon <= th) ? bisect(tMidPrev, solarNoonMs, false) : null);
    let polarState = 'normal', durationMs = 0;
    if (sunriseMs !== null && sunsetMs !== null) durationMs = sunsetMs >= sunriseMs ? sunsetMs - sunriseMs : (sunsetMs - tMidPrev) + (tMidNext - sunriseMs);
    else if (sunriseMs !== null) { polarState = 'polar_rise_only'; durationMs = Math.max(0, Math.min(DAY_MS, tMidNext - sunriseMs)); }
    else if (sunsetMs !== null) { polarState = 'polar_set_only'; durationMs = Math.max(0, Math.min(DAY_MS, sunsetMs - tMidPrev)); }
    else { polarState = altNoon > th ? 'polar_day' : 'polar_night'; durationMs = polarState === 'polar_day' ? DAY_MS : 0; }
    const culminationDir = Math.abs(lat - spNoon.subsolarLat) < 0.05 ? '' : (lat > spNoon.subsolarLat ? 'S' : 'N');
    return { solarNoonMs, sunriseMs, sunsetMs, durationMs, polarState, culminationAltDeg: altNoon, culminationDir };
}