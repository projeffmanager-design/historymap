import { departments, practiceMissions, practiceReward, sampleAnswer } from './historian-mission-catalog.js?v=2';

const { api, member, storage, createGuide, showPromotionGuide, rememberMission, recentMission } = window.SeoyeonGuide;
const element = id => document.getElementById(`ho-${id}`);
const form = element('form');
const fields = form.elements;
const demoKey = 'historian-office-practice-v1';
const drafts = new Map();
const params = new URLSearchParams(location.search);
const embedded = params.get('embed') === 'map' && window.parent !== window;
const isPractice = !member();
const initialDept = params.get('dept') || recentMission(isPractice)?.dept;
document.body.classList.toggle('ho-embedded', embedded);
let requestedDept;
const state = {
    dept: Object.hasOwn(departments, initialDept) ? initialDept : 'places', practice: isPractice, mission: null, busy: false, book: undefined
};
let practice;
try { practice = JSON.parse(storage.get(demoKey)) || {}; } catch { practice = {}; }
const practiceRanks = [...window.HistorianRanks.automaticRanks].reverse();
const isPlaceLink = () => state.dept === 'places' && !state.practice && fields.placeAction.value === 'link';
const usesMarkerForm = () => ['places', 'campaigns'].includes(state.dept) && !isPlaceLink();
const labels = { pending: '검수 대기', reviewed: '1차 검토 완료', approved: '승인 완료', rejected: '반려' };

const guide = createGuide(() => {
    const dept = departments[state.dept];
    guide.show({
        title: state.mission ? `${dept.label} 안건을 살펴볼까요?` : '어떤 사료를 연구할까요?',
        message: state.mission ? dept.tip : '연구 부서를 고르면 제가 제출에 필요한 자료와 조사 방법을 안내해 드릴게요.',
        actions: [{ label: '튜토리얼 다시 보기', primary: true, run: startTour }]
    });
});

const tourSteps = [
    { selector: '#ho-departments', title: '부서부터 골라 주세요', message: '지명, 인물, 사서, 천문·기상, 강역·전역 중 조사하고 싶은 부서를 선택해 주세요.' },
    { selector: '#ho-scroll', title: '안건의 두루마리를 펼쳐요', message: '원문과 출처를 먼저 확인하세요. 수락 전에는 후보를 자유롭게 볼 수 있어요. 편찬과에서는 번역할 사서도 고를 수 있습니다.' },
    { selector: '#ho-form-panel', title: '조사 결과를 남겨 주세요', message: '안건을 확인하고 임무를 수락한 뒤, 근거를 갖춰 제출하면 검수함에 임시 등록돼요. 서긍으로 둘러볼 때는 모범 답안으로 제출을 연습할 수 있어요.' },
    { selector: '#ho-officer', title: '공적으로 다음 품계에 올라요', message: '안건을 접수할 때마다 공적이 쌓여요. 직급표에서 다음 품계와 재상급 임명 기준도 볼 수 있습니다.' }
];

function startTour(afterDepartmentChoice = false) {
    guide.start(afterDepartmentChoice === true ? tourSteps.slice(1) : tourSteps, async () => {
        if (state.practice) {
            storage.set('seoyeon-practice-guide-v1', 'yes');
            return;
        }
        if (!state.officer) return;
        try {
            await api('/officers/me/tutorial', { method: 'PUT' });
            state.officer.tutorialCompleted = true;
        } catch (error) { status(`안내 완료를 저장하지 못했습니다. ${error.message}`, true); }
    });
}

function status(text = '', error = false) {
    element('status').textContent = text;
    element('status').dataset.error = error;
}

function renderProfile() {
    const practicePoints = practice.points || 0;
    const next = practiceRanks.find(tier => tier.points > practicePoints);
    const profile = state.practice ? {
        points: practicePoints, rank: window.HistorianRanks.positionForScore(practicePoints),
        promotion: next ? { points:next.points, rank:next.grade + ' ' + next.name } : null
    } : state.officer;
    if (!profile) return;
    const { promotion, points, rank, appointment, designatedPosition } = profile;
    const formattedPoints = points.toLocaleString('ko-KR');
    element('rank').dataset.position = rank;
    element('rank').replaceChildren(window.HistorianRanks.render(rank));
    element('points').textContent = state.practice
        ? `연습 ${formattedPoints}P (실제 공적 미반영)` : `${formattedPoints}P`;
    element('progress').hidden = !promotion;
    if (promotion) {
        element('progress').max = promotion.points;
        element('progress').value = points;
    }
    element('next').textContent = promotion ? `${points.toLocaleString('ko-KR')} / ${promotion.points.toLocaleString('ko-KR')}P → ${promotion.rank}`
        : appointment ? `재상급 임명 자격 ${appointment.minimum.toLocaleString('ko-KR')}P부터` : designatedPosition ? '관리자 지정 직급' : '재상급 임명';
}

function updateControls() {
    const mission = state.mission;
    for (const button of element('departments').querySelectorAll('button')) {
        button.disabled = state.busy;
        button.setAttribute('aria-pressed', String(button.dataset.dept === state.dept));
    }
    const done = Boolean(state.submitted);
    const accepted = Boolean(mission?.acceptedAt);
    element('accept').hidden = !mission || done || accepted;
    element('accept').disabled = state.busy;
    for (const control of Array.from(fields)) control.disabled = state.busy || !mission || done || !accepted || (control.name && Boolean(control.closest('[hidden]')));
    const practiceExhausted = state.practice && mission?.index + 1 >= practiceMissions[state.dept].length;
    for (const button of element('place-results').querySelectorAll('button')) button.disabled = state.busy || done || !accepted;
    const metered = accepted && !state.practice && !done;
    const canReplace = !metered || state.rerolls?.remaining > 0;
    element('reroll').disabled = state.busy || !mission || done || !canReplace || practiceExhausted;
    element('reroll').textContent = accepted ? '수락한 안건 바꾸기' : '다른 후보 보기';
    element('book').disabled = state.busy || (!canReplace && Boolean(mission));
    element('rerolls').textContent = metered && state.rerolls
        ? `수락한 안건 교체 ${state.rerolls.remaining} / ${state.rerolls.limit}회 남음`
        : mission && !accepted ? '수락 전에는 후보를 자유롭게 살펴볼 수 있어요.' : '';
    element('example').hidden = !state.practice;
    element('example').disabled = state.busy || !mission || done || !accepted;
    element('scan-next')?.toggleAttribute('disabled', state.busy);
    document.querySelector('.ho-workspace').setAttribute('aria-busy', String(state.busy));
}

function toggleFields(id, visible, required = []) {
    const container = element(id);
    container.hidden = !visible;
    for (const field of container.querySelectorAll('input, textarea, select')) field.required = visible && required.includes(field.name);
}

function configurePerson() {
    toggleFields('person-fields', state.dept === 'people' && fields.createPerson.checked, ['personName', 'personFaction', 'personYear']);
}

function configureMarker() {
    const isCity = usesMarkerForm() && fields.placeType.value === 'city';
    toggleFields('city-fields', isCity, ['countryId', 'markerStart']);
    toggleFields('new-country', isCity && fields.countryId.value === '__new__', ['newCountryName']);
}

function configurePlaceSubmission() {
    if (state.dept !== 'places') return;
    const link = isPlaceLink();
    toggleFields('place-action-field', !state.practice);
    toggleFields('existing-place', link);
    toggleFields('marker-fields', !link, ['placeType', 'evidenceType']);
    toggleFields('coordinates', !link, ['lat', 'lng']);
    toggleFields('title-field', !link, ['name']);
    toggleFields('photo-field', !link);
    toggleFields('evidence-field', false);
    toggleFields('reference-field', true);
    element('pick-location').hidden = !embedded || link;
    element('submit-title').textContent = link ? '기존 성·도시 연결' : '지도 마커 연구';
    element('content-label').textContent = link ? '지명 연결 근거' : '설명/근거';
    element('place-selection').textContent = fields.existingPlaceId.value
        ? fields.existingPlaceLabel.value + ' 선택됨' : '검색 결과에서 연결할 마커를 선택해 주세요.';
    configureMarker();
    updateControls();
    if (!link && !state.practice) void loadCountries();
}

let placeSearchRevision = 0;
let placeSearchTimer;
function resetPlaceSearch() {
    placeSearchRevision++;
    clearTimeout(placeSearchTimer);
    element('place-query').value = '';
    element('place-results').replaceChildren();
}

async function searchExistingPlaces() {
    const revision = ++placeSearchRevision;
    const q = element('place-query').value.trim();
    const host = element('place-results');
    host.replaceChildren();
    if (!q || !isPlaceLink() || state.submitted) return;
    try {
        const query = new URLSearchParams({ q, kind:'city', limit:'10' });
        const results = await api('/castle/search?' + query);
        if (revision !== placeSearchRevision || !isPlaceLink() || state.submitted) return;
        if (!results.length) host.textContent = '일치하는 성·도시가 없습니다.';
        for (const place of results) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'ho-button';
            const name = place.name || place.matched_history_name || '성·도시';
            const alternate = place.matched_history_name || place.name_zh;
            const { lat, lng } = place;
            const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
            button.textContent = name + (alternate && alternate !== name ? ' · ' + alternate : '')
                + (hasCoords ? ' (' + lat.toFixed(2) + ', ' + lng.toFixed(2) + ')' : '');
            button.addEventListener('click', () => {
                fields.existingPlaceId.value = place._id;
                fields.existingPlaceLabel.value = name;
                host.replaceChildren();
                configurePlaceSubmission();
                element('place-query').focus();
            });
            host.append(button);
        }
        updateControls();
    } catch (error) {
        if (revision === placeSearchRevision && isPlaceLink()) host.textContent = error.message;
    }
}

function restoreDraft() {
    form.reset();
    resetPlaceSearch();
    const mission = state.mission;
    if (mission) {
        const saved = drafts.get(mission.id);
        fields.name.value = saved?.name ?? mission.title.slice(0, 150);
        fields.recordYear.value = mission.year ?? '';
        fields.recordMonth.value = mission.month || 1;
        fields.recordSource.value = mission.source || '';
        fields.markerStart.value = mission.year ?? '';
        if (saved) {
            for (const [key, value] of Object.entries(saved)) {
                if (fields[key].type === 'checkbox') fields[key].checked = value;
                else fields[key].value = value;
            }
        }
    }
    configurePerson();
    configureMarker();
    configurePlaceSubmission();
}

function saveDraft() {
    if (!state.mission || state.submitted) return;
    drafts.set(state.mission.id, Object.fromEntries(
        Array.from(fields).filter(control => control.name)
            .map(control => [control.name, control.type === 'checkbox' ? control.checked : control.value])
    ));
}

function syncActiveMission(completedId) {
    const current = state.mission;
    const mission = current && !state.submitted && current.acceptedAt
        ? { id: current.id, dept: state.dept } : null;
    rememberMission(mission, state.practice, completedId);
    if (embedded) window.parent.postMessage({ type: 'historian-office:mission-state', mission }, location.origin);
}

function renderMission() {
    const mission = state.mission;
    const dept = departments[state.dept];
    const archive = state.dept === 'archives';
    element('book-field').hidden = !archive || state.practice;
    if (archive && !state.practice) void loadBooks();
    const marker = usesMarkerForm();
    const people = state.dept === 'people';
    const coordinates = marker || state.dept === 'skies';
    const mode = state.practice ? '연습 점수는 이 브라우저에 저장되며 실제 공적에 반영되지 않습니다.' : '';
    element('mode').textContent = mode;
    element('scroll-dept').textContent = `${dept.office} · ${dept.label}`;
    element('mission-title').textContent = mission?.title || '아직 받아보지 않은 안건이 없습니다';
    element('reward').textContent = mission ? `${state.practice ? '연습 ' : ''}+${mission.reward}P` : '';
    element('source').textContent = mission ? [mission.source, mission.year != null ? `${mission.year}년` : '',
        mission.year != null && mission.month ? `${mission.month}월` : ''].filter(Boolean).join(' · ') : '';
    const article = element('article');
    const hasArticle = Boolean(mission?.recordId && ['source', 'history'].includes(mission.type));
    article.hidden = !hasArticle;
    if (hasArticle) {
        article.href = '/?' + new URLSearchParams({ articleId:mission.recordId, articleType:mission.type });
    } else article.removeAttribute('href');
    element('original').hidden = !mission?.original;
    element('original').textContent = mission?.original || '';
    element('brief').textContent = mission ? dept.brief : archive && state.book ? '이 사서에 남은 미번역 안건이 없어요. 다른 사서를 골라 보세요.' : '다른 부서를 골라 보세요.';
    element('form-hint').textContent = mission && !mission.acceptedAt
        ? '임무를 수락하면 연구 보고서를 작성할 수 있어요.' : dept.tip;
    element('submit-title').textContent = people ? '영웅 연구' : marker ? '지도 마커 연구' : '연구 보고서';
    element('title-label').textContent = people ? '이름/제목' : marker ? '지명' : '제안 제목';
    element('content-label').textContent = archive ? '국역문' : marker ? '설명/근거' : people ? '내용' : '연구 보고';
    toggleFields('person-date', people, ['recordYear', 'recordMonth']);
    toggleFields('record-source', people, ['recordSource']);
    toggleFields('marker-fields', marker, ['placeType', 'evidenceType']);
    toggleFields('evidence-field', !marker && !people, ['evidence']);
    toggleFields('reference-field', marker || people);
    toggleFields('photo-field', marker);
    element('pick-location').hidden = !embedded || !marker;
    toggleFields('title-field', !archive, ['name']);
    toggleFields('summary-field', archive, ['summary']);
    toggleFields('coordinates', coordinates, ['lat', 'lng']);
    toggleFields('place-action-field', state.dept === 'places' && !state.practice);
    toggleFields('existing-place', false);
    element('person').hidden = !people;
    element('person-opinions-row').hidden = !people || state.practice;
    element('submit').textContent = state.practice ? '연습 제출' : '검수 요청';
    element('receipt').hidden = true;
    element('receipt').replaceChildren();
    restoreDraft();
    syncActiveMission();
    renderProfile();
    updateControls();
    if (marker && !state.practice) void loadCountries();
}

let countriesRequest;
function loadCountries() {
    countriesRequest ??= api('/countries').then(countries => {
        const sorted = countries.filter(country => country._id && (country.name_kor || country.name))
            .sort((a, b) => (a.name_kor || a.name).localeCompare(b.name_kor || b.name, 'ko'));
        const options = sorted.map(country => new Option(country.name_kor || country.name, country._id));
        fields.countryId.options[1].before(...options);
    }).catch(() => { countriesRequest = null; });
    return countriesRequest;
}

function demoMission() {
    const dept = state.dept;
    const entries = practiceMissions[dept];
    const index = practice.positions?.[dept] || 0;
    if (index >= entries.length) return null;
    const [title, original] = entries[index];
    const id = `practice-${dept}-${index}`;
    return { id, index, title, original, source: '사관청 연습용 사료', reward: practiceReward,
        acceptedAt: practice.accepted?.[dept] === id };
}

function applyBundle(bundle) {
    state.mission = bundle.mission;
    state.rerolls = bundle.rerolls;
    if (state.dept === 'archives' && bundle.mission) state.book = bundle.mission.book || '';
}

let booksRequest;
function loadBooks() {
    booksRequest ??= api('/missions/books').then(({ books }) => books).catch(error => {
        booksRequest = null;
        if (state.dept === 'archives') status(error.message, true);
        return [];
    });
    return booksRequest.then(books => {
        const names = [...new Set([...books, state.book].filter(Boolean))];
        element('book').replaceChildren(new Option('전체 사서', ''), ...names.map(book => new Option(book, book)));
        element('book').value = state.book || '';
    });
}

async function getMission() {
    state.submitted = false;
    state.mission = null;
    if (state.practice) state.mission = demoMission();
    else {
        const query = new URLSearchParams({ dept: state.dept });
        if (state.dept === 'archives' && state.book !== undefined) query.set('book', state.book);
        try { applyBundle(await api(`/missions?${query}`)); }
        finally { renderMission(); }
        return;
    }
    renderMission();
}

async function run(action, { clear = true } = {}) {
    if (state.busy) return;
    state.busy = true;
    if (clear) status();
    updateControls();
    try { await action(); }
    catch (error) {
        status(error.message, true);
        if (error.status === 401 || error.status === 403) element('join').hidden = false;
    } finally {
        state.busy = false;
        updateControls();
        if (requestedDept) {
            const dept = requestedDept;
            requestedDept = null;
            if (dept !== state.dept) void selectDepartment(dept);
        }
    }
}

function selectDepartment(dept) {
    return run(async () => {
        if (state.dept === dept && state.submitted) return;
        saveDraft();
        state.dept = dept;
        await getMission();
    });
}

if (embedded) {
    element('article').addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const mission = state.mission;
        if (!mission?.recordId) return;
        event.preventDefault();
        window.parent.postMessage({ type:'historian-office:open-article', id:mission.recordId, articleType:mission.type }, location.origin);
    });
    element('person-opinions').addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        window.parent.postMessage({ type: 'historian-office:person-opinions' }, location.origin);
    });
    window.addEventListener('message', event => {
        if (event.origin !== location.origin || event.source !== window.parent) return;
        if (event.data?.type === 'historian-office:location-selected') {
            const { id, lat, lng } = event.data;
            if (id !== state.mission?.id || !usesMarkerForm() || state.submitted || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
            fields.lat.value = lat;
            fields.lng.value = lng;
            element('pick-location').focus({ preventScroll: true });
            return;
        }
        if (event.data?.type !== 'historian-office:select-department') return;
        const { dept } = event.data;
        if (typeof dept !== 'string' || !Object.hasOwn(departments, dept)) return;
        if (state.busy) requestedDept = dept;
        else if (dept !== state.dept) void selectDepartment(dept);
    });
}

const departmentSeals = { places: '圖', people: '傳', archives: '冊', skies: '星', campaigns: '城' };
for (const [key, department] of Object.entries(departments)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.dept = key;
    const seal = document.createElement('span');
    seal.className = 'ho-department-seal';
    seal.setAttribute('aria-hidden', 'true');
    seal.textContent = departmentSeals[key];
    const title = document.createElement('strong');
    title.textContent = department.office.replace('/', '·');
    const task = document.createElement('small');
    task.textContent = department.label;
    button.append(seal, title, task);
    button.addEventListener('click', () => selectDepartment(key));
    element('departments').append(button);
}

element('tutorial').addEventListener('click', startTour);
element('ranks-btn').addEventListener('click', () => element('ranks-dialog').showModal());
window.HistorianRanks?.renderCatalog(element('rank-list'));
fields.placeAction.addEventListener('change', () => {
    resetPlaceSearch();
    configurePlaceSubmission();
});
element('place-query').addEventListener('input', () => {
    placeSearchRevision++;
    clearTimeout(placeSearchTimer);
    placeSearchTimer = setTimeout(searchExistingPlaces, 200);
});
element('place-query').addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(placeSearchTimer);
    void searchExistingPlaces();
});
fields.createPerson.addEventListener('change', () => { configurePerson(); updateControls(); });
for (const field of [fields.placeType, fields.countryId]) {
    field.addEventListener('change', () => { configureMarker(); updateControls(); });
}
element('pick-location').addEventListener('click', () => {
    if (embedded && state.mission) window.parent.postMessage(
        { type: 'historian-office:pick-location', id: state.mission.id }, location.origin
    );
});

element('example').addEventListener('click', () => run(async () => {
    if (!state.practice) return;
    for (const [key, value] of Object.entries(sampleAnswer(state.dept, state.mission))) fields[key].value = value;
    if (state.dept === 'people') {
        fields.recordYear.value = 1123;
        fields.recordSource.value = state.mission.source;
    }
    if (usesMarkerForm()) {
        fields.placeType.value = 'city';
        fields.countryId.value = '__new__';
        fields.newCountryName.value = '연습용 국가';
        fields.markerStart.value = 1123;
        fields.evidenceType.value = 'literature';
        configureMarker();
    }
    status('연습 답안을 입력했습니다.');
}));

element('accept').addEventListener('click', () => run(async () => {
    if (!state.mission || state.submitted || state.mission.acceptedAt) return;
    if (state.practice) {
        practice.accepted ??= {};
        practice.accepted[state.dept] = state.mission.id;
        storage.set(demoKey, JSON.stringify(practice));
        state.mission = demoMission();
    } else applyBundle(await api(`/missions/${state.mission.id}/accept`, { method: 'POST' }));
    element('form-hint').textContent = departments[state.dept].tip;
    syncActiveMission();
    status('임무를 수락했습니다.');
}));

element('reroll').addEventListener('click', () => run(async () => {
    const previous = state.mission;
    if (state.practice) {
        if (!state.mission || state.mission.index + 1 >= practiceMissions[state.dept].length) return;
        if (state.mission.acceptedAt && !confirm('수락한 연습 안건을 놓고 다른 후보를 볼까요?')) return;
        practice.positions ??= {};
        practice.positions[state.dept] = (practice.positions[state.dept] || 0) + 1;
        storage.set(demoKey, JSON.stringify(practice));
        state.mission = demoMission();
    } else {
        if (state.mission.acceptedAt && !confirm('수락한 안건을 내려놓고 다른 후보를 볼까요? 오늘의 교체 횟수 1회가 사용됩니다.')) return;
        saveDraft();
        applyBundle(await api(`/missions/${state.mission.id}/reroll`, { method: 'POST' }));
    }
    rememberMission(null, state.practice, previous.id);
    drafts.delete(previous.id);
    renderMission();
}));

element('book').addEventListener('change', () => run(async () => {
    const book = element('book').value;
    const accepted = !state.submitted && state.mission?.acceptedAt;
    try {
        if (accepted) {
            if (!confirm('수락한 안건을 내려놓고 다른 사서를 볼까요? 오늘의 교체 횟수 1회가 사용됩니다.')) return;
            const previousId = state.mission.id;
            applyBundle(await api(`/missions/${previousId}/reroll`, {
                method: 'POST', body: JSON.stringify({ book })
            }));
            rememberMission(null, state.practice, previousId);
            drafts.delete(previousId);
            renderMission();
        } else {
            state.book = book;
            await getMission();
        }
    } finally {
        element('book').value = state.book || '';
    }
}));

function addReceipt(submission) {
    const container = element('receipt');
    container.hidden = false;
    if (!state.practice && Number.isFinite(submission.lat) && Number.isFinite(submission.lng)
        && ['pending', 'reviewed'].includes(submission.status)) {
        const link = document.createElement('a');
        link.className = 'ho-button';
        link.target = '_top';
        link.href = `/?pendingMission=${encodeURIComponent(submission._id)}`;
        link.textContent = '검수 대기 핀 지도에서 보기';
        if (embedded) link.addEventListener('click', event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            window.parent.postMessage({ type: 'historian-office:show-pin', id: submission._id }, location.origin);
        });
        container.append(link);
    }
    const next = document.createElement('button');
    next.type = 'button';
    next.id = 'ho-scan-next';
    next.className = 'ho-button';
    next.textContent = '다음 안건 받기';
    next.addEventListener('click', () => run(getMission));
    container.append(next);
}

form.addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
        if (!state.mission || state.submitted || !state.mission.acceptedAt) return;
        if (isPlaceLink() && !fields.existingPlaceId.value) {
            status('연결할 성·도시를 검색해서 선택해 주세요.', true);
            return;
        }
        const before = element('rank').dataset.position;
        const mission = state.mission;
        let submission = { status: 'pending' };
        let awarded = 0;
        if (state.practice) {
            practice.completed ??= [];
            if (!practice.completed.includes(mission.id)) {
                practice.completed.push(mission.id);
                practice.points = (practice.points || 0) + practiceReward;
                awarded = practiceReward;
            }
            practice.positions ??= {};
            practice.positions[state.dept] = (practice.positions[state.dept] || 0) + 1;
            storage.set(demoKey, JSON.stringify(practice));
        } else {
            const values = Object.fromEntries(Array.from(fields).filter(control => control.name && !control.closest('[hidden]'))
                .map(control => [control.name, control.type === 'number' ? (control.value === '' ? null : control.valueAsNumber)
                    : control.type === 'checkbox' ? control.checked : control.value]));
            const result = await api(`/missions/${mission.id}/submit`, {
                method: 'POST', body: JSON.stringify(values)
            });
            state.officer = result.officer;
            state.rerolls = result.officer.rerolls;
            submission = result.submission;
            awarded = result.awarded;
        }
        state.submitted = true;
        syncActiveMission(mission.id);
        drafts.delete(mission.id);
        renderProfile();
        updateControls();
        status(`${state.practice ? '연습 제출을 완료했습니다. 실제 공적 미반영' : `임시 등록 · ${labels[submission.status] || submission.status}`}${awarded ? ` · +${awarded}P` : ''}`);
        addReceipt(submission);
        const after = element('rank').dataset.position;
        if (awarded && window.HistorianRanks.level(after) > window.HistorianRanks.level(before)) {
            const promotion = element('promotion');
            element('promotion-rank').textContent = `${after}${state.practice ? ' · 연습' : ''}`;
            if (!state.practice) {
                const event = { previousRank: before, newRank: after, username: state.officer.username };
                promotion.addEventListener('close', () => void showPromotionGuide(guide, event), { once: true });
            }
            promotion.showModal();
        }
    });
});

run(async () => {
    element('join').hidden = !state.practice;
    if (!state.practice) {
        try {
            state.officer = await api('/officers/me');
            state.rerolls = state.officer.rerolls;
            element('greeting').textContent = `${state.officer.username} 사관님, 오늘 연구할 부서를 골라 주세요.`;
        } catch (error) {
            if ([401, 403].includes(error.status)) {
                renderMission();
                throw error;
            }
            status(error.message, true);
        }
    }
    renderProfile();
    try {
        await getMission();
    } catch (error) {
        renderMission();
        status(error.message, true);
    }
    const firstVisit = state.practice ? !storage.get('seoyeon-practice-guide-v1') : state.officer?.tutorialCompleted === false;
    if (firstVisit) startTour(embedded);
});
