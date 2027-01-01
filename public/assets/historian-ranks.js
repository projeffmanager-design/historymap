(() => {
    'use strict';

    const groups = [
        '최고 지도부 · 재상급',
        '중견 및 고위 학관 · 정5품 낭중부터 검토',
        '하급 사관 및 수습'
    ];
    // 순서는 최고 직급부터. legacy는 이전 직함을 현재 품계로 표시하는 데 사용한다.
    const ranks = [
        { id: 'chief', group: 0, grade: '정1품', name: '감수국사', hanja: '監修國史', points: 4500, place: 1, shape: 'octagon', finish: 'gold', cord: 'purple', duty: '복원 사업 총괄, 정책·고증 기준 최종 결정' },
        { id: 'steward', group: 0, grade: '종1품', name: '판사관사', hanja: '判史館事', points: 3800, place: 2, shape: 'petal', finish: 'gold', cord: 'purple', duty: '사초 보존과 데이터 수정·복원 및 아카이브 관리' },
        { id: 'director', group: 0, grade: '정2품', name: '수국사', hanja: '修國史', points: 3200, place: 3, shape: 'octagon', finish: 'gold', cord: 'purple', duty: '연구 보고서 최종 승인 및 공식 강역 확정' },
        { id: 'deputy', group: 0, grade: '종2품', name: '동수국사', hanja: '同修國史', points: 2600, place: 4, shape: 'octagon', finish: 'gold', cord: 'purple', duty: '권역별 연구 책임과 2차 검증 총괄' },
        { id: 'editor', group: 1, grade: '정3품', name: '수찬관', hanja: '修撰官', points: 2100, shape: 'tag', finish: 'dark-jade', cord: 'red', duty: '주요 논쟁 지역의 학술 심의 및 의견 조율' },
        { id: 'academician', group: 1, grade: '종3품', name: '한림학사', hanja: '翰林學士', points: 1650, shape: 'arch', finish: 'dark-jade', cord: 'red', legacy: ['직수찬관'], duty: '강역 해설문과 사료 번역의 최종 감수' },
        { id: 'compiler', group: 1, grade: '정4품', name: '사관수찬', hanja: '史館修撰', points: 1250, shape: 'octagon', finish: 'dark-jade', cord: 'red', duty: '보고서 1차 검토 및 천문 기록과 지명 좌표 대조' },
        { id: 'annalist', group: 1, grade: '종4품', name: '기거주', hanja: '起居注', points: 900, shape: 'plate', finish: 'dark-jade', cord: 'red', legacy: ['시강학사'], duty: '일지·사건 연표·인물 행적의 시계열 검증' },
        { id: 'researcher', group: 1, grade: '정5품', name: '낭중', hanja: '郞中', points: 650, shape: 'octagon', finish: 'jade', cord: 'green', duty: '지형·하천·기후와 25사 원문 대조' },
        { id: 'senior', group: 2, grade: '종6품', name: '검열관', hanja: '檢閱官', points: 450, shape: 'tag', finish: 'jade', cord: 'green', legacy: ['직사관 수석', '기거도위', '기거랑', '기거사', '원외랑'], duty: '신규 사료 조사 및 하급 사관 연구 지원' },
        { id: 'historian', group: 2, grade: '정7품', name: '직사관', hanja: '直史館', points: 280, shape: 'shield', finish: 'jade', cord: 'green', legacy: ['수찬'], duty: '지역 사료 수집과 지형·고지도 비정 보고서 작성' },
        { id: 'proofreader', group: 2, grade: '정8품', name: '교서랑', hanja: '校書郞', points: 140, shape: 'round', finish: 'jade', cord: 'green', legacy: ['주서', '직문한'], duty: '원문 교감과 번역 제안' },
        { id: 'scribe', group: 2, grade: '정9품', name: '정자', hanja: '正字', points: 60, shape: 'tag', finish: 'jade', cord: 'green', legacy: ['검열'], duty: '사료 DB 기초 입력, 출처 태그 정리, 지명 좌표 제보' },
        { id: 'apprentice', group: 2, grade: '수습', name: '권무사관', hanja: '權務史官', points: 0, shape: 'oval', finish: 'jade', cord: 'olive', legacy: ['수분권지'], duty: '사료 열람과 토론·댓글 참여' }
    ];

    const byName = new Map(ranks.flatMap(rank => [rank.name, ...(rank.legacy || [])].map(name => [name, rank])));
    const rankOf = position => {
        const title = String(position || '').trim().split('/')[0].replace(/^(?:(?:정|종)\d품(?:\s*격)?|수습)\s+/, '');
        // 구 정5품 복합 직함은 낭중으로 이어지며, 단독 기거주는 새 종4품 직함이다.
        if (/^정5품\s+기거주/.test(String(position || '').trim()) || /^기거주[^/]*\/\s*낭중/.test(String(position || ''))) {
            return byName.get('낭중');
        }
        const name = title.replace(/\([^)]*\)/g, '').trim().replace(/\s+/g, ' ');
        return byName.get(name);
    };
    const titleOf = rank => rank.grade + ' ' + rank.name + '(' + rank.hanja + ')';
    const automaticRanks = ranks.filter(rank => !rank.place);
    const ministerRanks = ranks.filter(rank => rank.place);
    const positionForScore = score => titleOf(automaticRanks.find(rank => score >= rank.points) || automaticRanks.at(-1));
    const normalizePosition = (position, { legacyDesignation = false } = {}) => {
        const rank = legacyDesignation && position === '기거주' ? byName.get('낭중') : rankOf(position);
        return rank ? titleOf(rank) : String(position || '');
    };

    function makeBadge(rank) {
        const badge = document.createElement('span');
        badge.className = ['historian-badge', 'historian-badge--' + rank.shape, 'historian-badge--' + rank.finish, 'historian-badge--cord-' + rank.cord].join(' ');
        badge.setAttribute('aria-hidden', 'true');
        const cord = document.createElement('span');
        cord.className = 'historian-badge-cord';
        const face = document.createElement('span');
        face.className = 'historian-badge-face';
        face.textContent = rank.hanja;
        badge.append(cord, face);
        return badge;
    }

    function render(position) {
        const label = document.createElement('span');
        label.className = 'historian-rank-label';
        const rank = rankOf(position);
        if (rank) label.append(makeBadge(rank));
        const text = document.createElement('span');
        text.textContent = rank ? titleOf(rank) : String(position || '');
        label.append(text);
        return label;
    }

    function renderCatalog(container) {
        for (const [group, title] of groups.entries()) {
            const section = document.createElement('section');
            const heading = document.createElement('h3');
            heading.textContent = title;
            const list = document.createElement('ul');
            list.className = 'historian-catalog-list';
            for (const rank of ranks.filter(item => item.group === group)) {
                const card = document.createElement('li');
                const info = document.createElement('div');
                const name = document.createElement('strong');
                name.textContent = titleOf(rank);
                const criteria = document.createElement('div');
                criteria.className = 'historian-catalog-points';
                const points = rank.points;
                criteria.textContent = rank.place
                    ? points.toLocaleString('ko-KR') + 'P 이상 · 경쟁 임명 1인'
                    : points ? `${points.toLocaleString('ko-KR')}P 이상` : '첫 임관';
                const duty = document.createElement('p');
                duty.textContent = rank.duty;
                info.append(name, criteria, duty);
                card.append(makeBadge(rank), info);
                list.append(card);
            }
            section.append(heading, list);
            container.append(section);
        }
    }

    const promotionRanks = ranks.filter(rank => rank.id !== 'apprentice');
    if (typeof module === 'object' && module.exports) {
        module.exports = { promotionRanks, automaticRanks, ministerRanks, positionForScore, normalizePosition, titleOf };
        return;
    }

    window.HistorianRanks = Object.freeze({
        key: position => rankOf(position)?.id,
        name: position => rankOf(position)?.name,
        normalizePosition, positionForScore, automaticRanks, ministerRanks,
        canReview: position => [0, 1].includes(rankOf(position)?.group),
        canApprove: position => rankOf(position)?.group === 0,
        promotionChoices: promotionRanks.map(rank => [rank.id, `${rank.grade} ${rank.name}`]),
        level: position => {
            const index = ranks.indexOf(rankOf(position));
            return index < 0 ? -1 : ranks.length - index;
        },
        render,
        renderCatalog
    });
    document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('[data-historian-catalog]').forEach(renderCatalog);
    });
})();
