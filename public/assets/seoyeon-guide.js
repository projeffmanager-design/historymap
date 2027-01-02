(() => {
    'use strict';

    const portrait = '/public/assets/wang-seoyeon.webp';
    const office = '/historian-office.html';
    const cutout = '/public/assets/wang-seoyeon-cutout.webp';
    const portraitUrl = id => !id || id === 'builtin' ? cutout : `/api/seoyeon-portraits/${encodeURIComponent(id)}`;
    const storage = {
        get(key) { try { return localStorage.getItem(key); } catch { return null; } },
        set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage can be disabled */ } }
    };

    function token() {
        for (const name of ['localStorage', 'sessionStorage']) {
            try {
                const stored = window[name].getItem('token');
                if (stored) return stored;
            } catch { /* try the other storage */ }
        }
        return '';
    }

    function member() {
        try {
            const payload = JSON.parse(atob(token().split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
            return !payload.isGuest && payload.exp * 1000 > Date.now();
        } catch { return false; }
    }

    async function api(path, options = {}) {
        const headers = { Accept: 'application/json', Authorization: `Bearer ${token()}` };
        if (options.body) headers['Content-Type'] = 'application/json';
        const response = await fetch(`/api${path}`, { ...options, headers, cache: 'no-store' });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(data.message || '사관청 연결을 확인해 주세요.'), { status: response.status });
        return data;
    }

    async function loadScript() {
        try {
            const { script } = await api('/seoyeon-dialogues');
            if (Array.isArray(script?.flows)) return script;
        } catch { /* use the built-in guidance */ }
        return window.SeoyeonDialogues.fromLegacy();
    }

    function account() {
        try {
            const encoded = token().split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))));
        } catch { return {}; }
    }

    function viewerKey() {
        if (!member()) return 'guest';
        const { userId, username } = account();
        return `officer:${userId || username}`;
    }

    function recentMission(practice) {
        const key = `seoyeon-work:${viewerKey()}:${practice ? 'practice' : 'live'}`;
        try { return JSON.parse(storage.get(key)); } catch { return null; }
    }

    function rememberMission(mission, practice, completedId) {
        const key = `seoyeon-work:${viewerKey()}:${practice ? 'practice' : 'live'}`;
        if (mission) storage.set(key, JSON.stringify({ id: mission.id, dept: mission.dept }));
        else if (recentMission(practice)?.id === completedId) storage.set(key, 'null');
    }

    function titleWithoutHanja(rank) {
        return String(rank || '').replace(/\([^)]*\)/g, '').trim();
    }

    function honorific(rank) {
        const title = titleWithoutHanja(rank).replace(/^(?:[정종]\d품|수습)\s*/, '');
        return title ? `${title}님` : '사관님';
    }

    function fillTemplate(value, identity) {
        return value.replace(/\{\{\s*(사관이름|호칭|이전직급|새직급)\s*\}\}/g,
            (match, key) => identity[key] ?? match).trim();
    }

    async function showPromotionGuide(guide, { previousRank, newRank, username }) {
        const ranks = window.HistorianRanks;
        const newKey = ranks.key(newRank);
        if (!member() || ranks.level(previousRank) < 0 || ranks.level(newRank) <= ranks.level(previousRank)) return;
        const currentAccount = account();
        const userKey = currentAccount.userId || currentAccount.username || username;
        if (!userKey) return;
        const script = await loadScript();
        if (!member() || (account().userId || account().username || username) !== userKey) return;
        const promotions = script.flows.filter(flow => flow.trigger === 'promotion');
        const flow = promotions.find(item => item.promotionRank === newKey) || promotions.find(item => !item.promotionRank);
        const { promotionRankGroups } = window.SeoyeonDialogues;
        const previousKey = ranks.key(previousRank);
        const newRole = Object.keys(promotionRankGroups).find(role => promotionRankGroups[role].includes(newKey)
            && !promotionRankGroups[role].includes(previousKey));
        const roleFlow = newRole && promotions.find(item => item.promotionRank === newRole);
        if (!flow && !roleFlow) return;
        const key = `seoyeon-promotion:${userKey}:${newKey}`;
        if (Date.now() - Number(storage.get(key)) < 180_000) return;
        storage.set(key, String(Date.now()));
        const identity = {
            사관이름: username || currentAccount.username || '',
            호칭: honorific(newRank),
            이전직급: titleWithoutHanja(previousRank),
            새직급: titleWithoutHanja(newRank)
        };
        const steps = [flow, roleFlow].filter(Boolean).flatMap(item => item.steps.map(step => ({
            title: fillTemplate(step.title, identity),
            message: fillTemplate(step.message, identity),
            portrait: step.portrait || item.portrait || script.portrait,
            voice: step.voice
        })));
        guide.startWhenIdle(steps);
    }

    function whenMapReady() {
        const loadingScreen = document.getElementById('initial-loading-screen');
        if (!loadingScreen) return Promise.resolve();
        return new Promise(resolve => {
            const observer = new MutationObserver(() => {
                if (loadingScreen.isConnected) return;
                observer.disconnect();
                resolve();
            });
            observer.observe(loadingScreen.parentElement, { childList: true });
        });
    }

    function createGuide(onHelp, { stage = false, launcherVoice } = {}) {
        const ui = document.createElement('div');
        ui.className = stage ? 'sy-ui sy-stage' : 'sy-ui';
        ui.innerHTML = `
            <button type="button" class="sy-launch" aria-label="왕서연 보좌관 열기" aria-controls="sy-dialog" aria-expanded="false"><img src="${portrait}" alt="">${stage ? '<span>왕서연</span>' : ''}</button>
            <div class="sy-scrim" hidden><div class="sy-spotlight" hidden></div></div>
            <section id="sy-dialog" class="sy-card" role="dialog" aria-labelledby="sy-title" hidden>
                ${stage ? `<img class="sy-portrait" src="${cutout}" alt="">` : ''}
                <div class="sy-dialogue">
                    <button type="button" class="sy-dismiss" aria-label="왕서연 안내 닫기">×</button>
                    <div class="sy-speaker"><img src="${portrait}" alt=""><div><strong>왕서연 · 王書緣</strong><div class="sy-step"></div></div></div>
                    <h2 id="sy-title"></h2><p class="sy-message"></p>
                    <audio class="sy-voice" preload="none" hidden></audio>
                    <button type="button" class="ho-button sy-voice-retry" hidden>음성 켜기</button>
                    <div class="sy-choices" hidden></div><div class="ho-actions sy-actions"></div>
                </div>
            </section>`;
        document.body.append(ui);
        const launch = ui.querySelector('.sy-launch');
        const stagePortrait = ui.querySelector('.sy-portrait');
        stagePortrait?.addEventListener('error', () => {
            if (!stagePortrait.src.endsWith(cutout)) stagePortrait.src = cutout;
        });
        const card = ui.querySelector('.sy-card');
        const scrim = ui.querySelector('.sy-scrim');
        const spotlight = ui.querySelector('.sy-spotlight');
        const dismiss = ui.querySelector('.sy-dismiss');
        const actions = ui.querySelector('.sy-actions');
        const choices = ui.querySelector('.sy-choices');
        let audio = ui.querySelector('.sy-voice');
        const retryVoice = ui.querySelector('.sy-voice-retry');
        let voiceGeneration = 0;
        let preparedVoice;
        const voiceUrl = id => `/api/seoyeon-voices/${encodeURIComponent(id)}`;
        const launcherAudio = launcherVoice ? new Audio(launcherVoice) : null;
        if (launcherAudio) launcherAudio.preload = 'auto';

        function playVoice() {
            const generation = voiceGeneration;
            retryVoice.hidden = true;
            void audio.play().catch(error => {
                if (generation === voiceGeneration && error.name === 'NotAllowedError') retryVoice.hidden = false;
            });
        }

        function releaseVoice(player) {
            player.pause();
            if (!player.hasAttribute('src')) return;
            player.removeAttribute('src');
            player.load();
        }

        function prepareVoice(id) {
            if (preparedVoice?.id === id) return;
            if (preparedVoice) releaseVoice(preparedVoice.player);
            preparedVoice = undefined;
            if (!id || audio.getAttribute('src') === voiceUrl(id)) return;
            const player = document.createElement('audio');
            player.className = 'sy-voice';
            player.hidden = true;
            player.preload = 'auto';
            player.src = voiceUrl(id);
            player.load();
            preparedVoice = { id, player };
        }

        function setVoice(id) {
            voiceGeneration++;
            retryVoice.hidden = true;
            if (!id) {
                releaseVoice(audio);
                return;
            }
            const url = voiceUrl(id);
            if (audio.getAttribute('src') === url) {
                audio.pause();
                if (audio.readyState > 0) audio.currentTime = 0;
            } else {
                releaseVoice(audio);
                if (preparedVoice?.id === id && !preparedVoice.player.error) {
                    audio.replaceWith(preparedVoice.player);
                    audio = preparedVoice.player;
                    preparedVoice = undefined;
                } else {
                    audio.src = url;
                }
            }
            playVoice();
        }
        retryVoice.addEventListener('click', playVoice);
        let step = -1;
        let tour = null;
        let previousFocus;
        let background = [];
        let target;
        let preview;
        let frame;
        const pendingTours = [];

        function position() {
            spotlight.hidden = true;
            scrim.dataset.spotlight = 'false';
            card.style.top = '';
            card.style.bottom = '';
            card.style.removeProperty('--sy-highlight-clearance');
            if (!tour) return;
            if (preview) {
                const dialogue = card.querySelector('.sy-dialogue').getBoundingClientRect();
                const dockTop = preview.panel.getBoundingClientRect().top;
                preview.panel.style.setProperty('--sy-dock-room', `${Math.max(72, Math.floor(dialogue.top - dockTop - 12))}px`);
                if (preview.focusTarget) {
                    preview.focusTarget = false;
                    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
                }
            }
            const rect = target?.getBoundingClientRect();
            if (!rect || !rect.width || !rect.height || rect.bottom < 0 || rect.top > innerHeight) {
                if (stage) return;
                card.style.top = '12px';
                card.style.bottom = 'auto';
                return;
            }
            const clip = preview?.panel.getBoundingClientRect();
            const top = Math.max(4, rect.top - 5, clip ? clip.top - 4 : 0);
            const left = Math.max(4, rect.left - 5, clip ? clip.left - 4 : 0);
            const bottom = Math.min(innerHeight - 4, rect.bottom + 5, clip ? clip.bottom + 4 : innerHeight);
            const right = Math.min(innerWidth - 4, rect.right + 5, clip ? clip.right + 4 : innerWidth);
            if (right <= left || bottom <= top) return;
            Object.assign(spotlight.style, { top: `${top}px`, left: `${left}px`,
                width: `${right - left}px`, height: `${bottom - top}px` });
            scrim.dataset.spotlight = 'true';
            spotlight.hidden = false;
            if (stage) {
                const dialogue = ui.querySelector('.sy-dialogue').getBoundingClientRect();
                if (top > innerHeight / 2 && top < dialogue.bottom && bottom > dialogue.top
                    && left < dialogue.right && right > dialogue.left) {
                    card.style.setProperty('--sy-highlight-clearance', `${innerHeight - top + 10}px`);
                }
                return;
            }
            const height = card.offsetHeight;
            const below = innerHeight - bottom;
            card.style.bottom = 'auto';
            card.style.top = `${below >= height + 16 ? bottom + 8 : Math.max(12, top - height - 8)}px`;
        }

        function schedulePosition() {
            if (tour && !frame) frame = requestAnimationFrame(() => { frame = 0; position(); });
        }

        function clearPreview() {
            preview?.cleanup();
            preview = null;
            ui.classList.remove('sy-preview-open');
        }

        function close(complete = false) {
            if (card.hidden) return;
            const finish = tour?.finish;
            clearPreview();
            launcherAudio?.pause();
            setVoice();
            prepareVoice();
            tour = null;
            target = null;
            step = -1;
            scrim.hidden = true;
            card.hidden = true;
            card.removeAttribute('aria-modal');
            launch.setAttribute('aria-expanded', 'false');
            for (const element of background) element.inert = false;
            background = [];
            if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus.getClientRects().length) previousFocus.focus({ preventScroll: true });
            else launch.focus({ preventScroll: true });
            if (complete) finish?.();
            if (pendingTours.length) start(pendingTours.shift());
        }

        function show(config, { voiceStarted = false } = {}) {
            if (card.hidden) previousFocus = document.activeElement;
            card.hidden = false;
            if (!voiceStarted) setVoice(config.voice);
            const speaker = stagePortrait || card.querySelector('.sy-speaker img');
            const url = config.portrait || stagePortrait ? portraitUrl(config.portrait) : portrait;
            if (speaker.getAttribute('src') !== url) speaker.src = url;
            launch.setAttribute('aria-expanded', 'true');
            card.querySelector('#sy-title').textContent = config.title;
            card.querySelector('.sy-message').textContent = config.message;
            card.querySelector('.sy-step').textContent = tour ? `${step + 1} / ${tour.steps.length}` : '';
            actions.replaceChildren();
            choices.replaceChildren();
            choices.hidden = true;
            for (const action of config.actions || []) {
                const button = document.createElement(action.href ? 'a' : 'button');
                button.className = action.primary ? 'ho-button ho-primary' : 'ho-button';
                button.textContent = action.label;
                if (action.detail) {
                    button.classList.add('sy-dept-choice');
                    const detail = document.createElement('small');
                    detail.textContent = action.detail;
                    button.append(detail);
                }
                if (action.href) {
                    button.href = action.href;
                    if (tour) button.addEventListener('click', () => close(true));
                }
                else {
                    button.type = 'button';
                    button.addEventListener('click', action.run);
                }
                if (action.detail) {
                    choices.hidden = false;
                    choices.append(button);
                } else actions.append(button);
            }
            position();
            (actions.querySelector('.ho-primary') || dismiss).focus({ preventScroll: true });
        }

        function renderStep() {
            const current = tour.steps[step];
            if (step > 0 || !launcherAudio || launcherAudio.paused) {
                launcherAudio?.pause();
                setVoice(current.voice);
            }
            clearPreview();
            preview = current.openPreview?.();
            ui.classList.toggle('sy-preview-open', Boolean(preview));
            target = preview?.target || current.selector?.split(',').map(selector => document.querySelector(selector.trim()))
                .find(element => element?.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
            if (!preview && target?.getClientRects().length) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const last = step === tour.steps.length - 1;
            const controls = current.choices ? [...current.choices] : [{ label: '건너뛰기', run: () => close(true) }];
            if (step > 0) controls.push({ label: '이전', run: () => { step--; renderStep(); } });
            if (last) controls.push(...(tour.actions || []));
            const hasPrimaryLink = last && tour.actions?.some(action => action.primary && action.href);
            if (!hasPrimaryLink) {
                controls.push({ label: (last || !current.choices ? current.continueLabel : null) || (last ? '안내 마치기' : '다음'), primary: true,
                    run: () => { if (last) close(true); else { step++; renderStep(); } } });
            }
            show({ ...current, actions: controls }, { voiceStarted: true });
            prepareVoice(tour.steps.slice(step + 1).find(candidate => candidate.voice)?.voice);
            schedulePosition();
        }

        function start(steps, finish, finalActions) {
            if (tour) return;
            tour = { steps, finish, actions: finalActions };
            step = 0;
            scrim.hidden = false;
            card.setAttribute('aria-modal', 'true');
            background = [...document.body.children, ...ui.querySelectorAll('.sy-mission-panel')]
                .filter(element => element !== ui && !element.inert);
            for (const element of background) element.inert = true;
            renderStep();
        }

        launch.addEventListener('click', () => {
            if (!card.hidden) return close();
            if (launcherAudio) {
                launcherAudio.currentTime = 0;
                void launcherAudio.play().catch(() => {});
            }
            onHelp();
        });
        dismiss.addEventListener('click', () => close(Boolean(tour)));
        document.addEventListener('keydown', event => {
            if (card.hidden) return;
            if (event.key === 'Escape' && (tour || ui.contains(document.activeElement))) {
                event.preventDefault();
                close(Boolean(tour));
            }
            if (event.key === 'Tab' && tour) {
                const controls = [...card.querySelectorAll('button, a[href]')];
                const first = controls[0];
                const last = controls.at(-1);
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        });
        if (stage) {
            const timeline = [...document.querySelectorAll('#timeline-control, #timeline-container, #current-year-display')];
            const updateClearance = () => {
                const top = Math.min(innerHeight, ...timeline.filter(element =>
                    element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden'
                ).map(element => element.getBoundingClientRect().top));
                ui.style.setProperty('--sy-timeline-clearance', `${Math.max(0, Math.ceil(innerHeight - top + 12))}px`);
                schedulePosition();
            };
            const observer = new ResizeObserver(updateClearance);
            timeline.forEach(element => observer.observe(element));
            const layoutObserver = new MutationObserver(updateClearance);
            for (const element of [document.documentElement, document.body, ...timeline]) {
                layoutObserver.observe(element, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
            }
            window.addEventListener('resize', updateClearance);
            updateClearance();
        }
        window.addEventListener('resize', schedulePosition);
        document.addEventListener('scroll', schedulePosition, true);
        const startWhenIdle = steps => {
            if (tour) pendingTours.push(steps);
            else start(steps);
        };
        return { show, close, start, startWhenIdle, prepareVoice, setLauncherPortrait(id) {
            const image = launch.querySelector('img');
            image.onerror = () => { if (!image.src.endsWith(portrait)) image.src = portrait; };
            image.src = id && id !== 'builtin' ? portraitUrl(id) : portrait;
        } };
    }

    function mapGuide() {
        const targetSelectors = {
            search: '#topbarSearchInput, #mobile-search-icon-btn',
            timeline: '#timeline-control, #timelineJumpCurrent, #mobile-year-controls',
            history: '#map-history-panel-header, #history-record-topbar-btn',
            office: '#historian-office-link',
            basemap: '#map-tile-toggle-group, #mobile-tile-layer-control'
        };

        function dock(panel, target = panel, { kind = 'panel', cleanup } = {}) {
            if (!panel) return null;
            const originalParent = panel.parentNode;
            const nextSibling = panel.nextSibling;
            const wasInert = panel.inert;
            const scrollTop = panel.scrollTop;
            const previousDisplay = panel.style.getPropertyValue('display');
            const previousDisplayPriority = panel.style.getPropertyPriority('display');
            if (originalParent !== document.body) document.body.append(panel);
            panel.dataset.syTourDock = kind;
            panel.style.setProperty('display', ['history', 'resources', 'panel'].includes(kind) ? 'flex' : 'block', 'important');
            panel.inert = true;
            return {
                panel, target: target || panel, focusTarget: true,
                cleanup() {
                    delete panel.dataset.syTourDock;
                    panel.style.setProperty('display', previousDisplay, previousDisplayPriority);
                    panel.style.removeProperty('--sy-dock-room');
                    panel.inert = wasInert;
                    panel.scrollTop = scrollTop;
                    if (originalParent !== document.body && originalParent) {
                        originalParent.insertBefore(panel, nextSibling?.parentNode === originalParent ? nextSibling : null);
                    }
                    cleanup?.();
                }
            };
        }

        function menuPreview(selector, controls = [], group = false) {
            const panel = document.getElementById('hamburger-menu-panel');
            if (!panel) return null;
            const target = panel.querySelector(selector);
            if (!target?.getClientRects().length && target?.closest('[hidden]')) return null;
            const opened = controls.map(id => document.getElementById(id)?.closest('details')).filter(node => node && !node.open);
            opened.forEach(node => { node.open = true; });
            return dock(panel, group ? target?.closest('details') || target : target,
                { kind: 'menu', cleanup() { opened.forEach(node => { node.open = false; }); } });
        }

        function reviewPreview() {
            if (!member()) return null;
            const panel = document.createElement('aside');
            panel.className = 'sy-review-preview';
            const title = document.createElement('h2');
            title.textContent = '사관 제출·검토함';
            const frame = document.createElement('iframe');
            frame.title = '사관 제출·검토함 미리보기';
            frame.src = '/ranking.html?tab=contributions';
            frame.tabIndex = -1;
            panel.append(title, frame);
            document.body.append(panel);
            return dock(panel, panel, { kind: 'review', cleanup: () => panel.remove() });
        }

        function mapPreview(id) {
            const panelById = name => document.getElementById(name);
            switch (id) {
            case 'search':
                if (panelById('topbarSearchInput')?.getClientRects().length) return null;
                return dock(panelById('mobile-search-overlay'), panelById('mobileSearchInput'), { kind: 'search' });
            case 'menu':
                return menuPreview('#site-intro-heading, .hm-header');
            case 'ancientMaps':
                return menuPreview('#menu-ancient-maps-list');
            case 'layers':
                return menuPreview('#menu-layer-city', ['menu-layer-city', 'menu-layer-ethnic-label'], true);
            case 'evidence':
                return menuPreview('#menu-layer-natural', ['menu-layer-natural', 'menu-layer-event'], true);
            case 'territory':
                return menuPreview('#menu-territory-view', ['menu-layer-territory']);
            case 'history': {
                const panel = panelById('map-history-panel');
                if (!panel) return null;
                if (!panel.getClientRects().length) window.populateTourHistoryPanel?.();
                return dock(panel, panel, { kind: 'history' });
            }
            case 'resources':
                return dock(panelById('resource-layer-bar'), null, { kind: 'resources' });
            case 'country': {
                const close = window.openTourCountryPanel?.();
                return close ? dock(panelById('country-detail-panel'), null, { cleanup: close }) : menuPreview('#menu-country-select');
            }
            case 'place': {
                const close = window.openTourPlacePanel?.();
                return close
                    ? dock(panelById('object-detail-panel'), null, { kind: 'place', cleanup: close })
                    : menuPreview('#menu-layer-city', ['menu-layer-city']);
            }
            case 'office':
                return member() ? menuPreview('#menu-historical-record') : null;
            case 'review':
                return reviewPreview();
            default:
                return null;
            }
        }

        async function salutation(isOfficer) {
            if (!isOfficer) return { 사관이름: '서긍', 호칭: '님' };
            try {
                const { username, rank } = await api('/officers/me');
                return { 사관이름: username || '', 호칭: honorific(rank) };
            } catch { return { 사관이름: account().username || '', 호칭: '사관님' }; }
        }

        const guestActions = [
            { label: '사관청 둘러보기', run: () => openResearch() },
            { label: '사관으로 임관하기', href: '/register.html' }
        ];
        let missionPanel;
        let frame;
        let requestedDept;
        let panelOwner;
        let activeInFrame;
        let previousFocus;
        let openingResearch = false;
        let shortcutsRequest = 0;
        let workRequest = 0;
        let workPanel;
        let workFrame;
        let workOwner;
        let workTrigger;
        const shortcuts = document.createElement('nav');
        shortcuts.className = 'sy-mission-shortcuts';
        shortcuts.setAttribute('aria-label', '사관청 업무');
        shortcuts.innerHTML = `
            <ul class="sy-work-queue">
                <li hidden><a data-work="review" href="/ranking.html?tab=contributions&amp;work=review">검토할 업무 <span class="sy-work-count"></span></a></li>
                <li hidden><a data-work="approval" href="/ranking.html?tab=contributions&amp;work=approval">승인할 업무 <span class="sy-work-count"></span></a></li>
            </ul>
            <div class="sy-research-shortcuts" hidden><h2>진행중인 업무</h2><ul></ul></div>`;
        shortcuts.hidden = true;
        const researchShortcuts = shortcuts.querySelector('.sy-research-shortcuts');
        const shortcutList = researchShortcuts.querySelector('ul');
        const queueLinks = [...shortcuts.querySelectorAll('[data-work]')];
        for (const link of queueLinks) {
            link.prepend(makeWorkIcon());
            link.addEventListener('click', event => {
                if (event.defaultPrevented || event.button !== 0
                    || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                openWorkPanel(link);
            });
        }

        function makeWorkIcon() {
            const image = new Image(28, 28);
            image.src = '/public/assets/historian-office-scroll.webp?v=2';
            image.alt = '';
            return image;
        }
        let cancelLocationPick;
        let pinCleanup;
        let pinRequest = 0;

        function closeWorkPanel(restoreFocus = true) {
            if (!workPanel || workPanel.hidden) return;
            workPanel.hidden = true;
            workTrigger?.setAttribute('aria-expanded', 'false');
            if (restoreFocus) {
                if (workPanel.dataset.mode === 'opinions' && missionPanel) {
                    missionPanel.hidden = false;
                    frame.contentDocument?.getElementById('ho-person-opinions')?.focus({ preventScroll: true });
                } else {
                    (workTrigger?.parentElement.hidden ? shortcuts.nextElementSibling : workTrigger)?.focus({ preventScroll: true });
                    void refreshWorkShortcuts();
                }
            }
        }

        function openWorkPanel(link, { opinions = false } = {}) {
            if (!member() || (!opinions && link.parentElement.hidden)) return;
            closeMission(false);
            cancelLocationPick?.(false);
            guide.close(true);
            if (!workPanel) {
                workOwner = viewerKey();
                workPanel = document.createElement('aside');
                workPanel.id = 'sy-work-panel';
                workPanel.className = 'sy-mission-panel sy-work-panel';
                workPanel.setAttribute('aria-labelledby', 'sy-work-panel-title');
                workPanel.innerHTML = `
                    <header class="sy-mission-panel-bar">
                        <h2 id="sy-work-panel-title"></h2>
                        <button type="button" class="ho-button" data-close-work>지도로 돌아가기</button>
                    </header>
                    <iframe title="사관청 검토·승인 목록"></iframe>`;
                workFrame = workPanel.querySelector('iframe');
                const close = workPanel.querySelector('[data-close-work]');
                close.addEventListener('click', () => closeWorkPanel());
                workPanel.addEventListener('keydown', event => { if (event.key === 'Escape') closeWorkPanel(); });
                document.querySelector('.sy-stage').append(workPanel);
            }
            workTrigger?.setAttribute('aria-expanded', 'false');
            workTrigger = link;
            link?.setAttribute('aria-controls', workPanel.id);
            link?.setAttribute('aria-expanded', 'true');
            workPanel.dataset.mode = opinions ? 'opinions' : link.dataset.work;
            const title = opinions ? '열전과 · 인물 사관의견'
                : link.dataset.work === 'review' ? '사관청 · 검토할 업무' : '사관청 · 승인할 업무';
            workPanel.querySelector('h2').textContent = title;
            workPanel.querySelector('[data-close-work]').textContent = opinions ? '연구 안건으로 돌아가기' : '지도로 돌아가기';
            workFrame.title = title;
            const url = new URL(opinions ? '/ranking.html?tab=hero-ranking&view=opinions' : link.href, location.origin);
            url.searchParams.set('embed', 'map');
            if (workFrame.src !== url.href) workFrame.src = url.href;
            else if (!opinions && workPanel.hidden) workFrame.contentWindow?.postMessage({ type: 'historian-work:refresh' }, location.origin);
            workPanel.hidden = false;
            workPanel.querySelector('[data-close-work]').focus({ preventScroll: true });
        }

        function closeMission(restoreFocus = true) {
            if (!missionPanel || missionPanel.hidden) return;
            const hadFocus = missionPanel.contains(document.activeElement);
            missionPanel.hidden = true;
            delete missionPanel.dataset.articleComparison;
            if (restoreFocus && hadFocus && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
        }

        function resetForAccount() {
            if (!missionPanel || panelOwner === viewerKey()) return;
            cancelLocationPick?.(false);
            closeMission(false);
            missionPanel.remove();
            missionPanel = frame = activeInFrame = null;
        }

        function openMission(dept) {
            resetForAccount();
            closeWorkPanel(false);
            cancelLocationPick?.(false);
            guide.close(true);
            if (!missionPanel || missionPanel.hidden) previousFocus = document.activeElement;
            requestedDept = dept;
            const sendDepartment = () => {
                if (requestedDept) frame.contentWindow?.postMessage(
                    { type: 'historian-office:select-department', dept: requestedDept }, location.origin
                );
            };

            if (!missionPanel) {
                panelOwner = viewerKey();
                missionPanel = document.createElement('aside');
                missionPanel.className = 'sy-mission-panel';
                missionPanel.setAttribute('aria-labelledby', 'sy-mission-panel-title');
                missionPanel.innerHTML = `
                    <header class="sy-mission-panel-bar">
                        <h2 id="sy-mission-panel-title">사관청 · 연구 안건</h2>
                        <div class="ho-actions">
                            <button type="button" class="ho-button" data-close-office>지도로 돌아가기</button>
                            <button type="button" class="ho-button" data-office-guide>지도 안내</button>
                        </div>
                    </header>
                    <iframe title="사관청 연구 안건과 제출 양식"></iframe>`;
                frame = missionPanel.querySelector('iframe');
                frame.addEventListener('load', sendDepartment);
                const params = new URLSearchParams({ embed: 'map' });
                if (dept) params.set('dept', dept);
                frame.src = `${office}?${params}`;
                missionPanel.querySelector('[data-close-office]').addEventListener('click', () => closeMission());
                missionPanel.querySelector('[data-office-guide]').addEventListener('click', async () => {
                    closeMission(false);
                    if (!member()) return startGuest();
                    const script = await loadScript();
                    const tour = script.flows.find(flow => flow.trigger === 'officerMap');
                    if (tour) void playFlow(script, tour, true);
                });
                document.querySelector('.sy-stage').append(missionPanel);
            } else sendDepartment();
            missionPanel.hidden = false;
            missionPanel.querySelector('[data-close-office]').focus({ preventScroll: true });
        }

        function updateShortcutVisibility() {
            researchShortcuts.hidden = shortcutList.childElementCount === 0;
            shortcuts.hidden = researchShortcuts.hidden && queueLinks.every(link => link.parentElement.hidden);
        }

        function clearMissionShortcuts() {
            shortcutList.replaceChildren();
            updateShortcutVisibility();
        }

        function setWorkCounts(counts = {}) {
            for (const link of queueLinks) {
                const count = counts[link.dataset.work];
                link.parentElement.hidden = !Number.isInteger(count);
                link.querySelector('.sy-work-count').textContent = Number.isInteger(count) ? `(${count.toLocaleString('ko-KR')})` : '';
            }
            updateShortcutVisibility();
        }

        async function refreshWorkShortcuts() {
            const request = ++workRequest;
            if (!member()) return setWorkCounts();
            const owner = viewerKey();
            try {
                const counts = await api('/officers/me/work');
                if (request === workRequest && owner === viewerKey()) setWorkCounts(counts);
            } catch (error) {
                if (request === workRequest && owner === viewerKey() && [401, 403].includes(error.status)) setWorkCounts();
            }
        }

        async function refreshMissionShortcuts() {
            const request = ++shortcutsRequest;
            if (!member()) return clearMissionShortcuts();
            const owner = viewerKey();
            try {
                const [{ missions }, { departments }] = await Promise.all([
                    api('/missions/active'), import('/assets/historian-mission-catalog.js?v=2')
                ]);
                if (request !== shortcutsRequest || owner !== viewerKey()) return;
                const inProgress = new Set(missions.map(mission => mission.dept));
                const depts = Object.keys(departments).filter(dept => inProgress.has(dept));
                if (depts.join() === Array.from(shortcutList.querySelectorAll('button'), button => button.dataset.dept).join()) return;
                const focusedDept = shortcuts.contains(document.activeElement) ? document.activeElement.dataset.dept : null;
                const buttons = depts.map(dept => {
                    const label = departments[dept].office.replace('/', '');
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.dataset.dept = dept;
                    button.setAttribute('aria-label', `${label} 진행 중인 안건 열기`);
                    button.append(makeWorkIcon(), `${label} 연구`);
                    button.addEventListener('click', () => openMission(dept));
                    return button;
                });
                shortcutList.replaceChildren(...buttons.map(button => {
                    const item = document.createElement('li');
                    item.append(button);
                    return item;
                }));
                updateShortcutVisibility();
                if (focusedDept) (buttons.find(button => button.dataset.dept === focusedDept)
                    || shortcuts.nextElementSibling).focus({ preventScroll: true });
            } catch (error) {
                if (request === shortcutsRequest && owner === viewerKey() && [401, 403].includes(error.status)) {
                    clearMissionShortcuts();
                }
            }
        }

        async function openResearch() {
            if (openingResearch) return;
            closeWorkPanel(false);
            resetForAccount();
            const owner = viewerKey();
            if (activeInFrame || (missionPanel && !missionPanel.hidden)) return openMission();
            if (!member()) return openMission(recentMission(true)?.dept);

            openingResearch = true;
            try {
                const { missions } = await api('/missions/active');
                if (owner !== viewerKey()) return;
                const recent = recentMission(false);
                const active = missions.find(mission => mission.id === recent?.id) || missions[0];
                if (active) return openMission(active.dept);
                await startOfficer();
            } catch {
                if (owner === viewerKey()) await startOfficer();
            } finally { openingResearch = false; }
        }

        function pickMissionLocation(id) {
            if (id !== activeInFrame?.id || missionPanel.hidden) return;
            const globe = window._is3dMode && window.mlMap3d;
            const surface = globe ? globe.getCanvas() : window.map?.getContainer();
            if (!surface || window._globeLocationPickActive || window._contributionLocationPickActive) return;

            const notice = document.createElement('div');
            notice.className = 'sy-mission-location-pick';
            notice.setAttribute('role', 'group');
            notice.setAttribute('aria-label', '임무 위치 선택');
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'ho-button';
            cancel.textContent = '위치 선택 취소';
            notice.append('지도에서 연구 위치를 선택해 주세요.', cancel);
            closeMission(false);
            document.querySelector('.sy-stage').append(notice);
            const previousCursor = surface.style.cursor;
            surface.style.cursor = 'crosshair';
            if (globe) window._globeLocationPickActive = 'historian-mission-coordinate';
            cancelLocationPick = (reopen = true) => {
                if (window._globeLocationPickActive === 'historian-mission-coordinate') window._globeLocationPickActive = false;
                delete window._completeHistorianMissionLocationPick;
                surface.style.cursor = previousCursor;
                notice.remove();
                window.removeEventListener('keydown', onEscape, true);
                cancelLocationPick = null;
                if (reopen) openMission();
            };
            function onEscape(event) {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopImmediatePropagation();
                cancelLocationPick();
            }
            window._completeHistorianMissionLocationPick = point => {
                const lat = Number(point.lat.toFixed(6));
                const lng = Number((((point.lng + 180) % 360 + 360) % 360 - 180).toFixed(6));
                cancelLocationPick();
                frame.contentWindow?.postMessage({ type: 'historian-office:location-selected', id, lat, lng }, location.origin);
            };
            cancel.addEventListener('click', () => cancelLocationPick());
            window.addEventListener('keydown', onEscape, true);
            cancel.focus({ preventScroll: true });
        }

        function validArticle(id, type) {
            return typeof id === 'string' && /^[a-f\d]{24}$/i.test(id) && ['source', 'history'].includes(type);
        }

        async function openMissionArticle(id, type, comparisonPanel = null) {
            try {
                const route = type === 'source' ? '/source-records/' : '/history/';
                const [article] = await Promise.all([api(route + encodeURIComponent(id)), whenMapReady()]);
                if (!window.openLinkedHistoryRecord) throw new Error('역사 기록을 아직 열 수 없습니다.');
                if (comparisonPanel && !comparisonPanel.hidden) comparisonPanel.dataset.articleComparison = '';
                guide.close();
                await window.openLinkedHistoryRecord({ id, type, year:article.year, month:article.month,
                    title:article.event_name || article.title });
            } catch (error) {
                if (comparisonPanel) delete comparisonPanel.dataset.articleComparison;
                guide.show({ title:'해당 기사를 열 수 없습니다', message:error.message,
                    actions:[{ label:'다시 시도', run:() => openMissionArticle(id, type, comparisonPanel), primary:true }] });
            }
        }

        async function focusSubmission(id) {
            const request = ++pinRequest;
            pinCleanup?.();
            pinCleanup = null;
            try {
                const cleanup = await showPendingPin(id, () => request === pinRequest);
                if (request === pinRequest) pinCleanup = cleanup;
                else cleanup?.();
            } catch (error) {
                if (request !== pinRequest) return;
                guide.show({ title: '검수 핀을 열 수 없습니다', message: error.message,
                    actions: [{ label: '사관청으로 돌아가기', run: openResearch, primary: true }] });
            }
        }

        window.addEventListener('message', event => {
            if (event.origin !== location.origin) return;
            if (workFrame && event.source === workFrame.contentWindow && workOwner === viewerKey()) {
                if (event.data?.type === 'contributionReviewed') void refreshWorkShortcuts();
                return;
            }
            if (event.source !== frame?.contentWindow || panelOwner !== viewerKey()) return;
            if (event.data?.type === 'historian-office:mission-state') {
                activeInFrame = event.data.mission || null;
                refreshShortcuts();
            } else if (event.data?.type === 'historian-office:person-opinions' && !missionPanel.hidden) {
                openWorkPanel(null, { opinions: true });
            } else if (event.data?.type === 'historian-office:open-article'
                && !missionPanel.hidden && validArticle(event.data.id, event.data.articleType)) {
                void openMissionArticle(event.data.id, event.data.articleType, missionPanel);
            } else if (event.data?.type === 'historian-office:pick-location') {
                pickMissionLocation(event.data.id);
            } else if (event.data?.type === 'historian-office:show-pin' && /^[a-f\d]{24}$/i.test(event.data.id)) {
                closeMission(false);
                void focusSubmission(event.data.id);
            }
        });
        function onAccountChange() {
            resetForAccount();
            if (workPanel && workOwner !== viewerKey()) {
                closeWorkPanel(false);
                workPanel.remove();
                workPanel = workFrame = workTrigger = null;
            }
            clearMissionShortcuts();
            setWorkCounts();
            refreshShortcuts();
        }
        function refreshShortcuts() {
            void refreshMissionShortcuts();
            void refreshWorkShortcuts();
        }
        window.addEventListener('codex:auth-changed', onAccountChange);
        window.addEventListener('storage', event => { if (event.key === 'token') onAccountChange(); });
        window.addEventListener('focus', refreshShortcuts);
        window.addEventListener('pageshow', event => { if (event.persisted) refreshShortcuts(); });

        function openLibrary(script, isOfficer) {
            const manual = script.flows.filter(flow => flow.trigger === 'manual');
            guide.close();
            guide.start([{
                title: '다른 안내를 살펴볼까요?', message: '보고 싶은 안내를 골라 주세요.',
                portrait: script.portrait,
                choices: manual.map(flow => ({
                    label: flow.name, run: () => playFlow(script, flow, isOfficer, { library: false })
                })),
                continueLabel: '지도 계속 보기'
            }]);
        }

        async function playFlow(script, flow, isOfficer, { steps = flow.steps, finish, library = true } = {}) {
            const hasDepartments = isOfficer && steps.some(step => step.kind === 'department');
            const [identity, catalog] = await Promise.all([
                salutation(isOfficer),
                hasDepartments ? import('/assets/historian-mission-catalog.js?v=2') : null
            ]);
            if (isOfficer !== member()) return;
            const choices = catalog ? Object.entries(catalog.departments).map(([dept, item]) => ({
                label: `${item.office} · ${item.label}`, detail: item.task, run: () => openMission(dept)
            })) : [];
            const cards = steps.map((step, index) => ({
                title: fillTemplate(step.title, identity), message: fillTemplate(step.message, identity),
                portrait: step.portrait || flow.portrait || script.portrait,
                voice: step.voice,
                selector: targetSelectors[step.target],
                openPreview: () => mapPreview(step.target),
                ...(step.kind === 'department' && choices.length ? { choices, continueLabel: '지도 계속 보기' }
                    : steps[index + 1]?.kind === 'department' && hasDepartments ? { continueLabel: '직무 고르기' } : {})
            }));
            const actions = isOfficer ? [] : guestActions.map(action =>
                flow.trigger === 'guest' && action.href === '/register.html' ? { ...action, primary: true } : action
            );
            if (isOfficer && flow.trigger === 'officerMap') actions.push({ label: '연구 부서 선택', run: () => startOfficer() });
            const mapTour = script.flows.find(item => item.trigger === 'officerMap');
            if (isOfficer && flow.trigger === 'officerWelcome') {
                if (mapTour) actions.push({ label: mapTour.name, run: () => playFlow(script, mapTour, true) });
                if (steps.length < flow.steps.length || !script.flows.includes(flow)
                    && script.flows.some(item => item.trigger === 'officerWelcome')) {
                    actions.push({ label: '사관 환영 다시 보기', run: () => startOfficer(true) });
                }
            }
            if (library && script.flows.some(item => item.trigger === 'manual')) {
                actions.push({ label: '다른 안내', run: () => openLibrary(script, isOfficer) });
            }
            guide.close();
            guide.setLauncherPortrait(script.portrait);
            guide.start(cards, finish, actions);
        }

        async function startGuest(automatic = false, entryScript) {
            const script = entryScript || await loadScript();
            if (member() || (automatic && document.getElementById('map-inline-login-form'))) return;
            const guest = script.flows.find(flow => flow.trigger === 'guest');
            if (guest) return playFlow(script, guest, false);
            if (automatic) return;
            if (script.flows.some(flow => flow.trigger === 'manual')) openLibrary(script, false);
            else guide.show({ title: '왕서연', message: '고려만리지도에 오신 것을 환영합니다.', actions: guestActions });
        }

        async function startOfficer(firstLogin = false) {
            try {
                const script = await loadScript();
                const welcome = script.flows.find(flow => flow.trigger === 'officerWelcome');
                if (firstLogin) {
                    if (welcome) await playFlow(script, welcome, true);
                    return;
                }
                const choice = welcome?.steps.find(step => step.kind === 'department');
                if (choice) await playFlow(script, welcome, true, { steps: [choice] });
                else {
                    const menu = choice || { title: '연구 부서 선택', message: '조사할 부서를 선택해 주세요.', kind: 'department' };
                    await playFlow(script, { trigger: 'officerWelcome', steps: [menu], portrait: welcome?.portrait }, true);
                }
            } catch (error) {
                console.warn('왕서연 부서 안내를 열 수 없습니다:', error);
                guide.show({ title: '사관청', message: '지금은 부서 목록을 불러올 수 없어요.',
                    actions: [{ label: '사관청 열기', href: office, primary: true }] });
            }
        }

        const guide = createGuide(() => void openResearch(), {
            stage: true, launcherVoice: '/public/assets/seoyeon-launcher.mp3'
        });
        document.querySelector('.sy-stage .sy-launch').before(shortcuts);
        refreshShortcuts();
        const entryQuery = new URLSearchParams(location.search);
        const submissionId = entryQuery.get('pendingMission');
        const articleId = entryQuery.get('articleId');
        const articleType = entryQuery.get('articleType');
        const directArticle = validArticle(articleId, articleType);
        const startupScript = loadScript().then(script => {
            guide.setLauncherPortrait(script.portrait);
            if (!submissionId && !directArticle && !member()) {
                const guest = script.flows.find(flow => flow.trigger === 'guest');
                guide.prepareVoice(guest?.steps.find(step => step.voice)?.voice);
            }
            return script;
        });
        window.addEventListener('koreamanri:historian-promoted', event => {
            void refreshWorkShortcuts();
            void whenMapReady().then(() => showPromotionGuide(guide, event.detail));
        });
        document.querySelector('#historian-office-link')?.addEventListener('click', event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            void openResearch();
        });

        const welcome = document.querySelector('#firstLoginWelcome');
        welcome?.addEventListener('close', () => {
            if (welcome.dataset.shown !== 'true' || !member()) return;
            startOfficer(true);
        });

        if (directArticle) {
            void openMissionArticle(articleId, articleType);
        } else if (submissionId) {
            void focusSubmission(submissionId);
        } else {
            void Promise.all([whenMapReady(), startupScript]).then(([, script]) => {
                if (!member() && !document.getElementById('map-inline-login-form')) void startGuest(true, script);
                else guide.prepareVoice();
            });
        }
    }

    async function showPendingPin(id, isCurrent) {
        const feature = await api(`/missions/submissions/${encodeURIComponent(id)}/pin`);
        const coordinates = feature.geometry.coordinates;
        const [lng, lat] = coordinates;
        const timeout = Date.now() + 12_000;
        while (!window.map && Date.now() < timeout) await new Promise(resolve => setTimeout(resolve, 150));
        if (!isCurrent()) return;
        if (!window.map) throw new Error('지도가 아직 준비되지 않았습니다. 잠시 뒤 다시 열어 주세요.');
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let activeMap;
        let pin;

        function renderPin(focus = false) {
            const globe = window._is3dMode ? window.mlMap3d : null;
            const map = globe || window.map;
            if (map === activeMap) return;
            pin?.remove();
            activeMap = map;

            const marker = document.createElement(globe ? 'button' : 'div');
            marker.className = 'sy-pin';
            if (globe) marker.type = 'button';
            marker.setAttribute('aria-label', `검수 대기 위치: ${feature.properties.title}`);
            marker.innerHTML = '<svg viewBox="0 0 24 30" aria-hidden="true"><path fill="currentColor" stroke="#f3d28b" d="M12 29C9 24 1 18 1 12a11 11 0 0 1 22 0c0 6-8 12-11 17Z"/><circle cx="12" cy="12" r="4" fill="#fff1cf"/></svg>';
            const content = document.createElement('div');
            content.className = 'sy-pin-popup';
            const name = document.createElement('strong');
            name.textContent = feature.properties.title;
            const status = document.createElement('small');
            status.textContent = '검수 대기 · 내 제안 좌표';
            content.append(name, status);
            const zoom = Math.max(6, map.getZoom());

            if (globe) {
                const popup = new window.maplibregl.Popup({ offset: 26 }).setDOMContent(content);
                pin = new window.maplibregl.Marker({ element: marker, anchor: 'bottom' })
                    .setLngLat(coordinates).setPopup(popup).addTo(globe);
                if (focus) {
                    globe.easeTo({ center: coordinates, zoom, duration: reducedMotion ? 0 : 850 });
                    pin.togglePopup();
                }
            } else {
                const icon = window.L.divIcon({ className: 'sy-pin-leaflet', html: marker,
                    iconSize: [24, 30], iconAnchor: [12, 30], popupAnchor: [0, -30] });
                pin = window.L.marker([lat, lng], { icon, title: marker.getAttribute('aria-label'), zIndexOffset: 9000 })
                    .addTo(map).bindPopup(content);
                if (focus) {
                    map.setView([lat, lng], zoom, { animate: !reducedMotion });
                    pin.openPopup();
                }
            }
        }

        renderPin(true);
        const onEngineChange = () => renderPin();
        window.addEventListener('koreamanri:map-engine-changed', onEngineChange);
        return () => {
            window.removeEventListener('koreamanri:map-engine-changed', onEngineChange);
            pin?.remove();
        };

    }

    window.SeoyeonGuide = { createGuide, storage, member, api, whenMapReady, showPromotionGuide, rememberMission, recentMission };
    if (document.querySelector('#map') && !document.body.classList.contains('ho-page')) mapGuide();
})();
