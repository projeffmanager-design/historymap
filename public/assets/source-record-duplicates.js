(() => {
    const lunarMonths = ['', '正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
    const plainText = value => String(value ?? '').normalize('NFKC').trim();
    const compact = value => value.replace(/[\p{P}\s]/gu, '');

    function key(record) {
        const year = Number(record.year);
        const month = Number(record.month);
        const source = plainText(record.source).replace(/\s+/g, '');
        if (!source || !Number.isInteger(year) || year === 0 || !lunarMonths[month]) return null;
        let content = plainText(record.content);
        const monthPrefix = new RegExp(`^(?:○\\s*)?(?:[\\p{Script=Han}]{1,8}[宗祖帝王君](?:元|[一二三四五六七八九十百]+)年\\s*)?${lunarMonths[month]}月(?:[\\s.。,:，：]+|(?=[\\p{Script=Han}]))`, 'u');
        content = compact(content.replace(monthPrefix, ''));
        if (content.length < 4) return null;
        return JSON.stringify([year, month, source, record.content_type || '', content]);
    }

    function group(records) {
        const groups = new Map();
        const entries = [];
        for (const record of records) {
            const identity = key(record);
            if (!identity || !groups.has(identity)) {
                const entry = { primary:record, duplicates:[] };
                entries.push(entry);
                if (identity) groups.set(identity, entry);
                continue;
            }
            const entry = groups.get(identity);
            if (plainText(record.content).length > plainText(entry.primary.content).length) {
                entry.duplicates.push(entry.primary);
                entry.primary = record;
            } else entry.duplicates.push(record);
        }
        return entries;
    }

    window.sourceRecordDuplicates = { group };
})();
