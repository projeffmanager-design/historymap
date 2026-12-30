(() => {
    const panel = document.getElementById('year-detail-panel');
    const toggle = document.getElementById('year-detail-toggle');
    const menuButton = document.getElementById('year-detail-menu-btn');
    if (!panel || !toggle || !menuButton) return;
    const title = panel.querySelector('h2');
    const yearLabel = panel.querySelector('.year-detail-date');
    const astronomy = panel.querySelector('#year-detail-astronomy');
    const news = panel.querySelector('#year-detail-news');
    const countries = panel.querySelector('#year-detail-countries');
    const steps = [...panel.querySelectorAll('[data-year-step]')];
    const filter = panel.querySelector('#year-detail-phenomenon-filter');
    const finderStatus = panel.querySelector('#year-detail-finder-status');
    const finderButtons = [...panel.querySelectorAll('[data-phenomenon-step]')];
    const finderCache = new Map();
    let finderRequest;
    let finderTargets = [];
    let request;
    let loadedYear;
    let currentTime;
    let pendingFrame;
    let focusReturn;
    let annualAstronomy;
    let naturalRecords;
    let duplicateSourceIds = new Set();
    const mobileLayout = () => window.innerWidth < 968 || document.body.classList.contains('force-mobile');

    function node(tag, text, className) {
        const element = document.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function item(name, meta, action, excerpt) {
        const row = node(action ? 'button' : 'div', '', 'year-detail-item');
        if (action) {
            row.type = 'button';
            row.addEventListener('click', action);
        }
        row.append(node('strong', name));
        if (meta) row.append(node('small', meta));
        if (excerpt) row.append(node('span', excerpt, 'year-detail-excerpt'));
        return row;
    }

    function renderList(container, items, emptyLabel, limit) {
        container.replaceChildren(...items.slice(0, limit));
        if (!items.length) container.append(node('p', emptyLabel, 'year-detail-empty'));
        if (items.length > limit) {
            const extra = node('details', '', 'year-detail-more');
            extra.append(node('summary', `나머지 ${items.length - limit}건 보기`), ...items.slice(limit));
            container.append(extra);
        }
    }

    function close() {
        panel.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        window.releaseAppPanel?.(panel);
        request?.abort();
        finderRequest?.abort();
        loadedYear = undefined;
        currentTime = undefined;
        focusReturn?.focus();
    }

    function open(trigger) {
        focusReturn = trigger === menuButton ? document.getElementById('hamburger-menu-btn') : trigger;
        if (trigger === menuButton) document.getElementById('hamburger-menu-close-btn')?.click();
        panel.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        window.bringAppPanelToFront?.(panel, { keepTimeControls:false });
        refresh();
        if (trigger) panel.querySelector('.year-detail-close').focus();
        updateFinder();
    }

    function openSideDetail(action) {
        if (mobileLayout()) close();
        action();
    }

    function refresh() {
        if (panel.hidden || !window.mapYearDetailData) return;
        cancelAnimationFrame(pendingFrame);
        pendingFrame = requestAnimationFrame(render);
    }

    function render() {
        if (panel.hidden) return;
        const mapData = window.mapYearDetailData;
        const time = mapData.readTime();
        if (!Number.isFinite(time.year)) return;
        const yearChanged = loadedYear !== time.year;
        const yearText = time.year < 0 ? `기원전 ${Math.abs(time.year)}년` : `서기 ${time.year}년`;
        yearLabel.textContent = `${yearText} · ${time.month}월`;
        title.textContent = `${yearText} 상세 기록`;
        for (const button of steps) button.disabled = !mapData.canStep(Number(button.dataset.yearStep));

        if (!currentTime || currentTime.year !== time.year || currentTime.month !== time.month || !countries.children.length) {
            const active = mapData.countries(time.year, time.month);
            const rows = active.map(country => {
                const action = country.id ? () => openSideDetail(() => mapData.openCountry(country.id)) : null;
                const row = item(country.name, country.context, action);
                if (country.color) row.style.setProperty('--country-color', country.color);
                return row;
            });
            renderList(countries, rows, '이 연월에 표시할 국가 기록이 없습니다.', 6);
        }
        const monthChanged = currentTime?.month !== time.month;
        currentTime = time;
        if (yearChanged) loadYear(time.year, mapData);
        else if (monthChanged && annualAstronomy) renderAstronomy();
        if (yearChanged || monthChanged) updateFinder();

    }

    async function readJson(path, signal) {
        const response = await fetch(path, { signal, cache:'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
    }

    function monthOf(record) {
        const month = Number(record.month);
        return month >= 1 && month <= 12 ? month : null;
    }

    function cleanText(value) {
        return String(value || '').trim();
    }

    function shorten(text, length) {
        return text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;
    }

    function renderNews(year, mapData, results) {
        const origins = ['등록 사건', '연구 기록', '원전 사료'];
        const records = [];
        const seen = new Set();
        const expanded = news.querySelector('.year-detail-more')?.open;
        const activeElement = document.activeElement;
        const focusedRecord = news.contains(activeElement) ? activeElement.dataset.newsKey : null;
        const focusedSummary = news.contains(activeElement) && activeElement.tagName === 'SUMMARY';

        for (const [index, result] of results.entries()) {
            if (result.status !== 'fulfilled' || !Array.isArray(result.value)) continue;
            const sorted = [...result.value].sort((a, b) => (monthOf(a) || 13) - (monthOf(b) || 13));
            for (const record of sorted) {
                const text = cleanText(record.text || record.content || record.records?.korean?.content || record.original_content || record.description);
                const name = cleanText(record.title || record.event_name || record.name) || shorten(text, 72);
                if (!name) continue;
                const month = monthOf(record);
                const key = `${month}|${name.replace(/\s+/g, '')}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const origin = [month ? '' : '월 미상', origins[index], record.source_name || record.source || record.records?.korean?.source || record.records?.chinese?.source].filter(Boolean).join(' · ');
                const action = index === 0 && (month || (record.lat != null && record.lng != null))
                    ? () => { mapData.openEvent(year, month, record); }
                    : index > 0 && record._id
                        ? () => openSideDetail(() => window.openLinkedHistoryRecord?.({ id:record._id, type:index === 1 ? 'history' : 'source', year, month, title:name }))
                        : null;
                const heading = month ? `${month}월 · ${name}` : name;
                const row = item(heading, origin, action, text && text !== name ? shorten(text, 128) : '');
                row.dataset.newsKey = key;
                records.push(row);
                if (records.length === 18) break;
            }
            if (records.length === 18) break;
        }

        const pending = results.some(result => result.status === 'pending');
        const failed = results.some(result => result.status === 'rejected');
        const emptyLabel = pending ? '불러오는 중…' : failed
            ? '일부 기록을 불러오지 못했습니다.' : '등록된 사건이나 날짜가 있는 기록이 없습니다.';
        renderList(news, records, emptyLabel, 2);
        const more = news.querySelector('.year-detail-more');
        if (more && expanded) more.open = true;
        if (focusedSummary) more?.querySelector('summary')?.focus({ preventScroll: true });
        if (focusedRecord) {
            const next = records.find(row => row.dataset.newsKey === focusedRecord && row.tagName === 'BUTTON');
            if (next?.closest('details')) more.open = true;
            next?.focus({ preventScroll: true });
        }
        if (records.length && (pending || failed)) {
            news.append(node('p', pending ? '다른 출처를 불러오는 중…' : '일부 출처는 불러오지 못했습니다.', 'year-detail-empty'));
        }
    }

    const naturalPhenomena = [
        ['quake', '지진', /지진|땅이 크게 흔들|地震|地動/u, ['지진','땅이 크게 흔들','地震','地動']],
        ['flood', '홍수', window.historyPhenomena.flood],
        ['locust', '메뚜기 피해', /메뚜기|황충|蝗災|[大飛]蝗|蝗食/u, ['메뚜기','황충','蝗災','大蝗','飛蝗','蝗食']],
        ['frost', '서리', /서리가.{0,12}내|서리 피해|늦서리|이른 서리|降霜|隕霜|霜殺|早霜/u, ['서리가 내','서리가 많이','서리 피해','늦서리','이른 서리','降霜','隕霜','霜殺','早霜']],
        ['drought', '가뭄', /가뭄|旱災|大旱|久旱/u, ['가뭄','旱災','大旱','久旱']],
        ['hail', '우박', /우박|雨雹|雹災/u, ['우박','雨雹','雹災']],
        ['storm', '태풍·폭풍', /태풍|폭풍|暴風|大風/u, ['태풍','폭풍','暴風','大風']],
        ['snow', '폭설·한파', /폭설|이상 한파|大雪/u, ['폭설','이상 한파','大雪']],
        ['heat', '이상 고온', /이상 고온/u, ['이상 고온']],
        ['epidemic', '역병', /역병|전염병|돌림병|疫病|大疫|疫死|疾疫/u, ['역병','전염병','돌림병','疫病','大疫','疫死','疾疫']],
        ['meteor', '유성·혜성', /유성우|별이 떨어|혜성|彗星|流星|星隕/u, ['유성우','별이 떨어','혜성','彗星','流星','星隕']]
    ];
    for (const [kind, label] of naturalPhenomena) filter.add(new Option(label, kind));
    // Row-major indices in the four-column medallion atlas.
    const medallionCells = {
        eclipse:0, total:1, partial:2, annular:3,
        meteor:4, quake:5, flood:6, drought:7,
        frost:8, locust:9, storm:10, hail:11,
        epidemic:12, snow:13, hybrid:14, heat:7
    };

    function addPhenomenonIcon(card, kind, icon = kind) {
        card.dataset.phenomenon = kind;
        const cell = medallionCells[icon];
        if (cell === undefined) return;
        const badge = node('span', '', 'year-detail-phenomenon-icon');
        badge.setAttribute('aria-hidden', 'true');
        badge.dataset.medallion = icon;
        badge.style.setProperty('--medallion-x', `${(cell % 4) * 100 / 3}%`);
        badge.style.setProperty('--medallion-y', `${Math.floor(cell / 4) * 100 / 3}%`);
        card.append(badge);
    }

    function eclipseMedallion(event) {
        const typeCode = String(event.type_code || '').trim().toUpperCase()[0];
        return { T:'total', P:'partial', A:'annular', H:'hybrid' }[typeCode]
            || ({ '개기일식':'total', '부분일식':'partial', '금환일식':'annular', '혼성일식':'hybrid' })[event.type]
            || 'eclipse';
    }

    function findNaturalRecords(results) {
        const seen = new Set();
        return results.flatMap((result, index) => {
            if (result.status !== 'fulfilled' || !Array.isArray(result.value)) return [];
            return result.value.flatMap(record => {
                const title = cleanText(record.title || record.event_name || record.name);
                const text = cleanText(record.text || record.content || record.records?.korean?.content || record.records?.chinese?.content);
                const category = naturalPhenomena.find(([, , pattern]) => pattern.test(title))
                    || naturalPhenomena.find(([, , pattern]) => pattern.test(text));
                if (!category) return [];
                const name = title || shorten(text, 64);
                const month = monthOf(record);
                const key = `${month}|${name.replace(/\s+/g, '')}`;
                if (seen.has(key)) return [];
                seen.add(key);
                return [{ record, index, name, text, month, kind:category[0], category:category[1] }];
            });
        }).sort((a, b) => (a.month || 13) - (b.month || 13));
    }

    function renderAstronomy() {
        const { year, month } = currentTime;
        const data = annualAstronomy;
        const date = value => value == null ? '–' : String(value).padStart(2, '0');
        const coordinate = (value, positive, negative) => {
            if (value == null || value === '' || !Number.isFinite(Number(value))) return '';
            return `${Math.abs(Number(value)).toFixed(2)}° ${Number(value) < 0 ? negative : positive}`;
        };
        const calculations = data.events || [];
        const confirmedMonth = event => event.calendar_alignment === 'sexagenary_day_exact'
            ? Number(event.timeline_month) : null;
        const toCard = event => {
            const julianDate = `${event.julian_year ?? event.year}-${date(event.julian_month ?? event.month)}-${date(event.julian_day ?? event.day)}`;
            const lat = coordinate(event.greatest?.lat, 'N', 'S');
            const lng = coordinate(event.greatest?.lng, 'E', 'W');
            const action = lat && lng ? () => {
                if (mobileLayout()) close();
                if (!window.eclipseLayer?.focusEvent(event)) {
                    window.mapYearDetailData.openEvent(year, null, event.greatest);
                }
            } : null;
            const maximum = lat && lng ? `최대식 지점 ${lat}, ${lng}` : '';
            const magnitude = event.magnitude != null ? `식분 ${event.magnitude}` : '';
            const saros = event.saros != null ? `사로스 ${event.saros}` : '';
            const meta = `NASA 계산 · 율리우스력 ${julianDate} · ${confirmedMonth(event) ? `음력 ${confirmedMonth(event)}월` : '음력 월 미확정'}`;
            const card = item(event.type || '일식', meta, action, [maximum, magnitude, saros].filter(Boolean).join(' · '));
            addPhenomenonIcon(card, 'eclipse', eclipseMedallion(event));
            card.prepend(node('span', action ? '일식 · 최대식 지점 보기' : '일식', 'year-detail-event-type'));
            return card;
        };
        const entries = (filter.value === 'all' || filter.value === 'eclipse' ? calculations : []).map(event => ({
            month:confirmedMonth(event), kind:'eclipse', card:toCard(event)
        }));
        const seenRecords = new Set();
        for (const { record, index, name, text, month:recordMonth, category, kind } of naturalRecords || []) {
            if (filter.value !== 'all' && filter.value !== kind) continue;
            const source = record.source || record.records?.korean?.source || ['등록 사건', '연구 기록', '원전 사료'][index];
            const meta = [recordMonth ? `${recordMonth}월` : '월 미상', source].join(' · ');
            const action = index > 0 && record._id ? () => openSideDetail(() => window.openLinkedHistoryRecord?.({
                id:record._id, type:index === 1 ? 'history' : 'source', year, month:recordMonth, title:name
            })) : index === 0 && recordMonth ? () => window.mapYearDetailData.openEvent(year, recordMonth, record) : null;
            const card = item(name, meta, action, name === text ? '' : shorten(text, 128));
            card.prepend(node('span', category, 'year-detail-event-type'));
            addPhenomenonIcon(card, kind);
            entries.push({ month:recordMonth, kind, card });
            seenRecords.add(String(record._id || name));
        }
        const searchHits = finderCache.get(filter.value)?.byYear.get(year) || [];
        for (const hit of searchHits) {
            if (seenRecords.has(hit.key) || duplicateSourceIds.has(hit.key)) continue;
            const action = hit.record.type ? () => openSideDetail(() => window.openLinkedHistoryRecord?.({
                id:hit.record._id, type:hit.record.type, year, month:hit.month, title:hit.title
            })) : () => window.mapYearDetailData.openEvent(year, hit.month, hit.record);
            const card = item(hit.title, [hit.month ? `${hit.month}월` : '월 미상', hit.record.source || (hit.record.type === 'source' ? '원전 사료' : '등록 기록')].join(' · '), action);
            card.prepend(node('span', filter.selectedOptions[0].textContent, 'year-detail-event-type'));
            addPhenomenonIcon(card, filter.value);
            entries.push({ month:hit.month, kind:filter.value, card });
            seenRecords.add(hit.key);
        }

        entries.sort((a, b) => Number(b.month === month) - Number(a.month === month)
            || (a.month || 13) - (b.month || 13));
        // Keep an eclipse and a natural event visible when the year has both.
        const first = entries[0];
        const second = first && (entries.find(entry => (entry.kind === 'eclipse') !== (first.kind === 'eclipse')) || entries[1]);
        const featured = [first, second].filter(Boolean);
        const remaining = entries.filter(entry => !featured.includes(entry));
        const expanded = astronomy.querySelector('.year-detail-more')?.open;
        astronomy.replaceChildren();
        if (featured.length) {
            const list = node('div', '', 'year-detail-phenomena');
            list.append(...featured.map(entry => entry.card));
            if (remaining.length) {
                const more = node('details', '', 'year-detail-more');
                more.open = Boolean(expanded);
                more.append(node('summary', `나머지 ${remaining.length}건 보기`), ...remaining.map(entry => entry.card));
                list.append(more);
            }
            astronomy.append(list);
        }

        const records = filter.value === 'all' || filter.value === 'eclipse' ? (data.historical_records || []) : [];
        if (records.length) {
            const sources = node('div', '', 'year-detail-eclipse-sources');
            sources.append(node('h4', '한국 사료'));
            const ordered = [...records].sort((a, b) => Number(Number(b.month) === month) - Number(Number(a.month) === month));
            for (const record of ordered) {
                const entry = node('div', '', 'year-detail-eclipse-record');
                const label = [record.month ? `음력 ${record.month}월` : '', record.title || '일식 사료'].filter(Boolean).join(' · ');
                if (record.id) {
                    const link = node('button', label, 'year-detail-source-link');
                    link.type = 'button';
                    link.addEventListener('click', () => openSideDetail(() => window.openLinkedHistoryRecord?.({
                        id:record.id, type:'source', year, month:record.month, title:record.title
                    })));
                    entry.append(link);
                } else entry.append(node('strong', label));
                const text = cleanText(record.original_content || record.content);
                const translation = cleanText(record.translation);
                if (record.source) entry.append(node('small', record.source));
                if (text) entry.append(node('p', text));
                if (translation && translation !== text) entry.append(node('p', translation));
                sources.append(entry);
            }
            astronomy.append(sources);
        } else if (!featured.length) {
            astronomy.append(node('p', naturalRecords === null ? '현상 기록을 불러오는 중…'
                : filter.value === 'all' ? '이 해에 표시할 천문·자연 현상 기록이 없습니다.'
                : '이 해에 선택한 유형의 기록이 없습니다. 아래에서 이전·다음 기록을 찾을 수 있습니다.' , 'year-detail-empty'));
        }
    }

    const monthPoint = (year, month) => (year > 0 ? year - 1 : year) * 12 + month - 1;

    async function searchPhenomenonRecords(query, signal) {
        const matches = [];
        const params = new URLSearchParams({ paged:'1', limit:'100', ...query });
        let offset = 0;
        while (true) {
            params.set('offset', String(offset));
            const page = await readJson(`/api/history/search?${params}`, signal);
            matches.push(...page.records);
            if (!page.hasMore || !page.records.length) return matches;
            offset += page.records.length;
        }
    }

    async function findMoments(kind, signal) {
        if (kind === 'eclipse') return window.eclipseLayer?.loadRecordMoments() || [];
        const category = naturalPhenomena.find(([id]) => id === kind);
        if (!category) return [];
        const [, , pattern, terms] = category;
        const queries = kind === 'flood' ? [{ phenomenon: kind }] : terms.map(q => ({ q }));
        const [pages, events] = await Promise.all([
            Promise.all(queries.map(query => searchPhenomenonRecords(query, signal))),
            window.mapYearDetailData.allEvents()
        ]);
        const filteredEvents = events.filter(event => pattern.test(cleanText(event.title || event.event_name || event.name))
            || pattern.test(cleanText(event.text || event.content || event.description)));
        return [...filteredEvents, ...pages.flat()];
    }

    async function updateFinder() {
        if (panel.hidden) return;
        const kind = filter.value;
        finderTargets = [];
        finderButtons.forEach(button => { button.disabled = true; button.removeAttribute('title'); });
        finderRequest?.abort();
        if (kind === 'all') {
            finderStatus.textContent = '이전·다음으로 찾으려면 유형을 선택하세요.';
            return;
        }
        const controller = new AbortController();
        finderRequest = controller;
        finderStatus.textContent = '기록의 연월을 찾는 중…';
        try {
            let data = finderCache.get(kind);
            if (!data) {
                const rows = await findMoments(kind, controller.signal);
                if (controller.signal.aborted) return;
                const slider = document.getElementById('combinedSlider');
                const unique = new Map();
                const byYear = new Map();
                for (const row of rows) {
                    const year = Number(row.year);
                    if (!year || !Number.isInteger(year)) continue;
                    const month = monthOf(row);
                    const point = monthPoint(year, month || 1);
                    if (point < Number(slider.min) || point > Number(slider.max)) continue;
                    if (!unique.has(point) || month) unique.set(point, { year, month, point });
                    const title = cleanText(row.event_name || row.title) || shorten(cleanText(row.text), 72);
                    if (kind === 'eclipse' || !title) continue;
                    if (!byYear.has(year)) byYear.set(year, []);
                    byYear.get(year).push({ key:String(row._id || title), record:row, title, month });
                }
                data = { moments:[...unique.values()].sort((a, b) => a.point - b.point), byYear };
                finderCache.set(kind, data);
                if (annualAstronomy) renderAstronomy();
            }
            if (controller.signal.aborted || panel.hidden || !currentTime) return;
            const { moments } = data;
            const point = monthPoint(currentTime.year, currentTime.month);
            finderTargets = [moments.findLast(moment => moment.point < point), moments.find(moment => moment.point > point)];
            finderButtons.forEach((button, index) => {
                const target = finderTargets[index];
                button.disabled = !target;
                if (target) button.title = `${target.year < 0 ? '기원전 ' : '서기 '}${Math.abs(target.year)}년${target.month ? ` ${target.month}월` : ' · 월 미상'}`;
            });
            finderStatus.textContent = moments.length
                ? (kind === 'eclipse' ? '일식 사료에 남은 연월을 기준으로 이동합니다.' : '등록된 사료의 검색어 일치 기록을 기준으로 이동합니다.')
                : '선택한 유형의 연월이 있는 기록을 찾지 못했습니다.';
        } catch {
            if (!controller.signal.aborted) finderStatus.textContent = '기록을 검색하지 못했습니다. 유형을 다시 선택해 보세요.';
        }
    }

    filter.addEventListener('change', () => {
        if (annualAstronomy) renderAstronomy();
        updateFinder();
    });
    finderButtons.forEach((button, index) => button.addEventListener('click', () => {
        const target = finderTargets[index];
        if (target) window.goToHistoricalTime(target.year, target.month || 1);
    }));

    function loadYear(year, mapData) {
        loadedYear = year;
        annualAstronomy = null;
        naturalRecords = null;
        duplicateSourceIds = new Set();
        request?.abort();
        const controller = new AbortController();
        request = controller;
        const { signal } = controller;
        for (const container of [astronomy, news]) container.replaceChildren(node('p', '불러오는 중…', 'year-detail-empty'));
        const current = () => !signal.aborted && loadedYear === year && !panel.hidden;
        readJson(`/api/eclipse?year=${year}`, signal)
            .then(data => {
                if (!current()) return;
                annualAstronomy = data;
                renderAstronomy();
            })
            .catch(() => { if (current()) renderList(astronomy, [], '천문 자료를 불러오지 못했습니다.', 3); });

        const results = Array.from({ length: 3 }, () => ({ status: 'pending' }));
        const requests = [
            () => mapData.events(year),
            () => readJson(`/api/history-by-year?year=${year}`, signal),
            () => readJson(`/api/source-records?year=${year}&limit=100`, signal)
        ];
        const settle = (index, result) => {
            if (!current()) return;
            if (index === 2 && result.status === 'fulfilled' && Array.isArray(result.value) && window.sourceRecordDuplicates) {
                const groups = window.sourceRecordDuplicates.group(result.value);
                duplicateSourceIds = new Set(groups.flatMap(group => group.duplicates.map(record => String(record._id))));
                result = { status: 'fulfilled', value: groups.map(group => group.primary) };
            }
            results[index] = result;
            renderNews(year, mapData, results);
            if (results.every(entry => entry.status !== 'pending')) {
                naturalRecords = findNaturalRecords(results);
                if (annualAstronomy) renderAstronomy();
            }
        };
        requests.forEach((load, index) => {
            Promise.resolve().then(load).then(
                value => settle(index, { status: 'fulfilled', value }),
                () => settle(index, { status: 'rejected' })
            );
        });
    }

    toggle.addEventListener('click', () => panel.hidden ? open(toggle) : close());
    menuButton.addEventListener('click', () => open(menuButton));
    panel.querySelector('.year-detail-close').addEventListener('click', close);
    panel.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    for (const button of steps) {
        button.addEventListener('click', () => window.mapYearDetailData.step(Number(button.dataset.yearStep)));
    }
    window.yearDetailPanel = {
        refresh,
        invalidateSourceRecords() {
            finderCache.clear();
            loadedYear = undefined;
            refresh();
        }
    };
    function openDefault() {
        if (mobileLayout()) return;
        if (document.body.classList.contains('app-initial-loading')) {
            const observer = new MutationObserver(() => {
                if (document.body.classList.contains('app-initial-loading')) return;
                observer.disconnect();
                if (panel.hidden && !mobileLayout()) open(null);
            });
            observer.observe(document.body, { attributes:true, attributeFilter:['class'] });
        } else open(null);
    }
    openDefault();
})();
