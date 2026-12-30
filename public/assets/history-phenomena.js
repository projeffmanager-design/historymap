(() => {
    'use strict';

    // Allow Korean particles after the term without matching a personal name such as 기홍수.
    const flood = /(?<![가-힣])대?홍수(?=$|[^가-힣]|(?:가|는|를|의|에(?:서|도)?|로(?:는|도|서)?|도|와|과|만|까지)(?![가-힣]))|범람|큰물|침수|洪水|大水|水災|水溢/u;
    const patterns = { flood };
    if (typeof module === 'object' && module.exports) module.exports = patterns;
    else window.historyPhenomena = patterns;
})();
