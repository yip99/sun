import { COUNTRIES } from './countries.js';
import { wrap180 } from './solar.js';
import { validateTimeZone, resolveTimezoneFromCoords, getZonedParts, formatCoordsShort } from './time.js';
import { el, state, hasLocation, getActiveDisplayTz, getSelectedDateParts, setChartDate, computeAllSolarData, advanceChartDateByDays, setChartDateToToday } from './state.js';
import { initCharts, renderSummaryCards, renderToday24hChart, update24hCursorVisual, renderD3Chart, updateAnnualSelectedDateLine } from './charts.js';
import { initGlobe, updatePinTransform, focusGlobeOnPin, updateGlobeTerminator, resizeGlobe, setEarthViewMode } from './globe.js';

const TZ_COUNTRY_ALIAS = {
    CA: /^(Canada\/|America\/(Vancouver|Edmonton|Calgary|Winnipeg|Regina|Halifax|Moncton|Glace_Bay|Goose_Bay|St_Johns|Whitehorse|Yellowknife|Iqaluit|Montreal|Thunder_Bay|Nipigon|Rainy_River|Dawson_Creek|Coral_Harbour|Pangnirtung|Swift_Current|Creston|Fort_Nelson|Dawson|Inuvik|Rankin_Inlet|Resolute|Cambridge_Bay|Atikokan|Blanc-Sablon)$)/,
    US: /^(US\/|America\/(Detroit|Chicago|Menominee|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Indiana\/|Kentucky\/|North_Dakota\/)|Pacific\/Honolulu$)/,
    AU: /^Australia\//,
    AQ: /^Antarctica\//,
    AR: /^America\/(Argentina\/|Buenos_Aires)/,
    BR: /^America\/(Noronha|Belem|Fortaleza|Recife|Araguaina|Maceio|Bahia|Cuiaba|Santarem|Porto_Velho|Boa_Vista|Manaus|Eirunepe|Rio_Branco|Campo_Grande)$/,
    MX: /^America\/(Cancun|Merida|Monterrey|Matamoros|Chihuahua|Ciudad_Juarez|Ojinaga|Mazatlan|Bahia_Banderas|Hermosillo|Tijuana)$/,
    RU: /^(Europe\/(Kaliningrad|Kirov|Volgograd|Saratov|Astrakhan|Samara|Ulyanovsk)|Asia\/(Yekaterinburg|Omsk|Novosibirsk|Barnaul|Tomsk|Novokuznetsk|Krasnoyarsk|Irkutsk|Chita|Yakutsk|Khandyga|Vladivostok|Ust-Nera|Magadan|Sakhalin|Srednekolymsk|Kamchatka|Anadyr))$/,
    CN: /^Asia\/(Urumqi|Chongqing|Harbin|Kashgar)$/,
    ID: /^Asia\/(Pontianak|Makassar|Jayapura)$/,
    KZ: /^Asia\/(Qyzylorda|Qostanay|Aqtobe|Aqtau|Atyrau|Oral)$/,
    CL: /^(America\/(Punta_Arenas|Coyhaique)|Pacific\/Easter)$/,
    MN: /^Asia\/(Hovd|Choibalsan|Ulan_Bator)$/,
    CD: /^Africa\/Lubumbashi$/,
    EC: /^Pacific\/Galapagos$/,
    ES: /^(Atlantic\/Canary|Africa\/Ceuta)$/,
    PT: /^Atlantic\/(Madeira|Azores)$/,
    NZ: /^Pacific\/Chatham$/,
    MY: /^Asia\/Kuching$/,
    GL: /^America\/(Godthab|Danmarkshavn|Scoresbysund|Thule)$/,
    UA: /^Europe\/(Kiev|Uzhgorod|Zaporozhye|Zaporizhzhia|Simferopol)$/,
    IN: /^Asia\/Calcutta$/,
    VN: /^Asia\/Saigon$/,
    NP: /^Asia\/Katmandu$/,
    MM: /^Asia\/Rangoon$/,
    BD: /^Asia\/Dacca$/,
    MO: /^Asia\/Macao$/,
    GB: /^Europe\/Belfast$/,
    DE: /^Europe\/Busingen$/,
    CY: /^Asia\/Famagusta$/,
    KI: /^Pacific\/(Kanton|Enderbury|Kiritimati)$/,
    MH: /^Pacific\/Kwajalein$/,
    FM: /^Pacific\/(Chuuk|Kosrae|Ponape)$/
};

function findCountryIndexByTimeZone(tz) {
    if (!tz) return -1;
    const exact = COUNTRIES.findIndex(c => c[5] === tz);
    if (exact !== -1) return exact;
    for (const [iso, re] of Object.entries(TZ_COUNTRY_ALIAS)) {
        if (re.test(tz)) {
            const idx = COUNTRIES.findIndex(c => c[1] === iso);
            if (idx !== -1) return idx;
        }
    }
    return -1;
}

function initLocationFromBrowserTz() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const idx = findCountryIndexByTimeZone(tz);
    if (idx === -1) return;
    const [, , , lat, lng, countryTz] = COUNTRIES[idx];
    state.selectedCountryIndex = idx;
    state.isCustomLocation = false;
    state.lat = lat;
    state.lng = lng;
    state.selectedLocationTz = validateTimeZone(countryTz);
}

let filteredIndices = [], highlightedPos = 0;

function updateTerminatorUiButtons() {
    el('btnTermLive').classList.toggle('active', state.termLive);
    el('btnTermPlay').classList.toggle('active', state.termPlaying);
    el('btnTermPlay').textContent = state.termPlaying ? 'Pause' : 'Play';
}

function renderCountryList(query = '') {
    const q = query.trim().toLowerCase();
    filteredIndices = COUNTRIES.reduce((acc, [name, iso, city], i) => {
        if (!q || name.toLowerCase().includes(q) || city.toLowerCase().includes(q) || iso.toLowerCase() === q) acc.push(i);
        return acc;
    }, []);
    highlightedPos = 0;
    el('countryList').innerHTML = filteredIndices.length
        ? filteredIndices.map((idx, pos) => {
            const [name, , city] = COUNTRIES[idx], isSel = !state.isCustomLocation && state.selectedCountryIndex === idx;
            return `<div class="combobox-item ${isSel ? 'selected' : ''} ${pos === 0 ? 'highlighted' : ''}" data-idx="${idx}" role="option" aria-selected="${isSel}"><span>${name}</span><span class="combobox-item-sub">${city}</span></div>`;
        }).join('')
        : '<div class="combobox-empty">No matches</div>';
}

function updateComboboxHeader() {
    if (state.isCustomLocation && hasLocation()) {
        el('countryTriggerLabel').textContent = `${state.customLabel} (${formatCoordsShort(state.lat, state.lng)})`;
    } else if (state.selectedCountryIndex >= 0) {
        const [name, , city] = COUNTRIES[state.selectedCountryIndex];
        el('countryTriggerLabel').textContent = `${name} — ${city}`;
    } else {
        el('countryTriggerLabel').textContent = 'Select country...';
    }
}

const syncCoordInputs = () => {
    el('inputLat').value = state.lat !== null ? state.lat.toFixed(4) : '';
    el('inputLng').value = state.lng !== null ? state.lng.toFixed(4) : '';
};

function refreshAllComputations() {
    computeAllSolarData();
    renderSummaryCards();
    renderToday24hChart();
    renderD3Chart();
    updateGlobeTerminator();
}

function applyCustomCoordinates(lat, lng, label = 'Custom', { full = true, focus = false, syncInputs = true } = {}) {
    state.lat = Math.max(-89.9999, Math.min(89.9999, Number(lat.toFixed(4))));
    state.lng = Number(wrap180(lng).toFixed(4));
    state.isCustomLocation = true;
    state.customLabel = label;
    state.selectedLocationTz = resolveTimezoneFromCoords(state.lat, state.lng);
    if (syncInputs) syncCoordInputs();
    updateComboboxHeader();
    updatePinTransform();
    if (focus) focusGlobeOnPin();
    if (full) refreshAllComputations();
    else el('pinHud').innerHTML = `Pin: <strong>${formatCoordsShort(state.lat, state.lng)}</strong>`;
}

function selectCountry(idx) {
    const [, , , lat, lng, tz] = COUNTRIES[idx];
    state.selectedCountryIndex = idx;
    state.isCustomLocation = false;
    state.lat = lat;
    state.lng = lng;
    state.selectedLocationTz = validateTimeZone(tz);
    syncCoordInputs();
    updateComboboxHeader();
    updatePinTransform();
    focusGlobeOnPin();
    refreshAllComputations();
}

function setStatus(msg = '') {
    el('statusBanner').classList.toggle('visible', !!msg);
    if (msg) el('statusText').textContent = msg;
}

function initEvents() {
    initCharts({
        onScrub: () => { updateTerminatorUiButtons(); updateGlobeTerminator(); },
        onDateSelect: () => {
            state.termLive = false;
            state.termPlaying = false;
            updateTerminatorUiButtons();
            update24hCursorVisual();
            updateGlobeTerminator();
        },
        onDayHover: () => { updateGlobeTerminator(); }
    });

    el('inputYear').value = state.year;
    setChartDateToToday();

    const combobox = el('countryCombobox'), trigger = el('countryTrigger'), searchInput = el('countrySearch'), listEl = el('countryList');
    const setComboOpen = open => {
        combobox.classList.toggle('open', open);
        trigger.setAttribute('aria-expanded', String(open));
        if (open) { searchInput.value = ''; renderCountryList(''); setTimeout(() => searchInput.focus(), 10); }
    };

    trigger.addEventListener('click', () => setComboOpen(!combobox.classList.contains('open')));
    document.addEventListener('click', ev => { if (!combobox.contains(ev.target)) setComboOpen(false); });
    searchInput.addEventListener('input', () => renderCountryList(searchInput.value));
    searchInput.addEventListener('keydown', ev => {
        if (ev.key === 'Escape') { setComboOpen(false); trigger.focus(); }
        else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && filteredIndices.length) {
            ev.preventDefault();
            highlightedPos = (highlightedPos + (ev.key === 'ArrowDown' ? 1 : -1) + filteredIndices.length) % filteredIndices.length;
            const items = listEl.querySelectorAll('.combobox-item');
            items.forEach((item, p) => item.classList.toggle('highlighted', p === highlightedPos));
            items[highlightedPos]?.scrollIntoView({ block: 'nearest' });
        } else if (ev.key === 'Enter' && filteredIndices.length) {
            ev.preventDefault();
            selectCountry(filteredIndices[highlightedPos]);
            setComboOpen(false);
        }
    });
    listEl.addEventListener('click', ev => {
        const item = ev.target.closest('.combobox-item');
        if (item) { selectCountry(+item.dataset.idx); setComboOpen(false); }
    });

    el('btnLocate').addEventListener('click', () => {
        setStatus();
        if (!navigator.geolocation) return setStatus('Geolocation is unavailable. Click or drag the pin on the Earth view.');
        const btn = el('btnLocate'), resetBtn = () => { btn.textContent = 'Locate'; btn.disabled = false; };
        btn.textContent = '...'; btn.disabled = true;
        navigator.geolocation.getCurrentPosition(
            pos => { resetBtn(); applyCustomCoordinates(pos.coords.latitude, pos.coords.longitude, 'Current', { full: true, focus: true }); },
            err => {
                resetBtn();
                const note = location.protocol === 'file:' ? ' (Browsers often restrict GPS on file://; serve via localhost or drag the pin.)' : '';
                setStatus(`Location error: ${err.message}${note}`);
            },
            { enableHighAccuracy: false, timeout: 9000, maximumAge: 60000 }
        );
    });
    el('statusDismiss').addEventListener('click', () => setStatus());

    const onCoordInput = (focus, syncInputs) => {
        const latRaw = el('inputLat').value.trim(), lngRaw = el('inputLng').value.trim();
        if (!latRaw || !lngRaw) return;
        const latVal = parseFloat(latRaw), lngVal = parseFloat(lngRaw);
        if (!Number.isNaN(latVal) && !Number.isNaN(lngVal)) {
            applyCustomCoordinates(latVal, lngVal, 'Custom', { full: true, focus, syncInputs });
        }
    };
    el('inputLat').addEventListener('input', () => onCoordInput(false, false));
    el('inputLng').addEventListener('input', () => onCoordInput(false, false));
    el('inputLat').addEventListener('change', () => onCoordInput(true, true));
    el('inputLng').addEventListener('change', () => onCoordInput(true, true));
    el('btnFocusGlobe').addEventListener('click', focusGlobeOnPin);

    document.querySelectorAll('[data-tz-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[data-tz-mode]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.tzMode = btn.dataset.tzMode;
            refreshAllComputations();
        });
    });

    document.querySelectorAll('[data-view-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[data-view-mode]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            setEarthViewMode(btn.dataset.viewMode);
        });
    });

    const setYear = y => {
        if (Number.isNaN(y)) return;
        state.year = Math.max(1900, Math.min(2100, y));
        el('inputYear').value = state.year;
        const { m, d } = getSelectedDateParts();
        const maxDay = new Date(Date.UTC(state.year, m, 0)).getUTCDate();
        state.termLive = false;
        state.termPlaying = false;
        setChartDate(state.year, m, Math.min(d, maxDay));
        updateTerminatorUiButtons();
        refreshAllComputations();
    };
    el('inputYear').addEventListener('change', ev => setYear(parseInt(ev.target.value, 10)));
    [['btnYearPrev', () => state.year - 1], ['btnYearNext', () => state.year + 1], ['btnYearCurrent', () => new Date().getFullYear()]]
        .forEach(([id, fn]) => el(id).addEventListener('click', () => setYear(fn())));

    const applySelectedDate = () => {
        state.hoverPreviewDay = null;
        const { y } = getSelectedDateParts();
        const clampedYear = Math.max(1900, Math.min(2100, y));
        if (clampedYear !== state.year) {
            state.year = clampedYear;
            el('inputYear').value = state.year;
            refreshAllComputations();
            return;
        }
        renderToday24hChart();
        updateAnnualSelectedDateLine();
        updateGlobeTerminator();
    };
    el('inputChartDate').addEventListener('change', ev => {
        const [y, m, d] = (ev.target.value || '').split('-').map(Number);
        if (y && m && d) {
            state.termLive = false;
            state.termPlaying = false;
            updateTerminatorUiButtons();
            setChartDate(y, m, d);
            applySelectedDate();
        }
    });
    el('btnDateToday').addEventListener('click', () => { setChartDateToToday(); applySelectedDate(); });
    el('btnTermLive').addEventListener('click', () => {
        state.termLive = true;
        state.termPlaying = false;
        state.termDisplayHour = getZonedParts(Date.now(), getActiveDisplayTz()).hours;
        setChartDateToToday();
        updateTerminatorUiButtons();
        applySelectedDate();
    });
    el('btnTermPlay').addEventListener('click', () => {
        state.termPlaying = !state.termPlaying;
        if (state.termPlaying) state.termLive = false;
        updateTerminatorUiButtons();
        update24hCursorVisual();
    });
    document.querySelectorAll('[data-play-speed]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[data-play-speed]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.playSpeed = parseFloat(btn.dataset.playSpeed) || 1;
        });
    });

    const ro = new ResizeObserver(entries => {
        for (const { target } of entries) {
            if (target === el('today24hWrap')) renderToday24hChart();
            else if (target === el('chartContainer')) renderD3Chart();
            else resizeGlobe(target.clientWidth, target.clientHeight);
        }
    });
    ['globeWrap', 'today24hWrap', 'chartContainer'].forEach(id => ro.observe(el(id)));
}

initLocationFromBrowserTz();
initEvents();
syncCoordInputs();
updateComboboxHeader();
updateTerminatorUiButtons();
refreshAllComputations();
initGlobe({
    onCoordsChange: (lat, lng, full) => applyCustomCoordinates(lat, lng, 'Custom', { full }),
    onAdvanceDay: addDays => {
        advanceChartDateByDays(addDays);
        const nextYear = Math.max(1900, Math.min(2100, getSelectedDateParts().y));
        if (nextYear !== state.year) {
            state.year = nextYear;
            el('inputYear').value = state.year;
            state.hoverPreviewDay = null;
            refreshAllComputations();
            return;
        }
        if (!state.hoverPreviewDay) renderToday24hChart();
        else update24hCursorVisual();
        updateAnnualSelectedDateLine();
    },
    onUpdateCursor: update24hCursorVisual
});
document.querySelectorAll('[data-view-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.viewMode === state.viewMode);
});
setEarthViewMode(state.viewMode);