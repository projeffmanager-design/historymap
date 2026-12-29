'use strict';

document.addEventListener('DOMContentLoaded', () => {
    const byId = id => document.getElementById(id);
    const list = byId('issue-list');
    const message = byId('loading-msg');
    const article = byId('md-content');
    const editor = byId('newsletter-editor');
    const title = byId('newsletter-title');
    const date = byId('newsletter-date');
    const content = byId('newsletter-content');
    const status = byId('newsletter-edit-status');
    const preview = byId('newsletter-preview');
    const newButton = byId('newsletter-new');
    const editButton = byId('newsletter-edit');
    const deleteButton = byId('newsletter-delete');
    const embedded = window.self !== window.top;
    const popup = embedded || !!window.opener || new URLSearchParams(location.search).get('popup') === '1';
    let current = null;
    let draft = null;
    let canEdit = false;
    let busy = false;
    let loadId = 0;

    document.body.classList.toggle('popup-mode', popup);
    document.body.classList.toggle('embedded-mode', embedded);

    function token() {
        return localStorage.getItem('token') || sessionStorage.getItem('token');
    }

    async function adminRequest(path, options = {}) {
        const response = await fetch('/api/newsletter' + path, {
            ...options,
            headers: { Authorization: 'Bearer ' + (token() || ''), 'Content-Type': 'application/json' }
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || '요청을 처리하지 못했습니다.');
        return result;
    }

    function updateControls() {
        newButton.hidden = !canEdit || !!draft;
        editButton.hidden = !canEdit || !current || !!draft;
        editButton.disabled = busy;
        newButton.disabled = busy;
        editor.hidden = !draft;
        deleteButton.hidden = !draft?.slug;
        editor.querySelector('fieldset').disabled = busy;
    }

    async function checkAccess() {
        try {
            canEdit = !!token() && (await adminRequest('/editor')).canEdit;
        } catch {
            canEdit = false;
        }
        updateControls();
    }

    function fields() {
        return { title: title.value, date: date.value, content: content.value };
    }

    function dirty() {
        return draft && Object.entries(fields()).some(([key, value]) => value !== draft[key]);
    }

    function mayLeave() {
        return !busy && (!dirty() || window.confirm('저장하지 않은 편집을 닫을까요?'));
    }

    function closePopup() {
        if (!mayLeave()) return;
        finishEditing();
        if (embedded) window.parent.postMessage({ type: 'nl-close' }, location.origin);
        else if (window.opener) window.close();
        else document.body.classList.remove('popup-mode');
    }

    byId('nl-close-btn').addEventListener('click', closePopup);
    document.body.addEventListener('click', event => {
        if (popup && event.target === document.body) closePopup();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && popup) closePopup();
    });
    window.addEventListener('focus', checkAccess);
    window.addEventListener('beforeunload', event => {
        if (!dirty()) return;
        event.preventDefault();
        event.returnValue = '';
    });

    function renderMarkdown(target, markdown, heading) {
        const parserReady = !!(window.marked?.parse && window.DOMPurify?.sanitize);
        target.classList.toggle('newsletter-plain', !parserReady);
        if (!parserReady) {
            target.textContent = markdown;
            return;
        }
        target.innerHTML = window.DOMPurify.sanitize(window.marked.parse(markdown), {
            ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'img', 'br', 'hr', 'strong', 'b', 'em', 'i', 'del', 's',
                'blockquote', 'ul', 'ol', 'li', 'code', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'span'],
            ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'start', 'align', 'colspan', 'rowspan'],
            ALLOW_DATA_ATTR: false
        });
        if (!target.querySelector('h1') && heading) {
            const h1 = document.createElement('h1');
            h1.textContent = heading;
            target.prepend(h1);
        }
    }

    function finishEditing() {
        draft = null;
        preview.hidden = true;
        status.textContent = '';
        article.hidden = !current;
        updateControls();
    }

    function startEditing(issue) {
        if (!canEdit || busy) return;
        draft = issue || { title: '', date: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), content: '' };
        title.value = draft.title;
        date.value = draft.date;
        content.value = draft.content;
        status.textContent = '';
        article.hidden = true;
        message.hidden = true;
        byId('newsletter-save').textContent = issue ? '수정 저장' : '발행하기';
        updateControls();
        title.focus();
    }

    newButton.addEventListener('click', () => startEditing(null));
    editButton.addEventListener('click', () => { if (current) startEditing(current); });
    byId('newsletter-cancel').addEventListener('click', () => {
        if (!mayLeave()) return;
        finishEditing();
        message.hidden = !!current;
        if (!current) message.textContent = '발행 목록에서 호를 선택하세요.';
    });

    byId('newsletter-preview-button').addEventListener('click', () => {
        preview.hidden = !preview.hidden;
        if (!preview.hidden) renderMarkdown(preview, content.value, title.value);
    });
    editor.addEventListener('input', () => {
        if (!preview.hidden) renderMarkdown(preview, content.value, title.value);
    });

    async function encodeImage(file) {
        if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(file.type)) {
            throw new Error('JPG, PNG, WebP, GIF 또는 AVIF 사진을 붙여넣어 주세요.');
        }
        const bitmap = await createImageBitmap(file);
        try {
            const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const encoded = canvas.toDataURL('image/webp', .8);
            if (!encoded.startsWith('data:image/webp;base64,')) throw new Error('이 브라우저에서 사진을 변환할 수 없습니다.');
            return encoded.split(',')[1];
        } finally {
            bitmap.close();
        }
    }

    content.addEventListener('paste', async event => {
        const images = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
        if (!images.length) return;
        event.preventDefault();
        if (!canEdit || busy || !draft) return;

        let position = content.selectionEnd;
        busy = true;
        status.textContent = '사진을 넣는 중…';
        updateControls();
        try {
            for (const image of images) {
                const { url } = await adminRequest('/images', {
                    method: 'POST', body: JSON.stringify({ data: await encodeImage(image) })
                });
                content.setRangeText('\n\n![](' + url + ')\n\n', position, position, 'end');
                position = content.selectionEnd;
                preview.hidden = false;
                renderMarkdown(preview, content.value, title.value);
            }
            status.textContent = '본문에 사진을 넣었습니다.';
        } catch (error) {
            status.textContent = error.message || '사진을 붙여넣지 못했습니다.';
        } finally {
            busy = false;
            updateControls();
            content.focus();
        }
    });

    async function publish(remove = false) {
        if (!draft || busy) return;
        if (remove && !window.confirm('이 호를 발행 목록에서 삭제할까요?')) return;
        const { slug, revision } = draft;
        busy = true;
        updateControls();
        status.textContent = remove ? '삭제하는 중…' : '저장하는 중…';
        try {
            const result = await adminRequest(slug ? '/' + encodeURIComponent(slug) : '', {
                method: remove ? 'DELETE' : slug ? 'PUT' : 'POST',
                body: JSON.stringify(remove ? { revision } : { ...fields(), revision })
            });
            finishEditing();
            await loadList(remove ? null : result.slug);
        } catch (error) {
            status.textContent = error.message;
        } finally {
            busy = false;
            updateControls();
        }
    }

    editor.addEventListener('submit', event => { event.preventDefault(); publish(); });
    deleteButton.addEventListener('click', () => publish(true));

    async function loadIssue(issue, button) {
        const request = ++loadId;
        list.querySelector('[aria-current]')?.removeAttribute('aria-current');
        button.setAttribute('aria-current', 'true');
        current = null;
        updateControls();
        article.hidden = true;
        message.hidden = false;
        message.textContent = '불러오는 중…';
        try {
            const response = await fetch('/api/newsletter/' + encodeURIComponent(issue.slug));
            if (!response.ok) throw new Error();
            const markdown = await response.text();
            if (request !== loadId) return;
            renderMarkdown(article, markdown, issue.title);
            current = { ...issue, content: markdown, revision: Number(response.headers.get('X-Newsletter-Revision')) };
            article.hidden = false;
            message.hidden = true;
            document.querySelector('main').scrollTop = 0;
            updateControls();
        } catch {
            if (request === loadId) message.textContent = '내용을 불러올 수 없습니다.';
        }
    }

    async function loadList(slug) {
        ++loadId;
        current = null;
        article.hidden = true;
        message.hidden = false;
        message.textContent = '불러오는 중…';
        try {
            const response = await fetch('/api/newsletter');
            if (!response.ok) throw new Error();
            const issues = (await response.json()).reverse();
            list.replaceChildren();
            byId('issue-count').textContent = issues.length + '호';
            let selected;
            for (const [index, issue] of issues.entries()) {
                const item = document.createElement('li');
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.idx = '#' + (issues.length - index);
                const name = document.createElement('span');
                name.className = 'issue-title';
                name.textContent = issue.title;
                const time = document.createElement('span');
                time.className = 'issue-date';
                const [year, month, day] = issue.date.split('-').map(Number);
                time.textContent = year + '년 ' + month + '월 ' + day + '일';
                button.append(name, time);
                button.addEventListener('click', () => {
                    if (!mayLeave()) return;
                    finishEditing();
                    loadIssue(issue, button);
                });
                item.append(button);
                list.append(item);
                if (!selected || issue.slug === slug) selected = { issue, button };
            }
            if (selected) await loadIssue(selected.issue, selected.button);
            else message.textContent = '발행된 호가 없습니다.';
        } catch {
            list.replaceChildren();
            message.textContent = '발행 목록을 불러올 수 없습니다.';
        }
    }

    for (const id of ['newsletter-marked', 'newsletter-purify']) {
        byId(id).addEventListener('load', () => {
            if (current && !draft) renderMarkdown(article, current.content, current.title);
            if (draft && !preview.hidden) renderMarkdown(preview, content.value, title.value);
        });
    }
    checkAccess();
    loadList();
});
