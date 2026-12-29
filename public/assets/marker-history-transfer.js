window.openMarkerHistoryTransfer = function ({ record, source, search, move, onSaved }) {
    if (document.getElementById('marker-history-transfer')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'marker-history-transfer';
    dialog.innerHTML = `
        <form method="dialog"><h3>역사 기록 옮기기</h3><button aria-label="닫기">×</button></form>
        <div class="marker-transfer-card" draggable="true"></div>
        <label for="marker-transfer-search">대상 마커 검색</label>
        <input id="marker-transfer-search" type="search" autocomplete="off" placeholder="마커 이름 또는 역사 지명">
        <p class="marker-transfer-status" role="status">카드를 검색 결과로 끌어 놓거나 대상 마커를 누르세요.</p>
        <div class="marker-transfer-results"></div>
    `;
    const card = dialog.querySelector('.marker-transfer-card');
    const input = dialog.querySelector('input');
    const list = dialog.querySelector('.marker-transfer-results');
    const status = dialog.querySelector('[role="status"]');
    const format = (year, month, fallback) => year == null || year === '' ? fallback
        : `${Number(year) < 0 ? '기원전 ' : ''}${Math.abs(Number(year))}년${month ? ` ${month}월` : ''}`;
    const title = document.createElement('strong');
    title.textContent = record.name || '이름 없는 기록';
    const period = document.createElement('span');
    period.textContent = [source.name, `${format(record.start_year, record.start_month, '시작 미상')} ~ ${format(record.end_year, record.end_month, '종료 미상')}`].join(' · ');
    card.append(title, period);
    let timer;
    let controller;
    let dragging = false;
    let busy = false;

    async function choose(target) {
        if (busy || !confirm(`「${title.textContent}」 기록을 「${source.name}」에서 「${target.name}」으로 옮길까요?`)) return;
        busy = true;
        input.disabled = true;
        dialog.querySelector('form button').disabled = true;
        list.inert = true;
        status.textContent = '기록을 옮기는 중…';
        let saved;
        try {
            try {
                saved = await move(target, false);
            } catch (error) {
                if (error.code !== 'HISTORY_PERIOD_OVERLAP') throw error;
                if (!confirm('대상에 기간이 겹치는 역사 기록이 있습니다. 두 기록을 모두 유지하면서 옮길까요?')) {
                    status.textContent = '이동을 취소했습니다.';
                    return;
                }
                saved = await move(target, true);
            }
            await onSaved(saved);
            dialog.close();
        } catch (error) {
            if (saved) {
                dialog.close();
                alert('기록은 서버에 이동했습니다. 화면을 새로고침해 주세요.');
            }
            else status.textContent = error.message || '기록을 옮기지 못했습니다.';
        } finally {
            busy = false;
            input.disabled = false;
            dialog.querySelector('form button').disabled = false;
            list.inert = false;
        }
    }

    function renderTargets(targets) {
        list.replaceChildren();
        for (const target of targets) {
            if (String(target._id) === String(source._id)) continue;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = target.matched_history_name
                ? `${target.name} · ${target.matched_history_name}` : target.name;
            button.addEventListener('click', () => choose(target));
            button.addEventListener('dragover', event => {
                if (!dragging || busy) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                button.classList.add('drag-target');
            });
            button.addEventListener('dragleave', () => button.classList.remove('drag-target'));
            button.addEventListener('drop', event => {
                if (!dragging || busy) return;
                event.preventDefault();
                button.classList.remove('drag-target');
                choose(target);
            });
            list.append(button);
        }
        status.textContent = list.children.length ? '카드를 내려놓거나 대상 마커를 누르세요.' : '이동할 다른 마커를 찾지 못했습니다.';
    }

    card.addEventListener('dragstart', event => {
        dragging = true;
        event.dataTransfer.setData('text/plain', title.textContent);
        event.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragend', () => {
        dragging = false;
        list.querySelectorAll('.drag-target').forEach(button => button.classList.remove('drag-target'));
    });
    input.addEventListener('input', () => {
        clearTimeout(timer);
        controller?.abort();
        list.replaceChildren();
        const query = input.value.trim();
        if (!query) { status.textContent = '대상 마커의 이름을 입력하세요.'; return; }
        const next = new AbortController();
        controller = next;
        status.textContent = '대상 마커 검색 중…';
        timer = setTimeout(async () => {
            try {
                const targets = await search(query, next.signal);
                if (!next.signal.aborted) renderTargets(targets);
            } catch (error) {
                if (!next.signal.aborted) status.textContent = error.message || '검색에 실패했습니다.';
            }
        }, 220);
    });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
        clearTimeout(timer);
        controller?.abort();
        dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
};
