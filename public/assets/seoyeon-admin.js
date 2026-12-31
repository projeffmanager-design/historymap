(() => {
    'use strict';

    const byId = id => document.getElementById(id);
    const section = byId('seoyeon-settings');
    const form = byId('seoyeon-settings-form');
    const group = byId('seoyeon-script-group');
    const fields = byId('seoyeon-script-fields');
    const save = byId('save-seoyeon-script');
    const status = byId('seoyeon-save-status');
    const addFlow = byId('seoyeon-flow-add');
    const removeFlow = byId('seoyeon-flow-remove');
    const globalPortrait = byId('seoyeon-global-portrait');
    const file = byId('seoyeon-portrait-file');
    const preview = byId('seoyeon-portrait-preview');
    const { triggers, targets, promotionRoles } = window.SeoyeonDialogues;
    const controlStyle = 'box-sizing:border-box;min-width:0;width:100%;background:#111c2a;color:#f1f4f7;border:1px solid #60768d;border-radius:5px;padding:7px;font:inherit;';
    let data;
    let portraits = [];
    let voices = [];
    let busy = false;

    function report(message, error = false) {
        status.style.color = error ? '#ffb4aa' : '#b9dec9';
        status.textContent = message;
    }

    const dirty = () => report('저장할 변경이 있습니다.');
    const currentFlow = () => data?.script.flows.find(flow => flow.id === group.value);

    function button(label, action, disabled = false) {
        const control = document.createElement('button');
        control.type = 'button';
        control.textContent = label;
        control.disabled = disabled;
        control.addEventListener('click', action);
        return control;
    }

    function populateSelect(select, items, value) {
        select.replaceChildren(...items.map(([id, label]) => new Option(label, id)));
        select.value = value;
    }

    function portraitOptions(inherit) {
        return [
            ...(inherit ? [['', inherit]] : []),
            ['builtin', '왕서연 기본 일러스트'],
            ...portraits.map(item => [item.id, item.name])
        ];
    }

    function showPortrait(id) {
        preview.src = !id || id === 'builtin' ? '/public/assets/wang-seoyeon-cutout.webp' : `/api/seoyeon-portraits/${encodeURIComponent(id)}`;
        preview.hidden = false;
    }

    function labelled(label, input) {
        const wrapper = document.createElement('label');
        wrapper.style.cssText = 'display:grid;gap:4px;margin:4px 0 8px;';
        wrapper.textContent = label;
        input.style.cssText = controlStyle;
        wrapper.append(input);
        return wrapper;
    }

    function textField(target, key, label, limit, multiline = false, changed) {
        const input = document.createElement(multiline ? 'textarea' : 'input');
        if (multiline) input.rows = 3;
        input.required = true;
        input.maxLength = limit;
        input.value = target[key];
        input.addEventListener('input', () => {
            target[key] = input.value;
            changed?.(input.value);
            dirty();
        });
        return labelled(label, input);
    }

    function selectField(target, key, label, options, changed) {
        const select = document.createElement('select');
        populateSelect(select, options, target[key]);
        select.addEventListener('change', () => {
            target[key] = select.value;
            changed?.(select.value);
            dirty();
        });
        return labelled(label, select);
    }

    const newStep = () => ({ title: '', message: '', kind: 'dialogue', target: 'none', portrait: '', voice: '' });

    function voiceControls(step) {
        step.voice ??= '';
        const group = document.createElement('div');
        const player = document.createElement('audio');
        player.controls = true;
        player.preload = 'none';
        player.setAttribute('aria-label', '현재 대사의 음성 미리 듣기');
        const update = id => {
            player.pause();
            player.hidden = !id;
            if (id) player.src = `/api/seoyeon-voices/${encodeURIComponent(id)}`;
            else {
                player.removeAttribute('src');
                player.load();
            }
        };
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'audio/mpeg,audio/wav,audio/x-wav,audio/ogg,.mp3,.wav,.ogg';
        input.addEventListener('change', async () => {
            const file = input.files[0];
            if (!file || busy) return;
            if (file.size > 3 * 1024 * 1024) {
                input.value = '';
                return report('3MB 이하의 음성 파일을 선택해 주세요.', true);
            }
            setLocked(true);
            report('음성을 등록하는 중…');
            try {
                const body = new FormData();
                body.append('voice', file);
                const uploaded = await request('/api/admin/seoyeon-voices', { method: 'POST', body });
                voices.unshift(uploaded);
                step.voice = uploaded.id;
                render();
                report('이 단계에 음성을 연결했습니다. 안내 설정을 저장하면 지도에 반영됩니다.');
            } catch (error) {
                report(error.message, true);
            } finally {
                input.value = '';
                setLocked(false);
            }
        });
        group.append(
            selectField(step, 'voice', '이 단계의 음성', [['', '음성 없음'], ...voices.map(item => [item.id, item.name])], update),
            labelled('음성 파일 등록 · 3MB 이하 MP3, WAV, OGG', input),
            player
        );
        update(step.voice);
        return group;
    }

    function stopPreview() {
        fields.querySelectorAll('audio').forEach(player => player.pause());
    }

    function render() {
        stopPreview();
        fields.replaceChildren();
        const flow = currentFlow();
        removeFlow.disabled = !flow;
        addFlow.disabled = data.script.flows.length >= 20;
        if (!flow) return;
        const flowOption = group.selectedOptions[0];
        fields.append(textField(flow, 'name', '안내 이름', 70, false, name => {
            flowOption.textContent = name || '새 안내';
        }));
        fields.append(selectField(flow, 'trigger', '열리는 상황', Object.entries(triggers), trigger => {
            if (trigger === 'promotion' && flow.steps.length === 1 && !flow.steps[0].title && !flow.steps[0].message) {
                flow.steps[0].title = '{{사관이름}} {{호칭}}, 승급을 축하드려요!';
                flow.steps[0].message = '{{이전직급}}에서 승급하셨어요. 새 직급은 {{새직급}}입니다. 앞으로의 활약도 기대할게요.';
            }
            render();
        }));
        if (flow.trigger === 'promotion') {
            flow.promotionRank ??= '';
            fields.append(selectField(flow, 'promotionRank', '승급 후 직급', [
                ['', '모든 직급'], ...window.HistorianRanks.promotionChoices,
                ...Object.entries(promotionRoles).map(([key, name]) => [key, `${name} 진입`])
            ]));
            const tip = document.createElement('p');
            tip.textContent = '지정 직급 대사가 모든 직급 대사보다 우선합니다. 새 권한 구간에 진입하면 해당 구간의 업무 안내가 이어집니다.';
            fields.append(tip);
        }
        fields.append(selectField(flow, 'portrait', '이 안내의 그림', portraitOptions('전체 기본 그림 사용'), id => {
            showPortrait(id || data.script.portrait);
        }));

        flow.steps.forEach((step, index) => {
            const stage = document.createElement('fieldset');
            stage.style.cssText = 'min-width:0;margin:0 0 10px;padding:10px 12px;border:1px solid #415369;border-radius:6px;';
            const name = document.createElement('legend');
            name.textContent = `대사 ${index + 1}`;
            stage.append(name,
                textField(step, 'title', '제목', 90),
                textField(step, 'message', '대사', 600, true),
                selectField(step, 'kind', '단계 동작', [['dialogue', '대사만 표시'], ['department', '직무 선택 버튼 표시']]),
                selectField(step, 'target', '지도 강조 위치', Object.entries(targets)),
                voiceControls(step),
                selectField(step, 'portrait', '이 단계의 그림', portraitOptions('이 안내의 그림 사용'), id => {
                    showPortrait(id || flow.portrait || data.script.portrait);
                })
            );
            const move = offset => {
                const next = index + offset;
                [flow.steps[index], flow.steps[next]] = [flow.steps[next], flow.steps[index]];
                render();
                dirty();
            };
            const tools = document.createElement('div');
            tools.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
            tools.append(button('위로', () => move(-1), index === 0),
                button('아래로', () => move(1), index === flow.steps.length - 1),
                button('단계 삭제', () => { flow.steps.splice(index, 1); render(); dirty(); }));
            stage.append(tools);
            fields.append(stage);
        });
        fields.append(button('대사 단계 추가', () => { flow.steps.push(newStep()); render(); dirty(); }, flow.steps.length >= 20));
    }

    function refresh(selected = group.value) {
        populateSelect(group, data.script.flows.map(flow => [flow.id, flow.name]), selected);
        if (!group.value && group.options.length) group.selectedIndex = 0;
        populateSelect(globalPortrait, portraitOptions(), data.script.portrait);
        showPortrait(data.script.portrait);
        render();
    }

    function setLocked(locked) {
        busy = locked;
        for (const id of ['seoyeon-flow-toolbar', 'seoyeon-portraits', 'seoyeon-script-fields']) byId(id).inert = locked;
        save.disabled = locked || !data;
    }

    async function request(path, options) {
        const token = localStorage.getItem('token') || sessionStorage.getItem('token');
        const headers = { Authorization: `Bearer ${token || ''}`, ...options?.headers };
        const response = await fetch(path, { cache: 'no-store', ...options, headers });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || '왕서연 대사 설정에 연결할 수 없습니다.');
        return result;
    }

    async function load() {
        if (!section.open || data || busy) return;
        setLocked(true);
        report('안내를 불러오는 중…');
        try {
            const [settings, library, recordings] = await Promise.all([
                request('/api/seoyeon-dialogues'), request('/api/admin/seoyeon-portraits'), request('/api/admin/seoyeon-voices')
            ]);
            data = settings;
            portraits = library;
            voices = recordings;
            group.disabled = globalPortrait.disabled = file.disabled = false;
            refresh();
            report('');
        } catch (error) {
            report(error.message, true);
        } finally { setLocked(false); }
    }

    section.addEventListener('toggle', () => { if (section.open) void load(); else stopPreview(); });
    group.addEventListener('change', render);
    addFlow.addEventListener('click', () => {
        const flow = { id: crypto.randomUUID(), name: '새 안내', trigger: 'manual', portrait: '', steps: [newStep()] };
        data.script.flows.push(flow);
        refresh(flow.id);
        dirty();
    });
    removeFlow.addEventListener('click', () => {
        data.script.flows = data.script.flows.filter(flow => flow.id !== group.value);
        refresh();
        dirty();
    });
    globalPortrait.addEventListener('change', () => {
        data.script.portrait = globalPortrait.value;
        showPortrait(globalPortrait.value);
        dirty();
    });
    file.addEventListener('change', async () => {
        const image = file.files[0];
        if (!image || busy) return;
        if (image.size > 3 * 1024 * 1024) {
            file.value = '';
            return report('3MB 이하의 그림을 선택해 주세요.', true);
        }
        setLocked(true);
        report('그림을 등록하는 중…');
        try {
            const body = new FormData();
            body.append('portrait', image);
            const uploaded = await request('/api/admin/seoyeon-portraits', { method: 'POST', body });
            portraits.unshift(uploaded);
            refresh();
            showPortrait(uploaded.id);
            report('그림을 등록했습니다. 기본 그림, 안내 그림, 단계 그림 중에서 선택해 적용하세요.');
        } catch (error) {
            report(error.message, true);
        } finally {
            file.value = '';
            setLocked(false);
        }
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!data || busy) return;
        const incomplete = data.script.flows.find(flow => !flow.name.trim() || !flow.steps.length
            || flow.steps.some(step => !step.title.trim() || !step.message.trim()));
        if (incomplete) {
            group.value = incomplete.id;
            render();
            report('안내 이름과 한 단계 이상의 제목·대사를 입력해 주세요.', true);
            form.reportValidity();
            return;
        }
        if (data.script.flows.some(flow => ['guest', 'promotion'].includes(flow.trigger) && flow.steps.some(step => step.kind === 'department'))) {
            return report('서긍 첫 방문과 승급 안내의 단계 동작은 대사만 표시로 선택해 주세요.', true);
        }
        setLocked(true);
        report('저장 중…');
        try {
            const { revision } = await request('/api/admin/seoyeon-dialogues', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ script: data.script, revision: data.revision })
            });
            data.revision = revision;
            report('저장했습니다. 지도에서 안내를 다시 열면 반영됩니다.');
        } catch (error) {
            report(error.message, true);
        } finally { setLocked(false); }
    });

    if (location.hash === '#seoyeon-settings') section.open = true;
    void load();
})();
