/* Shared royal-family view for Goryeo, Baekje and Silla, based on the user's sheets. */
(function(global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.GoryeoRoyalLineage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const instances = new WeakMap();
  const profiles = {
    goryeo:{name:'고려',title:'고려 왕실 가계도',start:918,end:1392,count:34,eras:6,defaultYear:981,ticks:[918,1000,1100,1200,1300,1392]},
    baekje:{name:'백제',title:'백제 왕실 가계도',start:-18,end:660,count:31,eras:4,defaultYear:346},
    silla:{name:'신라',title:'신라 왕실 가계도',start:-57,end:935,count:56,eras:6,defaultYear:654}
  };
  function getDynasty(country) {
    if (country?._countryPhaseMissing) return null;
    if (isGoryeo(country)) return 'goryeo';
    const {names,start,end} = lineageIdentity(country);
    if (names.some(name => ['백제','백제百濟','百濟','십제','십제十濟','十濟','baekje'].includes(name))
      && (start === null || start <= 660) && (end === null || end >= -18)) return 'baekje';
    if (names.some(name => /^(?:신라|新羅|신라新羅|사로국|서라벌|silla)$/.test(name) || /서라벌.*사로국/.test(name))
      && (start === null || start <= 935) && (end === null || end >= -57)) return 'silla';
    return null;
  }
  function scopedRulers(data, country) {
    if (data.dynasty !== 'silla' || !country?.active_country_phase) return data.rulers;
    const {start,end,names} = lineageIdentity(country);
    if ((end !== null && end <= 502) || names.some(name => /사로국|서라벌/.test(name))) return data.rulers.filter(king => king.id <= 22);
    if (start !== null && start >= 503) return data.rulers.filter(king => king.id >= 23);
    return data.rulers;
  }
  const formatYear = value => Number(value) < 0 ? 'B.C. ' + Math.abs(Number(value)) : String(value);
  const rulerLabel = (data, king) => {
    if (!data.dynasty || data.dynasty === 'goryeo') return king.id === 3 || king.id === 10 ? `${king.name}(${king.hanja})` : king.name;
    return king.hanja && !king.name.includes(king.hanja) ? `${king.name} (${king.hanja})` : king.name;
  };
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s()（）·・_-]/g, '');
  const goryeoNames = new Set(['고려', '고려高麗', '高麗', 'goryeo', 'koryo'].map(normalize));
  const goguryeoNames = new Set(['고구려', '고구려高句麗', '고구려高麗', '고구리', '高句麗', 'goguryeo', 'koguryo', 'koguryŏ'].map(normalize));
  function lineageIdentity(country) {
    const entity = country?.active_country_phase || country || {};
    const year = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
    return {
      names: [entity.name, entity.name_ko, entity.name_zh, ...(Array.isArray(entity.aliases) ? entity.aliases : [])].filter(Boolean).map(normalize),
      start: year(entity.start_year ?? entity.start),
      end: year(entity.end_year ?? entity.end)
    };
  }
  function isGoryeo(country) {
    if (country?._countryPhaseMissing) return false;
    const { names, start, end } = lineageIdentity(country);
    // 高麗 is also the name of Goguryeo's 427–668 phase. Only the Wang-era
    // record may mount the 918–1392 reference lineage.
    if ((end !== null && end < 918) || (start !== null && start > 1392)) return false;
    if (names.some(name => goguryeoNames.has(name))) return false;
    return names.some(name => goryeoNames.has(name));
  }
  function isGoguryeo(country) {
    if (country?._countryPhaseMissing) return false;
    const { names, start, end } = lineageIdentity(country);
    if ((start !== null && start > 668) || (end !== null && end < -37)) return false;
    if (names.some(name => goguryeoNames.has(name))) return true;
    return end !== null && end <= 668 && names.some(name => goryeoNames.has(name));
  }
  function matchKing(ruler, entries) {
    const names = [ruler.name, ruler.hanja, ruler.given?.split(' ')[0]].filter(Boolean).map(normalize);
    const matches = entries.filter(entry => {
      const king = entry.king || entry;
      const name = normalize([king.name_ko, king.name, king.name_zh, king.title].filter(Boolean).join(' '));
      return names.some(part => name.includes(part));
    });
    matches.sort((a,b) => Math.abs(Number((a.king || a).start ?? (a.king || a).start_year) - ruler.start)
      - Math.abs(Number((b.king || b).start ?? (b.king || b).start_year) - ruler.start));
    if (matches.length > 1 && !Number.isFinite(Number((matches[0].king || matches[0]).start ?? (matches[0].king || matches[0]).start_year))) return null;
    return matches[0] || null;
  }
  function ancestry(data, id, seen = new Set()) {
    if (seen.has(id)) return [];
    seen.add(id);
    const king = data.rulers.find(item => item.id === id);
    if (!king) return [];
    return [...(king.parent ? ancestry(data, king.parent, seen) : []), ...(king.bridge || []),
      rulerLabel(data, king)];
  }
  function isCurrentKing(king, options) {
    const year = Number(options.year), month = Number(options.month) || 1;
    if (!Number.isFinite(year)) return false;
    const inReferenceReign = king.reigns ? String(king.reigns).split('·').some(part => {
      const years = part.match(/\d+/g)?.map(Number) || [];
      return years.length && year >= years[0] && year <= (years[1] ?? years[0]);
    }) : year >= king.start && year <= king.end;
    if (!inReferenceReign) return false;
    const entry = matchKing(king, options.kings || []);
    if (entry) {
      const record = entry.king || entry;
      const start = Number(record.start ?? record.start_year), end = Number(record.end ?? record.end_year);
      if (year === start && month < (Number(record.start_month) || 1)) return false;
      if (year === end && month > (Number(record.end_month) || 12)) return false;
    }
    return true;
  }
  function readShareState(search) {
    const params = new URLSearchParams(search), dynasty = params.get('lineage');
    const profile = profiles[dynasty];
    if (!profile) return null;
    const era = params.get('era'), ruler = Number(params.get('ruler'));
    const epoch = era === 'overview' ? -1 : /^\d+$/.test(era || '') && Number(era) < profile.eras ? Number(era) : -2;
    const king = Number.isInteger(ruler) && ruler >= 1 && ruler <= profile.count ? ruler : null;
    const rawYear = params.get('year');
    const year = /^-?\d+$/.test(rawYear || '') ? Number(rawYear) : profile.defaultYear;
    const month = Number(params.get('month'));
    return { ...(dynasty !== 'goryeo' ? {dynasty} : {}), epoch, king,
      year:year >= profile.start && year <= profile.end ? year : profile.defaultYear,
      month:Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1,
      ...(params.get('scope') === 'all' ? {fullDynasty:true} : {}) };
  }
  function shareView(data, requested = {}) {
    requested ??= {};
    let epoch = Number.isInteger(requested.epoch) && requested.epoch >= -2 && requested.epoch < data.epochs.length ? requested.epoch : -2;
    const king = data.rulers.find(row => row.id === requested.king);
    if (king && epoch !== -2 && epoch !== king.epoch) epoch = king.epoch;
    return { epoch, king:king?.id || null, ...(requested.fullDynasty ? {fullDynasty:true} : {}) };
  }
  function buildShareUrl(href, view = {}, time = {}, dynasty = 'goryeo') {
    const profile = profiles[dynasty] || profiles.goryeo;
    const url = new URL(href); url.search = ''; url.hash = '';
    url.searchParams.set('lineage',profiles[dynasty] ? dynasty : 'goryeo');
    if (view.epoch === -1) url.searchParams.set('era','overview');
    else if (Number.isInteger(view.epoch) && view.epoch >= 0 && view.epoch < profile.eras) url.searchParams.set('era',String(view.epoch));
    if (Number.isInteger(view.king) && view.king >= 1 && view.king <= profile.count) url.searchParams.set('ruler',String(view.king));
    if (Number.isInteger(time.year) && time.year >= profile.start && time.year <= profile.end) {
      url.searchParams.set('year',String(time.year));
      if (Number.isInteger(time.month) && time.month >= 1 && time.month <= 12) url.searchParams.set('month',String(time.month));
    }
    if (view.fullDynasty) url.searchParams.set('scope','all');
    return url.href;
  }
  function destroy(container) {
    const instance = instances.get(container);
    if (instance) { instance.cancelled = true; instance.cleanup?.(); instances.delete(container); }
    container?.classList.remove('grl-host');
  }
  async function mount(container, options = {}) {
    destroy(container);
    const instance = { cancelled:false }; instances.set(container, instance);
    container.classList.add('grl-host');
    const dynasty = options.dynasty || getDynasty(options.country) || 'goryeo';
    container.textContent = profiles[dynasty].title + '를 불러오는 중…';
    try {
      const response = await fetch('/api/royal-lineages/' + dynasty,{cache:'no-store'});
      if (!response.ok) throw Error('가계도 자료를 불러오지 못했습니다.');
      const state = await response.json();
      if (instance.cancelled || instances.get(container) !== instance) return;
      container.innerHTML = TEMPLATE;
      instance.cleanup = createView(container.querySelector('#goryeo-royal-lineage'), state, {...options,dynasty});
    } catch (error) {
      if (instance.cancelled) return;
      container.replaceChildren();
      const message = document.createElement('p'); message.className = 'grl-load-error'; message.textContent = error.message;
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '다시 불러오기'; retry.addEventListener('click', () => mount(container, options));
      container.append(message, retry);
    }
  }
  const rulerFields = [
    ['기본 정보','name','왕 이름','text'],['기본 정보','hanja','묘호 한자','text'],['기본 정보','given','휘','text'],
    ['기본 정보','start','첫 즉위 연도','number'],['기본 정보','end','마지막 재위 연도','number'],['기본 정보','range','재위 구간 표기','text'],
    ['기본 정보','reigns','반복 즉위 구간 (해당 시)','text'],['기본 정보','epoch','시대','epoch'],
    ['기본 정보','keyword','업적 키워드','text'],['기본 정보','quip','한 줄 설명','text'],['기본 정보','summary','주요 업적·설명','textarea'],
    ['가족 관계','parent','계보선의 선대 왕','parent'],['가족 관계','father','아버지','text'],['가족 관계','mother','어머니','text'],
    ['가족 관계','spouses','배우자 (한 줄에 한 명)','lines'],['가족 관계','bridge','선대 왕과의 중간 계대 (한 줄에 한 명)','lines'],
    ['가족 관계','blood','부계 관계 설명','text'],['가족 관계','disputed','부계에 이견이 있음','checkbox'],
    ['정국과 사건','power','정국 주도 인물','textarea'],['정국과 사건','context','정국·세력 설명','textarea'],
    ['정국과 사건','events','주요 사건 (연도 | 내용, 한 줄에 하나)','events'],['정국과 사건','neighbors','주변 국가','textarea'],
    ['추가 정보','posthumous','시호','text'],['추가 정보','reignNote','재위 관련 참고','textarea'],['추가 정보','reference','출처 링크','url'],
    ['추가 정보','achievement','업적 원문','textarea'],['추가 정보','event','사건 원문','textarea']
  ];
  const epochFields = [
    ['시대 정보','label','시대 이름','text'],['시대 정보','title','시대 제목','text'],['시대 정보','start','시작 연도','number'],['시대 정보','end','종료 연도','number'],
    ['시대 정보','power','정국 주도 인물','textarea'],['시대 정보','transition','시대 흐름 설명','textarea'],['시대 정보','events','주요 사건 (연도 | 내용, 한 줄에 하나)','events']
  ];
  function editorValues(form, fields) {
    const values = {};
    for (const [,key,,type] of fields) {
      const field = form.elements.namedItem(key);
      if (type === 'checkbox') values[key] = field.checked;
      else if (type === 'number' || type === 'epoch') values[key] = Number(field.value);
      else if (type === 'parent') values[key] = field.value ? Number(field.value) : null;
      else if (type === 'lines') values[key] = field.value.split('\n').map(line => line.trim()).filter(Boolean);
      else if (type === 'events') values[key] = parseEvents(field.value);
      else values[key] = field.value.trim();
    }
    return values;
  }
  function parseEvents(value) {
    return value.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const divider = line.indexOf('|');
      if (divider < 1 || !line.slice(divider + 1).trim()) throw Error('주요 사건은 “연도 | 내용” 형식으로 입력하세요.');
      return [line.slice(0,divider).trim(),line.slice(divider + 1).trim()];
    });
  }
  function openEditor(state, options, initial, onSaved) {
    const dialog = document.createElement('dialog'); dialog.className = 'grl-editor';
    dialog.setAttribute('aria-labelledby','grl-editor-title');
    const form = document.createElement('form'); form.className = 'grl-editor-form';
    const heading = document.createElement('h2'); heading.id = 'grl-editor-title'; heading.textContent = (profiles[options.dynasty || state.data.dynasty || 'goryeo'].name) + ' 왕계보 편집';
    const targetLabel = document.createElement('label'); targetLabel.textContent = '수정 대상';
    const picker = document.createElement('select'); picker.setAttribute('aria-label','수정 대상');
    for (const [title,type,rows] of [['왕별 정보','ruler',state.data.rulers],['시대별 설명','epoch',state.data.epochs]]) {
      const group = document.createElement('optgroup'); group.label = title;
      rows.forEach((row,index) => { const option = document.createElement('option'); option.value = type + ':' + (type === 'ruler' ? row.id : index); option.textContent = type === 'ruler' ? row.id + '대 ' + row.name : row.title; group.append(option); });
      picker.append(group);
    }
    picker.value = initial.type + ':' + initial.id; targetLabel.append(picker);
    const content = document.createElement('div'); content.className = 'grl-editor-fields';
    const status = document.createElement('p'); status.className = 'grl-editor-status'; status.setAttribute('role','status');
    const actions = document.createElement('div'); actions.className = 'grl-editor-actions';
    const save = document.createElement('button'); save.type = 'submit'; save.textContent = '저장';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '취소';
    actions.append(cancel,save); form.append(heading,targetLabel,content,status,actions); dialog.append(form);
    let selection = picker.value, fields = [], originalValues = {}, dirty = false, busy = false, disposed = false;
    const beforeUnload = event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload',beforeUnload);
    function close() { disposed = true; window.removeEventListener('beforeunload',beforeUnload); dialog.close(); dialog.remove(); }
    function cancelEdit(event) {
      event?.preventDefault();
      if (!busy && (!dirty || confirm('저장하지 않은 수정 내용을 취소할까요?'))) close();
    }
    cancel.addEventListener('click',cancelEdit); dialog.addEventListener('cancel',cancelEdit);
    function fill() {
      const [type,idText] = selection.split(':'), id = Number(idText);
      const row = type === 'ruler' ? state.data.rulers.find(king => king.id === id) : state.data.epochs[id];
      fields = type === 'ruler' ? rulerFields : epochFields;
      content.replaceChildren(); let group, groupTitle;
      for (const [section,key,label,type] of fields) {
        if (section !== groupTitle) {
          groupTitle = section; group = document.createElement('fieldset');
          const legend = document.createElement('legend'); legend.textContent = section; group.append(legend); content.append(group);
        }
        const wrapper = document.createElement('label'); wrapper.textContent = label;
        let input;
        if (['parent','epoch'].includes(type)) {
          input = document.createElement('select');
          if (type === 'parent') { const none = document.createElement('option'); none.value = ''; none.textContent = '연결하지 않음'; input.append(none); }
          const rows = type === 'parent' ? state.data.rulers.filter(king => king.id !== row.id) : state.data.epochs;
          rows.forEach((item,index) => { const option = document.createElement('option'); option.value = String(type === 'parent' ? item.id : index); option.textContent = type === 'parent' ? item.id + '대 ' + item.name : item.title; input.append(option); });
        } else if (['textarea','lines','events'].includes(type)) {
          input = document.createElement('textarea'); input.rows = key === 'achievement' ? 6 : 3;
        } else { input = document.createElement('input'); input.type = type; }
        input.name = key;
        if (type === 'checkbox') input.checked = !!row[key];
        else if (type === 'events') input.value = (row[key] || []).map(event => event.join(' | ')).join('\n');
        else if (type === 'lines') input.value = (row[key] || []).join('\n');
        else input.value = row[key] ?? '';
        if (['name','range','label','title','start','end'].includes(key)) input.required = true;
        if (type === 'number') { input.min = ['start','end'].includes(key) && (options.dynasty || state.data.dynasty || 'goryeo') !== 'goryeo' ? '-4000' : '1'; input.max = '9999'; input.step = '1'; }
        if (type === 'url') input.placeholder = 'https://';
        input.addEventListener('input',() => { dirty = true; status.textContent = '수정 중 · 저장 전입니다.'; });
        wrapper.append(input); group.append(wrapper);
      }
      originalValues = editorValues(form,fields); dirty = false; status.textContent = '';
    }
    picker.addEventListener('change',() => {
      if (busy || (dirty && !confirm('저장하지 않은 수정을 취소하고 다른 항목을 열까요?'))) { picker.value = selection; return; }
      selection = picker.value; fill();
    });
    form.addEventListener('submit',async event => {
      event.preventDefault(); if (busy || !form.reportValidity()) return;
      let values; try { values = Object.fromEntries(Object.entries(editorValues(form,fields)).filter(([key,value]) => JSON.stringify(value) !== JSON.stringify(originalValues[key]))); } catch (error) { status.textContent = error.message; return; }
      const [type,id] = selection.split(':'); busy = true;
      form.querySelectorAll('input,textarea,select,button').forEach(field => { field.disabled = true; });
      status.textContent = '저장 중…';
      try {
        const response = await fetch('/api/royal-lineages/' + (options.dynasty || state.data.dynasty || 'goryeo'),{method:'PATCH',headers:{'Content-Type':'application/json','Authorization':'Bearer ' + (options.getToken?.() || '')},body:JSON.stringify({type,id:Number(id),values,revision:state.revision})});
        const result = await response.json();
        if (!response.ok) throw Error(result.message || '저장에 실패했습니다. 입력은 유지됩니다.');
        if (disposed) return;
        Object.assign(state.data,result.data); state.revision = result.revision; dirty = false; close(); onSaved({type,id:Number(id)});
      } catch (error) { if (!disposed) status.textContent = error.message; }
      finally { busy = false; form.querySelectorAll('input,textarea,select,button').forEach(field => { field.disabled = false; }); }
    });
    fill(); document.body.append(dialog); dialog.showModal(); picker.focus();
    return close;
  }
  const TEMPLATE = "<section id=\"goryeo-royal-lineage\" lang=\"ko\" aria-labelledby=\"grl-title\">\n  <header class=\"grl-header\">\n    <h1 id=\"grl-title\">고려 왕실 가계도</h1>\n    <div class=\"grl-period-scale\" role=\"img\" aria-label=\"918년 고려 건국부터 1392년 공양왕 폐위까지\">\n      <div class=\"grl-scale-track\" aria-hidden=\"true\"></div>\n      <div class=\"grl-scale-ticks text-small tabular-nums\" aria-hidden=\"true\"></div>\n    </div>\n  </header>\n  <nav class=\"viz-row grl-navigation\" aria-label=\"가계도와 시대 선택\"></nav>\n  <section class=\"grl-current\" aria-labelledby=\"grl-chapter\">\n    <header class=\"grl-section-head\">\n      <h2 id=\"grl-chapter\">시대별 흐름</h2>\n      <span class=\"grl-window text-small tabular-nums\"></span>\n    </header>\n    <div class=\"grl-legend text-small\" hidden>\n      <span><span class=\"grl-legend-line\"></span>부자 관계</span>\n      <span><span class=\"grl-legend-line grl-dotted\"></span>사이 세대는 상세에 표시</span>\n      <span><span class=\"grl-legend-line grl-dashed\"></span>공민왕·우왕 부계에 이견</span>\n      <span>위에서 아래로 첫 즉위 순서</span>\n    </div>\n    <div class=\"grl-head text-small\" aria-hidden=\"true\"></div>\n    <div class=\"grl-rows\"></div>\n  </section>\n  <p class=\"sr-only grl-live\" aria-live=\"polite\"></p>\n  <footer class=\"grl-sources text-small\">\n    자료\n    <a href=\"https://docs.google.com/spreadsheets/d/1x7VwStnY1xjlr4-MfWfhsqJVdWJ5zNCDJkwELTsB494/edit\" target=\"_blank\" rel=\"noopener\">고려사 정리 시트</a>\n    <span aria-hidden=\"true\">·</span>\n    <a href=\"https://db.history.go.kr/id/kr\" target=\"_blank\" rel=\"noopener\">《고려사》</a>\n    <span aria-hidden=\"true\">·</span>\n    <a href=\"https://db.history.go.kr/goryeo/itemLevelKrList.do?itemId=kr&amp;parentId=kr_091r_0010_0020&amp;types=r\" target=\"_blank\" rel=\"noopener\">신종 왕자와 후손</a>\n  </footer>\n</section>";
  function createView(root, state, options) {
  const data = state.data;
  const dynasty = options.dynasty || data.dynasty || 'goryeo';
  const meta = {...profiles[dynasty],...(data.meta || {})};
  const phaseRulers = () => scopedRulers(data, options.country);
  let closeEditor = null;
  const rulers = new Map(data.rulers.map(king => [king.id, king]));
  const track = root.querySelector(".grl-scale-track");
  const ticks = root.querySelector(".grl-scale-ticks");
  const navigation = root.querySelector(".grl-navigation");
  const chapter = root.querySelector("#grl-chapter");
  const chapterYears = root.querySelector(".grl-window");
  const head = root.querySelector(".grl-head");
  const rows = root.querySelector(".grl-rows");
  const legend = root.querySelector(".grl-legend");
  const current = root.querySelector(".grl-current");
  const live = root.querySelector(".grl-live");
  const svgNS = "http://www.w3.org/2000/svg";
  const allRulers = -2;
  const overview = -1;
  let view = shareView(data, options.initialView);
  if (view.king && !phaseRulers().some(king => king.id === view.king)) view.fullDynasty = true;
  const displayRulers = () => view.fullDynasty ? data.rulers : phaseRulers();
  const eraVisible = index => displayRulers().some(king => king.epoch === index);
  function bounds() {
    const phase = options.country?.active_country_phase;
    if (view.fullDynasty || phaseRulers().length === data.rulers.length || !phase) return [meta.start,meta.end];
    return [Math.max(meta.start,Number(phase.start_year ?? phase.start)), Math.min(meta.end,Number(phase.end_year ?? phase.end) || meta.end)];
  }
  root.querySelector('#grl-title').textContent = meta.title;
  if (options.renderLineageNavigation) {
    const top = make('div','grl-phase-nav-top');
    const bottom = make('div','grl-phase-nav-bottom');
    root.querySelector('.grl-header').after(top);
    root.querySelector('.grl-sources').before(bottom);
    options.renderLineageNavigation(top);
    options.renderLineageNavigation(bottom);
  }
  root.querySelector('.grl-period-scale').setAttribute('aria-label',formatYear(meta.start) + '부터 ' + formatYear(meta.end) + '까지');
  const sourceFooter = root.querySelector('.grl-sources');
  if (dynasty !== 'goryeo') {
    const link = make('a','',meta.sourceTitle); link.href = meta.sourceUrl; link.target = '_blank'; link.rel = 'noopener';
    sourceFooter.replaceChildren(document.createTextNode('자료 · '),link,make('p','',meta.sourceNote));
  }
  const dashed = legend.querySelector('.grl-dashed');
  dashed.parentElement.replaceChildren(dashed,document.createTextNode(dynasty === 'goryeo' ? '공민왕·우왕 부계에 이견' : '사료에 부계 이설이 있음'));
  let frame = 0;

  function make(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  }

  function control(label, pressed, onClick) {
    const button = make("button", "btn", label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(pressed));
    button.addEventListener("click", onClick);
    return button;
  }

  function changeEpoch(epoch, focus) {
    if (view.epoch !== epoch) {
      view = {...view, epoch, king: null};
      render();
      live.textContent = chapter.textContent;
    }
    if (focus) navigation.querySelector('[aria-pressed="true"]')?.focus();
  }

  function renderScale() {
    track.replaceChildren();
    for (const [index, epoch] of data.epochs.entries()) {
      if (!eraVisible(index)) continue;
      const band = make("span", view.epoch === index ? "grl-current-band" : "");
      band.style.flexGrow = String(epoch.end - epoch.start);
      band.style.flexBasis = "0";
      track.append(band);
    }
  }

  function renderNavigation() {
    navigation.replaceChildren();
    navigation.append(
      control("전체 가계도", view.epoch === allRulers, () => changeEpoch(allRulers, true)),
      control("시대별 요약", view.epoch === overview, () => changeEpoch(overview, true))
    );
    if (phaseRulers().length < data.rulers.length) navigation.append(control('왕조 전체 ' + data.rulers.length + '대',Boolean(view.fullDynasty),() => {
      view = {...view,epoch:allRulers,king:null,fullDynasty:!view.fullDynasty}; render();
    }));
    for (const [index, epoch] of data.epochs.entries()) {
      if (!eraVisible(index)) continue;
      navigation.append(control(epoch.label, view.epoch === index, () => changeEpoch(index, true)));
    }
  }

  function events(items) {
    const section = make("div", "grl-events");
    section.append(make("span", "grl-mobile-label text-small", "주요 사건"));
    const list = make("ul", "grl-event-list");
    for (const [year, event] of items) {
      const row = make("li");
      row.append(make("span", "text-small tabular-nums", year), make("span", "", event));
      list.append(row);
    }
    section.append(list);
    return section;
  }

  function power(names, context) {
    const section = make("div", "grl-power");
    section.append(make("span", "grl-mobile-label text-small", "정국 주도 인물"));
    if (names) section.append(make("span", "", names));
    if (context) section.append(make("span", "grl-faction text-small", context));
    if (!names && !context) section.append(make("span", "grl-person-note text-small", "확인된 대표 인물 없음"));
    return section;
  }

  function edit(type, id) {
    closeEditor?.();
    closeEditor = openEditor(state, options, {type,id}, selected => {
      closeEditor = null;
      if (selected.type === 'ruler') { view.king = selected.id; const king = data.rulers.find(item => item.id === selected.id); view.epoch = king.epoch; }
      else { view.epoch = selected.id; view.king = null; }
      render(); live.textContent = '계보를 저장했습니다.';
    });
  }
  const pageControls = make('div','grl-page-controls');
  const shareStatus = make('p','grl-share-status text-small'); shareStatus.setAttribute('role','status');
  const shareButton = control('🔗',false,async () => {
    const url = buildShareUrl(window.location.href,view,options.getCurrentTime?.() || options,dynasty);
    try {
      await navigator.clipboard.writeText(url);
      shareStatus.textContent = '공유 링크를 복사했습니다.';
    } catch (_) { window.prompt('아래 왕계보 링크를 복사하세요.',url); }
  });
  shareButton.classList.add('grl-share-button');
  shareButton.setAttribute('aria-label','페이지 공유');
  shareButton.removeAttribute('aria-pressed');
  shareButton.title = '페이지 공유 링크 복사';
  root.querySelector('.grl-header').append(shareButton,pageControls,shareStatus);
  if (options.isAdmin) {
    const admin = pageControls;
    const button = control('✏️ 계보 편집',false,() => edit(view.king ? 'ruler' : view.epoch >= 0 ? 'epoch' : 'ruler',view.king || (view.epoch >= 0 ? view.epoch : 1)));
    admin.append(button);
  }

  function renderOverview() {
    for (const [index, epoch] of data.epochs.entries()) {
      if (!eraVisible(index)) continue;
      const row = make("article", "grl-row");
      const identity = make("div");
      identity.append(
        control(epoch.title, false, () => changeEpoch(index, true)),
        make("span", "grl-overview-date text-small tabular-nums", `${epoch.start}–${epoch.end}`)
      );
      row.append(identity, power(epoch.power, epoch.transition), events(epoch.events));
      rows.append(row);
    }
  }

  function familyPath(king) { return ancestry(data, king.id); }

  function achievementFor(king, compact) {
    const block = make("div", "grl-achievement");
    block.append(make("strong", "grl-keyword", king.keyword));
    if (!compact) block.append(make("span", "grl-quip text-small", king.quip));
    return block;
  }

  function detailFor(king) {
    const panel = make("div", "grl-detail card");
    panel.id = `grl-family-${king.id}`;
    panel.hidden = view.king !== king.id;
    const ancestry = make("ol", "grl-ancestry text-small");
    ancestry.setAttribute("aria-label", "부계 기준 왕실 계보");
    for (const [i, name] of familyPath(king).entries()) {
      const item = make("li");
      if (i) {
        const connector = make("span", "grl-arrow", "›");
        connector.setAttribute("aria-hidden", "true");
        item.append(connector);
      }
      item.append(make("span", "", name));
      ancestry.append(item);
    }
    if (king.disputed || (dynasty === 'goryeo' && king.id === 33)) {
      const context = make("li", "grl-person-note", dynasty === 'goryeo' ? "공민왕과 우왕의 관계는 사료에 이견" : '부계 이설: ' + king.father);
      ancestry.append(context);
    }
    panel.append(ancestry);
    const highlights = make("div", "grl-detail-overview");
    const achievement = make("section");
    achievement.append(achievementFor(king, false), make("p", "", king.summary));
    highlights.append(achievement);
    if (view.epoch === allRulers) highlights.append(power(king.power, king.context), events(king.events));
    panel.append(highlights);
    const facts = make("dl", "text-small");
    const items = [
      ["휘", king.given],
      [dynasty === 'goryeo' ? '시호' : '시호·이칭', king.posthumous],
      ["아버지", king.father],
      ["어머니", king.mother],
      ["주변 국가", king.neighbors],
      ["재위 구간", king.reigns || king.range]
    ];
    for (const [label, value] of items) {
      if (!value) continue;
      facts.append(make("dt", "", label), make("dd", "", value));
    }
    const spouses = make("dd");
    if (king.spouses.length) {
      const list = make("ul", "grl-spouses");
      list.append(...king.spouses.map(spouse => make("li", "", spouse)));
      spouses.append(list);
    } else {
      spouses.textContent = "시트에 기록 없음";
    }
    facts.append(make("dt", "", "배우자"), spouses);
    panel.append(facts);
    if (king.reignNote) panel.append(make("p", "grl-variation text-small", king.reignNote));
    if (king.reference) {
      const link = make("a", "grl-reference text-small", dynasty === 'goryeo' ? '《고려사》 관련 기록' : '시트의 원문 행 보기');
      link.href = king.reference;
      link.target = "_blank";
      link.rel = "noopener";
      panel.append(link);
    }
    const original = make("details", "grl-source-detail text-small");
    original.append(make("summary", "cursor-interaction", "시트의 업적·사건 원문"), make("p", "", king.achievement), make("p", "", king.event));
    panel.append(original);
    if (options.isAdmin) panel.append(control('✏️ 이 왕 정보 수정', false, () => edit('ruler',king.id)));
    const entry = matchKing(king, options.kings || []);
    if (entry && options.onOpenKing) {
      const actions = make("div", "grl-actions");
      const button = control("인물 상세 보기", false, () => options.onOpenKing(entry));
      actions.append(button); panel.append(actions);
    }
    return panel;
  }

  function chooseKing(id) {
    view.king = view.king === id ? null : id;
    for (const button of rows.querySelectorAll(".grl-king button")) {
      const isCurrent = Number(button.dataset.king) === view.king;
      button.setAttribute("aria-pressed", String(isCurrent));
      button.setAttribute("aria-expanded", String(isCurrent));
      root.querySelector("#" + button.getAttribute("aria-controls")).hidden = !isCurrent;
    }
    live.textContent = view.king ? `${rulers.get(id).name}의 가계 정보 표시` : "가계 정보 접힘";
    scheduleBranches();
  }

  function renderReigns(era) {
    const compact = era === allRulers;
    const overlay = document.createElementNS(svgNS, "svg");
    overlay.setAttribute("class", "grl-branches");
    overlay.setAttribute("aria-hidden", "true");
    rows.append(overlay);
    const displayedKings = compact ? displayRulers() : displayRulers().filter(item => item.epoch === era);
    for (const [index, king] of displayedKings.entries()) {
      if (compact && displayedKings[index - 1]?.epoch !== king.epoch) {
        rows.append(make("h3", "grl-epoch-label", data.epochs[king.epoch].title));
      }
      const row = make("article", "grl-row grl-kings");
      row.dataset.rulerId = String(king.id);
      if (isCurrentKing(king, options)) row.classList.add("grl-current-king");
      const identity = make("div", "grl-king");
      const mark = make("span", "grl-anchor");
      mark.dataset.king = String(king.id);
      mark.setAttribute("aria-hidden", "true");
      const label = rulerLabel(data, king);
      const button = control(`${king.id}대 ${label}`, view.king === king.id, () => chooseKing(king.id));
      button.dataset.king = String(king.id);
      button.setAttribute("aria-controls", `grl-family-${king.id}`);
      button.setAttribute("aria-expanded", String(view.king === king.id));
      identity.append(mark, button, make("span", "grl-reign text-small tabular-nums", king.reigns || king.range));
      identity.append(make("span", "grl-blood text-small", king.blood));
      if (isCurrentKing(king, options)) identity.append(make("span", "grl-current-badge", "지도 시점의 왕"));
      if (compact) {
        row.append(identity, achievementFor(king, true), make("div", "grl-compact-blood text-small", king.blood));
      } else {
        const context = make("div");
        context.append(achievementFor(king, false), events(king.events));
        row.append(identity, power(king.power, king.context), context);
      }
      row.append(detailFor(king));
      rows.append(row);
    }
    scheduleBranches();
  }

  function drawBranches() {
    const svg = rows.querySelector(".grl-branches");
    if (!svg) return;
    const bounds = rows.getBoundingClientRect();
    const anchors = new Map();
    for (const element of rows.querySelectorAll(".grl-anchor")) {
      const rect = element.getBoundingClientRect();
      anchors.set(Number(element.dataset.king), {
        x: rect.left + rect.width / 2 - bounds.left,
        y: rect.top + rect.height / 2 - bounds.top
      });
    }
    const sorted = [...anchors.keys()];
    const width = Math.max(1, anchors.get(sorted[0])?.x ?? 1);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(bounds.height));
    svg.replaceChildren();
    const groups = new Map();
    for (const id of sorted) {
      const king = rulers.get(id);
      if (!anchors.has(king.parent)) continue;
      const type = king.disputed ? "grl-is-dashed" : king.bridge?.length ? "grl-is-dotted" : "";
      const key = king.bridge?.length ? `branch:${king.id}` : `${king.parent}:${type}`;
      if (!groups.has(key)) groups.set(key, { parent: king.parent, type, children: [] });
      groups.get(key).children.push(king);
    }
    const activeLanes = [];
    for (const { parent, type, children } of [...groups.values()].sort((a, b) => a.parent - b.parent)) {
      const source = anchors.get(parent);
      const last = children.at(-1).id;
      let lane = activeLanes.findIndex(end => end < parent);
      if (lane < 0) lane = activeLanes.length;
      activeLanes[lane] = last;
      const branchX = Math.max(3, width - 9 - lane * Math.min(8, (width - 12) / 6));
      const endpoint = anchors.get(last);
      const path = document.createElementNS(svgNS, "path");
      const spokes = children.map(child => {
        const destination = anchors.get(child.id);
        return `M ${branchX} ${destination.y} H ${destination.x}`;
      });
      const highlight = parent === view.king || children.some(child => child.id === view.king);
      path.setAttribute("class", ["grl-branch", type, highlight ? "grl-related" : ""].filter(Boolean).join(" "));
      path.setAttribute("d", [`M ${source.x} ${source.y} H ${branchX} V ${endpoint.y}`, ...spokes].join(" "));
      svg.append(path);
    }
  }

  function scheduleBranches() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(drawBranches);
  }

  function render() {
    rulers.clear(); data.rulers.forEach(king => rulers.set(king.id,king));
    const era = data.epochs[view.epoch];
    const compact = view.epoch === allRulers;
    renderScale();
    renderNavigation();
    chapter.textContent = era?.title ?? (compact ? "가계도와 왕위 계승" : "시대별 흐름");
    const [start,end] = bounds();
    const list = displayRulers();
    const period = formatYear(start) + '–' + formatYear(end) + '년';
    chapterYears.textContent = era ? formatYear(era.start) + '–' + formatYear(era.end) + '년' : period + (compact ? ' · ' + (list.length === data.rulers.length ? list.length + '대' : list[0].id + '–' + list.at(-1).id + '대 · ' + list.length + '명') : '');
    current.classList.toggle("grl-compact", compact);
    head.classList.toggle("grl-kings", compact || Boolean(era));
    const labels = compact ? ["왕위 계승", "업적 키워드", "부계 관계"] : [era ? "왕위 계승과 가계" : "시대", "정국 주도 인물", era ? "업적과 주요 사건" : "주요 사건"];
    head.replaceChildren(...labels.map(name => make("span", "", name)));
    legend.hidden = !(compact || era);
    legend.querySelector('.grl-dotted').parentElement.hidden = false;
    legend.querySelector('.grl-dashed').parentElement.hidden = false;
    rows.replaceChildren();
    if (compact || era) renderReigns(view.epoch);
    else renderOverview();
    ticks.replaceChildren();
    const marks = [...new Set([start,...(meta.ticks || []).filter(year => year > start && year < end),end])];
    for (const year of marks) {
      const tick = make('span','',formatYear(year));
      tick.style.left = ((year - start) / Math.max(1,end - start) * 100) + '%'; ticks.append(tick);
    }
  }

  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleBranches) : null;
  observer?.observe(rows);
  render();
  const focusFrame = options.initialView?.king ? requestAnimationFrame(() => {
    root.querySelector('.grl-king [aria-expanded="true"]')?.scrollIntoView({block:'center'});
  }) : 0;
  return () => { observer?.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(focusFrame); closeEditor?.(); };
  }
  return { mount, destroy, isGoryeo, isGoguryeo, getDynasty, scopedRulers, matchKing, ancestry, isCurrentKing, parseEvents, readShareState, shareView, buildShareUrl };
});
