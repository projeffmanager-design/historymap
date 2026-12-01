/* Read-only map status. Uses the existing bounded diagnostics collector. */
(function(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MapDiagnosticsPanel = api.install(root);
})(typeof window === 'undefined' ? globalThis : window, function() {
    'use strict';
    function install(host) {
        const document = host.document;
        let settings = {}, panel = null, timer = null, generation = 0;
        const element = (tag, text) => {
            const node = document.createElement(tag);
            if (text !== undefined) node.textContent = text;
            return node;
        };
        function close() {
            generation++;
            if (timer !== null) host.clearInterval(timer);
            timer = null;
            if (panel) host.releaseAppPanel?.(panel);
            panel?.remove();
            panel = null;
        }
        function open() {
            if (panel) {
                host.bringAppPanelToFront?.(panel, { keepTimeControls:false });
                return;
            }
            for (const id of ['hamburger-menu-panel', 'hamburger-menu-overlay', 'hamburger-menu-btn']) {
                document.getElementById(id)?.classList.remove('active');
            }
            document.getElementById('hamburger-menu-btn')?.setAttribute('aria-expanded', 'false');
            const stamp = ++generation;
            panel = element('section');
            panel.id = 'map-diagnostics-panel';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', '지도 상태 진단');
            const header = element('header');
            const button = (label, action) => {
                const node = element('button', label);
                node.type = 'button';
                node.onclick = () => {
                    try { action(); }
                    catch (error) { status.textContent = error.message; }
                };
                return node;
            };
            header.append(element('strong', '🩺 지도 상태 진단'), button('닫기', close));
            const status = element('p', '서버 상태를 확인하는 중…');
            status.setAttribute('role', 'status');
            const info = element('div'), requests = element('div'), chart = element('canvas');
            chart.width = 900;
            chart.height = 160;
            chart.setAttribute('aria-label', 'JS 메모리 사용량 추이');
            chart.setAttribute('role', 'img');
            let server = null;
            function draw(sampleNow = false) {
                const collector = host.MapDiagnostics;
                if (!collector) { status.textContent = '진단 수집기가 준비되지 않았습니다.'; return; }
                if (sampleNow || !collector.report().samples.length) collector.sample();
                const report = collector.report(), latest = report.samples.at(-1) || {};
                info.replaceChildren();
                const local = ['127.0.0.1', 'localhost', '::1'].includes(host.location.hostname);
                for (const text of [
                    '접속 환경: ' + (local ? '로컬' : server?.environment || '외부 서버') + ' · ' + host.location.origin,
                    '브라우저 코드: ' + report.edition,
                    '서버 코드: ' + (server?.edition || '확인 중') + ' · 커밋 ' + (server?.commit || '식별값 없음')
                ]) info.append(element('p', text));
                const code = element('details'), summary = element('summary', '불러온 코드 파일');
                code.append(summary, element('p', report.code));
                info.append(code);
                const labels = { marker:'마커', territory:'영토', source:'원전 사료', history:'역사 기록' };
                for (const [kind, row] of Object.entries(server?.data || {})) {
                    info.append(element('div', (labels[kind] || '자료') + ' 갱신: '
                        + (row.updatedAt ? new Date(row.updatedAt).toLocaleString('ko-KR') : '기록 없음')
                        + (row.available === false ? ' · 조회 실패' : '')));
                }
                const saved = report.lastSave;
                info.append(element('p', saved
                    ? '최근 저장: ' + (saved.ok ? '성공' : '실패') + ' · ' + new Date(saved.time).toLocaleString('ko-KR')
                        + ' · ' + saved.method + ' ' + saved.path + ' · HTTP ' + saved.status
                        + (saved.revision !== null ? ' · v' + saved.revision : '')
                    : '최근 저장: 이 페이지를 연 뒤 아직 기록이 없습니다.'));
                info.append(element('p', latest.heapUsed
                    ? 'JS 메모리: ' + (latest.heapUsed / 1048576).toFixed(1) + ' MB / 한도 '
                        + (latest.heapLimit / 1048576).toFixed(0) + ' MB'
                    : '이 브라우저는 JS 힙 사용량을 제공하지 않습니다.'));
                info.append(element('p', 'DOM ' + (latest.domNodes || 0) + '개 · 마커 ' + (latest.markers || 0)
                    + '개 · 타일 추정 ' + ((latest.residentBytes || 0) / 1048576).toFixed(1)
                    + ' MB · 대기 작업 ' + (latest.workerQueued || 0) + '개'));
                const context = chart.getContext('2d'), samples = report.samples.filter(row => row.heapUsed);
                context.clearRect(0, 0, chart.width, chart.height);
                context.fillStyle = '#b8c9d3';
                context.font = '13px system-ui';
                context.fillText('JS 힙 사용량 (최근 ' + samples.length + '개 표본)', 10, 18);
                const maximum = Math.max(...samples.map(row => row.heapUsed), 1);
                context.strokeStyle = '#67d9e8';
                context.lineWidth = 2;
                context.beginPath();
                samples.forEach((row, index) => {
                    const x = 10 + (chart.width - 20) * index / Math.max(1, samples.length - 1);
                    const y = chart.height - 15 - (chart.height - 45) * row.heapUsed / maximum;
                    if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
                });
                context.stroke();
                requests.replaceChildren(element('h3', '최근 느린 요청·작업'));
                const slow = report.requests.filter(row => row.duration > 1000 || row.status >= 400 || row.status === 0).slice(-15).reverse();
                for (const row of slow) requests.append(element('p', row.method + ' ' + row.path + ' · ' + row.status + ' · ' + Math.round(row.duration) + ' ms'));
                requests.append(element('p', '50ms 이상 브라우저 작업 ' + report.slowTasks.length + '건 · 최근 최장 '
                    + Math.round(Math.max(...report.slowTasks.map(row => row.duration), 0)) + ' ms'));
                if (!slow.length) requests.append(element('p', '1초 이상 걸리거나 실패한 요청이 없습니다.'));
            }
            panel.append(header, element('p', '최근 요청 100개와 메모리 표본 60개를 이 브라우저에서만 기록합니다.'),
                status, info, chart, button('지금 새로 측정', () => draw(true)),
                button('진단 파일 저장', () => host.MapDiagnostics?.download(server)), requests);
            document.body.append(panel);
            panel.addEventListener('pointerdown', () => host.bringAppPanelToFront?.(panel, { keepTimeControls:false }));
            host.bringAppPanelToFront?.(panel, { keepTimeControls:false });
            draw(true);
            const token = settings.getToken?.() || host.localStorage.getItem('token') || host.sessionStorage.getItem('token');
            host.fetch('/api/map-diagnostics', { cache:'no-store', headers:token ? { Authorization:'Bearer ' + token } : {} })
                .then(async response => {
                    const data = await response.json();
                    if (!response.ok) throw new Error(data.message || '지도 상태를 불러오지 못했습니다.');
                    if (stamp !== generation) return;
                    server = data;
                    status.textContent = '';
                    draw();
                })
                .catch(error => { if (stamp === generation) status.textContent = error.message; });
            timer = host.setInterval(() => { if (!document.hidden) draw(); }, 30000);
        }
        return { configure:options => { settings = options; }, open, close };
    }
    return { install };
});
