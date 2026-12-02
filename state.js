import { wrapAround, mod24, computeSolarDayAroundAnchor } from './solar.js';
import { getZonedParts, getUtcOffsetMinutes, getNoonUtcForLocalDate, formatDateISO, formatCalDate, isLeapYear } from './time.js';

export const el = id => document.getElementById(id);

const nowInit = new Date();
const localBrowserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const state = {
    lat: null, lng: null, selectedCountryIndex: -1, isCustomLocation: false, customLabel: '',
    selectedLocationTz: null, tzMode: 'selected', viewMode: '2d', year: nowInit.getFullYear(),
    chartDateData: null, hoverPreviewDay: null, highlightedExtremes: null,
    termLive: true, termPlaying: false, playSpeed: 1, termDisplayHour: 12,
    yearDays: [], yearExtremes: null, todayLocParts: null
};

export const hasLocation = () => state.lat !== null && state.lng !== null;
export const getActiveDisplayTz = () => (state.tzMode === 'selected' && state.selectedLocationTz) ? state.selectedLocationTz : localBrowserTz;
export const getActive24hDayData = () => state.hoverPreviewDay || state.chartDateData;

export function getSelectedDateParts() {
    if (state.chartDateData) return { y: state.chartDateData.year, m: state.chartDateData.month, d: state.chartDateData.day };
    const [y, m, d] = (el('inputChartDate')?.value || '').split('-').map(Number);
    if (y && m && d) return { y, m, d };
    const t = getZonedParts(Date.now(), getActiveDisplayTz());
    return { y: t.y, m: t.m, d: t.d };
}

export function buildDayObjectForDate(year, month, day, lat, lng, locTz, dispTz, hintOffset = null) {
    const solar = computeSolarDayAroundAnchor(getNoonUtcForLocalDate(year, month, day, locTz, hintOffset), lat, lng);
    return {
        year, month, day, dayKey: year * 10000 + month * 100 + day,
        dateLabel: formatCalDate(year, month, day, true), shortDate: formatCalDate(year, month, day, false),
        ...solar,
        noonClockH: getZonedParts(solar.solarNoonMs, dispTz).hours,
        dispOffsetMin: getUtcOffsetMinutes(solar.solarNoonMs, dispTz),
        sunriseClockH: solar.sunriseMs !== null ? getZonedParts(solar.sunriseMs, dispTz).hours : null,
        sunsetClockH: solar.sunsetMs !== null ? getZonedParts(solar.sunsetMs, dispTz).hours : null,
        durationHours: solar.durationMs / 3600000, dstShiftMin: 0
    };
}

export function setChartDate(y, m, d) {
    el('inputChartDate').value = formatDateISO(y, m, d);
    if (!hasLocation()) {
        state.chartDateData = null;
        return;
    }
    const key = y * 10000 + m * 100 + d;
    state.chartDateData = (y === state.year && state.yearDays.find(r => r.dayKey === key))
        || buildDayObjectForDate(y, m, d, state.lat, state.lng, state.selectedLocationTz, getActiveDisplayTz());
}

export function setChartDateToToday() {
    const t = getZonedParts(Date.now(), state.selectedLocationTz || getActiveDisplayTz());
    setChartDate(t.y, t.m, t.d);
}

export function advanceChartDateByDays(deltaDays) {
    const { y, m, d } = getSelectedDateParts();
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    setChartDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function computeAllSolarData() {
    state.year = Math.max(1900, Math.min(2100, Math.round(state.year) || nowInit.getFullYear()));
    const dispTz = getActiveDisplayTz();
    const locTz = state.selectedLocationTz || dispTz;
    const now = Date.now();
    state.todayLocParts = getZonedParts(now, locTz);
    if (state.termLive) state.termDisplayHour = getZonedParts(now, dispTz).hours;

    if (!hasLocation()) {
        state.yearDays = [];
        state.yearExtremes = null;
        state.chartDateData = null;
        return;
    }

    const lat = Math.max(-89.9999, Math.min(89.9999, state.lat)), lng = state.lng;
    const daysCount = isLeapYear(state.year) ? 366 : 365, days = new Array(daysCount);
    let hintOffset = getUtcOffsetMinutes(Date.UTC(state.year, 0, 1, 12, 0, 0), locTz), sinSum = 0, cosSum = 0;

    for (let i = 0; i < daysCount; i++) {
        const dt = new Date(Date.UTC(state.year, 0, 1 + i)), m = dt.getUTCMonth() + 1;
        const row = buildDayObjectForDate(state.year, m, dt.getUTCDate(), lat, lng, locTz, dispTz, hintOffset);
        row.index = i;
        if (i % 7 === 0 || m === 3 || m === 4 || m === 10 || m === 11) hintOffset = getUtcOffsetMinutes(row.solarNoonMs, locTz);
        const angle = (row.noonClockH / 24) * Math.PI * 2;
        sinSum += Math.sin(angle); cosSum += Math.cos(angle);
        days[i] = row;
    }

    const centerHour = mod24((Math.atan2(sinSum, cosSum) * 12) / Math.PI);
    let maxDurDay = days[0], minDurDay = days[0], earliestRise = null, latestRise = null, earliestSet = null, latestSet = null;
    let polarDayCount = 0, polarDayFirst = null, polarDayLast = null, polarNightCount = 0, polarNightFirst = null, polarNightLast = null;
    let minCulmAlt = days[0].culminationAltDeg, maxCulmAlt = days[0].culminationAltDeg;

    for (let i = 0; i < daysCount; i++) {
        const d = days[i], noonShift = wrapAround(d.noonClockH, centerHour);
        d.noonShift = noonShift;
        if (i > 0) d.dstShiftMin = d.dispOffsetMin - days[i - 1].dispOffsetMin;
        let riseS = d.sunriseClockH !== null ? wrapAround(d.sunriseClockH, noonShift - 6) : null;
        let setS = d.sunsetClockH !== null ? wrapAround(d.sunsetClockH, noonShift + 6) : null;
        if (riseS !== null && setS === null) setS = riseS + d.durationHours;
        else if (setS !== null && riseS === null) riseS = setS - d.durationHours;
        else if (riseS === null && d.polarState === 'polar_day') { riseS = noonShift - 12; setS = noonShift + 12; }
        d.sunriseShift = riseS; d.sunsetShift = setS;

        if (d.durationMs > maxDurDay.durationMs) maxDurDay = d;
        if (d.durationMs < minDurDay.durationMs) minDurDay = d;
        if (d.culminationAltDeg < minCulmAlt) minCulmAlt = d.culminationAltDeg;
        if (d.culminationAltDeg > maxCulmAlt) maxCulmAlt = d.culminationAltDeg;
        if (d.polarState === 'polar_day') { polarDayCount++; polarDayFirst ||= d; polarDayLast = d; }
        if (d.polarState === 'polar_night') { polarNightCount++; polarNightFirst ||= d; polarNightLast = d; }
        if (d.sunriseMs !== null) {
            if (!earliestRise || riseS < earliestRise.sunriseShift) earliestRise = d;
            if (!latestRise || riseS > latestRise.sunriseShift) latestRise = d;
        }
        if (d.sunsetMs !== null) {
            if (!earliestSet || setS < earliestSet.sunsetShift) earliestSet = d;
            if (!latestSet || setS > latestSet.sunsetShift) latestSet = d;
        }
    }

    state.yearDays = days;
    state.yearExtremes = {
        maxDurDay, minDurDay, diffMs: maxDurDay.durationMs - minDurDay.durationMs,
        minCulmAlt, maxCulmAlt,
        earliestRise, latestRise, earliestSet, latestSet,
        polarDayCount, polarDayFirst, polarDayLast, polarNightCount, polarNightFirst, polarNightLast
    };
    const { y, m, d } = getSelectedDateParts();
    setChartDate(y, m, d);
}