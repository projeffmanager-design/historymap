/* Shared by the main globe and legacy map. Counts retain their survey scope. */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DuckHabitats = api;
})(typeof window !== 'undefined' ? window : globalThis, function() {
  'use strict';
  function escape(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function(c) {
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  }
  function quantity(d) {
    var count = d.population_count;
    if (count === null || count === undefined || count === '' || !Number.isFinite(Number(count)) || Number(count) < 0) return '미확인';
    var n = Number(count).toLocaleString('ko-KR');
    var unit = d.population_kind === 'cumulative' ? '마리·회' : '마리';
    return (d.population_qualifier === '약' ? '약 ' : '') + n + ' ' + unit + (d.population_qualifier === '이상' ? ' 이상' : '');
  }
  function popup(d) {
    function row(label, text) {
      return '<tr><th style="text-align:left;vertical-align:top;width:65px;color:#adc3ce;padding:3px 8px 3px 0;font-weight:400">' + escape(label) + '</th><td style="padding:3px 0">' + escape(text || '미확인') + '</td></tr>';
    }
    var label = d.population_kind === 'cumulative' ? '누적 관측' : d.population_kind === 'observed' ? '관측 수량' : '보고·추정';
    var maxHeight = Math.max(140, Math.min(340, typeof window !== 'undefined' ? window.innerHeight - 220 : 340));
    var s = '<div class="duck-habitat-popup" style="min-width:210px;max-height:' + maxHeight + 'px;overflow:auto;font-size:12px;line-height:1.6;color:#e8d9b8;overflow-wrap:anywhere">'
      + '<strong style="font-size:14px">🦆 ' + escape(d.name_ko || d.name) + '</strong>'
      + '<div style="color:#93c5dd;font-size:11px;margin:3px 0 6px">현대 관측 참고 · ' + escape(d.region) + '</div>'
      + '<table style="width:100%;border-collapse:collapse;font-size:11px">'
      + row('종류', d.species) + row(label, quantity(d)) + row('집계 범위', d.population_scope) + row('조사 시기', d.survey_period) + '</table>'
      + '<p style="margin:7px 0;color:#c1d7e3">' + escape(d.description) + '</p>'
      + '<p style="margin:7px 0;font-size:11px;color:#b7bdc5">' + escape(d.population_note) + '</p>'
      + '<div style="padding-top:6px;border-top:1px solid #425366;font-size:10px;color:#adb5bf">선택한 역사 연도의 개체수가 아닌 현대 자료입니다. ' + escape(d.coordinate_note || '습지 대표 지점 · 위치 근사치') + '</div>';
    (Array.isArray(d.sources) ? d.sources : []).forEach(function(source) {
      if (!/^https?:\/\//i.test(source.url || '')) return;
      s += '<div style="margin-top:5px;font-size:10px"><a style="color:#91c9eb" href="' + escape(source.url) + '" target="_blank" rel="noopener noreferrer">↗ ' + escape(source.title || '출처') + '</a></div>';
    });
    if (/^[a-f0-9]{24}$/i.test(String(d._id))) {
      s += '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:8px"><button class="resource-edit-btn" onclick="rcOpenMarkerEdit(\'' + d._id + '\')">✏️ 편집</button><button class="resource-edit-btn" onclick="rcDeleteMarker(\'' + d._id + '\',\'resources\')">삭제</button></div>';
    }
    return s + '</div>';
  }
  return { popup: popup, quantity: quantity, escape: escape };
});
