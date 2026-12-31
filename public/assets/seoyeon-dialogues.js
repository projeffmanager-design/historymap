(() => {
    'use strict';
    const defaults = {
        guest: [
            { title: '서긍 님, 어서 오세요', message: '저는 사관청 보좌관 왕서연입니다. 이 지도에서 시대를 넘나들며 고려의 지명과 인물을 함께 살펴볼 수 있어요.' },
            { title: '지도에서 찾아보기', message: '검색창에 지명, 인물 또는 사건 이름을 입력해 보세요. 결과를 선택하면 관련 위치와 기록을 확인할 수 있어요.' },
            { title: '다른 시대로 이동하기', message: '연도 입력이나 연표를 쓰면 지도의 시점이 바뀝니다. 같은 장소가 시대에 따라 어떻게 달라졌는지 살펴보세요.' },
            { title: '함께 역사를 기록해요', message: '상단의 역사 기록에서 사료를 읽을 수 있어요. 사관으로 임관하시면 제가 첫 연구 안건부터 제출까지 안내하겠습니다.' }
        ],
        officerMap: [
            { title: '사관님, 지도에서 찾아볼까요?',
                message: '사관청 보좌관 왕서연입니다. 상단 검색에서 지명·인물·사건을 찾고 관련 위치와 기록을 열어 보세요.' },
            { title: '연표로 시대를 바꿔 보세요',
                message: '화면 아래 연표에서 연도와 월을 바꾸면 당시의 강역과 기록을 볼 수 있어요. 같은 지명이 시대에 따라 어떻게 달라지는지도 살펴보세요.' },
            { title: '지도에서 사료를 읽어요',
                message: '상단의 역사 기록을 열어 그 시점의 기사와 원전을 확인하세요. 연구할 때 필요한 출처와 원문을 여기서 찾을 수 있어요.' },
            { title: '사관청에서 첫 안건을 받을 수 있어요',
                message: '부서를 고르고 두루마리의 사료를 읽은 뒤 조사 근거를 제출해 주세요. 보고서는 검수 대기로 접수되고 공적이 쌓여요. 지도 왼쪽 아래 제 초상을 누르면 이 안내를 다시 볼 수 있어요.' }
        ],
        officerWelcome: [
            { title: '사관님, 안녕하세요!', message: '저는 사관님의 업무를 도와드릴 사관청 보좌관 왕서연이라고 해요. 앞으로 멋진 활약 기대할게요.' },
            { title: '자, 그럼 어떤 직무가 좋을지 선택해 주세요.', message: '오늘 관심 있는 부서의 미션을 받아 보세요. 다른 부서의 안건도 언제든 받을 수 있어요.' }
        ]
    };
    const triggers = {
        guest: '서긍 첫 방문', officerWelcome: '사관 환영 및 직무 선택',
        officerMap: '사관 지도 이용 안내', promotion: '사관 승급', manual: '다른 안내에서 직접 선택'
    };
    const targets = { none: '강조 없음', search: '검색', timeline: '연표', history: '역사 기록', office: '사관청' };
    const defaultTargets = { guest: ['none', 'search', 'timeline', 'history'], officerMap: ['search', 'timeline', 'history', 'office'] };

    function fromLegacy(legacy = defaults) {
        return {
            portrait: 'builtin',
            flows: ['guest', 'officerWelcome', 'officerMap'].map(trigger => ({
                id: trigger, name: triggers[trigger], trigger, portrait: '',
                steps: (legacy[trigger] || defaults[trigger]).map((step, index) => ({
                    ...step, portrait: '', target: defaultTargets[trigger]?.[index] || 'none',
                    title: trigger === 'officerWelcome' && index === 0 && step.title === defaults.officerWelcome[0].title
                        ? '{{사관이름}} {{호칭}}, 안녕하세요!' : step.title,
                    kind: trigger === 'officerWelcome' && index === 1 ? 'department' : 'dialogue'
                }))
            }))
        };
    }

    const version = 5;
    const step = (title, message, target = 'none') => ({ title, message, target, kind: 'dialogue', portrait: '' });
    const guestMap = [
        step('네 가지 바탕지도를 바꿔 보세요', '지도 모드에서 위성은 실제 지표 모습, 입체지형은 산과 계곡의 높낮이, 지명은 지명과 지형을 읽기 쉬운 벡터 지도를 보여줘요. 야간은 현대 도시의 불빛과 분포를 살피는 화면이에요. 같은 연도에서도 바탕지도만 바꿔 비교할 수 있어요.', 'basemap'),
        step('고지도를 지금의 지형과 대조해요', '상단 고지도 메뉴에서 옛 지도를 골라 보세요. 옛 지도에 그려진 강줄기, 포구, 고을 이름을 현재 지형과 비교하면 지명의 위치를 추적할 단서를 얻을 수 있어요. 제작 시점과 표기 방식도 함께 살펴보세요.', 'ancientMaps'),
        step('전체 메뉴와 레이어 토글', '왼쪽 위 전체 메뉴에서 국가를 고르거나 영토 표시 범위를 바꿀 수 있어요. 레이어 토글을 누르면 같은 시점의 지도에서 보고 싶은 정보만 켜고 끌 수 있어요. 큰 화면에서는 개별 토글도 함께 사용할 수 있어요.', 'menu'),
        step('성·도시, 지명과 영토 레이어', '성·도시는 당시 거점, 지명은 고증된 이름, 국가명·행정구역명은 영역을 읽는 표지를 보여줘요. 영토는 구역의 소속을 색으로 표시하고, 민족·군대·영웅은 그 시점의 집단과 활동을 살피는 데 쓸 수 있어요.', 'layers'),
        step('자연과 사건을 함께 읽어 보세요', '자연·강·유적은 지형과 남아 있는 흔적을 보여줘요. 고환경, 일식 관측 경로, 영토 인구를 켜면 다른 자료와 비교할 수 있어요. 사건 알림, 연대표, 왕·역사 패널, 사관 사료와 활동 소식은 이 시점의 기록과 연구를 보여줘요.', 'evidence'),
        step('성·지명 표식은 사료의 출발점이에요', '성이나 지명을 누르면 이름, 위치, 해당 시기의 소속과 연결된 기록을 살펴볼 수 있어요. 같은 장소를 다른 연도에서 다시 열어 소속이나 행적이 어떻게 바뀌는지 확인해 보세요.', 'place'),
        step('강역의 색은 어떻게 정해질까요?', '선택한 연월에 유효한 수도와 성·도시의 소속을 살펴 구역의 색을 정합니다. 여러 국가의 거점이 한 구역에 있을 때는 수도나 거점 수가 판단에 쓰여요. 사관의 지명 비정으로 거점의 위치·시기·소속이 갱신되면 구역의 소속과 지도에 보이는 강역도 달라질 수 있어요.', 'territory'),
        step('국가 정보와 왕계보', '국가 이름이나 깃발, 영토를 선택해 국가 정보를 열어 보세요. 국가의 존속 시기와 관련 기록을 살피고, 왕계보 탭에서 왕조의 계승과 왕들의 재위 시기를 따라갈 수 있어요.', 'country'),
        step('자원의 산지와 쓰임을 살펴봐요', '전체 메뉴에서 자원 레이어를 켜고 자원 표식을 눌러 보세요. 산지나 서식지, 시대별 분포와 어떤 용도로 쓰였는지 확인하며 무역·생활·군사 기록과 함께 읽을 수 있어요.', 'resources')
    ];
    const guestFinish = step('고려의 사관이 되어 주시겠어요?', '서긍 님이 찾아낸 지명 하나, 사료 한 줄도 지도를 더 정확하게 만들 수 있어요. 우리 함께 고려의 사관이 되어 기록을 대조하고 역사를 복원하는 데 힘을 보태 주세요. 사관으로 임관하시면 제가 첫 안건을 안내할게요.', 'office');
    const officerWork = [
        step('다섯 부서에서 할 수 있는 일', '지리과는 옛 지명과 성의 위치를, 열전과는 인물의 행적과 관직을 고증해요. 편찬과는 원문을 국역하고 요약하며, 관상감은 일식·지진·기상 기록의 관측지를 살펴요. 병부/강역과는 행군로·성곽·강역의 변화를 연구합니다. 안건마다 관심 있는 부서를 고를 수 있어요.'),
        step('공적은 어떻게 쌓이나요?', '미션을 정식 제출하면 3P가 쌓이고, 제출물이 최종 승인되면 제출자에게 승인 공적 10P가 더해져요. 사관청의 승급 게이지에서 현재 공적과 다음 품계를 볼 수 있어요. 연습 안건을 제출하면 연습 점수 25P가 이 브라우저에 저장돼요. 실제 공적과 승급에는 반영되지 않아요.'),
        step('수습에서 재상급까지', '사관청에서는 수습 권무사관으로 시작해 60P에 정9품 정자가 돼요. 이후 공적을 쌓아 자동 승급하고, 정3품 수찬관 이후 재상급은 직위별 공적 기준과 경쟁 임명으로 정해져요. 사관청의 직급 안내에서 상세 기준을 볼 수 있어요.'),
        step('제출한 보고서는 이렇게 검증해요', '제출하면 검수 대기로 접수돼요. 검토 사관은 사서의 원문·출처·연대를 대조하고 좌표나 주장에 근거가 있는지 살펴 의견을 남겨요. 1차 검토를 거친 안건은 승인 권한이 있는 사관이 최종 판단해요. 승인된 내용은 기여 종류에 맞는 기록이나 지도 자료에 반영되고, 반려 사유는 검토함에서 확인할 수 있어요.', 'review'),
        step('품계에 따라 맡는 검수 업무', '650P로 정5품 낭중이 되면 지도에서 제 초상 위의 ‘검토할 업무’를 열어 동료의 사료를 1차 검토할 수 있어요. 검토를 마치면 5P가 쌓입니다. 종2품 동수국사 이상의 재상급은 ‘승인할 업무’에서 검토 완료된 안건을 이어받아요.', 'review')
    ];

    const promotionRoles = {
        researchers: '검열관',
        reviewers: '1차 검토 직급',
        ministers: '재상급'
    };
    const promotionRankGroups = {
        researchers: ['senior'],
        reviewers: ['researcher', 'annalist', 'compiler', 'academician', 'editor'],
        ministers: ['deputy', 'director', 'steward', 'chief']
    };
    const roleSteps = {
        researchers: [
            step('검열관의 연구 업무', '동료가 제출한 사료도 읽어 보면서 출처와 근거를 대조해 보세요. 정5품 낭중이 되면 1차 검토 권한이 열리고, 검토를 완료하면 5P가 쌓여요. 앞으로도 잘 부탁드려요.')
        ],
        reviewers: [
            step('이제 동료 사관의 사료를 검토할 차례예요', '650P로 정5품 낭중이 되면 제 초상 위의 ‘검토할 업무’에서 검수 대기 안건을 열 수 있어요. 원문과 출처, 연대, 좌표를 제출 내용과 대조하고, 다른 사관도 따라 확인할 수 있도록 검토 의견을 남겨 주세요.'),
            step('검토 공적과 다음 단계', '1차 검토를 마치면 5P가 쌓여요. 검토한 사료나 국역 제안이 최종 승인되면 검토자에게 5P가 더해져요. 검토 완료된 안건은 승인 권한이 있는 사관이 이어받아 최종 판단해요. 동료들의 연구가 탄탄해질 수 있도록 앞으로도 잘 부탁드려요.')
        ],
        ministers: [
            step('이제 사관들의 연구를 최종 승인할 수 있어요', '재상급 사관은 제 초상 위의 ‘승인할 업무’에서 검토를 마친 안건을 열어 검토 의견과 원문·출처를 함께 살피고 연구를 최종 승인할 수 있어요. 승인된 결과가 공식 사료나 지도 자료에 반영될 수 있는 만큼, 근거가 엇갈리거나 불충분하면 판단 이유를 남겨 주세요.'),
            step('막중한 책임을 맡으셨습니다', '최종 승인은 후대의 독자가 어떤 기록을 참고하게 될지 결정하는 일이에요. 사료와 근거를 끝까지 확인해 주시고, 사관들의 연구가 신뢰를 얻을 수 있도록 앞으로도 잘 부탁드려요.')
        ]
    };

    const roleFlowIds = {
        researchers: '5b01f947-5167-48ac-9275-04618abcc9f0',
        reviewers: '894624a2-a295-4cdf-b89d-c83fdc6b26cc',
        ministers: '13470652-ec76-46e9-8009-6c586ac68a4e'
    };

    function refreshRankGuidance(value) {
        return value.replace(/(?:직사관\s*수석|직사관\(直史館\)\s*수석)/g, '검열관')
            .replace(/100\s*P(?=에?\s*(?:정9품\s+)?정자)/g, '60P')
            .replace(/정5품\s*낭중\s*\(1,?100\s*P\)/g, '정5품 낭중(650P)')
            .replace(/(?:종4품\s*기거주|기거주\s*\(종4품\))(?=부터\s*(?:동료|지도|1차|검토|제 초상))/g, '정5품 낭중');
    }

    function updateWorkflowGuidance(script) {
        const rank = value => refreshRankGuidance(value).replace(/종4품\s*기거주|기거주\s*\(종4품\)|시강학사\s*\(종4품\)/g, '정5품 낭중');
        return { ...script, version, flows: script.flows.map(flow => ({
            ...flow,
            ...(flow.id === roleFlowIds.researchers && flow.name === '중견 입문 업무 안내' ? { name: '검열관 업무 안내' } : {}),
            steps: flow.steps.map(item => {
                const title = rank(item.title === '중견 사관의 동료 연구 읽기' ? '검열관의 연구 업무' : item.title);
                const message = rank(item.message)
                    .replace('전체 메뉴의 사관 제출·검토함에서 검수 대기 안건을 열어 보세요.', '제 초상 위의 ‘검토할 업무’에서 검수 대기 안건을 열어 보세요.')
                    .replace('재상급 사관은 사관 제출·검토함에서 검토 의견', '재상급 사관은 제 초상 위의 ‘승인할 업무’에서 검토를 마친 안건의 검토 의견');
                return title === item.title && message === item.message ? item : { ...item, title, message, voice: '' };
            })
        })) };
    }

    function upgradeScript(script) {
        if (script.version === version) return script;
        if (script.version === 4) return { ...script, version, flows:script.flows.map(flow => ({
            ...flow, name:refreshRankGuidance(flow.name), steps:flow.steps.map(item => {
                const title = refreshRankGuidance(item.title);
                const message = refreshRankGuidance(item.message);
                return title === item.title && message === item.message ? item : { ...item, title, message, voice:'' };
            })
        })) };
        if (script.version === 3) return updateWorkflowGuidance(script);
        if (script.version === 2) {
            const updatedTargets = {
                '자연과 사건을 함께 읽어 보세요': 'evidence',
                '성·지명 표식은 사료의 출발점이에요': 'place',
                '강역의 색은 어떻게 정해질까요?': 'territory'
            };
            return updateWorkflowGuidance({ ...script, flows: script.flows.map(flow => flow.id === 'guest'
                ? { ...flow, steps: flow.steps.map(item => Object.hasOwn(updatedTargets, item.title)
                    && ['none', 'layers'].includes(item.target) ? { ...item, target: updatedTargets[item.title] } : item) } : flow) });
        }
        const flows = script.flows.map(flow => {
            if (flow.id === 'guest' && flow.trigger === 'guest') {
                const steps = flow.steps.map(item => item.title === defaults.guest[3].title && item.message === defaults.guest[3].message
                    ? { ...item, title: '역사 기록에서 원전을 읽어요', message: '상단의 역사 기록에서 현재 연월의 기사와 원전을 열어 보세요. 지도 표식과 함께 보면서 사건이 일어난 시점과 장소를 대조할 수 있어요.' } : item);
                const afterTimeline = steps.findLastIndex(item => item.target === 'timeline') + 1;
                const history = steps.findLastIndex(item => item.target === 'history');
                const insertAt = afterTimeline || (history >= 0 ? history : steps.length);
                const capacity = Math.max(0, 20 - steps.length);
                const additions = guestMap.slice(0, Math.max(0, capacity - 1));
                return { ...flow, steps: [...steps.slice(0, insertAt), ...additions, ...steps.slice(insertAt), ...(capacity ? [guestFinish] : [])] };
            }
            if (flow.id === 'officerWelcome' && flow.trigger === 'officerWelcome') {
                const choice = flow.steps.findIndex(item => item.kind === 'department');
                const at = choice < 0 ? flow.steps.length : choice;
                const additions = officerWork.slice(0, Math.max(0, 20 - flow.steps.length));
                return { ...flow, steps: [...flow.steps.slice(0, at), ...additions, ...flow.steps.slice(at)] };
            }
            return flow;
        });
        for (const [role, name] of Object.entries(promotionRoles)) {
            if (flows.length >= 20) break;
            if (flows.some(flow => flow.trigger === 'promotion' && flow.promotionRank === role)) continue;
            flows.push({ id: roleFlowIds[role], name: `${name} 업무 안내`, trigger: 'promotion', promotionRank: role, portrait: '', steps: roleSteps[role] });
        }
        return updateWorkflowGuidance({ ...script, flows });
    }

    Object.assign(targets, {
        basemap: '바탕지도 전환', ancientMaps: '고지도', menu: '전체 메뉴',
        layers: '레이어 토글', evidence: '지형·자료와 기록 레이어', place: '성·지명 상세', territory: '영토 표시 방식', country: '국가 선택', resources: '자원 레이어', review: '사관 제출·검토함'
    });

    const config = { defaults, triggers, targets, version, promotionRoles, promotionRankGroups, upgradeScript,
        fromLegacy: legacy => upgradeScript(fromLegacy(legacy)) };
    if (typeof module === 'object' && module.exports) module.exports = config;
    else window.SeoyeonDialogues = config;
})();
