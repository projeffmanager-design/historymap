/* Navigation between the dated names of one country; independent of lineage content. */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RoyalLineageNavigation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const idOf = value => String(value?.$oid || value || '');
  const yearOf = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  const monthOf = value => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 12 ? Number(value) : 1;
  function getTargets(current, country, time = {}) {
    const phases = (Array.isArray(country?.history) ? country.history : [])
      .map((phase, index) => ({phase, index, year:yearOf(phase.start_year ?? phase.start), month:monthOf(phase.start_month)}))
      .filter(row => row.year !== null)
      .sort((a,b) => a.year - b.year || a.month - b.month || a.index - b.index);
    const active = current?.active_country_phase;
    let index = -1;
    if (active) {
      if (active._id) index = phases.findIndex(row => idOf(row.phase._id) === idOf(active._id));
      if (index < 0) index = phases.findIndex(row => row.phase.name === active.name
        && row.year === yearOf(active.start_year ?? active.start) && row.month === monthOf(active.start_month));
    } else {
      const year = yearOf(time.year);
      if (year !== null) {
        const point = year * 12 + monthOf(time.month) - 1;
        // Match the effective-country resolver: the latest starting active phase wins.
        phases.forEach((row, i) => {
          const endYear = yearOf(row.phase.end_year ?? row.phase.end);
          const endMonth = row.phase.end_month == null || row.phase.end_month === '' ? 12 : monthOf(row.phase.end_month);
          const end = endYear === null ? Infinity : endYear * 12 + endMonth - 1;
          if (point >= row.year * 12 + row.month - 1 && point <= end) index = i;
        });
      }
    }
    if (index < 0) return { previous:null, next:null };
    function target(row) {
      return row ? { countryId:idOf(country?._id || current?._id), phase:row.phase,
        year:row.year, month:row.month, name:row.phase.name || row.phase.name_zh || '국호 미상' } : null;
    }
    return { previous:target(phases[index - 1]), next:target(phases[index + 1]) };
  }
  function render(host, current, country, options = {}) {
    if (!host) return;
    host.replaceChildren();
    const targets = getTargets(current, country, options.time);
    host.hidden = !targets.previous && !targets.next;
    if (host.hidden) return;
    const doc = host.ownerDocument;
    const nav = doc.createElement('nav');
    nav.className = 'royal-phase-navigation';
    nav.setAttribute('aria-label','왕계보 이전·다음 국호');
    for (const direction of ['previous','next']) {
      const target = targets[direction];
      if (!target) continue;
      const label = direction === 'previous' ? '이전 국호' : '다음 국호';
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'royal-phase-link royal-phase-' + direction;
      button.dataset.direction = direction;
      button.setAttribute('aria-label',label + ' ' + target.name + ' 왕계보 보기');
      button.title = label + ' · ' + target.name + ' · ' + (target.year < 0 ? 'B.C. ' + -target.year : 'A.D. ' + target.year) + '년 ' + target.month + '월';
      const small = doc.createElement('span'); small.textContent = label;
      const name = doc.createElement('strong');
      name.textContent = direction === 'previous' ? '← ' + target.name : target.name + ' →';
      button.append(small, name);
      button.addEventListener('click', () => options.onSelect?.(target));
      nav.append(button);
    }
    host.append(nav);
  }
  return { getTargets, render };
});
