import { RAD, DEG, wrap180, mod24, wrapAround, getSolarParameters } from './solar.js';
import { getZonedParts, getNoonUtcForLocalDate, formatCoordsShort } from './time.js';
import { el, state, hasLocation, getActiveDisplayTz, getSelectedDateParts, getActive24hDayData } from './state.js';

const GLOBE_R = 1.0;
const SHADE_W = 120, SHADE_H = 60;

let sharedSunDir, globeScene, globeCamera, globeRenderer, globeControls;
let earthMesh, terminatorLineMesh, subsolarMesh, pinGroup, pinHitMesh, pinPulseRing, vectorMat;
let globeReady = false, animCameraTarget = null, lastSolarParams = null;

let mapCanvas, mapCtx, mapW = 1, mapH = 1, mapCssW = 1, mapCssH = 1;
let mapZoom = 1, mapViewU = 0.5, mapViewV = 0.5, anim2DTarget = null;
let borderSegments2D = [];
let shadeCanvas, shadeCtx, shadeImg, lastShadeLat = null, lastShadeLng = null;

const latSin = Float32Array.from({ length: SHADE_H }, (_, j) => Math.sin((90 - ((j + 0.5) / SHADE_H) * 180) * RAD));
const latCos = Float32Array.from({ length: SHADE_H }, (_, j) => Math.cos((90 - ((j + 0.5) / SHADE_H) * 180) * RAD));
const lngSin = Float32Array.from({ length: SHADE_W }, (_, i) => Math.sin((((i + 0.5) / SHADE_W) * 360 - 180) * RAD));
const lngCos = Float32Array.from({ length: SHADE_W }, (_, i) => Math.cos((((i + 0.5) / SHADE_W) * 360 - 180) * RAD));

function latLngToVec3(lat, lng, radius = GLOBE_R) {
    const phi = (90 - lat) * RAD, theta = (lng + 180) * RAD;
    return new THREE.Vector3(-radius * Math.sin(phi) * Math.cos(theta), radius * Math.cos(phi), radius * Math.sin(phi) * Math.sin(theta));
}

function vec3ToLatLng(vec) {
    const n = vec.clone().normalize();
    let theta = Math.atan2(n.z, -n.x);
    if (theta < 0) theta += Math.PI * 2;
    return { lat: 90 - Math.acos(Math.max(-1, Math.min(1, n.y))) * DEG, lng: wrap180(theta * DEG - 180) };
}

async function loadCountryBorders() {
    if (!window.topojson) return;
    try {
        const res = await fetch('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json');
        if (!res.ok) return;
        const world = await res.json(), mesh = topojson.mesh(world, world.objects.countries);
        const pts3D = [], segs2D = [], r = GLOBE_R * 1.004;

        for (const line of mesh.coordinates) {
            for (let i = 0; i < line.length - 1; i++) {
                const [lng1, lat1] = line[i], [lng2, lat2] = line[i + 1];
                if (Math.abs(lng2 - lng1) > 90) continue;
                if (globeReady) pts3D.push(latLngToVec3(lat1, lng1, r), latLngToVec3(lat2, lng2, r));
                const midLat = 0.5 * (lat1 + lat2) * RAD, midLng = 0.5 * (lng1 + lng2) * RAD;
                segs2D.push({
                    u1: (lng1 + 180) / 360, v1: (90 - lat1) / 180,
                    u2: (lng2 + 180) / 360, v2: (90 - lat2) / 180,
                    nx: Math.cos(midLat) * Math.cos(midLng), ny: Math.sin(midLat), nz: Math.cos(midLat) * Math.sin(midLng)
                });
            }
        }
        borderSegments2D = segs2D;
        if (globeReady && vectorMat) globeScene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts3D), vectorMat));
    } catch { }
}

function getTerminatorTimestampMs() {
    if (state.termLive && !state.hoverPreviewDay) return Date.now();
    const dispTz = getActiveDisplayTz(), hTarget = mod24(state.termDisplayHour), dObj = getActive24hDayData();
    const { y, m, d } = dObj ? { y: dObj.year, m: dObj.month, d: dObj.day } : getSelectedDateParts();
    const noonLocalMs = getNoonUtcForLocalDate(y, m, d, dispTz);
    const approxUtcMs = noonLocalMs + (hTarget - 12) * 3600000;
    const gotH = getZonedParts(approxUtcMs, dispTz).hours;
    return approxUtcMs + (wrapAround(hTarget, gotH) - gotH) * 3600000;
}

function getMap2DBounds() {
    const availW = Math.max(120, mapCssW - 20), availH = Math.max(60, mapCssH - 46);
    const baseW = Math.min(availW, availH * 2), baseH = baseW / 2;
    const w = baseW * mapZoom, h = baseH * mapZoom, centerY = 38 + availH / 2;
    return {
        baseW, baseH, w, h, centerY,
        ox: mapZoom <= 1.001 ? (mapCssW - baseW) / 2 : mapCssW / 2 - mapViewU * w,
        oy: mapZoom <= 1.001 ? 38 + (availH - baseH) / 2 : centerY - mapViewV * h
    };
}

function updateShadeTexture(sp) {
    if (lastShadeLat !== null && Math.abs(sp.subsolarLat - lastShadeLat) < 0.01 && Math.abs(sp.subsolarLng - lastShadeLng) < 0.01) return;
    lastShadeLat = sp.subsolarLat; lastShadeLng = sp.subsolarLng;

    const declRad = sp.subsolarLat * RAD, sunLngRad = sp.subsolarLng * RAD;
    const sinD = Math.sin(declRad), cosD = Math.cos(declRad), cosL = Math.cos(sunLngRad), sinL = Math.sin(sunLngRad);
    const data = shadeImg.data;

    for (let j = 0, idx = 0; j < SHADE_H; j++) {
        const sLat = latSin[j] * sinD, cLat = latCos[j] * cosD;
        for (let i = 0; i < SHADE_W; i++, idx += 4) {
            const dot = sLat + cLat * (lngCos[i] * cosL + lngSin[i] * sinL);
            let t = (dot + 0.10) / 0.15;
            t = t <= 0 ? 0 : (t >= 1 ? 1 : t * t * (3 - 2 * t));
            const c = Math.round(8 + t * 16);
            data[idx] = c; data[idx + 1] = c; data[idx + 2] = c; data[idx + 3] = 255;
        }
    }
    shadeCtx.putImageData(shadeImg, 0, 0);
}

function render2DMap(nowMs) {
    if (!mapCtx || mapCssW <= 0 || mapCssH <= 0) return;
    const sp = lastSolarParams || getSolarParameters(getTerminatorTimestampMs());
    const { ox, oy, w, h } = getMap2DBounds();
    const toX = lng => ox + ((lng + 180) / 360) * w;
    const toY = lat => oy + ((90 - lat) / 180) * h;

    mapCtx.fillStyle = '#09090b';
    mapCtx.fillRect(0, 0, mapCssW, mapCssH);

    mapCtx.save();
    mapCtx.beginPath();
    mapCtx.rect(ox, oy, w, h);
    mapCtx.clip();

    updateShadeTexture(sp);
    mapCtx.imageSmoothingEnabled = true;
    mapCtx.drawImage(shadeCanvas, ox, oy, w, h);

    const strokeGrid = (fn, color, lw = 1) => {
        mapCtx.beginPath(); fn(); mapCtx.strokeStyle = color; mapCtx.lineWidth = lw; mapCtx.stroke();
    };
    strokeGrid(() => {
        for (let lng = -165; lng <= 165; lng += 15) { const x = toX(lng); mapCtx.moveTo(x, oy); mapCtx.lineTo(x, oy + h); }
        for (let lat = -75; lat <= 75; lat += 15) { const y = toY(lat); mapCtx.moveTo(ox, y); mapCtx.lineTo(ox + w, y); }
    }, 'rgba(63,63,70,0.28)');
    strokeGrid(() => { const y = toY(0); mapCtx.moveTo(ox, y); mapCtx.lineTo(ox + w, y); }, 'rgba(113,113,122,0.48)');
    strokeGrid(() => {
        for (const lat of [23.44, -23.44]) { const y = toY(lat); mapCtx.moveTo(ox, y); mapCtx.lineTo(ox + w, y); }
    }, 'rgba(82,82,91,0.38)');

    if (borderSegments2D.length) {
        const declRad = sp.subsolarLat * RAD, sunLngRad = sp.subsolarLng * RAD;
        const sx = Math.cos(declRad) * Math.cos(sunLngRad), sy = Math.sin(declRad), sz = Math.cos(declRad) * Math.sin(sunLngRad);
        const buckets = [new Path2D(), new Path2D(), new Path2D()];
        for (const s of borderSegments2D) {
            const dot = s.nx * sx + s.ny * sy + s.nz * sz;
            const b = dot < -0.10 ? buckets[0] : (dot > 0.05 ? buckets[2] : buckets[1]);
            b.moveTo(ox + s.u1 * w, oy + s.v1 * h);
            b.lineTo(ox + s.u2 * w, oy + s.v2 * h);
        }
        mapCtx.lineWidth = 1;
        ['rgba(71,71,78,0.55)', 'rgba(161,161,170,0.78)', 'rgba(250,250,250,0.95)'].forEach((col, i) => {
            mapCtx.strokeStyle = col; mapCtx.stroke(buckets[i]);
        });
    }

    const declRad = sp.subsolarLat * RAD;
    mapCtx.beginPath();
    if (Math.abs(declRad) < 1e-3) {
        for (const lng of [wrap180(sp.subsolarLng - 90), wrap180(sp.subsolarLng + 90)]) {
            const x = toX(lng); mapCtx.moveTo(x, oy); mapCtx.lineTo(x, oy + h);
        }
    } else {
        const tanDecl = Math.tan(declRad);
        for (let lng = -180; lng <= 180; lng += 1) {
            const lat = Math.atan(-Math.cos((lng - sp.subsolarLng) * RAD) / tanDecl) * DEG;
            if (lng === -180) mapCtx.moveTo(toX(lng), toY(lat));
            else mapCtx.lineTo(toX(lng), toY(lat));
        }
    }
    mapCtx.strokeStyle = 'rgba(255,255,255,0.68)';
    mapCtx.lineWidth = 1.4;
    mapCtx.stroke();
    mapCtx.restore();

    mapCtx.strokeStyle = '#27272a';
    mapCtx.lineWidth = 1;
    mapCtx.strokeRect(ox + 0.5, oy + 0.5, w - 1, h - 1);

    const sx = toX(sp.subsolarLng), sy = toY(sp.subsolarLat);
    mapCtx.beginPath(); mapCtx.arc(sx, sy, 3.6, 0, Math.PI * 2); mapCtx.fillStyle = '#ffffff'; mapCtx.fill();
    mapCtx.beginPath(); mapCtx.arc(sx, sy, 7.5, 0, Math.PI * 2); mapCtx.strokeStyle = 'rgba(255,255,255,0.7)'; mapCtx.lineWidth = 1.2; mapCtx.stroke();

    if (hasLocation()) {
        const px = toX(state.lng), py = toY(state.lat);
        const pulse = 7.5 + 3.2 * Math.sin(nowMs * 0.004);
        const pulseAlpha = 0.85 - 0.35 * Math.sin(nowMs * 0.004);
        mapCtx.beginPath(); mapCtx.arc(px, py, pulse, 0, Math.PI * 2); mapCtx.strokeStyle = `rgba(255,255,255,${pulseAlpha.toFixed(2)})`; mapCtx.lineWidth = 1.4; mapCtx.stroke();
        mapCtx.beginPath(); mapCtx.arc(px, py, 6, 0, Math.PI * 2); mapCtx.fillStyle = '#09090b'; mapCtx.fill();
        mapCtx.beginPath(); mapCtx.arc(px, py, 4.2, 0, Math.PI * 2); mapCtx.fillStyle = '#ffffff'; mapCtx.fill();
    }
}

export function updatePinTransform() {
    if (!pinGroup) return;
    pinGroup.visible = hasLocation();
    if (!pinGroup.visible) return;
    const pos = latLngToVec3(state.lat, state.lng, GLOBE_R);
    pinGroup.position.copy(pos);
    pinGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pos.clone().normalize());
}

export function focusGlobeOnPin() {
    if (state.viewMode === '2d') {
        anim2DTarget = hasLocation()
            ? { u: (state.lng + 180) / 360, v: (90 - state.lat) / 180, zoom: mapZoom > 1.05 ? mapZoom : 2.2 }
            : { u: 0.5, v: 0.5, zoom: 1 };
    } else if (globeCamera && hasLocation()) {
        animCameraTarget = latLngToVec3(state.lat, state.lng, Math.max(2.1, Math.min(3.1, globeCamera.position.length())));
    }
}

export function updateGlobeTerminator() {
    const sp = getSolarParameters(getTerminatorTimestampMs());
    lastSolarParams = sp;
    el('subsolarBadge').textContent = `Subsolar: ${formatCoordsShort(sp.subsolarLat, sp.subsolarLng)}`;
    if (!globeReady) return;
    sharedSunDir.copy(latLngToVec3(sp.subsolarLat, sp.subsolarLng, 1)).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), sharedSunDir);
    terminatorLineMesh.quaternion.copy(q);
    subsolarMesh.position.copy(latLngToVec3(sp.subsolarLat, sp.subsolarLng, GLOBE_R * 1.006));
    subsolarMesh.quaternion.copy(q);
}

export function resizeGlobe(w, h) {
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (globeReady) {
        globeCamera.aspect = w / h;
        globeCamera.updateProjectionMatrix();
        globeRenderer.setPixelRatio(dpr);
        globeRenderer.setSize(w, h, false);
        if (state.viewMode === '3d') globeRenderer.render(globeScene, globeCamera);
    }
    if (mapCanvas && mapCtx) {
        mapCssW = w; mapCssH = h;
        mapW = Math.round(w * dpr); mapH = Math.round(h * dpr);
        mapCanvas.width = mapW; mapCanvas.height = mapH;
        mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (state.viewMode === '2d') render2DMap(performance.now());
    }
}

export function setEarthViewMode(mode) {
    state.viewMode = mode === '2d' ? '2d' : '3d';
    const is2D = state.viewMode === '2d';
    el('globeCanvas').style.display = is2D ? 'none' : 'block';
    el('map2dCanvas').style.display = is2D ? 'block' : 'none';
    el('earthPanelTitle').textContent = is2D ? '2D Map' : '3D Earth';
    el('hoverHud').style.display = 'none';
    const wrap = el('globeWrap');
    resizeGlobe(wrap.clientWidth, wrap.clientHeight);
}

export function initGlobe(callbacks) {
    const wrap = el('globeWrap'), canvas = el('globeCanvas');
    mapCanvas = el('map2dCanvas');
    mapCtx = mapCanvas.getContext('2d');
    shadeCanvas = document.createElement('canvas');
    shadeCanvas.width = SHADE_W; shadeCanvas.height = SHADE_H;
    shadeCtx = shadeCanvas.getContext('2d');
    shadeImg = shadeCtx.createImageData(SHADE_W, SHADE_H);

    if (window.THREE) {
        sharedSunDir = new THREE.Vector3(1, 0, 0);
        const w = wrap.clientWidth || 420, h = wrap.clientHeight || 420;
        globeScene = new THREE.Scene();
        globeCamera = new THREE.PerspectiveCamera(38, w / h, 0.1, 100);
        globeCamera.position.copy(latLngToVec3(hasLocation() ? state.lat : 20, hasLocation() ? state.lng : 0, 2.95));
        globeRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        globeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        globeRenderer.setSize(w, h, false);

        globeControls = new THREE.OrbitControls(globeCamera, globeRenderer.domElement);
        Object.assign(globeControls, { enableDamping: true, dampingFactor: 0.08, enablePan: false, minDistance: 1.45, maxDistance: 4.5, rotateSpeed: 0.65 });

        earthMesh = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 64, 64), new THREE.ShaderMaterial({
            uniforms: { sunDir: { value: sharedSunDir } },
            vertexShader: `varying vec3 vN; void main() { vN = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
            fragmentShader: `uniform vec3 sunDir; varying vec3 vN; void main() { float day = smoothstep(-0.10, 0.05, dot(normalize(vN), normalize(sunDir))); gl_FragColor = vec4(mix(vec3(0.03), vec3(0.095), day), 1.0); }`
        }));
        globeScene.add(earthMesh);

        globeScene.add(new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R * 1.055, 48, 48), new THREE.ShaderMaterial({
            side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending,
            vertexShader: `varying vec3 vNormal; void main() { vNormal = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
            fragmentShader: `varying vec3 vNormal; void main() { float intensity = pow(0.65 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.6); gl_FragColor = vec4(0.85, 0.85, 0.88, 1.0) * intensity * 0.20; }`
        })));

        const parallelPts = (lat, r, step = 4) => {
            const pts = [];
            for (let lng = -180; lng < 180; lng += step) pts.push(latLngToVec3(lat, lng, r), latLngToVec3(lat, lng + step, r));
            return pts;
        };
        const addLines = (pts, color, opacity) => globeScene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, transparent: true, opacity })));
        const gratPts = [];
        for (let lat = -75; lat <= 75; lat += 15) gratPts.push(...parallelPts(lat, GLOBE_R * 1.002, 5));
        for (let lng = -180; lng < 180; lng += 15) for (let lat = -85; lat < 85; lat += 5) gratPts.push(latLngToVec3(lat, lng, GLOBE_R * 1.002), latLngToVec3(lat + 5, lng, GLOBE_R * 1.002));
        addLines(gratPts, 0x3f3f46, 0.24);
        for (const [lat, col, op] of [[0, 0x71717a, 0.45], [23.44, 0x52525b, 0.35], [-23.44, 0x52525b, 0.35]]) addLines(parallelPts(lat, GLOBE_R * 1.003), col, op);

        vectorMat = new THREE.ShaderMaterial({
            uniforms: { sunDir: { value: sharedSunDir } }, transparent: true,
            vertexShader: `uniform vec3 sunDir; varying float vDay; void main() { vDay = smoothstep(-0.12, 0.06, dot(normalize(position), normalize(sunDir))); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
            fragmentShader: `varying float vDay; void main() { gl_FragColor = vec4(mix(vec3(0.28), vec3(0.98), vDay), mix(0.55, 0.96, vDay)); }`
        });

        const termPts = Array.from({ length: 128 }, (_, i) => { const a = (i / 128) * Math.PI * 2; return new THREE.Vector3(Math.cos(a) * GLOBE_R * 1.006, Math.sin(a) * GLOBE_R * 1.006, 0); });
        terminatorLineMesh = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(termPts), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.65 }));
        globeScene.add(terminatorLineMesh);

        const mkMesh = (geo, color, y = 0, opts = {}) => { if (y) geo.translate(0, y, 0); return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, ...opts })); };
        subsolarMesh = new THREE.Group();
        subsolarMesh.add(mkMesh(new THREE.SphereGeometry(0.018, 14, 14), 0xffffff), mkMesh(new THREE.RingGeometry(0.028, 0.038, 24), 0xffffff, 0, { side: THREE.DoubleSide, transparent: true, opacity: 0.7 }));
        globeScene.add(subsolarMesh);

        const ringGeo = new THREE.RingGeometry(0.024, 0.038, 28);
        ringGeo.rotateX(-Math.PI / 2);
        pinPulseRing = mkMesh(ringGeo, 0xffffff, 0.004, { side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
        pinHitMesh = mkMesh(new THREE.SphereGeometry(0.10, 12, 12), 0xffffff, 0.075, { visible: false });
        pinGroup = new THREE.Group();
        pinGroup.add(mkMesh(new THREE.CylinderGeometry(0.008, 0.003, 0.11, 12), 0x18181b, 0.055), mkMesh(new THREE.SphereGeometry(0.034, 20, 20), 0x09090b, 0.12), mkMesh(new THREE.SphereGeometry(0.024, 20, 20), 0xffffff, 0.12), pinPulseRing, pinHitMesh);
        globeScene.add(pinGroup);

        const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
        let isDraggingPin = false, downXY = null, lastThrottle = 0;
        const hitFromEvent = (ev, obj) => {
            const r = canvas.getBoundingClientRect();
            pointer.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
            pointer.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
            raycaster.setFromCamera(pointer, globeCamera);
            return raycaster.intersectObject(obj, false);
        };

        canvas.addEventListener('pointerdown', ev => {
            downXY = { x: ev.clientX, y: ev.clientY };
            if (hasLocation() && hitFromEvent(ev, pinHitMesh).length > 0) {
                isDraggingPin = true; globeControls.enabled = false; canvas.style.cursor = 'grabbing'; canvas.setPointerCapture(ev.pointerId);
            }
        });
        canvas.addEventListener('pointermove', ev => {
            if (isDraggingPin) {
                const hits = hitFromEvent(ev, earthMesh);
                if (hits.length > 0) {
                    const { lat, lng } = vec3ToLatLng(hits[0].point), nowT = performance.now(), full = nowT - lastThrottle > 70;
                    if (full) lastThrottle = nowT;
                    callbacks.onCoordsChange(lat, lng, full);
                }
                return;
            }
            canvas.style.cursor = (hasLocation() && hitFromEvent(ev, pinHitMesh).length > 0) ? 'grab' : 'default';
            const hitEarth = hitFromEvent(ev, earthMesh), hoverHud = el('hoverHud');
            if (hitEarth.length > 0) {
                const { lat, lng } = vec3ToLatLng(hitEarth[0].point);
                hoverHud.style.display = 'block';
                hoverHud.innerHTML = `<strong>${formatCoordsShort(lat, lng)}</strong>`;
            } else hoverHud.style.display = 'none';
        });
        const finish3D = ev => {
            if (isDraggingPin) {
                isDraggingPin = false; globeControls.enabled = true; canvas.style.cursor = 'grab';
                if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
                callbacks.onCoordsChange(state.lat, state.lng, true);
            } else if (downXY && Math.hypot(ev.clientX - downXY.x, ev.clientY - downXY.y) < 5) {
                const hits = hitFromEvent(ev, earthMesh);
                if (hits.length > 0) { const { lat, lng } = vec3ToLatLng(hits[0].point); callbacks.onCoordsChange(lat, lng, true); }
            }
            downXY = null;
        };
        ['pointerup', 'pointercancel'].forEach(t => canvas.addEventListener(t, finish3D));

        globeReady = true;
        updatePinTransform();
    }

    let dragging2DPin = false, panning2D = null, down2D = null, last2DThrottle = 0;
    const mapCoordsFromEvent = ev => {
        const r = mapCanvas.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
        const b = getMap2DBounds(), u = (px - b.ox) / b.w, v = (py - b.oy) / b.h;
        return {
            px, py, b, inside: u >= 0 && u <= 1 && v >= 0 && v <= 1,
            lat: Math.max(-89.9999, Math.min(89.9999, 90 - Math.max(0, Math.min(1, v)) * 180)),
            lng: wrap180(Math.max(0, Math.min(1, u)) * 360 - 180)
        };
    };
    const near2DPin = m => {
        if (!hasLocation()) return false;
        const pinX = m.b.ox + ((state.lng + 180) / 360) * m.b.w, pinY = m.b.oy + ((90 - state.lat) / 180) * m.b.h;
        return Math.hypot(m.px - pinX, m.py - pinY) <= 14;
    };

    mapCanvas.addEventListener('pointerdown', ev => {
        const m = mapCoordsFromEvent(ev);
        down2D = { x: ev.clientX, y: ev.clientY };
        if (near2DPin(m)) {
            dragging2DPin = true; mapCanvas.style.cursor = 'grabbing'; mapCanvas.setPointerCapture(ev.pointerId);
        } else if (mapZoom > 1.001) {
            panning2D = { x: ev.clientX, y: ev.clientY, u: mapViewU, v: mapViewV };
            anim2DTarget = null; mapCanvas.style.cursor = 'grabbing'; mapCanvas.setPointerCapture(ev.pointerId);
        }
    });

    mapCanvas.addEventListener('pointermove', ev => {
        const m = mapCoordsFromEvent(ev);
        if (dragging2DPin) {
            const nowT = performance.now(), full = nowT - last2DThrottle > 70;
            if (full) last2DThrottle = nowT;
            callbacks.onCoordsChange(m.lat, m.lng, full);
            return;
        }
        if (panning2D) {
            mapViewU = Math.max(0, Math.min(1, panning2D.u - (ev.clientX - panning2D.x) / m.b.w));
            mapViewV = Math.max(0, Math.min(1, panning2D.v - (ev.clientY - panning2D.y) / m.b.h));
            return;
        }
        mapCanvas.style.cursor = near2DPin(m) ? 'grab' : (m.inside ? 'crosshair' : 'default');
        const hoverHud = el('hoverHud');
        if (m.inside) {
            hoverHud.style.display = 'block';
            hoverHud.innerHTML = `<strong>${formatCoordsShort(m.lat, m.lng)}</strong>`;
        } else hoverHud.style.display = 'none';
    });

    const finish2D = ev => {
        if (dragging2DPin) {
            dragging2DPin = false; mapCanvas.style.cursor = 'grab';
            if (mapCanvas.hasPointerCapture(ev.pointerId)) mapCanvas.releasePointerCapture(ev.pointerId);
            callbacks.onCoordsChange(state.lat, state.lng, true);
        } else if (panning2D) {
            panning2D = null; mapCanvas.style.cursor = 'crosshair';
            if (mapCanvas.hasPointerCapture(ev.pointerId)) mapCanvas.releasePointerCapture(ev.pointerId);
        }
        if (down2D && Math.hypot(ev.clientX - down2D.x, ev.clientY - down2D.y) < 5) {
            const m = mapCoordsFromEvent(ev);
            if (m.inside) callbacks.onCoordsChange(m.lat, m.lng, true);
        }
        down2D = null;
    };
    ['pointerup', 'pointercancel'].forEach(t => mapCanvas.addEventListener(t, finish2D));
    mapCanvas.addEventListener('pointerleave', () => { if (!dragging2DPin && !panning2D) el('hoverHud').style.display = 'none'; });

    mapCanvas.addEventListener('wheel', ev => {
        ev.preventDefault();
        const m = mapCoordsFromEvent(ev), newZoom = Math.max(1, Math.min(6, mapZoom * (ev.deltaY < 0 ? 1.18 : 1 / 1.18)));
        if (newZoom <= 1.001) {
            mapZoom = 1; mapViewU = 0.5; mapViewV = 0.5; anim2DTarget = null;
        } else {
            const u = Math.max(0, Math.min(1, (m.px - m.b.ox) / m.b.w)), v = Math.max(0, Math.min(1, (m.py - m.b.oy) / m.b.h));
            const newW = m.b.baseW * newZoom, newH = m.b.baseH * newZoom;
            mapZoom = newZoom; anim2DTarget = null;
            mapViewU = Math.max(0, Math.min(1, u + (mapCssW / 2 - m.px) / newW));
            mapViewV = Math.max(0, Math.min(1, v + (m.b.centerY - m.py) / newH));
        }
    }, { passive: false });

    mapCanvas.addEventListener('dblclick', () => { mapZoom = 1; mapViewU = 0.5; mapViewV = 0.5; anim2DTarget = null; });

    resizeGlobe(wrap.clientWidth, wrap.clientHeight);
    loadCountryBorders();
    updateGlobeTerminator();

    let lastFrame = performance.now(), lastLiveSec = -1;
    (function animate(nowMs) {
        requestAnimationFrame(animate);
        const dt = Math.min(0.1, (nowMs - lastFrame) / 1000);
        lastFrame = nowMs;

        if (state.termPlaying) {
            state.termLive = false;
            const nextHour = state.termDisplayHour + dt * 3.0 * state.playSpeed;
            state.termDisplayHour = mod24(nextHour);
            if (nextHour >= 24) callbacks.onAdvanceDay(Math.floor(nextHour / 24));
            else callbacks.onUpdateCursor();
            updateGlobeTerminator();
        } else if (state.termLive) {
            const secNow = Math.floor(Date.now() / 1000);
            if (secNow !== lastLiveSec) {
                lastLiveSec = secNow;
                state.termDisplayHour = getZonedParts(Date.now(), getActiveDisplayTz()).hours;
                callbacks.onUpdateCursor();
                updateGlobeTerminator();
            }
        }

        if (state.viewMode === '2d') {
            if (anim2DTarget) {
                mapZoom += (anim2DTarget.zoom - mapZoom) * 0.16;
                mapViewU += (anim2DTarget.u - mapViewU) * 0.16;
                mapViewV += (anim2DTarget.v - mapViewV) * 0.16;
                if (Math.hypot(anim2DTarget.u - mapViewU, anim2DTarget.v - mapViewV) < 0.002 && Math.abs(anim2DTarget.zoom - mapZoom) < 0.02) anim2DTarget = null;
            }
            render2DMap(nowMs);
        } else if (globeReady) {
            if (pinGroup.visible) {
                const pulse = 1 + 0.32 * Math.sin(nowMs * 0.004);
                pinPulseRing.scale.set(pulse, 1, pulse);
                pinPulseRing.material.opacity = 0.85 - 0.35 * Math.sin(nowMs * 0.004);
            }
            if (animCameraTarget) {
                globeCamera.position.lerp(animCameraTarget, 0.12);
                globeCamera.position.setLength(THREE.MathUtils.lerp(globeCamera.position.length(), animCameraTarget.length(), 0.12));
                if (globeCamera.position.distanceTo(animCameraTarget) < 0.025) animCameraTarget = null;
            }
            globeControls.update();
            globeRenderer.render(globeScene, globeCamera);
        }
    })(performance.now());
}