import { wrap180 } from './solar.js';

const fmtCache = new Map();
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const pad2 = n => String(n).padStart(2, '0');

export function validateTimeZone(tz) {
    if (!tz) return 'UTC';
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; }
}

export function resolveTimezoneFromCoords(lat, lng) {
    const clampedLat = Math.max(-89.9999, Math.min(89.9999, lat)), normLng = wrap180(lng);
    if (typeof window.tzlookup === 'function') {
        try { const tz = window.tzlookup(clampedLat, normLng); if (tz) return validateTimeZone(tz); } catch { }
    }
    const offsetH = Math.round(normLng / 15);
    return offsetH === 0 ? 'UTC' : validateTimeZone(offsetH > 0 ? `Etc/GMT-${offsetH}` : `Etc/GMT+${Math.abs(offsetH)}`);
}

export function getZonedParts(ms, tz) {
    const safe = validateTimeZone(tz);
    if (!fmtCache.has(safe)) {
        fmtCache.set(safe, new Intl.DateTimeFormat('en-US', {
            timeZone: safe, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
        }));
    }
    const v = {};
    for (const { type, value } of fmtCache.get(safe).formatToParts(new Date(ms))) v[type] = +value;
    const h = v.hour === 24 ? 0 : v.hour;
    return { y: v.year, m: v.month, d: v.day, h, min: v.minute, s: v.second, dayKey: v.year * 10000 + v.month * 100 + v.day, hours: h + v.minute / 60 + v.second / 3600 };
}

export function getUtcOffsetMinutes(ms, tz) {
    const p = getZonedParts(ms, tz);
    return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000) / 60000);
}

export function formatUtcOffsetLabel(offsetMin) {
    const sign = offsetMin >= 0 ? '+' : '-', abs = Math.abs(offsetMin), hh = Math.floor(abs / 60), mm = abs % 60;
    return mm ? `UTC${sign}${hh}:${pad2(mm)}` : `UTC${sign}${hh}`;
}

export function getNoonUtcForLocalDate(year, month, day, tz, hintOffsetMin = null) {
    const target = Date.UTC(year, month - 1, day, 12, 0, 0);
    let guess = hintOffsetMin !== null ? target - hintOffsetMin * 60000 : target;
    for (let i = 0; i < 2; i++) {
        const p = getZonedParts(guess, tz);
        const diff = target - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
        guess += diff;
        if (Math.abs(diff) < 1000) break;
    }
    return guess;
}

const secToHMS = (sec, units = false) => {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return units ? `${pad2(h)}h ${pad2(m)}m ${pad2(s)}s` : `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
};

export const formatDurationHMS = ms => secToHMS(Math.max(0, Math.round(ms / 1000)), true);
export const formatDurationColonHMS = ms => secToHMS(Math.max(0, Math.round(ms / 1000)));
export const formatHoursHMS = h => secToHMS(Math.max(0, Math.min(86400, Math.round(h * 3600))));
export const formatClockHMS = (ms, tz) => { const p = getZonedParts(ms, tz); return secToHMS((p.h * 3600 + p.min * 60 + p.s) % 86400); };
export const formatDateISO = (y, m, d) => `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
export const formatCalDate = (y, m, d, withYear = true) => withYear ? `${MONTH_SHORT[m - 1]} ${d}, ${y}` : `${MONTH_SHORT[m - 1]} ${d}`;
export const formatCoordsShort = (lat, lng) => `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(2)}°${lng >= 0 ? 'E' : 'W'}`;
export const isLeapYear = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;