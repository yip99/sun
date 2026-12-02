import { COUNTRIES } from './countries.js';
import { DAY_MS, mod24 } from './solar.js';
import {
    MONTH_SHORT, WEEKDAY_SHORT, pad2, getZonedParts, getUtcOffsetMinutes, getNoonUtcForLocalDate, formatUtcOffsetLabel,
    formatDurationHMS, formatDurationColonHMS, formatHoursHMS, formatClockHMS, formatCalDate, formatCoordsShort
} from './time.js';
import { el, state, hasLocation, getActiveDisplayTz, getSelectedDateParts, setChartDate, getActive24hDayData } from './state.js';

const EXTREME_LABELS = {
    maxDur: 'Longest Day', minDur: 'Shortest Day', diffDur: 'Max − Min Diff',
    earlyRise: 'Earliest Sunrise', lateRise: 'Latest Sunrise', earlySet: 'Earliest Sunset', lateSet: 'Latest Sunset'
};

const cardEls = {};
let callbacks = { onScrub: () => { }, onDateSelect: () => { }, onDayHover: () => { } };
let bar24State = null;
let chartExtremeNodes = [], annualSelectedMarker = null;

const formatCulminationAlt = dObj => {
    const alt = `${dObj.culminationAltDeg.toFixed(1)}°`;
    return dObj.culminationDir ? `${alt} ${dObj.culminationDir}` : alt;
};

export function initCharts({ onScrub, onDateSelect, onDayHover }) {
    callbacks = { onScrub, onDateSelect, onDayHover };
    const grid = el('extremesGrid');
    for (const [key, label] of Object.entries(EXTREME_LABELS)) {
        const card = document.createElement('div');
        card.className = 'stat-card';
        card.innerHTML = `<div class="stat-k">${label}</div><div class="stat-v">—</div><div class="stat-d">—</div><div class="stat-n">—</div>`;
        const [, val, date, note] = card.children;
        cardEls[key] = { val, date, note };
        card.addEventListener('mouseenter', () => { state.highlightedExtremes = key === 'diffDur' ? ['maxDur', 'minDur'] : [key]; applyExtremeHighlight(); });
        card.addEventListener('mouseleave', () => { state.highlightedExtremes = null; applyExtremeHighlight(); });
        grid.appendChild(card);
    }
}

const setCard = (k, v, d, n) => { const c = cardEls[k]; c.val.textContent = v; c.date.textContent = d; c.note.textContent = n; };

export function renderSummaryCards() {
    const dispTz = getActiveDisplayTz(), now = Date.now(), ex = state.yearExtremes;
    const dispOff = formatUtcOffsetLabel(getUtcOffsetMinutes(now, dispTz));
    el('chartYearTitle').textContent = state.year;

    if (!hasLocation() || !ex) {
        el('hdrMeta').textContent = `No location selected · ${dispTz} (${dispOff})`;
        el('pinHud').innerHTML = 'Pin: <strong>None</strong> · Click map';
        for (const key of Object.keys(EXTREME_LABELS)) setCard(key, '—', 'No location', 'Select or click map');
        return;
    }

    const locTz = state.selectedLocationTz;
    const activeName = state.isCustomLocation ? state.customLabel : COUNTRIES[state.selectedCountryIndex][0];
    el('hdrMeta').textContent = `${activeName} · ${dispTz} (${dispOff})`;
    el('pinHud').innerHTML = `Pin: <strong>${formatCoordsShort(state.lat, state.lng)}</strong> · ${locTz} (${formatUtcOffsetLabel(getUtcOffsetMinutes(now, locTz))})`;

    const polarCard = (k, day, count, first, last, polarLabel, fallback) => setCard(
        k, formatDurationHMS(day.durationMs),
        count > 1 ? `${first.shortDate} – ${last.shortDate}` : day.dateLabel,
        count > 1 ? `${count}d ${polarLabel}` : (day.sunriseMs && day.sunsetMs ? `${formatClockHMS(day.sunriseMs, dispTz)} – ${formatClockHMS(day.sunsetMs, dispTz)}` : `${fallback} · ${formatCulminationAlt(day)}`)
    );
    polarCard('maxDur', ex.maxDurDay, ex.polarDayCount, ex.polarDayFirst, ex.polarDayLast, 'Midnight Sun', 'Continuous day');
    polarCard('minDur', ex.minDurDay, ex.polarNightCount, ex.polarNightFirst, ex.polarNightLast, 'Polar Night', 'Continuous night');
    setCard('diffDur', formatDurationHMS(ex.diffMs), `${(ex.diffMs / 3600000).toFixed(2)} hrs swing`, `${state.yearDays.length} days scanned`);

    for (const [key, dayObj, field] of [['earlyRise', ex.earliestRise, 'sunriseMs'], ['lateRise', ex.latestRise, 'sunriseMs'], ['earlySet', ex.earliestSet, 'sunsetMs'], ['lateSet', ex.latestSet, 'sunsetMs']]) {
        const ms = dayObj?.[field];
        if (ms == null) setCard(key, 'N/A', 'Polar', 'No transition');
        else {
            const ev = getZonedParts(ms, dispTz);
            setCard(key, formatClockHMS(ms, dispTz), formatCalDate(ev.y, ev.m, ev.d), `Day: ${formatDurationHMS(dayObj.durationMs)}`);
        }
    }
}

function setupSvg(wrapId, svgId, margin, minW, minH, padW = 0, padH = 0) {
    const r = el(wrapId).getBoundingClientRect();
    const totalW = Math.max(minW, r.width - padW), totalH = Math.max(minH, r.height - padH);
    const svg = d3.select(svgId).attr('viewBox', `0 0 ${totalW} ${totalH}`);
    svg.selectAll('*').remove();
    return { svg, g: svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`), width: totalW - margin.left - margin.right, height: totalH - margin.top - margin.bottom, totalW, totalH };
}

function getActiveSegmentsForDay(dObj) {
    const durHours = dObj.durationMs / 3600000;
    if (dObj.polarState === 'polar_day') return [[0, 24]];
    if (dObj.polarState === 'polar_night') return [];
    const sH = dObj.sunriseClockH !== null ? dObj.sunriseClockH : mod24(dObj.sunsetClockH - durHours);
    const eUnwrapped = sH + durHours;
    return eUnwrapped <= 24 ? [[sH, eUnwrapped]] : [[sH, 24], [0, eUnwrapped - 24]];
}

function update24hHeaderLabels() {
    const dObj = getActive24hDayData();
    const dispTz = getActiveDisplayTz();
    const { y, m, d } = getSelectedDateParts();
    const refMs = dObj ? dObj.solarNoonMs : getNoonUtcForLocalDate(y, m, d, dispTz);
    const wd = WEEKDAY_SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    el('todayWeekdayLabel').textContent = `${wd} · ${dispTz} (${formatUtcOffsetLabel(getUtcOffsetMinutes(refMs, dispTz))})`;
    const prevBadge = el('previewBadge');
    prevBadge.classList.toggle('visible', !!state.hoverPreviewDay);
    if (state.hoverPreviewDay) {
        const { year, month, day } = state.hoverPreviewDay;
        prevBadge.innerHTML = `Preview: <span class="preview-month">${MONTH_SHORT[month - 1]}</span> <span class="preview-day">${pad2(day)}</span>, ${year}`;
    }
}

export function update24hCursorVisual() {
    const h = mod24(state.termDisplayHour);
    const modeLabel = state.hoverPreviewDay ? 'Preview' : (state.termLive ? 'Live' : 'Sun');
    el('termClockLabel').textContent = `${formatHoursHMS(h)} · ${modeLabel}`;
    if (!bar24State) return;
    const { x, segs, cursorLine, cursorHandles } = bar24State;
    const px = x(h), inDay = segs.some(([a, b]) => h >= a && h <= b), strokeCol = inDay ? '#000000' : '#ffffff';
    cursorLine.attr('x1', px).attr('x2', px).attr('stroke', strokeCol);
    cursorHandles.attr('cx', px).attr('fill', strokeCol).attr('stroke', inDay ? '#ffffff' : '#09090b');
}

export function renderToday24hChart() {
    update24hHeaderLabels();
    const margin = { top: 20, right: 16, bottom: 19, left: 16 };
    const { g, width, height, totalW } = setupSvg('today24hWrap', '#today24hChart', margin, 280, 72);
    const dObj = getActive24hDayData(), tooltip = el('todayTooltip'), x = d3.scaleLinear().domain([0, 24]).range([0, width]);
    const dispTz = getActiveDisplayTz(), segs = dObj ? getActiveSegmentsForDay(dObj) : [];

    g.append('rect').attr('width', width).attr('height', height).attr('rx', 4).attr('fill', '#18181b').attr('stroke', '#27272a');

    let riseTimeStr = null, setTimeStr = null, durColon = null, culmStr = null;
    if (!dObj) {
        g.append('text').attr('x', width / 2).attr('y', height / 2 + 4).attr('text-anchor', 'middle')
            .attr('font-size', '10.5px').attr('font-weight', '500').attr('fill', '#71717a')
            .text('Select a country or click the map for daylight');
    } else {
        durColon = formatDurationColonHMS(dObj.durationMs);
        const culmClock = formatClockHMS(dObj.solarNoonMs, dispTz);
        culmStr = `${culmClock} · ${formatCulminationAlt(dObj)}`;
        for (const [a, b] of segs) {
            if (b > a) g.append('rect').attr('x', x(a)).attr('y', 1).attr('width', Math.max(1, x(b) - x(a))).attr('height', height - 2).attr('rx', 3).attr('fill', '#f4f4f5');
        }

        const widestSeg = segs.reduce((acc, s) => (!acc || s[1] - s[0] > acc[1] - acc[0] ? s : acc), null);
        if (dObj.polarState === 'polar_day' || dObj.polarState === 'polar_night') {
            const isDay = dObj.polarState === 'polar_day';
            g.append('text').attr('x', width / 2).attr('y', height / 2 + 4).attr('text-anchor', 'middle')
                .attr('font-size', '11px').attr('font-weight', isDay ? '700' : '600').attr('fill', isDay ? '#09090b' : '#a1a1aa')
                .text(`Daylight ${durColon} · ${isDay ? 'Midnight Sun' : 'Polar Night'}`);
        } else if (widestSeg) {
            const pxW = x(widestSeg[1]) - x(widestSeg[0]);
            if (pxW >= 74) {
                g.append('text').attr('x', (x(widestSeg[0]) + x(widestSeg[1])) / 2).attr('y', height / 2 + 4)
                    .attr('text-anchor', 'middle').attr('font-size', '10.5px').attr('font-weight', '700').attr('fill', '#09090b')
                    .text(pxW >= 140 ? `Daylight ${durColon}` : durColon);
            } else {
                const putRight = (width - x(widestSeg[1])) >= x(widestSeg[0]);
                g.append('text').attr('x', putRight ? x(widestSeg[1]) + 8 : x(widestSeg[0]) - 8).attr('y', height / 2 + 4)
                    .attr('text-anchor', putRight ? 'start' : 'end').attr('font-size', '10px').attr('font-weight', '600').attr('fill', '#e4e4e7')
                    .text(`Daylight ${durColon}`);
            }
        }

        riseTimeStr = dObj.sunriseMs !== null ? formatClockHMS(dObj.sunriseMs, dispTz) : null;
        setTimeStr = dObj.sunsetMs !== null ? formatClockHMS(dObj.sunsetMs, dispTz) : null;
        const markers = [
            dObj.sunriseMs !== null && dObj.sunriseClockH !== null && { px: x(dObj.sunriseClockH), label: `Sunrise ${riseTimeStr}`, fill: '#fafafa', line: '#ffffff' },
            dObj.sunsetMs !== null && dObj.sunsetClockH !== null && { px: x(dObj.sunsetClockH), label: `Sunset ${setTimeStr}`, fill: '#a1a1aa', line: '#a1a1aa' }
        ].filter(Boolean).sort((a, b) => a.px - b.px);

        for (const m of markers) {
            g.append('line').attr('x1', m.px).attr('x2', m.px).attr('y1', -2).attr('y2', height + 2).attr('stroke', m.line).attr('stroke-width', 1.6);
        }

        const xNoon = x(dObj.noonClockH), noonInDay = segs.some(([a, b]) => dObj.noonClockH >= a && dObj.noonClockH <= b);
        g.append('line').attr('x1', xNoon).attr('x2', xNoon).attr('y1', 0).attr('y2', height)
            .attr('stroke', noonInDay ? 'rgba(9,9,11,0.42)' : 'rgba(255,255,255,0.35)').attr('stroke-width', 1.2).attr('stroke-dasharray', '2,2');
        g.append('path')
            .attr('d', `M${xNoon},-3.5 L${xNoon + 3.5},0 L${xNoon},3.5 L${xNoon - 3.5},0 Z`)
            .attr('fill', '#fafafa').attr('stroke', '#09090b').attr('stroke-width', 1);

        const makeBox = (px, label, anchor) => {
            const w = label.length * 5.6;
            const xPos = anchor === 'start' ? px + 4 : (anchor === 'end' ? px - 4 : Math.max(w / 2 + 2, Math.min(width - w / 2 - 2, px)));
            const x1 = anchor === 'middle' ? xPos - w / 2 : (anchor === 'end' ? xPos - w : xPos);
            return (x1 < 1 || x1 + w > width - 1) ? null : { x: xPos, x1, x2: x1 + w, anchor, label };
        };
        const overlap = (a, b) => !(a.x2 + 6 < b.x1 || a.x1 > b.x2 + 6);

        const tryPlaceLabels = culmText => {
            const culmAnchors = xNoon < 80 ? ['start', 'middle', 'end'] : (xNoon > width - 80 ? ['end', 'middle', 'start'] : ['middle', 'start', 'end']);
            const cBox = culmAnchors.map(a => makeBox(xNoon, culmText, a)).find(Boolean);
            if (!cBox) return null;

            const placed = [{ ...cBox, fill: '#d4d4d8' }];
            for (const m of markers) {
                const sideOrder = m.px < xNoon
                    ? (m.px < 60 ? ['start', 'end', 'middle'] : ['middle', 'end', 'start'])
                    : (m.px > width - 60 ? ['end', 'start', 'middle'] : ['middle', 'start', 'end']);
                const chosen = sideOrder.map(a => makeBox(m.px, m.label, a)).find(b => b && placed.every(p => !overlap(b, p)));
                if (!chosen) return null;
                placed.push({ ...chosen, fill: m.fill });
            }
            return placed;
        };

        let labelsToDraw = [`Culmination ${culmStr}`, `Culm ${culmStr}`, culmStr, culmClock].map(tryPlaceLabels).find(Boolean);
        if (!labelsToDraw) {
            labelsToDraw = markers.map((m, idx) => {
                let anchor = m.px < 60 ? 'start' : (m.px > width - 60 ? 'end' : 'middle');
                if (markers.length === 2 && markers[1].px - markers[0].px < 210) anchor = idx === 0 ? (m.px > 105 ? 'end' : 'start') : (m.px < width - 105 ? 'start' : 'end');
                const xPos = anchor === 'start' ? Math.min(width - 90, m.px + 4) : (anchor === 'end' ? Math.max(90, m.px - 4) : Math.max(54, Math.min(width - 54, m.px)));
                return { x: xPos, anchor, label: m.label, fill: m.fill };
            });
        }

        for (const l of labelsToDraw) {
            g.append('text').attr('x', l.x).attr('y', -6).attr('text-anchor', l.anchor)
                .attr('font-size', '10px').attr('font-weight', '600').attr('fill', l.fill).text(l.label);
        }
    }

    const cursorGroup = g.append('g');
    const cursorLine = cursorGroup.append('line').attr('y1', 0).attr('y2', height).attr('stroke-width', 1.8);
    const cursorHandles = cursorGroup.selectAll('circle').data([0, height]).join('circle').attr('cy', d => d).attr('r', 3.4).attr('stroke-width', 1.2);
    bar24State = { x, segs, cursorLine, cursorHandles };
    update24hCursorVisual();

    const axisG = g.append('g').attr('class', 'axis').attr('transform', `translate(0,${height})`)
        .call(d3.axisBottom(x).tickValues([0, 3, 6, 9, 12, 15, 18, 21, 24]).tickSize(3).tickFormat(h => `${pad2(h)}:00`));
    axisG.select('.domain').remove();

    const hoverLine = g.append('line').attr('y1', 0).attr('y2', height).attr('stroke', '#71717a').attr('stroke-dasharray', '2,2').style('display', 'none');
    let scrubbing24 = false;

    const scrubToPointer = (ev, node) => {
        const h = Math.max(0, Math.min(23.999, x.invert(d3.pointer(ev, node)[0])));
        state.termLive = false; state.termPlaying = false; state.termDisplayHour = h;
        update24hCursorVisual();
        callbacks.onScrub();
        return h;
    };

    const show24Tooltip = h => {
        const { y, m, d } = getSelectedDateParts();
        const dateLabel = dObj ? dObj.dateLabel : formatCalDate(y, m, d);
        const stateLabel = !dObj ? 'No location' : (segs.some(([a, b]) => h >= a && h <= b) ? 'Daylight' : 'Night');
        hoverLine.attr('x1', x(h)).attr('x2', x(h));
        tooltip.innerHTML = `
      <div class="tt-date"><span>${dateLabel}</span><span style="color:#71717a;">Drag to scrub</span></div>
      <div class="tt-row"><span>Time (${dispTz})</span><strong>${formatHoursHMS(h)}</strong></div>
      <div class="tt-row"><span>State</span><strong>${stateLabel}</strong></div>
      <div class="tt-row"><span>Sunrise</span><strong>${riseTimeStr || '—'}</strong></div>
      <div class="tt-row"><span>Culmination</span><strong>${culmStr || '—'}</strong></div>
      <div class="tt-row"><span>Sunset</span><strong>${setTimeStr || '—'}</strong></div>
      <div class="tt-row"><span>Daylight</span><strong>${durColon || '—'}</strong></div>`;
        tooltip.style.left = `${Math.min(totalW - 210, Math.max(6, margin.left + x(h) + 10))}px`;
        tooltip.style.top = `${margin.top + height + 18}px`;
    };

    g.append('rect').attr('width', width).attr('height', height).attr('fill', 'transparent').style('cursor', 'ew-resize')
        .on('pointerenter', () => { hoverLine.style('display', null); tooltip.style.opacity = '1'; })
        .on('pointerleave', () => { hoverLine.style('display', 'none'); tooltip.style.opacity = '0'; })
        .on('pointerdown', function (ev) { scrubbing24 = true; this.setPointerCapture(ev.pointerId); hoverLine.style('display', null); tooltip.style.opacity = '1'; show24Tooltip(scrubToPointer(ev, this)); })
        .on('pointermove', function (ev) { show24Tooltip(scrubbing24 ? scrubToPointer(ev, this) : Math.max(0, Math.min(24, x.invert(d3.pointer(ev, this)[0])))); })
        .on('pointerup pointercancel', function (ev) { scrubbing24 = false; if (this.hasPointerCapture(ev.pointerId)) this.releasePointerCapture(ev.pointerId); });
}

export function updateAnnualSelectedDateLine() {
    if (!annualSelectedMarker) return;
    const { line, xScale, days } = annualSelectedMarker, cd = state.chartDateData;
    const sDay = (cd && cd.year === state.year && (!state.todayLocParts || cd.dayKey !== state.todayLocParts.dayKey)) ? days.find(d => d.dayKey === cd.dayKey) : null;
    if (sDay) line.attr('x1', xScale(sDay.index)).attr('x2', xScale(sDay.index)).style('display', null);
    else line.style('display', 'none');
}

function applyExtremeHighlight() {
    const keys = state.highlightedExtremes;
    for (const n of chartExtremeNodes) {
        const active = keys?.includes(n.key), dim = keys && !active;
        n.halo.attr('opacity', active ? 0.45 : 0).attr('r', active ? 12.5 : 11);
        n.guideLine.attr('opacity', active ? 0.55 : 0);
        n.ring.attr('r', active ? 8.5 : 6.2).attr('stroke-width', active ? 1.8 : 1.1).attr('opacity', dim ? 0.2 : (active ? 1 : 0.85));
        n.dot.attr('r', active ? 5.2 : 4).attr('opacity', dim ? 0.25 : 1);
        n.text.attr('font-size', active ? '10px' : '9px').attr('font-weight', active ? '700' : '600').attr('opacity', dim ? 0.22 : 1);
    }
}

export function renderD3Chart() {
    const margin = { top: 16, right: 46, bottom: 24, left: 48 };
    const { svg, g, width, height, totalW, totalH } = setupSvg('chartContainer', '#solarChart', margin, 300, 175, 12, 6);
    chartExtremeNodes = []; annualSelectedMarker = null;

    const days = state.yearDays, N = days.length, dispTz = getActiveDisplayTz();
    const daysInYear = (state.year % 4 === 0 && state.year % 100 !== 0) || state.year % 400 === 0 ? 366 : 365;
    const xScale = d3.scaleLinear().domain([0, (N || daysInYear) - 1]).range([0, width]);
    const yScale = d3.scaleLinear().domain([0, 24]).range([height, 0]);
    const monthStarts = Array.from({ length: 12 }, (_, m) => ({ idx: Math.round((Date.UTC(state.year, m, 1) - Date.UTC(state.year, 0, 1)) / DAY_MS), label: MONTH_SHORT[m] }));
    const yTicks = [0, 3, 6, 9, 12, 15, 18, 21, 24];

    g.append('rect').attr('width', width).attr('height', height).attr('fill', '#0a0a0c').attr('rx', 4);
    g.append('g').attr('class', 'grid').call(d3.axisLeft(yScale).tickValues(yTicks).tickSize(-width).tickFormat(''));
    g.append('g').attr('class', 'grid').attr('transform', `translate(0,${height})`).call(d3.axisBottom(xScale).tickValues(monthStarts.map(t => t.idx)).tickSize(-height).tickFormat(''));

    g.append('g').attr('class', 'axis').attr('transform', `translate(0,${height})`).call(d3.axisBottom(xScale).tickValues(monthStarts.map(t => t.idx)).tickFormat((_, i) => monthStarts[i]?.label || ''));
    g.append('g').attr('class', 'axis').call(d3.axisLeft(yScale).tickValues(yTicks).tickFormat(v => `${pad2(v)}:00`));
    g.append('g').attr('class', 'axis').attr('transform', `translate(${width},0)`).call(d3.axisRight(yScale).tickValues([0, 6, 12, 18, 24]).tickFormat(v => `${v}h`)).selectAll('text').attr('fill', '#a1a1aa');

    if (!N) {
        el('chartSubTitle').textContent = `00:00 → 24:00 · ${dispTz} · Select a location`;
        g.append('text').attr('x', width / 2).attr('y', height / 2).attr('text-anchor', 'middle')
            .attr('font-size', '11px').attr('font-weight', '500').attr('fill', '#71717a')
            .text('Select a country, enter coordinates, or click the map');
        return;
    }

    const tooltip = el('chartTooltip'), ex = state.yearExtremes;
    el('chartSubTitle').textContent = `00:00 → 24:00 · ${dispTz} · Culm ${ex.minCulmAlt.toFixed(1)}°–${ex.maxCulmAlt.toFixed(1)}°`;

    const defs = svg.append('defs');
    defs.append('clipPath').attr('id', 'plotClip').append('rect').attr('width', width).attr('height', height);
    const dayGrad = defs.append('linearGradient').attr('id', 'monoDayGrad').attr('x1', '0%').attr('y1', '0%').attr('x2', '0%').attr('y2', '100%');
    [[0, '#ffffff', 0.19], [50, '#e4e4e7', 0.14], [100, '#a1a1aa', 0.10]].forEach(([off, col, op]) =>
        dayGrad.append('stop').attr('offset', `${off}%`).attr('stop-color', col).attr('stop-opacity', op)
    );

    const clipped = g.append('g').attr('clip-path', 'url(#plotClip)');

    let runStart = null;
    for (let i = 0; i <= N; i++) {
        const isPolar = i < N && days[i].polarState === 'polar_day';
        if (isPolar && runStart === null) runStart = i;
        else if (!isPolar && runStart !== null) {
            const x1 = xScale(Math.max(0, runStart - 0.5)), x2 = xScale(Math.min(N - 1, i - 0.5));
            clipped.append('rect').attr('x', x1).attr('y', 0).attr('width', Math.max(1, x2 - x1)).attr('height', height).attr('fill', 'url(#monoDayGrad)');
            runStart = null;
        }
    }

    for (const off of [-48, -24, 0, 24, 48]) {
        clipped.append('path').datum(days).attr('fill', 'url(#monoDayGrad)').attr('d', d3.area().defined(d => d.sunriseShift !== null && d.sunsetShift !== null && d.polarState !== 'polar_day').x(d => xScale(d.index)).y0(d => yScale(d.sunriseShift + off)).y1(d => yScale(d.sunsetShift + off)).curve(d3.curveMonotoneX));
        clipped.append('path').datum(days).attr('fill', 'none').attr('stroke', '#ffffff').attr('stroke-width', 1.7).attr('d', d3.line().defined(d => d.sunriseMs !== null).x(d => xScale(d.index)).y(d => yScale(d.sunriseShift + off)));
        clipped.append('path').datum(days).attr('fill', 'none').attr('stroke', '#a1a1aa').attr('stroke-width', 1.6).attr('d', d3.line().defined(d => d.sunsetMs !== null).x(d => xScale(d.index)).y(d => yScale(d.sunsetShift + off)));
        clipped.append('path').datum(days).attr('fill', 'none').attr('stroke', '#e4e4e7').attr('stroke-width', 1.25).attr('stroke-dasharray', '2,3').attr('opacity', 0.75).attr('d', d3.line().x(d => xScale(d.index)).y(d => yScale(d.noonShift + off)));
    }
    clipped.append('path').datum(days).attr('fill', 'none').attr('stroke', '#d4d4d8').attr('stroke-width', 1.45).attr('stroke-dasharray', '4,3').attr('d', d3.line().x(d => xScale(d.index)).y(d => yScale(d.durationHours)).curve(d3.curveMonotoneX));

    for (let i = 1; i < N; i++) {
        if (days[i].dstShiftMin !== 0) {
            const xDst = xScale(i);
            clipped.append('line').attr('x1', xDst).attr('x2', xDst).attr('y1', 0).attr('y2', height).attr('stroke', '#52525b').attr('stroke-dasharray', '2,3');
            g.append('text').attr('x', xDst + 4).attr('y', 11).attr('fill', '#71717a').attr('font-size', '9px').text(`DST ${days[i].dstShiftMin > 0 ? '+' : ''}${Math.round(days[i].dstShiftMin)}m`);
        }
    }

    if (state.todayLocParts?.y === state.year) {
        const tDay = days.find(d => d.dayKey === state.todayLocParts.dayKey);
        if (tDay) {
            const xT = xScale(tDay.index);
            clipped.append('line').attr('x1', xT).attr('x2', xT).attr('y1', 0).attr('y2', height).attr('stroke', '#ffffff').attr('stroke-width', 1.2);
            g.append('text').attr('x', Math.min(width - 38, Math.max(4, xT + 4))).attr('y', height - 6).attr('fill', '#ffffff').attr('font-size', '9px').attr('font-weight', '700').text('TODAY');
        }
    }

    annualSelectedMarker = {
        line: clipped.append('line').attr('y1', 0).attr('y2', height).attr('stroke', '#a1a1aa').attr('stroke-width', 1.2).attr('stroke-dasharray', '4,2').style('display', 'none'),
        xScale, days
    };
    updateAnnualSelectedDateLine();

    const extremeMarkers = [
        ex.maxDurDay && ['maxDur', xScale(ex.maxDurDay.index), yScale(ex.maxDurDay.durationHours), '#ffffff', '#d4d4d8', '#e4e4e7', 'above'],
        ex.minDurDay && ['minDur', xScale(ex.minDurDay.index), yScale(ex.minDurDay.durationHours), '#18181b', '#ffffff', '#e4e4e7', 'below'],
        ex.earliestRise?.sunriseShift != null && ['earlyRise', xScale(ex.earliestRise.index), yScale(mod24(ex.earliestRise.sunriseShift)), '#18181b', '#ffffff', '#fafafa', 'below'],
        ex.latestRise?.sunriseShift != null && ['lateRise', xScale(ex.latestRise.index), yScale(mod24(ex.latestRise.sunriseShift)), '#ffffff', '#d4d4d8', '#fafafa', 'above'],
        ex.earliestSet?.sunsetShift != null && ['earlySet', xScale(ex.earliestSet.index), yScale(mod24(ex.earliestSet.sunsetShift)), '#18181b', '#a1a1aa', '#d4d4d8', 'below'],
        ex.latestSet?.sunsetShift != null && ['lateSet', xScale(ex.latestSet.index), yScale(mod24(ex.latestSet.sunsetShift)), '#a1a1aa', '#ffffff', '#d4d4d8', 'above']
    ].filter(Boolean).map(([key, cx, cy, fill, ring, textFill, preferDir]) => ({ key, cx, cy, label: EXTREME_LABELS[key], fill, ring, textFill, preferDir }));

    const markerLayer = g.append('g');
    const placedBoxes = extremeMarkers.map(m => ({ x1: m.cx - 8, y1: m.cy - 8, x2: m.cx + 8, y2: m.cy + 8 }));
    const aboveOpts = [{ dx: 0, dy: -10, a: 'middle' }, { dx: -9, dy: -10, a: 'end' }, { dx: 9, dy: -10, a: 'start' }];
    const belowOpts = [{ dx: 0, dy: 16, a: 'middle' }, { dx: -9, dy: 16, a: 'end' }, { dx: 9, dy: 16, a: 'start' }];
    const sideOpts = [{ dx: -10, dy: 3, a: 'end' }, { dx: 10, dy: 3, a: 'start' }];

    chartExtremeNodes = extremeMarkers.map(m => ({
        key: m.key,
        guideLine: clipped.append('line').attr('x1', m.cx).attr('x2', m.cx).attr('y1', 0).attr('y2', height).attr('stroke', '#e4e4e7').attr('stroke-width', 1).attr('stroke-dasharray', '3,3').attr('opacity', 0),
        halo: markerLayer.append('circle').attr('cx', m.cx).attr('cy', m.cy).attr('r', 11).attr('fill', 'none').attr('stroke', '#ffffff').attr('stroke-width', 1).attr('opacity', 0),
        ring: markerLayer.append('circle').attr('cx', m.cx).attr('cy', m.cy).attr('r', 6.2).attr('fill', 'none').attr('stroke', m.ring).attr('stroke-width', 1.1).attr('opacity', 0.85),
        dot: markerLayer.append('circle').attr('cx', m.cx).attr('cy', m.cy).attr('r', 4).attr('fill', m.fill).attr('stroke', '#09090b').attr('stroke-width', 1.4)
    }));

    extremeMarkers.forEach((m, i) => {
        const w = m.label.length * 5.35 + 6, h = 11;
        const candidates = m.preferDir === 'above' ? [...aboveOpts, ...belowOpts, ...sideOpts] : [...belowOpts, ...aboveOpts, ...sideOpts];
        let chosen = null, fallback = null;
        for (const c of candidates) {
            const tx = m.cx + c.dx, ty = m.cy + c.dy, x1 = c.a === 'middle' ? tx - w / 2 : (c.a === 'end' ? tx - w : tx);
            const box = { x1, y1: ty - h + 2, x2: x1 + w, y2: ty + 2, tx, ty, a: c.a };
            if (box.x1 >= 2 && box.x2 <= width - 2 && box.y1 >= 2 && box.y2 <= height - 2) {
                fallback ||= box;
                if (!placedBoxes.some(o => !(box.x2 < o.x1 || box.x1 > o.x2 || box.y2 < o.y1 || box.y1 > o.y2))) { chosen = box; break; }
            }
        }
        const finalBox = chosen || fallback || { tx: Math.max(w / 2 + 2, Math.min(width - w / 2 - 2, m.cx)), ty: Math.max(12, Math.min(height - 4, m.cy - 10)), a: 'middle' };
        if (finalBox.x1 !== undefined) placedBoxes.push(finalBox);
        chartExtremeNodes[i].text = markerLayer.append('text').attr('x', finalBox.tx).attr('y', finalBox.ty).attr('text-anchor', finalBox.a).attr('font-size', '9px').attr('font-weight', '600').attr('fill', m.textFill).text(m.label);
    });
    applyExtremeHighlight();

    const focus = g.append('g').style('display', 'none');
    const focusLine = focus.append('line').attr('y1', 0).attr('y2', height).attr('stroke', '#52525b');
    const mkDot = (r, fill) => focus.append('circle').attr('r', r).attr('fill', fill).attr('stroke', '#000').attr('stroke-width', 1.2);
    const dotR = mkDot(3.6, '#ffffff'), dotC = mkDot(3.0, '#e4e4e7'), dotS = mkDot(3.6, '#a1a1aa'), dotD = mkDot(3.4, '#e4e4e7');
    const dayFromPointer = (ev, node) => days[Math.max(0, Math.min(N - 1, Math.round(xScale.invert(d3.pointer(ev, node)[0]))))];

    g.append('rect').attr('width', width).attr('height', height).attr('fill', 'transparent').style('cursor', 'crosshair')
        .on('mouseenter', () => { focus.style('display', null); tooltip.style.opacity = '1'; })
        .on('mouseleave', () => {
            focus.style('display', 'none');
            tooltip.style.opacity = '0';
            if (state.hoverPreviewDay) {
                state.hoverPreviewDay = null;
                renderToday24hChart();
                callbacks.onDayHover();
            }
        })
        .on('mousemove', function (ev) {
            const d = dayFromPointer(ev, this), xP = xScale(d.index);
            focusLine.attr('x1', xP).attr('x2', xP);
            dotR.style('display', d.sunriseMs !== null ? null : 'none').attr('cx', xP).attr('cy', d.sunriseMs !== null ? yScale(mod24(d.sunriseShift)) : 0);
            dotC.attr('cx', xP).attr('cy', yScale(mod24(d.noonShift)));
            dotS.style('display', d.sunsetMs !== null ? null : 'none').attr('cx', xP).attr('cy', d.sunsetMs !== null ? yScale(mod24(d.sunsetShift)) : 0);
            dotD.attr('cx', xP).attr('cy', yScale(d.durationHours));
            if (state.hoverPreviewDay !== d) {
                state.hoverPreviewDay = d;
                renderToday24hChart();
                callbacks.onDayHover();
            }

            const polar = d.polarState === 'polar_day' ? 'Midnight Sun' : 'Polar Night';
            const wd = WEEKDAY_SHORT[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()];
            const tag = d.index === ex.maxDurDay.index ? ' · Longest' : (d.index === ex.minDurDay.index ? ' · Shortest' : '');
            tooltip.innerHTML = `
        <div class="tt-date"><span>${wd}, ${d.dateLabel}</span><span style="color:#71717a;">#${d.index + 1}</span></div>
        <div class="tt-row"><span>Sunrise</span><strong>${d.sunriseMs !== null ? formatClockHMS(d.sunriseMs, dispTz) : polar}</strong></div>
        <div class="tt-row"><span>Culmination</span><strong>${formatClockHMS(d.solarNoonMs, dispTz)} · ${formatCulminationAlt(d)}</strong></div>
        <div class="tt-row"><span>Sunset</span><strong style="color:#d4d4d8;">${d.sunsetMs !== null ? formatClockHMS(d.sunsetMs, dispTz) : polar}</strong></div>
        <div class="tt-row"><span>Duration</span><strong>${formatDurationHMS(d.durationMs)}${tag}</strong></div>`;
            const leftPx = margin.left + xP + 14;
            tooltip.style.left = `${leftPx + 210 > totalW ? Math.max(6, margin.left + xP - 222) : leftPx}px`;
            tooltip.style.top = `${Math.max(8, Math.min(totalH - 122, margin.top + 14))}px`;
        })
        .on('click', function (ev) {
            const d = dayFromPointer(ev, this);
            state.hoverPreviewDay = null; setChartDate(d.year, d.month, d.day); renderToday24hChart(); updateAnnualSelectedDateLine();
            callbacks.onDateSelect();
        });
}