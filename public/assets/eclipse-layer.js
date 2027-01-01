(function () {
    'use strict';

    const SOURCE_ID = 'eclipse-data';
    const FILL_ID = 'eclipse-layer';
    const GLOW_ID = 'eclipse-glow';
    const LINE_ID = 'eclipse-outline';
    const CENTER_ID = 'eclipse-centerline';
    const HALO_ID = 'eclipse-maximum-halo';
    const POINT_ID = 'eclipse-maximum-point';
    const LABEL_ID = 'eclipse-label';
    const emptyCollection = () => ({ type: 'FeatureCollection', features: [] });
    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
    let enabled = false;
    let requestController = null;
    let lastKey = '';
    let cachedData = emptyCollection();
    let pendingRenderTimer = null;
    let recordMomentsPromise = null;
    let eclipseFocusPopup = null;
    let pendingYear = null;
    let renderedMonth = null;

    function removeMapLibreLayer() {
        const globe = window.mlMap3d;
        if (!globe || !globe.getStyle?.()) return;
        [LABEL_ID, POINT_ID, HALO_ID, CENTER_ID, LINE_ID, GLOW_ID, FILL_ID].forEach(id => {
            if (globe.getLayer(id)) globe.removeLayer(id);
        });
        if (globe.getSource(SOURCE_ID)) globe.removeSource(SOURCE_ID);
    }

    function clear() {
        clearTimeout(pendingRenderTimer);
        removeMapLibreLayer();
        eclipseFocusPopup?.remove?.();
        eclipseFocusPopup = null;
        renderedMonth = null;
    }

    function focusEclipseEvent(event) {
        const globe = window.mlMap3d;
        const lat = Number(event?.greatest?.lat);
        const lng = Number(event?.greatest?.lng);
        if (!globe || !window._is3dMode || event?.greatest?.lat == null || event?.greatest?.lng == null
            || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
        globe.flyTo({ center:[lng, lat], zoom:Math.max(globe.getZoom(), 4.5), duration:1100, essential:true });
        eclipseFocusPopup?.remove?.();
        if (!window.maplibregl?.Popup) return true;
        const julianDate = `${event.julian_year ?? event.year}-${String(event.julian_month ?? event.month).padStart(2, '0')}-${String(event.julian_day ?? event.day).padStart(2, '0')}`;
        eclipseFocusPopup = new window.maplibregl.Popup({ closeButton:true, closeOnClick:true, maxWidth:'280px', className:'ml3d-popup' })
            .setLngLat([lng, lat])
            .setHTML(`<div style="color:#f4dfaa"><b>${escapeHtml(event.type || '일식')} 최대식 지점</b><div style="margin-top:4px;font-size:11px;color:#c7d0dd">율리우스력 ${escapeHtml(julianDate)} · 식분 ${escapeHtml(event.magnitude ?? '-')}<br>${escapeHtml(lat)}°, ${escapeHtml(lng)}°</div></div>`)
            .addTo(globe);
        return true;
    }

    function loadRecordMoments() {
        if (!recordMomentsPromise) {
            recordMomentsPromise = fetch('/public/data/goryeo-eclipse-records.json', { cache:'force-cache' })
                .then(response => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
                .then(data => {
                    const unique = new Map();
                    (data.records || []).forEach(record => {
                        const year = Number(record.year), month = Number(record.month) || 1;
                        if (Number.isFinite(year)) unique.set(`${year}:${month}`, { year, month });
                    });
                    return [...unique.values()].sort((a, b) => a.year - b.year || a.month - b.month);
                }).catch(() => []);
        }
        return recordMomentsPromise;
    }

    function renderMapLibre(data, retryCount = 0) {
        const globe = window.mlMap3d;
        if (!globe?.getStyle?.() || !globe.isStyleLoaded?.()) {
            if (enabled && retryCount < 40) {
                clearTimeout(pendingRenderTimer);
                pendingRenderTimer = setTimeout(() => renderMapLibre(data, retryCount + 1), 250);
            }
            return;
        }
        removeMapLibreLayer();
        const eventPoints = (data.events || []).filter(event => Number.isFinite(event?.greatest?.lat) && Number.isFinite(event?.greatest?.lng)).map(event => ({
            type: 'Feature',
            id: `${event.id}:maximum`,
            properties: {
                ...event,
                label: event.timeline_month
                    ? `음력 ${event.timeline_month}월 · ${event.type}`
                    : `율리우스 ${event.julian_month ?? event.month}/${event.julian_day ?? event.day} · ${event.type}`,
                boundary: 'maximum'
            },
            geometry: { type: 'Point', coordinates: [event.greatest.lng, event.greatest.lat] }
        }));
        if (!data.features.length && !eventPoints.length) return;
        const displayData = { ...data, features: [...data.features, ...eventPoints] };
        globe.addSource(SOURCE_ID, { type: 'geojson', data: displayData });
        globe.addLayer({
            id: FILL_ID, type: 'fill', source: SOURCE_ID,
            paint: { 'fill-color': '#f5c451', 'fill-opacity': 0.08 }
        });
        globe.addLayer({
            id: GLOW_ID, type: 'line', source: SOURCE_ID,
            filter: ['==', ['get', 'boundary'], 'center'],
            paint: {
                'line-color': ['match', ['get', 'type'], '개기일식', '#7dd3fc', '혼성일식', '#c4b5fd', '#ffd166'],
                'line-width': ['interpolate', ['linear'], ['zoom'], 1, 10, 6, 24],
                'line-opacity': 0.18,
                'line-blur': 5
            }
        });
        globe.addLayer({
            id: LINE_ID, type: 'line', source: SOURCE_ID,
            filter: ['in', ['get', 'boundary'], ['literal', ['north', 'south']]],
            paint: {
                'line-color': ['match', ['get', 'type'], '개기일식', '#75dfff', '혼성일식', '#d1b6ff', '#ffd166'],
                'line-width': ['interpolate', ['linear'], ['zoom'], 1, 2.5, 6, 4],
                'line-opacity': 1,
                'line-dasharray': [3, 1.5]
            }
        });
        globe.addLayer({
            id: CENTER_ID, type: 'line', source: SOURCE_ID,
            filter: ['==', ['get', 'boundary'], 'center'],
            paint: {
                'line-color': '#fff4c2',
                'line-width': ['interpolate', ['linear'], ['zoom'], 1, 2, 6, 4],
                'line-opacity': 1,
                'line-dasharray': [2, 1.25]
            }
        });
        globe.addLayer({
            id: HALO_ID, type: 'circle', source: SOURCE_ID,
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 12, 6, 24],
                'circle-color': '#f5c451',
                'circle-opacity': 0.12,
                'circle-blur': 0.7
            }
        });
        globe.addLayer({
            id: POINT_ID, type: 'circle', source: SOURCE_ID,
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 4, 6, 7],
                'circle-color': '#090b10',
                'circle-stroke-color': '#ffe08a',
                'circle-stroke-width': 2,
                'circle-opacity': 0.96
            }
        });
        globe.addLayer({
            id: LABEL_ID, type: 'symbol', source: SOURCE_ID,
            filter: ['==', ['geometry-type'], 'Point'],
            layout: {
                'text-field': ['get', 'label'],
                'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 6, 13],
                'text-offset': [0, 1.35],
                'text-anchor': 'top',
                'text-allow-overlap': false
            },
            paint: {
                'text-color': '#fff4c2',
                'text-halo-color': 'rgba(4, 7, 12, 0.95)',
                'text-halo-width': 1.5,
                'text-halo-blur': 0.5
            }
        });
    }

    async function loadYearData(numericYear, signal) {
        try {
            const response = await fetch(`/api/eclipse?year=${numericYear}`, { signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } catch (apiError) {
            if (apiError.name === 'AbortError') throw apiError;
            console.info('[eclipse] API를 사용할 수 없어 정적 GeoJSON으로 전환합니다.', apiError.message);
            let response = await fetch(`/public/data/eclipses/${numericYear}.geojson`, { signal });
            if (response.status === 404) response = await fetch('/public/data/eclipse-paths.geojson', { signal });
            if (!response.ok) throw new Error(`GeoJSON HTTP ${response.status}`);
            const collection = await response.json();
            let historicalRecords = [];
            try {
                const recordsResponse = await fetch('/public/data/goryeo-eclipse-records.json', { signal });
                if (recordsResponse.ok) {
                    const recordsData = await recordsResponse.json();
                    historicalRecords = (recordsData.records || []).filter(record => Number(record.year) === numericYear);
                }
            } catch (_) { /* API 경로 데이터만으로 계속 표시 */ }
            return {
                type: 'FeatureCollection',
                features: (collection.features || []).filter(feature => Number(feature?.properties?.year) === numericYear),
                events: (collection.events || []).filter(event => Number(event.year) === numericYear),
                historical_records: historicalRecords
            };
        }
    }

    function renderSelectedMonth(month, force = false) {
        if (month === renderedMonth && !force) return;
        renderedMonth = month;
        clearTimeout(pendingRenderTimer);
        const events = (cachedData.events || []).filter(event =>
            event.calendar_alignment === 'sexagenary_day_exact' && Number(event.timeline_month) === month
        );
        const eventIds = new Set(events.map(event => String(event.id)));
        renderMapLibre({
            ...cachedData,
            // GeoJSON feature IDs include the boundary segment suffix; properties.id is the eclipse ID.
            features: (cachedData.features || []).filter(feature => eventIds.has(String(feature.properties?.id))),
            events
        });
    }

    async function update(year, month) {
        if (!enabled) return;
        const numericYear = Number.parseInt(year, 10);
        if (!Number.isFinite(numericYear)) return clear();
        const key = String(numericYear);
        if (key === pendingYear) return;
        requestController?.abort();
        pendingYear = null;
        if (key === lastKey) return renderSelectedMonth(Number(month) || readCurrentTime().month);
        clear();
        const controller = new AbortController();
        requestController = controller;
        pendingYear = key;
        try {
            const data = await loadYearData(numericYear, controller.signal);
            if (!enabled || controller.signal.aborted) return;
            lastKey = key;
            cachedData = data;
            renderSelectedMonth(readCurrentTime().month, true);
        } catch (error) {
            if (error.name !== 'AbortError' && !controller.signal.aborted) {
                lastKey = '';
                console.warn('일식 레이어를 불러오지 못했습니다.', error);
                clear();
            }
        } finally {
            if (requestController === controller) {
                requestController = null;
                pendingYear = null;
            }
        }
    }

    function readCurrentTime() {
        const year = Number.parseInt(document.getElementById('yearInput')?.value, 10);
        const month = Number.parseInt(document.getElementById('monthInput')?.value, 10) || 1;
        return { year, month };
    }

    function setEnabled(value) {
        enabled = Boolean(value);
        lastKey = '';
        document.getElementById('menu-layer-eclipse')?.toggleAttribute('checked', enabled);
        const desktop = document.getElementById('menu-layer-eclipse');
        const mobile = document.getElementById('mobile-layer-eclipse');
        if (desktop) desktop.checked = enabled;
        if (mobile) mobile.checked = enabled;
        if (!enabled) {
            requestController?.abort();
            requestController = null;
            pendingYear = null;
            return clear();
        }
        const { year } = readCurrentTime();
        update(year);
    }

    function bindToggle(id) {
        document.getElementById(id)?.addEventListener('change', event => setEnabled(event.target.checked));
    }

    function restoreAfterStyleChange() {
        const { year, month } = readCurrentTime();
        if (enabled && String(year) === lastKey) renderSelectedMonth(month, true);
    }

    window.eclipseLayer = { update, clear, setEnabled, restoreAfterStyleChange, emptyCollection, focusEvent: focusEclipseEvent, loadRecordMoments };
    document.addEventListener('DOMContentLoaded', () => {
        bindToggle('menu-layer-eclipse');
        bindToggle('mobile-layer-eclipse');
        // 모바일 첫 화면은 기본 지도만 불러온다. 일식 데이터는 사용자가 레이어를 켤 때 요청한다.
        const mobileFirstPaint = window._mapPerformanceMode === 'lite' || document.body.classList.contains('force-mobile')
            || window.innerWidth <= 967 || window.innerHeight > window.innerWidth;
        setEnabled(!mobileFirstPaint && document.getElementById('menu-layer-eclipse')?.checked !== false);
    });
})();
