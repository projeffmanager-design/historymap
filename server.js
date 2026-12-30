// server.js
require('dotenv').config(); // .env 파일의 환경 변수를 로드합니다.
require('dotenv').config({ path: '.env.local', override: false }); // .env.local 추가 로드 (GITHUB_TOKEN 등)
const express = require('express');
const { createEditableObjectHandlers } = require('./lib/editableObjects');
const { validateContributorUpdate, createContributorMemberSearch } = require('./lib/markerContributor');
const { searchHistoryRecords, listHistorySources } = require('./lib/historySearch');
const { ObjectId } = require('mongodb');
const { getBuiltinDuckHabitat, mergeDuckHabitats, duckHabitatUpdate } = require('./lib/duckHabitats');
const {createMapEditHistory,expectedRevision,revision:editRevision}=require('./lib/mapEditHistory');
const {createMapDiagnosticsRouter}=require('./lib/mapDiagnosticsRoutes');
const setEditVersion=(res,doc)=>res.set?.('X-Edit-Revision',String(editRevision(doc)));
// 💡 [추가] 인증 관련 라이브러리
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const { withResidentPopulation } = require('./lib/koreaResidentPopulation');
const { geometryAreaChange } = require('./lib/territoryGeometrySafety');
const { polygonPreviewHandler, polygonEditAreaChange } = require('./lib/territoryPolygonEdit');
const crypto = require('crypto');
const { CATEGORY:TRANSLATION_CATEGORY, createTranslationService } = require('./lib/historyTranslation');
let invalidateTranslationRankings = () => {};
async function handleTranslationTransition(req, res, action) {
    try {
        const service = createTranslationService({ collections, toObjectId, getMongoClient, ranks:RANK_CONFIG,
            invalidate:() => invalidateTranslationRankings() });
        return res.json(await service.transition(req.params.id, req.user, action, req.body?.comment, req.body?.revision));
    } catch (error) { return res.status(error.status || 500).json({ message:error.message }); }
}
const { connectToDatabase, reconnectDatabase, collections, getMongoClient } = require('./db'); // 🚩 [추가] DB 연결 모듈
const { put: blobPut, del: blobDel } = require('@vercel/blob'); // 🎙️ [추가] Vercel Blob SDK
const multer = require('multer'); // 🦸 [추가] Hero 이미지 업로드용 Multer

const app = express();
const port = parseInt(process.env.PORT || '3000', 10) || 3000;
const BLOCKED_FLAG_URL = [
    'https://png.pngtree.com',
    '/png-clipart/20250215/original/',
    'pngtree-hungary-flag-waving-with-pole-png-image_19645511.png'
].join('');
const HERO_TYPE_LABELS = {
    emperor: '황제',
    king: '왕',
    president: '대통령',
    general: '장군',
    civilian: '문관',
    hojok: '호족',
    khan: '칸',
    brigand: '도적'
};
const HERO_TYPE_ORDER = ['emperor', 'king', 'president', 'general', 'civilian', 'hojok', 'khan', 'brigand'];
// 💡 [추가] JWT 시크릿 키 환경 변수 확인
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
    throw new Error("JWT_SECRET 환경 변수가 설정되지 않았습니다. .env 파일을 확인해주세요.");
}
let isAppSetup = false; // Flag to ensure setup runs only once

// 헬퍼 함수: ID를 MongoDB의 ObjectId로 변환 (전역으로 이동)
const toObjectId = (id) => {
    if (id && ObjectId.isValid(id)) {
        return new ObjectId(id);
    }
    return null;
}

const normalizeCastleDuplicateName = (value) => String(value || '')
    .normalize('NFKC')
    .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, '')
    .replace(/[ㆍ·\s_-]+/g, '')
    .trim()
    .toLowerCase();

const castleDuplicateNameSet = (castle = {}) => {
    const names = new Set();
    const add = (value) => {
        const normalized = normalizeCastleDuplicateName(value);
        if (normalized) names.add(normalized);
    };
    add(castle.name);
    if (Array.isArray(castle.history)) {
        castle.history.forEach(h => add(h && h.name));
    }
    return names;
};

const hasOverlappingCastleName = (a, b) => {
    const aNames = castleDuplicateNameSet(a);
    const bNames = castleDuplicateNameSet(b);
    for (const name of aNames) {
        if (bNames.has(name)) return true;
    }
    return false;
};

const hasSameCastleDuplicateIdentity = (a = {}, b = {}) => {
    const aLat = Number(a.lat);
    const aLng = Number(a.lng);
    const bLat = Number(b.lat);
    const bLng = Number(b.lng);
    if (![aLat, aLng, bLat, bLng].every(Number.isFinite)) return false;
    if (Math.abs(aLat - bLat) > 1e-9 || Math.abs(aLng - bLng) > 1e-9) return false;
    const aNames = [...castleDuplicateNameSet(a)].sort();
    const bNames = [...castleDuplicateNameSet(b)].sort();
    return aNames.length === bNames.length && aNames.every((name, index) => name === bNames[index]);
};

const normalizeRouteId = (id) => {
    try {
        return decodeURIComponent(String(id || ''));
    } catch (_) {
        return String(id || '');
    }
};

const parseKingHeroId = (id) => {
    const match = normalizeRouteId(id).match(/^king:([^:]+):(.+)$/);
    if (!match) return null;
    return { countryId: match[1], sourceRefId: match[2] };
};

const heroIdStorageValue = (id) => toObjectId(normalizeRouteId(id)) || normalizeRouteId(id);
const normalizeUserEmail = (value) => String(value || '').trim().toLowerCase();
const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const userEmailDuplicateQuery = (email, excludeId = null) => {
    const normalized = normalizeUserEmail(email);
    const query = {
        $or: [
            { email_normalized: normalized },
            { email: { $regex: `^${escapeRegex(normalized)}$`, $options: 'i' } }
        ]
    };
    if (excludeId) query._id = { $ne: excludeId };
    return query;
};
const countryIdQueryValues = (countryId) => {
    const values = [String(countryId || '')].filter(Boolean);
    const objectId = toObjectId(countryId);
    if (objectId) values.push(objectId);
    return values;
};

const sanitizeCountryFlag = (country) => {
    if (!country || country.flag !== BLOCKED_FLAG_URL) return country;
    return { ...country, flag: null };
};

const COUNTRY_POLITICAL_FORMS = new Set(['tribe', 'state', 'bandit', 'refugee']);

const normalizeCountryHistory = (history) => (Array.isArray(history) ? history : [])
    .map((phase, index) => {
        const startYear = Number.parseInt(phase?.start_year ?? phase?.start, 10);
        const endValue = phase?.end_year ?? phase?.end;
        const endYear = endValue === null || endValue === undefined || endValue === ''
            ? null : Number.parseInt(endValue, 10);
        const rawPoliticalForm = String(phase?.political_form || 'state').trim();
        const politicalForm = ({ tribal_confederation:'tribe', confederation:'tribe', empire:'state', other:'state' })[rawPoliticalForm]
            || rawPoliticalForm;
        return {
            _id: String(phase?._id || `country-phase-${Date.now()}-${index}`),
            name: String(phase?.name || '').trim(),
            name_zh: String(phase?.name_zh || '').trim(),
            aliases: (Array.isArray(phase?.aliases) ? phase.aliases : String(phase?.aliases || '').split(/[,\n]/))
                .map(value => String(value).trim()).filter(Boolean),
            start_year: Number.isFinite(startYear) ? startYear : null,
            start_month: Math.min(12, Math.max(1, Number.parseInt(phase?.start_month, 10) || 1)),
            end_year: Number.isFinite(endYear) ? endYear : null,
            end_month: Math.min(12, Math.max(1, Number.parseInt(phase?.end_month, 10) || 12)),
            color: /^#[0-9a-f]{6}$/i.test(String(phase?.color || '')) ? String(phase.color) : '',
            flag: phase?.flag === BLOCKED_FLAG_URL ? '' : String(phase?.flag || '').trim(),
            sealText: String(phase?.sealText || '').trim().slice(0, 2),
            transition_type: phase?.transition_type === 'usurpation' ? 'usurpation' : 'continuation',
            political_form: COUNTRY_POLITICAL_FORMS.has(politicalForm) ? politicalForm : 'state',
            territory_enabled: typeof phase?.territory_enabled === 'boolean'
                ? phase.territory_enabled : politicalForm === 'state',
            description: String(phase?.description || '').trim()
        };
    })
    .filter(phase => phase.name && Number.isFinite(phase.start_year))
    .sort((a, b) => a.start_year - b.start_year || a.start_month - b.start_month);

const COUNTRY_RELATION_TYPES = new Set([
    'continuation', 'split', 'vassal', 'merge', 'usurpation', 'conquest', 'restoration',
    'hostile', 'alliance', 'trade',
    // 기존 데이터 읽기 호환용. 신규 편집 목록에서는 노출하지 않는다.
    'migration', 'influence'
]);
const COUNTRY_RELATION_CONFIDENCE = new Set(['confirmed', 'probable', 'hypothesis', 'disputed']);
const COUNTRY_LINEAGE_RELATION_TYPES = new Set([
    'continuation', 'split', 'vassal', 'merge', 'usurpation', 'conquest', 'restoration', 'migration'
]);
const normalizeCountryPredecessors = (relations) => {
    const seen = new Set();
    return (Array.isArray(relations) ? relations : []).map((relation) => {
        const predecessorCountryId = String(
            relation?.predecessor_country_id || relation?.country_id || relation?.entityId || ''
        ).trim();
        const yearValue = relation?.year ?? relation?.start_year;
        const year = yearValue === null || yearValue === undefined || yearValue === ''
            ? null : Number.parseInt(yearValue, 10);
        const endYearValue = relation?.end_year;
        const endYear = endYearValue === null || endYearValue === undefined || endYearValue === ''
            ? null : Number.parseInt(endYearValue, 10);
        const relationType = String(relation?.relation_type || relation?.type || 'continuation').trim();
        const normalizedRelationType = COUNTRY_RELATION_TYPES.has(relationType) ? relationType : 'continuation';
        const month = Math.min(12, Math.max(1, Number.parseInt(relation?.month, 10) || 1));
        const endMonth = Math.min(12, Math.max(1, Number.parseInt(relation?.end_month, 10) || 12));
        const relationKey = `${predecessorCountryId}:${normalizedRelationType}:${Number.isFinite(year) ? year : ''}:${month}:${Number.isFinite(endYear) ? endYear : ''}:${endMonth}`;
        if (!predecessorCountryId || seen.has(relationKey)) return null;
        seen.add(relationKey);
        const confidence = String(relation?.confidence || 'probable').trim();
        return {
            _id: String(relation?._id || crypto.randomUUID()),
            predecessor_country_id: predecessorCountryId,
            // 같은 객체 안의 특정 시대 국호(예: 북부여)를 검색·선택한 경우 편집기에 그대로 유지한다.
            predecessor_name: String(relation?.predecessor_name || relation?.predecessor_country_name || '').trim(),
            predecessor_phase_id: String(relation?.predecessor_phase_id || '').trim(),
            relation_type: normalizedRelationType,
            year: Number.isFinite(year) ? year : null,
            month,
            end_year: Number.isFinite(endYear) ? endYear : null,
            end_month: endMonth,
            confidence: COUNTRY_RELATION_CONFIDENCE.has(confidence) ? confidence : 'probable',
            label: String(relation?.label || '').trim(),
            description: String(relation?.description || relation?.note || '').trim(),
            sources: (Array.isArray(relation?.sources) ? relation.sources : String(relation?.sources || '').split(/[,\n]/))
                .map(value => String(value).trim()).filter(Boolean)
        };
    }).filter(Boolean);
};
const countryPredecessorCycleExists = async (countryId, proposedRelations) => {
    const target = String(countryId || '');
    if (!target) return false;
    const docs = await collections.countries.find({}, { projection: { _id: 1, predecessor_relations: 1 } }).toArray();
    const predecessorMap = new Map(docs.map(doc => [
        String(doc._id),
        normalizeCountryPredecessors(doc.predecessor_relations)
            .filter(relation => COUNTRY_LINEAGE_RELATION_TYPES.has(relation.relation_type))
            .map(relation => ({
                id: String(relation.predecessor_country_id),
                time: Number.isFinite(relation.year)
                    ? relation.year * 12 + (relation.month || 1) - 1
                    : null
            }))
    ]));
    predecessorMap.set(target, proposedRelations
        .filter(relation => COUNTRY_LINEAGE_RELATION_TYPES.has(relation.relation_type))
        .map(relation => ({
            id: String(relation.predecessor_country_id),
            time: Number.isFinite(relation.year)
                ? relation.year * 12 + (relation.month || 1) - 1
                : null
        })));

    // 국가 문서 ID만으로 순환을 검사하면 A에서 B가 갈라진 뒤 후대에 B가 A를
    // 정복·병합한 정상적인 역사도 A→B→A로 오인한다. 같은 국가가 다시 등장해도
    // 관계 시점이 과거로 이동했다면 서로 다른 시대의 노드이므로 허용한다.
    // 연도가 없거나 같은/더 늦은 시점으로 되돌아오는 경우만 실제 순환으로 본다.
    const visited = new Set();
    const hasCycle = (id, upperTime = Infinity, pathIds = [], pathTimes = []) => {
        const visitKey = `${id}:${upperTime}`;
        if (visited.has(visitKey)) return false;
        const nextPathIds = [...pathIds, id];
        for (const predecessor of predecessorMap.get(id) || []) {
            const edgeTime = predecessor.time;
            // 선행 관계를 거슬러 올라갈수록 시점은 같거나 과거여야 한다.
            // 더 늦은 관계는 현재 역사 단면의 선행 경로가 아니므로 건너뛴다.
            if (Number.isFinite(upperTime) && Number.isFinite(edgeTime) && edgeTime > upperTime) continue;
            const repeatedAt = nextPathIds.indexOf(predecessor.id);
            if (repeatedAt >= 0) {
                const cycleTimes = [...pathTimes.slice(repeatedAt), edgeTime];
                // 모든 관계에 시점이 있고, 순환을 도는 동안 적어도 한 번 엄격히
                // 과거로 이동하면 동일 국가의 후대 재통합을 표현한 시간축 관계다.
                const temporalReturn = cycleTimes.every(Number.isFinite)
                    && cycleTimes.some((time, index) => index > 0 && time < cycleTimes[index - 1]);
                if (!temporalReturn) return true;
                continue;
            }
            const nextUpperTime = Number.isFinite(edgeTime) ? edgeTime : upperTime;
            if (hasCycle(predecessor.id, nextUpperTime, nextPathIds, [...pathTimes, edgeTime])) return true;
        }
        visited.add(visitKey);
        return false;
    };
    return hasCycle(target);
};

const normalizeHeroType = (value, fallbackText = '') => {
    const raw = String(value || '').trim().toLowerCase();
    if (HERO_TYPE_LABELS[raw]) return raw;

    const hint = `${value || ''} ${fallbackText || ''}`.replace(/\s+/g, ' ').trim();
    if (/황제|천자|대제/.test(hint)) return 'emperor';
    if (/칸|카간|可汗|汗/.test(hint)) return 'khan';
    if (/왕/.test(hint)) return 'king';
    if (/대통령/.test(hint)) return 'president';
    if (/장군|대장군|총관/.test(hint)) return 'general';
    if (/문관|재상|상서|대신|승상|관리/.test(hint)) return 'civilian';
    if (/호족|족장|수장|토호|豪族/.test(hint)) return 'hojok';
    if (/도적|적벽|강도|유민/.test(hint)) return 'brigand';
    return 'general';
};

const normalizeKingHeroType = (king = {}) => {
    const raw = String(king.hero_type || king.type || king.role_type || '').trim().toLowerCase();
    if (HERO_TYPE_LABELS[raw]) return raw;
    const hint = `${king.name || ''} ${king.summary || ''} ${king.title || ''}`.replace(/\s+/g, ' ').trim();
    if (/대통령/.test(hint)) return 'president';
    if (/장군|대장군|총관/.test(hint)) return 'general';
    if (/문관|재상|상서|대신|승상|관리/.test(hint)) return 'civilian';
    if (/호족|족장|수장|토호|豪族/.test(hint)) return 'hojok';
    if (/도적|적벽|강도|유민/.test(hint)) return 'brigand';
    if (/황제|천자|대제/.test(hint)) return 'emperor';
    if (/칸|카간|可汗|汗/.test(hint)) return 'khan';
    return 'king';
};

const normalizeMonthValue = (value, fallback = 1) => {
    const month = parseInt(value);
    return month >= 1 && month <= 12 ? month : fallback;
};
const normalizeCareerHistory = (value) => {
    let rows = value;
    if (typeof rows === 'string') {
        try { rows = JSON.parse(rows); } catch (_) { rows = []; }
    }
    if (!Array.isArray(rows)) return [];
    return rows.map((row, index) => {
        const startYear = parseInt(row?.start_year);
        const endRaw = row?.end_year;
        const endYear = endRaw === null || endRaw === undefined || endRaw === '' ? null : parseInt(endRaw);
        if (Number.isNaN(startYear)) return null;
        return {
            phase_id: String(row.phase_id || `phase-${index + 1}`),
            start_year: startYear,
            start_month: normalizeMonthValue(row.start_month, 1),
            end_year: endYear == null || Number.isNaN(endYear) ? null : endYear,
            end_month: normalizeMonthValue(row.end_month, 12),
            country_id: String(row.country_id || row.source_country_id || ''),
            faction: String(row.faction || '').trim(),
            faction_color: /^#[0-9a-f]{6}$/i.test(String(row.faction_color || '')) ? String(row.faction_color) : '',
            hero_type: normalizeHeroType(row.hero_type || row.type || 'general'),
            title: String(row.title || '').trim(),
            name_ko: String(row.name_ko || row.display_name || '').trim(),
            name_zh: String(row.name_zh || '').trim(),
            description: String(row.description || row.note || '').trim(),
            source: String(row.source || '').trim()
        };
    }).filter(Boolean).sort((a, b) => (
        a.start_year - b.start_year || a.start_month - b.start_month
    ));
};
const careerPhaseStartTotal = (phase = {}) => (
    (parseInt(phase.start_year) || 0) * 12 + (normalizeMonthValue(phase.start_month, 1) - 1)
);
const careerPhaseEndTotal = (phase = {}) => (
    phase.end_year === null || phase.end_year === undefined || phase.end_year === ''
        ? Infinity
        : (parseInt(phase.end_year) || 0) * 12 + (normalizeMonthValue(phase.end_month, 12) - 1)
);
const selectActiveCareerPhase = (king = {}, year = 0, month = 1) => {
    const current = (parseInt(year) || 0) * 12 + (normalizeMonthValue(month, 1) - 1);
    return normalizeCareerHistory(king.career_history)
        .filter(phase => careerPhaseStartTotal(phase) <= current && current <= careerPhaseEndTotal(phase))
        .sort((a, b) => careerPhaseStartTotal(b) - careerPhaseStartTotal(a))[0] || null;
};
const applyCareerPhase = (normalized, phase, countryMap = null) => {
    if (!phase) return normalized;
    const country = phase.country_id && countryMap ? countryMap.get(String(phase.country_id)) : null;
    return {
        ...normalized,
        active_career_phase: phase,
        name_ko: phase.name_ko || normalized.name_ko,
        name_zh: phase.name_zh || normalized.name_zh,
        title: phase.title || normalized.title,
        description: phase.description || normalized.description,
        hero_type: phase.hero_type || normalized.hero_type,
        faction: phase.faction || country?.name || normalized.faction,
        faction_color: phase.faction_color || country?.color || normalized.faction_color,
        source_country_id: phase.country_id || normalized.source_country_id
    };
};

const heroTypeLabel = (value) => HERO_TYPE_LABELS[normalizeHeroType(value)] || '장군';
const isRoyalHeroType = (value) => {
    const type = normalizeHeroType(value);
    return type === 'emperor' || type === 'king' || type === 'khan' || type === 'president';
};
const normalizeKingSchema = (king = {}, country = null, countryId = '') => {
    const startYear = parseInt(king.start);
    const endYear = king.end == null || king.end === '' ? null : parseInt(king.end);
    const startMonth = normalizeMonthValue(king.start_month, 1);
    const endMonth = normalizeMonthValue(king.end_month, 12);
    const heroType = normalizeKingHeroType(king);
    return {
        person_id: king.person_id || '',
        name_ko: king.name_ko || king.name || country?.name || '',
        name_zh: king.name_zh || '',
        era_name: king.era_name || '',
        aliases: Array.isArray(king.aliases) ? king.aliases : String(king.aliases || '').split(/[,\n]/).map(value => value.trim()).filter(Boolean),
        title: king.title || '',
        description: king.description || king.summary || '',
        avatar_url: king.avatar_url || '',
        illustration_url: king.illustration_url || '',
        birth_year: Number.isNaN(startYear) ? null : startYear,
        death_year: endYear == null || Number.isNaN(endYear) ? null : endYear,
        faction: king.faction || country?.name || '',
        faction_color: king.faction_color || country?.color || '#c8860a',
        hero_type: heroType,
        source_kind: king.source_kind || 'king',
        source_ref_id: king.source_ref_id || String(king._id || ''),
        source_country_id: king.source_country_id || countryId || '',
        start_year: Number.isNaN(startYear) ? null : startYear,
        end_year: endYear == null || Number.isNaN(endYear) ? null : endYear,
        start_month: startMonth,
        end_month: endMonth,
        career_history: normalizeCareerHistory(king.career_history)
    };
};
const totalMonthsFromKing = (king = {}) => (
    (parseInt(king.start) || 0) * 12 + (normalizeMonthValue(king.start_month, 1) - 1)
);
const isKingActiveAtYearMonth = (king = {}, year = 0, month = 1) => {
    const startCombined = totalMonthsFromKing(king);
    const endCombined = (king.end === null || king.end === undefined || king.end === '')
        ? Infinity
        : ((parseInt(king.end) || 0) * 12) + (normalizeMonthValue(king.end_month, 12) - 1);
    const currentCombined = (parseInt(year) || 0) * 12 + ((parseInt(month) || 1) - 1);
    return startCombined <= currentCombined && currentCombined <= endCombined;
};
const isHeroPositionActiveAtYearMonth = (pos = {}, year = 0, month = 1) => {
    const startYear = parseInt(pos.start_year ?? pos.year);
    const endYearRaw = pos.end_year;
    const startMonth = normalizeMonthValue(pos.start_month, 1);
    const endMonth = normalizeMonthValue(pos.end_month, 12);
    if (Number.isNaN(startYear)) return false;
    const startCombined = startYear * 12 + (startMonth - 1);
    const endCombined = (endYearRaw === null || endYearRaw === undefined || endYearRaw === '')
        ? Infinity
        : ((parseInt(endYearRaw) || 0) * 12) + (endMonth - 1);
    const currentCombined = (parseInt(year) || 0) * 12 + ((parseInt(month) || 1) - 1);
    return startCombined <= currentCombined && currentCombined <= endCombined;
};
const heroPositionStartTotal = (pos = {}) => {
    const startYear = parseInt(pos.start_year ?? pos.year);
    if (Number.isNaN(startYear)) return -Infinity;
    return startYear * 12 + (normalizeMonthValue(pos.start_month, 1) - 1);
};
const heroPositionEndTotal = (pos = {}) => {
    const endYearRaw = pos.end_year;
    if (endYearRaw === null || endYearRaw === undefined || endYearRaw === '') return Infinity;
    const endYear = parseInt(endYearRaw);
    if (Number.isNaN(endYear)) return Infinity;
    return endYear * 12 + (normalizeMonthValue(pos.end_month, 12) - 1);
};
const heroPositionSpanMonths = (pos = {}) => {
    const start = heroPositionStartTotal(pos);
    const end = heroPositionEndTotal(pos);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return Infinity;
    return Math.max(0, end - start);
};
const compareHeroPositionSpecificity = (a = {}, b = {}) => (
    heroPositionSpanMonths(a) - heroPositionSpanMonths(b) ||
    heroPositionStartTotal(b) - heroPositionStartTotal(a) ||
    String(b.createdAt || b.updatedAt || '').localeCompare(String(a.createdAt || a.updatedAt || ''))
);
const selectActiveHeroPosition = (positions = [], year = 0, month = 1) => positions
    .filter(pos => isHeroPositionActiveAtYearMonth(pos, year, month))
    .sort(compareHeroPositionSpecificity)[0] || null;
const compareKingReignStart = (a = {}, b = {}) => (
    totalMonthsFromKing(a) - totalMonthsFromKing(b) ||
    (String(a._id || '')).localeCompare(String(b._id || ''))
);
const kingHeroId = (countryId, refId) => `king:${String(countryId)}:${String(refId)}`;
const findKingFigure = async (countryId, sourceRefId) => {
    const countryObjectId = toObjectId(countryId);
    const kingDocs = await collections.kings.find({
        country_id: { $in: countryIdQueryValues(countryId) }
    }).toArray();
    let kingDoc = null;
    let kings = [];
    let index = -1;

    // 한 국가의 인물 배열이 여러 kings 문서로 나뉜 레거시 데이터가 있다.
    // findOne()으로 첫 문서만 검사하면 관리자 목록에는 보이지만 상세 조회는
    // 404가 되므로, 모든 문서에서 안정적인 인물 고유 ID를 먼저 찾는다.
    for (const candidate of kingDocs) {
        const candidateKings = Array.isArray(candidate?.kings) ? candidate.kings : [];
        const candidateIndex = candidateKings.findIndex(k => (
            k?._id != null && String(k._id?.toString?.() || k._id) === String(sourceRefId)
        ));
        if (candidateIndex >= 0) {
            kingDoc = candidate;
            kings = candidateKings;
            index = candidateIndex;
            break;
        }
    }

    // _id가 없던 구형 항목은 기존 배열 인덱스 ID도 계속 지원한다.
    if (index < 0) {
        for (const candidate of kingDocs) {
            const candidateKings = Array.isArray(candidate?.kings) ? candidate.kings : [];
            const candidateIndex = candidateKings.findIndex((k, i) => (
                !k?._id && String(i) === String(sourceRefId)
            ));
            if (candidateIndex >= 0) {
                kingDoc = candidate;
                kings = candidateKings;
                index = candidateIndex;
                break;
            }
        }
    }

    if (!kingDoc || index < 0) return null;
    const country = await collections.countries.findOne({ _id: countryObjectId || countryId });
    return { kingDoc, country, king: kings[index], index, countryId: String(countryId), sourceRefId: String(sourceRefId) };
};
const canonicalPersonHeroId = (personId) => `person:${String(personId)}`;
const findPersonFigureRecords = async (personId) => {
    if (!personId) return [];
    const docs = await collections.kings.find({ 'kings.person_id': String(personId) }).toArray();
    return docs.flatMap(doc => (Array.isArray(doc.kings) ? doc.kings : [])
        .map((king, index) => ({ doc, king, index, countryId: String(doc.country_id || '') }))
        .filter(record => String(record.king.person_id || '') === String(personId)));
};
const getFigureIdentityContext = async (found) => {
    const personId = String(found?.king?.person_id || '').trim();
    if (!personId) {
        const phaseId = kingHeroId(found.countryId, found.sourceRefId);
        return {
            personId: '',
            storageId: phaseId,
            records: [{
                doc: found.kingDoc,
                king: found.king,
                index: found.index,
                countryId: found.countryId
            }],
            aliasIds: [phaseId]
        };
    }
    const records = await findPersonFigureRecords(personId);
    const aliasIds = records.map(record => kingHeroId(
        record.countryId,
        record.king._id ? String(record.king._id) : String(record.index)
    ));
    return {
        personId,
        storageId: canonicalPersonHeroId(personId),
        records,
        aliasIds: [...new Set([canonicalPersonHeroId(personId), ...aliasIds])]
    };
};
const resolveCountryForFigure = async ({ country_id, source_country_id, faction } = {}) => {
    const rawId = country_id || source_country_id;
    if (rawId) {
        const country = await collections.countries.findOne({ _id: toObjectId(rawId) || rawId });
        if (country) return country;
    }
    const name = String(faction || '').trim();
    if (!name) return null;
    const exact = await collections.countries.findOne({ name });
    if (exact) return exact;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return collections.countries.findOne({ name: { $regex: escaped, $options: 'i' } });
};
const buildFigureFromBody = (body = {}, uploads = {}, existing = {}) => {
    const startYear = parseInt(body.birth_year ?? body.start_year ?? body.start);
    const endRaw = body.death_year ?? body.end_year ?? body.end;
    const endYear = endRaw === null || endRaw === undefined || endRaw === '' ? null : parseInt(endRaw);
    const nameKo = String(body.name_ko || body.name || existing.name_ko || existing.name || '').trim();
    const title = body.title !== undefined ? String(body.title || '').trim() : (existing.title || '');
    const summary = body.description !== undefined ? String(body.description || '').trim() : (existing.description || existing.summary || '');
    const heroType = normalizeHeroType(body.hero_type || body.type || existing.hero_type || existing.type || '', `${nameKo} ${title}`);
    return {
        ...existing,
        _id: existing._id || new ObjectId(),
        name: nameKo,
        name_ko: nameKo,
        name_zh: body.name_zh !== undefined ? String(body.name_zh || '').trim() : (existing.name_zh || ''),
        era_name: body.era_name !== undefined ? String(body.era_name || '').trim() : (existing.era_name || ''),
        aliases: body.aliases !== undefined
            ? (Array.isArray(body.aliases) ? body.aliases : String(body.aliases || '').split(/[,\n]/)).map(value => String(value).trim()).filter(Boolean)
            : (Array.isArray(existing.aliases) ? existing.aliases : []),
        start: Number.isNaN(startYear) ? existing.start : startYear,
        start_month: normalizeMonthValue(body.start_month ?? existing.start_month, 1),
        end: Number.isNaN(endYear) ? (endRaw === '' || endRaw == null ? null : existing.end) : endYear,
        end_month: normalizeMonthValue(body.end_month ?? existing.end_month, 12),
        title,
        summary,
        description: summary,
        hero_type: heroType,
        type: heroType,
        faction: body.faction !== undefined ? String(body.faction || '').trim() : (existing.faction || ''),
        faction_color: body.faction_color || existing.faction_color || '#c8860a',
        avatar_url: uploads.avatar_url !== undefined ? uploads.avatar_url : (existing.avatar_url || ''),
        illustration_url: uploads.illustration_url !== undefined ? uploads.illustration_url : (existing.illustration_url || ''),
        career_history: body.career_history !== undefined
            ? normalizeCareerHistory(body.career_history)
            : normalizeCareerHistory(existing.career_history),
        vote_count: parseInt(existing.vote_count || 0),
        updatedAt: new Date()
    };
};

const createHeroFromResearchContribution = async (contribution = {}) => {
    const research = contribution.heroResearch || contribution.hero_research || {};
    if (!research.create_new_hero) return null;

    const nameKo = String(research.name_ko || research.name || contribution.name || '').trim();
    const factionName = String(research.faction || '').trim();
    const startYear = parseInt(research.start_year ?? contribution.year);
    if (!nameKo || !factionName || Number.isNaN(startYear)) {
        throw new Error('신규 영웅 생성에는 이름, 소속/국가, 활동 시작 연도가 필요합니다.');
    }

    let country = await resolveCountryForFigure({ faction: factionName });
    if (!country) {
        const countryResult = await collections.countries.insertOne({
            name: factionName,
            color: '#c8860a',
            start: startYear,
            end: research.end_year ?? null,
            is_main_dynasty: false,
            auto_created: true,
            createdFrom: contribution._id?.toString?.() || String(contribution._id || ''),
            createdAt: new Date()
        });
        country = await collections.countries.findOne({ _id: countryResult.insertedId });
    }

    const existingDoc = await collections.kings.findOne({
        country_id: country._id,
        kings: {
            $elemMatch: {
                $or: [
                    { name: nameKo },
                    { name_ko: nameKo }
                ]
            }
        }
    });
    if (existingDoc) {
        const existingHero = (existingDoc.kings || []).find(hero => hero.name === nameKo || hero.name_ko === nameKo);
        return {
            skipped: true,
            reason: 'already_exists',
            hero_id: existingHero?._id ? kingHeroId(country._id, existingHero._id) : null
        };
    }

    const figure = buildFigureFromBody({
        name_ko: nameKo,
        name_zh: research.name_zh || '',
        hero_type: research.hero_type || 'general',
        faction: country.name,
        faction_color: country.color || '#c8860a',
        start_year: startYear,
        end_year: research.end_year ?? null,
        title: research.title || contribution.name || '',
        description: contribution.content || research.description || contribution.name || ''
    });
    figure.source_kind = 'hero_research';
    figure.source_ref_id = contribution._id?.toString?.() || String(contribution._id || '');
    figure.source_country_id = String(country._id);
    figure.originContributionId = figure.source_ref_id;
    figure.createdBy = contribution.username || 'unknown';
    figure.createdAt = new Date();
    figure.worst_vote_count = parseInt(figure.worst_vote_count || 0);
    figure.voted_by = [];
    figure.worst_voted_by = [];

    const result = await collections.kings.updateOne(
        { country_id: country._id },
        {
            $push: { kings: figure },
            $set: { updatedAt: new Date() },
            $setOnInsert: { country_id: country._id, country_name: country.name }
        },
        { upsert: true }
    );
    if (result.matchedCount === 0 && result.upsertedCount === 0) {
        throw new Error('영웅 데이터 생성에 실패했습니다.');
    }
    invalidateHeroCaches();
    return {
        skipped: false,
        hero_id: kingHeroId(country._id, figure._id),
        name: figure.name_ko,
        country_id: String(country._id)
    };
};
const updateKingFigureFields = async (id, fields = {}) => {
    const kingMatch = parseKingHeroId(id);
    if (!kingMatch) return { ok: false, id, message: '지원하지 않는 영웅 ID' };
    const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
    if (!found) return { ok: false, id, message: '영웅 없음' };

    const allowedFields = new Set([
        'name_ko', 'name', 'name_zh', 'era_name',
        'birth_year', 'start_year', 'start', 'start_month',
        'death_year', 'end_year', 'end', 'end_month',
        'title', 'description', 'hero_type', 'type',
        'faction', 'faction_color', 'country_id', 'source_country_id'
    ]);
    const body = {};
    Object.entries(fields || {}).forEach(([key, value]) => {
        if (allowedFields.has(key)) body[key] = value;
    });
    if (body.faction_color && !/^#[0-9a-f]{6}$/i.test(String(body.faction_color).trim())) {
        delete body.faction_color;
    }

    const targetCountry = await resolveCountryForFigure(body);
    const shouldMoveCountry = !!targetCountry && (
        body.country_id || body.source_country_id || body.faction
    );
    if (targetCountry) {
        body.faction = targetCountry.name;
        if (!body.faction_color && targetCountry.color) body.faction_color = targetCountry.color;
    }

    const figure = buildFigureFromBody(body, {}, found.king);
    const now = new Date();
    figure.updatedAt = now;
    const sameCountry = !shouldMoveCountry || String(targetCountry._id) === String(found.countryId);
    if (sameCountry) {
        const hasKingObjectId = !!found.king._id;
        const result = hasKingObjectId
            ? await collections.kings.updateOne(
                { _id: found.kingDoc._id, 'kings._id': found.king._id },
                { $set: { 'kings.$': figure, updatedAt: now } }
            )
            : await collections.kings.updateOne(
                { _id: found.kingDoc._id },
                { $set: { [`kings.${found.index}`]: figure, updatedAt: now } }
            );
        if (result.matchedCount === 0) {
            return { ok: false, id, message: 'DB 수정 대상 매칭 실패' };
        }
        return { ok: true, id, moved: false, modified: result.modifiedCount };
    }

    const oldHeroId = kingHeroId(found.countryId, found.sourceRefId);
    const newHeroId = kingHeroId(targetCountry._id, figure._id);
    if (!found.king._id) {
        return { ok: false, id, message: '이 영웅은 내부 _id가 없어 국가 이동을 할 수 없습니다.' };
    }
    const pullResult = await collections.kings.updateOne(
        { _id: found.kingDoc._id },
        { $pull: { kings: { _id: found.king._id } }, $set: { updatedAt: now } }
    );
    if (pullResult.matchedCount === 0 || pullResult.modifiedCount === 0) {
        return { ok: false, id, message: '기존 국가에서 영웅 이동 제거 실패' };
    }
    const pushResult = await collections.kings.updateOne(
        { country_id: targetCountry._id },
        { $push: { kings: figure }, $set: { updatedAt: now }, $setOnInsert: { country_id: targetCountry._id } },
        { upsert: true }
    );
    if (pushResult.matchedCount === 0 && pushResult.upsertedCount === 0) {
        return { ok: false, id, message: '대상 국가로 영웅 이동 추가 실패' };
    }
    await Promise.all([
        collections.heroPositions.updateMany({ hero_id: oldHeroId }, { $set: { hero_id: newHeroId, updatedAt: now } }),
        collections.heroComments.updateMany({ hero_id: oldHeroId }, { $set: { hero_id: newHeroId } })
    ]);
    return { ok: true, id, moved: true, new_id: newHeroId };
};
const cleanKingNamePart = (value = '') => String(value || '')
    .replace(/^\s*\d+대\s*/u, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const kingNameCandidates = (king = {}) => {
    const candidates = new Set();
    [king.name_ko, king.name, king.title, king.summary].filter(Boolean).forEach((raw) => {
        const text = String(raw);
        candidates.add(text.trim());
        candidates.add(cleanKingNamePart(text));
        text.split('/').forEach(part => candidates.add(cleanKingNamePart(part)));
    });
    return Array.from(candidates).filter(Boolean);
};
const isLegacyGeneratedKingHero = (hero = {}, kingDocs = []) => {
    if (!hero || hero.source_kind === 'manual') return false;
    if (hero.source_kind === 'king' || hero.source_kind === 'kings_collection' || hero.source_ref_id) return true;

    const heroStart = parseInt(hero.birth_year ?? hero.start_year);
    const heroEnd = parseInt(hero.death_year ?? hero.end_year);
    const heroNames = [
        hero.name_ko,
        hero.name,
        hero.title
    ].map(cleanKingNamePart).filter(Boolean);
    if (!heroNames.length || Number.isNaN(heroStart)) return false;

    return kingDocs.some(doc => (Array.isArray(doc.kings) ? doc.kings : []).some((king) => {
        const kingStart = parseInt(king.start);
        const kingEnd = king.end == null || king.end === '' ? null : parseInt(king.end);
        if (Number.isNaN(kingStart) || kingStart !== heroStart) return false;
        if (kingEnd != null && !Number.isNaN(heroEnd) && kingEnd !== heroEnd) return false;
        const candidates = kingNameCandidates(king);
        return heroNames.some(name => candidates.includes(name));
    }));
};
const isCapitalLikeCastle = (castle) => {
    if (!castle) return false;
    if (castle.is_capital === true) return true;
    if (castle.place_type === 'capital' || castle.place_type === 'hwangseong') return true;
    return Array.isArray(castle.history) && castle.history.some(h => (
        h && (h.is_capital === true || h.place_type === 'capital' || h.place_type === 'hwangseong')
    ));
};
const isCapitalHistoryRecord = (record = {}) => (
    record.is_capital === true || record.place_type === 'capital' || record.place_type === 'hwangseong'
);
const yearMonthToTotalMonthsSafe = (year, month = 1) => (
    (parseInt(year) || 0) * 12 + (normalizeMonthValue(month, 1) - 1)
);
const isYearMonthRangeActive = (startYear, startMonth, endYear, endMonth, year, month) => {
    const parsedStart = parseInt(startYear);
    if (Number.isNaN(parsedStart)) return false;
    const startCombined = yearMonthToTotalMonthsSafe(parsedStart, startMonth || 1);
    const endCombined = (endYear === null || endYear === undefined || endYear === '')
        ? Infinity
        : yearMonthToTotalMonthsSafe(endYear, endMonth || 12);
    const currentCombined = yearMonthToTotalMonthsSafe(year, month || 1);
    return startCombined <= currentCombined && currentCombined <= endCombined;
};
const castleCountryIdValue = (value) => {
    if (!value) return '';
    if (typeof value === 'object') return String(value.$oid || value);
    return String(value);
};
const currentCapitalEntryForCastle = (castle, year, month, targetCountryId = '') => {
    if (!castle) return null;
    const target = targetCountryId ? String(targetCountryId) : '';
    const history = Array.isArray(castle.history) ? castle.history : [];
    const candidates = history
        .filter(record => isCapitalHistoryRecord(record))
        .map(record => {
            const countryId = castleCountryIdValue(record.country_id || castle.country_id);
            return { record, countryId };
        })
        .filter(({ record, countryId }) => (
            countryId &&
            (!target || countryId === target) &&
            isYearMonthRangeActive(record.start_year, record.start_month, record.end_year, record.end_month, year, month)
        ))
        .sort((a, b) => (
            yearMonthToTotalMonthsSafe(a.record.start_year, a.record.start_month || 1) -
            yearMonthToTotalMonthsSafe(b.record.start_year, b.record.start_month || 1)
        ));
    const current = candidates.pop();
    if (current) {
        return {
            castle,
            record: current.record,
            countryId: current.countryId,
            rank: yearMonthToTotalMonthsSafe(current.record.start_year, current.record.start_month || 1)
        };
    }

    const topLevelCountryId = castleCountryIdValue(castle.country_id);
    if (
        !history.length &&
        topLevelCountryId &&
        (!target || topLevelCountryId === target) &&
        isCapitalLikeCastle(castle) &&
        isYearMonthRangeActive(castle.built_year, castle.built_month, castle.destroyed_year, castle.destroyed_month, year, month)
    ) {
        return {
            castle,
            record: null,
            countryId: topLevelCountryId,
            rank: yearMonthToTotalMonthsSafe(castle.built_year ?? -999999, castle.built_month || 1)
        };
    }
    return null;
};
const isCastleActiveAtYear = (castle, year, month = 1) => (
    !!currentCapitalEntryForCastle(castle, year, month)
);
const HERO_BASE_CACHE_TTL_MS = 10 * 60 * 1000;
const HERO_RESULT_CACHE_TTL_MS = 15 * 60 * 1000;
const HERO_RANKINGS_CACHE_TTL_MS = 2 * 60 * 1000;
const HERO_COMMENT_COUNTS_CACHE_TTL_MS = 5 * 60 * 1000;
const KINGS_LIST_CACHE_TTL_MS = 10 * 60 * 1000;
let heroBaseCache = null;
let heroBasePayloadCache = null;
let heroRankingsBaseCache = null;
let kingsListResponseCache = null;
const heroRankingPageCache = new Map();
const heroRankingScopeCache = new Map();
let heroCommentCountsCache = null;
let heroCommentCountsLoadPromise = null;
const heroResultCache = new Map();
const adminHeroPageCache = new Map();
let adminHeroCountryCache = null;
const invalidateKingsListCache = () => { kingsListResponseCache = null; };
const invalidateHeroCaches = ({ preserveRankings = false } = {}) => {
    heroBaseCache = null;
    heroBasePayloadCache = null;
    adminHeroPageCache.clear();
    adminHeroCountryCache = null;
    if (!preserveRankings) heroRankingsBaseCache = null;
    heroRankingPageCache.clear();
    heroRankingScopeCache.clear();
    heroResultCache.clear();
};
const getHeroCommentCountMap = async () => {
    const now = Date.now();
    if (heroCommentCountsCache && now - heroCommentCountsCache.at < HERO_COMMENT_COUNTS_CACHE_TTL_MS) {
        return heroCommentCountsCache.counts;
    }
    if (heroCommentCountsLoadPromise) return heroCommentCountsLoadPromise;
    heroCommentCountsLoadPromise = (async () => {
        const rows = await collections.heroComments.aggregate([
            { $group: { _id: '$hero_id', count: { $sum: 1 } } }
        ]).toArray();
        const counts = new Map(rows.map(row => [String(row._id || ''), Number(row.count) || 0]));
        heroCommentCountsCache = { at: Date.now(), counts };
        return counts;
    })();
    try {
        return await heroCommentCountsLoadPromise;
    } finally {
        heroCommentCountsLoadPromise = null;
    }
};
const updateHeroCommentCountCache = (heroId, delta) => {
    if (!heroCommentCountsCache?.counts) return;
    const key = String(heroId || '');
    heroCommentCountsCache.counts.set(
        key,
        Math.max(0, (heroCommentCountsCache.counts.get(key) || 0) + delta)
    );
    heroCommentCountsCache.at = Date.now();
};
const updateHeroRankingsVoteCache = (heroId, voterId, kind, count) => {
    const heroes = heroRankingsBaseCache?.heroes;
    if (!Array.isArray(heroes)) return;
    const hero = heroes.find(item => String(item._id) === String(heroId));
    if (!hero) return;
    const isVillain = kind === 'villain';
    hero[isVillain ? 'worst_vote_count' : 'vote_count'] = count;
    heroes.sort((a, b) => (
        (b.vote_count || 0) - (a.vote_count || 0) ||
        String(a.name_ko || '').localeCompare(String(b.name_ko || ''), 'ko') ||
        (a.birth_year ?? 999999) - (b.birth_year ?? 999999)
    ));
    heroes.forEach((item, index) => { item.rank = index + 1; });
};
const setHeroPublicCacheHeaders = (res, cacheState) => {
    res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=1800');
    res.set('X-Hero-Cache', cacheState);
};
const getHeroBaseData = async () => {
    const now = Date.now();
    if (heroBaseCache && now - heroBaseCache.at < HERO_BASE_CACHE_TTL_MS) {
        return { ...heroBaseCache.data, cacheHit: true };
    }
    const capitalQuery = {
        $or: [
            { is_capital: true },
            { place_type: { $in: ['capital', 'hwangseong'] } },
            { 'history.is_capital': true },
            { 'history.place_type': { $in: ['capital', 'hwangseong'] } }
        ]
    };
    const [countryDocs, capitalDocs, kingDocs] = await Promise.all([
        collections.countries.find({}, { projection: { _id: 1, name: 1, color: 1, flag: 1, sealText: 1, history: 1 } }).toArray(),
        collections.castles.find(capitalQuery, { projection: { _id: 1, name: 1, country_id: 1, lat: 1, lng: 1, built_year: 1, built_month: 1, destroyed_year: 1, destroyed_month: 1, is_capital: 1, place_type: 1, history: 1 } }).toArray(),
        collections.kings.find({}, { projection: { _id: 1, country_id: 1, country_name: 1, kings: 1 } }).toArray()
    ]);
    heroBaseCache = {
        at: now,
        data: { countryDocs, capitalDocs, kingDocs }
    };
    return { countryDocs, capitalDocs, kingDocs, cacheHit: false };
};
const buildHeroBasePayload = async () => {
    const now = Date.now();
    if (heroBasePayloadCache && now - heroBasePayloadCache.at < HERO_BASE_CACHE_TTL_MS) {
        return { ...heroBasePayloadCache.payload, cacheHit: true };
    }
    const { countryDocs, capitalDocs, kingDocs, cacheHit } = await getHeroBaseData();
    const countryMap = new Map(countryDocs.map(c => [String(c._id), c]));
    const figures = [];
    kingDocs.forEach((countryDoc) => {
        const countryId = String(countryDoc.country_id || '');
        const country = countryMap.get(countryId) || null;
        const kingsList = Array.isArray(countryDoc.kings) ? countryDoc.kings : [];
        kingsList.forEach((king, index) => {
            const normalized = normalizeKingSchema(king, country, countryId);
            figures.push({
                _id: kingHeroId(countryId, king._id ? String(king._id) : index),
                ...normalized,
                birth_year: normalized.start_year,
                death_year: normalized.end_year,
                vote_count: king.vote_count || 0,
                worst_vote_count: king.worst_vote_count || 0,
                sort_year: normalized.start_year,
                sort_month: normalized.start_month || 1,
                sort_order: index,
                source_ref_id: king._id ? String(king._id) : String(index),
                source_country_id: countryId
            });
        });
    });
    const positions = await collections.heroPositions
        .find({}, {
            projection: {
                _id: 1,
                hero_id: 1,
                year: 1,
                start_year: 1,
                start_month: 1,
                end_year: 1,
                end_month: 1,
                type: 1,
                event_title: 1,
                location_name: 1,
                geometry: 1
            }
        })
        .sort({ start_year: 1, year: 1, createdAt: 1 })
        .toArray();
    const payload = {
        generatedAt: new Date().toISOString(),
        cacheHit,
        countries: countryDocs.map(c => ({
            _id: String(c._id),
            name: c.name || '',
            color: c.color || '#c8860a',
            history: Array.isArray(c.history) ? c.history : []
        })),
        capitals: capitalDocs.map(c => ({
            _id: String(c._id),
            name: c.name || '',
            country_id: c.country_id ? String(c.country_id) : '',
            lat: c.lat,
            lng: c.lng,
            built_year: c.built_year,
            built_month: c.built_month,
            destroyed_year: c.destroyed_year,
            destroyed_month: c.destroyed_month,
            is_capital: c.is_capital,
            place_type: c.place_type,
            history: Array.isArray(c.history) ? c.history : []
        })),
        figures,
        positions
    };
    heroBasePayloadCache = { at: now, payload };
    return payload;
};

// ============================================================
// 📋 RANK_CONFIG — 직급 체계 중앙 설정
//   이 객체 하나를 수정하면 전체 직급 관련 동작이 바뀝니다.
// ============================================================
const RANK_CONFIG = {
    // 점수 계산 가중치
    scoreWeights: {
        submitCount:   3,   // 제출 1건당 획득 점수
        approvedCount: 10,  // 승인 1건당 획득 점수
        votes:         1,   // 추천 1회당 획득 점수 (계수)
        voteParticipation: 1, // 투표 참여 1회당 획득 점수
        review:        1,   // reviewScore 그대로 반영
        approval:      1,   // approvalScore 그대로 반영
        attendance:    1,   // attendancePoints 그대로 반영
        commentCount:  1,   // 의견 1건당 획득 점수 (30자 이상, 일 5회 한도)
    },
    limits: {
        dailyVotes:         9999,  // 일일 추천 제한 없음
        dailyComments:         5,  // 일일 의견 점수 획득 한도
        commentMinLength:     30,  // 점수 획득 최소 글자 수
        reviewBonus:           5,  // 검토 1회당 획득 점수
        approvalBonus:         5,  // 관리자 패널 승인 시 획득 점수
        finalApprovalBonus:   10,  // /approve API 최종승인 시 승인자 획득 점수
    },
    // 재상급 직급 (순위 기반 — 상위 4명 + 최소 점수 충족 시)
    ministerTiers: [
        { rank: 1, name: '감수국사', fullName: '감수국사(監修國史)', grade: '정1품', minScore: 5000 },
        { rank: 2, name: '판사관사', fullName: '판사관사(判史館事)', grade: '종1품', minScore: 4300 },
        { rank: 3, name: '수국사',   fullName: '수국사(修國史)',     grade: '정2품', minScore: 3700 },
        { rank: 4, name: '동수국사', fullName: '동수국사(同修國史)', grade: '종2품', minScore: 3100 },
    ],
    // 자동진급 직급 (점수 기반 — 내림차순 정렬 필수)
    tiers: [
        { minScore: 2600, name: '수찬관',   fullName: '수찬관(修撰官)',              grade: '정3품' },
        { minScore: 2100, name: '직수찬관', fullName: '직수찬관(直修撰官)',          grade: '종3품' },
        { minScore: 1700, name: '사관수찬', fullName: '사관수찬(史館修撰)',          grade: '정4품' },
        { minScore: 1400, name: '시강학사', fullName: '시강학사(侍講學士)',          grade: '종4품' },
        { minScore: 1100, name: '기거주',   fullName: '기거주(起居注) / 낭중(郞中)', grade: '정5품' },
        { minScore: 850,  name: '기거사',   fullName: '기거사(起居舍) / 원외랑(員外郞)', grade: '종5품' },
        { minScore: 650,  name: '기거랑',   fullName: '기거랑(起居郞) / 직사관(直史館)', grade: '정6품' },
        { minScore: 450,  name: '기거도위', fullName: '기거도위(起居都尉)',          grade: '종6품' },
        { minScore: 300,  name: '수찬',     fullName: '수찬(修撰)',                  grade: '정7품' },
        { minScore: 200,  name: '직문한',   fullName: '직문한(直文翰)',              grade: '종7품' },
        { minScore: 120,  name: '주서',     fullName: '주서(注書)',                  grade: '정8품' },
        { minScore: 60,   name: '검열',     fullName: '검열(檢閱)',                  grade: '종8품' },
        { minScore: 30,   name: '정자',     fullName: '정자(正字)',                  grade: '정9품' },
        { minScore: 0,    name: '수분권지', fullName: '수분권지(修分權知)',          grade: '종9품' },
    ],
    // 권한 그룹 (name 기준으로 비교)
    roles: {
        reviewers:    ['시강학사', '사관수찬', '직수찬관', '수찬관'],          // 검토 가능 직급 (종4품~정3품)
        approvers:    ['동수국사', '수국사', '판사관사', '감수국사'],          // 최종 승인 가능 직급 (종2품~정1품)
        apiApprovers: ['수국사', '판사관사', '감수국사'],                      // API verifyApprover 미들웨어 (정2품~정1품)
        assignable:   ['수찬관', '사천감', '한림학사', '상서', '수국사', '동수국사', '감수국사', '문하시중'], // 검토자 자동배정 후보
    }
};

// RANK_CONFIG 헬퍼: 점수 → "품계 직급명(한자)" 반환 (재상급 제외, 자동직급만)
const getPosition = (score) => {
    for (const tier of RANK_CONFIG.tiers) {
        if (score >= tier.minScore) return `${tier.grade} ${tier.fullName}`;
    }
    const last = RANK_CONFIG.tiers[RANK_CONFIG.tiers.length - 1];
    return `${last.grade} ${last.fullName}`;
};

// 계정 화면에는 재상급 지정, 일반 지정 순으로 현재 지정 직급을 표시한다.
const getDesignatedPosition = (user) => {
    const minister = RANK_CONFIG.ministerTiers.find(tier => tier.rank === user.designated_rank);
    if (minister) return `${minister.grade} ${minister.fullName}`;
    const position = user.designated_position;
    const tier = RANK_CONFIG.tiers.find(item =>
        [item.name, item.fullName, `${item.grade} ${item.fullName}`].includes(position)
    );
    return tier ? `${tier.grade} ${tier.fullName}` : '';
};

// RANK_CONFIG 헬퍼: 점수 + 순위 + 지정직급 → 실시간 직급 name 반환
// designatedRank: admin이 직접 지정한 재상급 rank 번호 (1~4), 우선 적용
const getRealtimePosition = (score, rank, designatedRank = null) => {
    // admin 지정 재상급이 있으면 점수 무관하게 우선 적용
    if (designatedRank) {
        const mt = RANK_CONFIG.ministerTiers.find(t => t.rank === designatedRank);
        if (mt) return `${mt.grade} ${mt.fullName}`;
    }
    for (const mt of RANK_CONFIG.ministerTiers) {
        if (rank === mt.rank && score >= mt.minScore) return `${mt.grade} ${mt.fullName}`;
    }
    for (const tier of RANK_CONFIG.tiers) {
        if (score >= tier.minScore) return `${tier.grade} ${tier.fullName}`;
    }
    return `${RANK_CONFIG.tiers[RANK_CONFIG.tiers.length - 1].grade} ${RANK_CONFIG.tiers[RANK_CONFIG.tiers.length - 1].fullName}`;
};

// RANK_CONFIG 헬퍼: MongoDB $switch branches 동적 생성 (랭킹 aggregation용)
const buildPositionSwitch = () => {
    const scoreExpr = {
        $add: [
            { $multiply: [{ $ifNull: ["$contributionStats.totalCount", 0] }, RANK_CONFIG.scoreWeights.submitCount] },
            { $multiply: [{ $ifNull: ["$contributionStats.approvedCount", 0] }, RANK_CONFIG.scoreWeights.approvedCount] },
            { $ifNull: ["$contributionStats.totalVotes", 0] },
            { $ifNull: ["$reviewScore", 0] },
            { $ifNull: ["$approvalScore", 0] },
            { $ifNull: ["$attendancePoints", 0] },  // ⚡ 출석 점수 포함
            { $multiply: [{ $ifNull: ["$commentScore", 0] }, RANK_CONFIG.scoreWeights.commentCount] } // 💬 의견 점수
        ]
    };
    const branches = RANK_CONFIG.tiers
        .filter(t => t.minScore > 0)
        .map(t => ({ case: { $gte: [scoreExpr, t.minScore] }, then: `${t.grade} ${t.fullName}` }));
    return { branches, default: `${RANK_CONFIG.tiers[RANK_CONFIG.tiers.length - 1].grade} ${RANK_CONFIG.tiers[RANK_CONFIG.tiers.length - 1].fullName}` };
};

// 헬퍼 함수: Geometry로부터 bbox 계산
const calculateBBoxFromGeometry = (geometry) => {
    let minLon = Infinity, minLat = Infinity;
    let maxLon = -Infinity, maxLat = -Infinity;
    
    const processCoordinates = (coords) => {
        if (typeof coords[0] === 'number') {
            // [lon, lat] 형식
            minLon = Math.min(minLon, coords[0]);
            maxLon = Math.max(maxLon, coords[0]);
            minLat = Math.min(minLat, coords[1]);
            maxLat = Math.max(maxLat, coords[1]);
        } else {
            // 중첩 배열
            coords.forEach(processCoordinates);
        }
    };
    
    if (geometry.type === 'Polygon') {
        processCoordinates(geometry.coordinates);
    } else if (geometry.type === 'MultiPolygon') {
        processCoordinates(geometry.coordinates);
    } else if (geometry.type === 'Point') {
        minLon = maxLon = geometry.coordinates[0];
        minLat = maxLat = geometry.coordinates[1];
    }
    
    return [minLon, minLat, maxLon, maxLat];
}

const countTerritoryGeometryVertices = (geometry) => {
    let count = 0;
    const walk = coordinates => {
        if (!Array.isArray(coordinates)) return;
        if (typeof coordinates[0] === 'number') count += 1;
        else coordinates.forEach(walk);
    };
    walk(geometry?.coordinates);
    return count;
};

// � [신규 추가] CRUD 로깅 헬퍼 함수
const logCRUD = (operation, collection, identifier, details = '') => {
    const timestamp = new Date().toISOString();
    const emoji = {
        CREATE: '✅ [CREATE]',
        READ: '📖 [READ]',
        UPDATE: '✅ [UPDATE]',
        DELETE: '✅ [DELETE]',
        ERROR: '❌ [ERROR]'
    };
    console.log(`${emoji[operation] || operation} ${collection}: ${identifier} ${details}`.trim());
};

// 본문에 저장된 사관 태그를 전서구 알림으로 전달한다.
async function notifyHistorianMentions(cols, text, senderId, senderName, sourceType = 'text', sourceName = '') {
    const raw = String(text || '');
    const ids = [...raw.matchAll(/\[\[historian:([^|\]]+)\|([^\]]+)\]\]/g)]
        .map(match => String(match[1]).trim())
        .filter((id, index, all) => id && id !== String(senderId) && all.indexOf(id) === index);
    if (!ids.length) return;
    const recipients = await cols.users.find({
        _id: { $in: ids.map(toObjectId).filter(Boolean) },
        isGuest: { $ne: true }
    }, { projection: { username: 1 } }).toArray();
    if (!recipients.length) return;
    const now = new Date();
    await cols.historianMessages.insertMany(recipients.map(recipient => ({
        type: 'mention',
        senderId: String(senderId || ''),
        senderName: senderName || '사관',
        recipientId: String(recipient._id),
        recipientName: recipient.username,
        body: raw.slice(0, 1000),
        sourceType,
        sourceName: String(sourceName || '').slice(0, 120),
        createdAt: now,
        readAt: null
    })));
}

// 🚩 [추가] 액티비티 로그 기록 헬퍼 함수
// type: 'register' | 'submit' | 'review' | 'approve' | 'comment' | 'rankup' | 'checkin' | 'checkout'
// userId(옵션): 전달 시 DB에서 실시간 직급을 계산하여 actorPosition을 덮어씀
const recentActivityLogKeys = new Map();
async function logActivity(type, actor, actorPosition, targetName, extra = {}, userId = null) {
    let dedupeKey = null;
    try {
        // 저장 버튼 연속 클릭·네트워크 재전송으로 같은 성 수정 로그가 두 번 생기는 것을 방지한다.
        if (type === 'castle_update' && extra?.castle_id) {
            dedupeKey = `${type}:${String(userId || actor)}:${String(extra.castle_id)}`;
            const now = Date.now();
            const previous = recentActivityLogKeys.get(dedupeKey) || 0;
            if (now - previous < 3000) return;
            recentActivityLogKeys.set(dedupeKey, now);
            if (recentActivityLogKeys.size > 500) {
                for (const [key, timestamp] of recentActivityLogKeys) {
                    if (now - timestamp > 60000) recentActivityLogKeys.delete(key);
                }
            }
        }
        const { collections: cols } = await require('./db').connectToDatabase();

        // 🚩 userId가 있으면 DB에서 실시간 직급 계산 (토큰 캐시 직급 오류 방지)
        if (userId) {
            try {
                const { ObjectId } = require('mongodb');
                const uid = typeof userId === 'string' ? new ObjectId(userId) : userId;
                const u = await cols.users.findOne({ _id: uid }, { projection: { username: 1, reviewScore: 1, approvalScore: 1, attendancePoints: 1, designated_rank: 1 } });
                if (u) {
                    // contributions 컬렉션에서 직접 집계 (로그인과 동일한 방식)
                    const contribAgg = await cols.contributions.aggregate([
                        { $match: { $or: [{ userId: uid }, { username: u.username }] } },
                        { $group: {
                            _id: null,
                            totalCount:    { $sum: 1 },
                            approvedCount: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
                            totalVotes:    { $sum: { $ifNull: ['$votes', 0] } }
                        }}
                    ]).toArray();
                    const stats = contribAgg[0] || { totalCount: 0, approvedCount: 0, totalVotes: 0 };
                    const sc = (stats.totalCount    * RANK_CONFIG.scoreWeights.submitCount)
                             + (stats.approvedCount * RANK_CONFIG.scoreWeights.approvedCount)
                             + stats.totalVotes
                             + (u.reviewScore      || 0)
                             + (u.approvalScore    || 0)
                             + (u.attendancePoints || 0)
                             + (u.commentScore     || 0);
                    actorPosition = getRealtimePosition(sc, null, u.designated_rank || null);
                }
            } catch (_) { /* 실패 시 기존 actorPosition 유지 */ }
        }

        // 🔕 checkin/checkout: 같은 유저의 동일 타입이 30분 내 존재하면 스킵 (도배 방지)
        if (type === 'checkin' || type === 'checkout') {
            const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000);
            const dup = await cols.activityLogs.findOne({
                type, actor, createdAt: { $gte: thirtyMinAgo }
            });
            if (dup) return; // 중복 — 기록하지 않음
        }

        await cols.activityLogs.insertOne({
            type,
            actor,
            actorPosition,
            targetName,
            extra,
            createdAt: new Date()
        });
        if (extra?.comment) {
            await notifyHistorianMentions(cols, extra.comment, userId, actor, 'activity', targetName);
        }

        // FIFO 정리: 일반 활동 30개 유지. 공지는 관리자가 직접 삭제할 때까지 보존한다.
        const regularLogQuery = { type: { $ne: 'notice' } };
        const total = await cols.activityLogs.countDocuments(regularLogQuery);
        if (total > 30) {
            const overflow = total - 30;
            const oldest = await cols.activityLogs
                .find(regularLogQuery)
                .sort({ createdAt: 1 })
                .limit(overflow)
                .toArray();
            await cols.activityLogs.deleteMany({ _id: { $in: oldest.map(d => d._id) } });
        }
        // checkin/checkout 각각 최대 8개 보존 (나머지는 삭제)
        for (const t of ['checkin', 'checkout', 'guest_enter']) {
            const tCount = await cols.activityLogs.countDocuments({ type: t });
            if (tCount > 8) {
                const overT = await cols.activityLogs
                    .find({ type: t })
                    .sort({ createdAt: 1 })
                    .limit(tCount - 8)
                    .toArray();
                if (overT.length > 0) {
                    await cols.activityLogs.deleteMany({ _id: { $in: overT.map(d => d._id) } });
                }
            }
        }
    } catch (e) {
        if (dedupeKey) recentActivityLogKeys.delete(dedupeKey);
        // non-fatal: 로그 실패가 서비스에 영향 주지 않도록
        console.warn('⚠️ [logActivity] 기록 실패:', e.message);
    }
}

// �💡 [추가] 인증 미들웨어
const verifyToken = (req, res, next) => { // (전역으로 이동)
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1]; // Bearer <token>

    if (!token) {
        return res.status(401).json({ message: "인증 토큰이 없습니다." });
    }

    jwt.verify(token, jwtSecret, (err, user) => {
        if (err) {
            return res.status(403).json({ message: "유효하지 않은 토큰입니다." });
        }
        req.user = user;
        next();
    });
};

const getOptionalAuthUser = (req) => {
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return null;
    try {
        return jwt.verify(token, jwtSecret);
    } catch (_) {
        return null;
    }
};

const getHeroVoteVoterId = (req) => {
    const user = getOptionalAuthUser(req);
    // 서긍은 여러 방문자가 함께 쓰는 공용 게스트 계정이므로 계정 ID로 묶지 않는다.
    // 일반 회원은 계정당 1표, 게스트는 브라우저별 익명 ID당 1표로 판정한다.
    const loggedInUserId = user && !user.isGuest
        ? String(user.userId || user.id || user._id || '').trim()
        : '';
    if (loggedInUserId) return loggedInUserId;

    const rawAnonymousId = String(
        req.body?.anonymousVoterId ||
        req.headers['x-anonymous-voter-id'] ||
        ''
    ).trim();
    if (/^[a-zA-Z0-9_-]{12,96}$/.test(rawAnonymousId)) {
        return `anon:${rawAnonymousId}`;
    }

    const fallback = crypto
        .createHash('sha256')
        .update(`${req.ip || ''}|${req.headers['user-agent'] || ''}`)
        .digest('hex')
        .slice(0, 32);
    return `anon:${fallback}`;
};

const getHeroCommentPermissions = (req, comment) => {
    const user = req.user || getOptionalAuthUser(req);
    const isAdmin = user?.role === 'admin' || user?.role === 'superuser';
    const voterId = getHeroVoteVoterId(req);
    const storedAuthorKey = String(comment?.author_key || '');
    const isLegacyAccountOwner = !storedAuthorKey
        && user
        && !user.isGuest
        && String(comment?.author || '') === String(user.username || '');
    return {
        can_edit: Boolean((storedAuthorKey && storedAuthorKey === voterId) || isLegacyAccountOwner),
        can_delete: Boolean(isAdmin)
    };
};

const serializeHeroComments = (req, comments) => (Array.isArray(comments) ? comments : []).map(comment => {
    const serialized = { ...comment, ...getHeroCommentPermissions(req, comment) };
    delete serialized.author_key;
    delete serialized.author_id;
    return serialized;
});

const verifyAdmin = (req, res, next) => { // (전역으로 이동)
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ message: "인증 토큰이 없습니다." });

    jwt.verify(token, jwtSecret, (err, user) => {
        if (err) {
            console.log('❌ [verifyAdmin] JWT 검증 실패:', err.message);
            return res.status(403).json({ message: "유효하지 않은 토큰입니다.", error: err.message });
        }
        
        if (user.role !== 'admin' && user.role !== 'superuser') {
            console.log('⛔ [verifyAdmin] 권한 부족 - Role:', user.role);
            return res.status(403).json({ message: "관리자 권한이 필요합니다." });
        }
        req.user = user;
        next();
    });
};

const verifyApprover = (req, res, next) => { // 동수국사 이상 승인 권한 검증
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ message: "인증 토큰이 없습니다." });

    jwt.verify(token, jwtSecret, (err, user) => {
        if (err) {
            console.log('❌ [verifyApprover] JWT 검증 실패:', err.message);
            return res.status(403).json({ message: "유효하지 않은 토큰입니다.", error: err.message });
        }

        // 승인 권한이 있는 직급들 (정2품 수국사 이상)
        const approverPositions = RANK_CONFIG.roles.apiApprovers;

        if (user.role !== 'admin' && user.role !== 'superuser' && !approverPositions.includes(user.position)) {
            console.log('⛔ [verifyApprover] 승인 권한 부족 - Position:', user.position);
            return res.status(403).json({ message: "승인 권한이 필요합니다. (정2품 수국사 이상)" });
        }
        req.user = user;
        next();
    });
};

const verifyAdminOnly = (req, res, next) => { // 회원 관리자 권한 검증
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ message: "인증 토큰이 없습니다." });

    jwt.verify(token, jwtSecret, (err, user) => {
        if (err) return res.status(403).json({ message: "유효하지 않은 토큰입니다." });

        if (user.role !== 'admin' && user.role !== 'superuser') {
            return res.status(403).json({ message: "회원 관리자 권한이 필요합니다." });
        }
        req.user = user;
        next();
    });
};

const verifySuperuser = (req, res, next) => { // (전역으로 이동)
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ message: "인증 토큰이 없습니다." });

    jwt.verify(token, jwtSecret, (err, user) => {
        if (err) return res.status(403).json({ message: "유효하지 않은 토큰입니다." });
        
        if (user.role !== 'superuser') {
            return res.status(403).json({ message: "최상위 관리자(superuser) 권한이 필요합니다." });
        }
        req.user = user;
        next();
    });
};

const resolveTrackedPagePath = (req) => {
    if (req.method !== 'GET') return null;
    if (req.path === '/' || req.path === '' || req.path === '/map') {
        return '/index.html';
    }
    if (req.path.endsWith('.html')) {
        return req.path;
    }
    return null;
};

const incrementPageView = async (pagePath) => {
    try {
        await connectToDatabase();
        if (!collections.pageViews) return;

        const now = new Date();
        const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        // 시간대별 분석은 한국 시간(KST) 기준으로 별도 누적한다.
        // 기존 일별 count/date 스키마는 그대로 유지해 과거 통계와 호환한다.
        const kstHour = (now.getUTCHours() + 9) % 24;

        await collections.pageViews.updateOne(
            { path: pagePath, date: dayStart },
            {
                $inc: { count: 1, [`hoursKst.${String(kstHour).padStart(2, '0')}`]: 1 },
                $setOnInsert: {
                    path: pagePath,
                    date: dayStart,
                    firstSeenAt: new Date()
                }
            },
            { upsert: true }
        );
    } catch (error) {
        console.error('페이지 뷰 기록 중 오류:', error);
    }
};

app.use(cors()); // 모든 도메인에서 요청 허용 (개발용)
app.use(express.json({ limit: '50mb' })); // 대용량 GeoJSON 지원 (기본 100kb → 50mb)
app.use(express.urlencoded({ limit: '50mb', extended: true })); // URL 인코딩된 데이터도 대용량 지원
app.use(express.text({ type: 'text/plain' })); // sendBeacon beacon-logout 용
app.use(compression()); // 응답 압축으로 대용량 전송 최적화
const NOINDEX_PAGE_PATTERN = /^\/(?:login|register|reset-password|account|admin|territory_manager|territory_overview|test[^/]*)?(?:\.html)?$/i;
app.use((req, res, next) => {
    if (req.path !== '/' && NOINDEX_PAGE_PATTERN.test(req.path)) {
        res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    next();
});
app.use(async (req, res, next) => {
    const trackedPath = resolveTrackedPagePath(req);
    if (trackedPath) {
        // 분석 기록이 느리거나 DB가 cold start 중이어도 HTML 응답을 막지 않는다.
        void incrementPageView(trackedPath);
        next();
        return;
    }
    next();
});
// 💡 [수정] Express 앱에서 정적 파일을 제공하는 경로를 'public' 폴더에서 프로젝트 루트로 변경합니다.
// 이제 index.html, admin.html 등을 루트 디렉토리에서 직접 서비스할 수 있습니다.
// index: false → / 요청 시 index.html 자동 서빙 방지 (login.html을 먼저 보여주기 위함)
// .html 파일은 항상 최신 버전을 받도록 캐시 비활성화
app.get(['/map', '/map/', '/index.html'], (req, res) => {
    res.redirect(301, '/');
});

// 서버 엔트리 파일이 정적 파일 미들웨어를 통해 외부에 노출되지 않도록 차단한다.
app.all('/server.js', (req, res) => {
    res.status(404).type('application/json').send({ message: 'Not found' });
});

app.use(express.static(__dirname, {
    index: false,
    setHeaders(res, filePath) {
        if (filePath.endsWith('.html')) {
            // ETag 재검증을 허용해 변경이 없으면 304로 응답한다.
            res.set('Cache-Control', 'no-cache, must-revalidate');
            res.set('Pragma', 'no-cache');
            res.set('Expires', '0');
        } else if (filePath.includes(`${path.sep}public${path.sep}assets${path.sep}generated${path.sep}`)) {
            // 파일명에 콘텐츠 해시가 있어 장기 캐시해도 안전하다.
            res.set('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (filePath.endsWith('.pbf')) {
            res.type('application/vnd.mapbox-vector-tile');
            res.set('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
        } else if (filePath.endsWith('coastline-low.json') || filePath.endsWith('history-outline-worker.js')) {
            res.set('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
        }
    }
}));

// 🚩 [추가] public 폴더를 정적 파일로 제공 (타일 파일 접근용)
app.use('/public', express.static(path.join(__dirname, 'public')));

// 연도/월별 일식 관측 경로. 원본 GeoJSON은 정적 파일로도 배포하고,
// 지도에서는 필요한 시점의 feature만 받도록 가볍게 필터링한다.
app.get('/api/eclipse', (req, res) => {
    try {
        const year = Number.parseInt(req.query.year, 10);
        const month = Number.parseInt(req.query.month, 10);
        const recordsPath = path.join(__dirname, 'public', 'data', 'goryeo-eclipse-records.json');
        const recordsData = fs.existsSync(recordsPath)
            ? JSON.parse(fs.readFileSync(recordsPath, 'utf8')) : { records:[], matches:[] };
        const matches = Array.isArray(recordsData.matches) ? recordsData.matches : [];
        const matchByEvent = new Map(matches.map(match => [String(match.event_id), match]));
        const timelineMatches = matches.filter(match => Number(match.timeline_year) === year);
        // NASA의 BCE 파일명은 천문학적 연도(0=기원전 1년)다. 타임슬라이더는
        // 역사 표기(-1=기원전 1년)를 사용하므로 BCE에서는 1을 되돌린다.
        const baseAstronomicalYear = year > 0 ? year : year + 1;
        const sourceYears = new Set([baseAstronomicalYear]);
        timelineMatches.forEach(match => sourceYears.add(Number(match.julian_year)));
        const collections = [...sourceYears].flatMap(sourceYear => {
            const filePath = path.join(__dirname, 'public', 'data', 'eclipses', `${sourceYear}.geojson`);
            if (!fs.existsSync(filePath)) return [];
            try { return [JSON.parse(fs.readFileSync(filePath, 'utf8'))]; }
            catch (_) { return []; }
        });
        const decorate = item => {
            const id = String(item?.id || item?.properties?.id || '');
            const match = matchByEvent.get(id);
            const values = match ? {
                timeline_year:Number(match.timeline_year), timeline_month:Number(match.timeline_month) || null,
                julian_year:Number(match.julian_year), julian_month:Number(match.julian_month), julian_day:Number(match.julian_day),
                calendar_alignment:match.confidence || 'sexagenary_day_exact', sexagenary_day:match.sexagenary_day
            } : {
                timeline_year:Number(item?.year ?? item?.properties?.year) > 0
                    ? Number(item?.year ?? item?.properties?.year) : Number(item?.year ?? item?.properties?.year) - 1,
                timeline_month:null,
                julian_year:Number(item?.year ?? item?.properties?.year),
                julian_month:Number(item?.month ?? item?.properties?.month),
                julian_day:Number(item?.day ?? item?.properties?.day),
                calendar_alignment:'julian_year_fallback'
            };
            return item?.type === 'Feature'
                ? { ...item, properties:{ ...(item.properties || {}), ...values } }
                : { ...item, ...values };
        };
        const belongsToTimelineYear = item => {
            const id = String(item?.id || item?.properties?.id || '');
            const match = matchByEvent.get(id);
            if (match) return Number(match.timeline_year) === year;
            const astronomicalYear = Number(item?.year ?? item?.properties?.year);
            return (astronomicalYear > 0 ? astronomicalYear : astronomicalYear - 1) === year;
        };
        const events = collections.flatMap(collection => collection.events || [])
            .filter(belongsToTimelineYear).map(decorate);
        const features = collections.flatMap(collection => collection.features || [])
            .filter(belongsToTimelineYear).map(decorate);
        // 연도별 데이터셋을 증분 배포하므로 이전의 빈 응답을 브라우저/CDN이 붙잡지 않게 재검증한다.
        res.set('Cache-Control', 'no-cache, max-age=0, must-revalidate');
        let historicalRecords = [];
        if (Number.isFinite(year)) {
            historicalRecords = (recordsData.records || []).filter(record => Number(record.year) === year);
        }
        res.json({
            type:'FeatureCollection', year, timeline_calendar:'historical_lunisolar',
            features, events, historical_records:historicalRecords,
            attribution:"Eclipse Predictions by Fred Espenak and Jean Meeus (NASA's GSFC)"
        });
    } catch (error) {
        console.error('일식 GeoJSON 로드 실패:', error);
        res.status(500).json({ type: 'FeatureCollection', features: [], error: 'eclipse_data_unavailable' });
    }
});

// �🚩 [수정] 루트(/) 요청 시 index.html(지도) 서빙 — 게스트 자동 입장
app.get('/', (req, res) => {
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.sendFile(path.join(__dirname, 'index.html'));
});

// 🚩 [추가] /map 요청 시 index.html 서빙 (URL에 .html 감추기)
app.get('/map', (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.redirect(301, '/');
});

// 🚩 [추가] .html 확장자 없는 경로도 해당 html 파일로 서빙 (fallback)
app.get('/:page', (req, res, next) => {
    const page = req.params.page;
    // API, 정적 파일 확장자, 특수 경로는 패스
    if (page.includes('.') || page === 'api') return next();
    const filePath = path.join(__dirname, `${page}.html`);
    res.sendFile(filePath, (err) => {
        if (!err) return;
        if (err.code === 'ENOENT' || err.statusCode === 404) {
            res.status(404).sendFile(path.join(__dirname, '404.html'));
            return;
        }
        next(err);
    });
});

// This function will set up all the routes and collections
async function setupRoutesAndCollections() {
    if (isAppSetup) {
        return; // Already set up
    }
    await connectToDatabase(); // 🚩 [수정] DB 연결 및 컬렉션 초기화
    
    // 🚩 [추가] 기여(Contributions) 컬렉션 초기화 (db.js에 없을 경우를 대비해 동적 할당)
    // users 컬렉션에서 db 인스턴스를 가져와서 사용합니다.
    if (!collections.contributions && collections.users) {
        collections.contributions = collections.users.s.db.collection('contributions');
    }

        // ----------------------------------------------------
        // 🏰 CASTLE (성/위치) API 엔드포인트
        // ----------------------------------------------------

        // 🚀 [v3.5] Castle 서버 메모리 캐시 (TTL 6시간) — Atlas 느린 쿼리 대응
        let _castleCache = null;
        let _castleCacheTime = 0;
        const CASTLE_CACHE_TTL = 6 * 60 * 60 * 1000; // 6시간
        const CASTLE_STATIC_FILE = path.join(__dirname, 'public', 'castles.json');
        let _castleStaticWriteTimer = null;

        // 🔔 [v3.9] 마지막 castle 데이터 변경 시각 — 클라이언트 캐시 무효화용
        // 서버 재시작 시엔 castles.json mtime 기반으로 초기화
        let _castleLastModified = (() => {
            try {
                if (fs.existsSync(CASTLE_STATIC_FILE)) {
                    return fs.statSync(CASTLE_STATIC_FILE).mtimeMs;
                }
            } catch (e) {}
            return Date.now();
        })();

        // 🚀 [v4.0] 서버 시작 시 MongoDB에서 비동기 프리로드 — castles.json 파일 의존 완전 제거
        // 🚀 [v4.0] 1단계: castles.json으로 즉시 동기 로드 (콜드 스타트 캐시 보장)
        if (fs.existsSync(CASTLE_STATIC_FILE)) {
            try {
                const raw = fs.readFileSync(CASTLE_STATIC_FILE, 'utf8');
                _castleCache = JSON.parse(raw);
                _castleCacheTime = Date.now();
                _castleLastModified = fs.statSync(CASTLE_STATIC_FILE).mtimeMs;
                console.log(`⚡ [콜드 스타트] castles.json 즉시 로드: ${_castleCache.length}개`);
            } catch (e) {
                console.warn('⚠️ castles.json 즉시 로드 실패:', e.message);
            }
        }

        // 🚀 [v4.0] 2단계: MongoDB에서 비동기 프리로드 — 완료되면 캐시 갱신 (파일보다 최신 데이터)
        async function preloadCastleFromDB() {
            try {
                const query = { $or: [{ deleted: { $exists: false } }, { deleted: false }] };
                const cursor = collections.castle.find(query);
                const castles = [];
                for await (const doc of cursor) {
                    castles.push({ ...doc, _id: doc._id?.toString ? doc._id.toString() : doc._id });
                }
                _castleCache = castles;
                _castleCacheTime = Date.now(); // ✅ 캐시 만료 기준: 로드 완료 시각
                const maxUpdatedAt = castles.reduce((max, c) => {
                    const t = c.updatedAt ? new Date(c.updatedAt).getTime() : 0;
                    return t > max ? t : max;
                }, 0);
                _castleLastModified = maxUpdatedAt || Date.now();
                console.log(`⚡ [DB 갱신 완료] castle 캐시 업그레이드: ${castles.length}개`);
            } catch (e) {
                console.warn('⚠️ castle DB 프리로드 실패 (castles.json 캐시 유지):', e.message);
            }
        }
        // 비동기로 실행 — 서버 시작을 블로킹하지 않음
        preloadCastleFromDB().catch(() => {});
        
        function invalidateCastleCache() {
            _castleCache = null;
            _castleCacheTime = 0;
        }

        function scheduleCastleStaticFileWrite(reason = 'castle patch') {
            if (!_castleCache) return;
            if (_castleStaticWriteTimer) clearTimeout(_castleStaticWriteTimer);
            _castleStaticWriteTimer = setTimeout(() => {
                _castleStaticWriteTimer = null;
                const snapshot = _castleCache;
                fs.writeFile(CASTLE_STATIC_FILE, JSON.stringify(snapshot), (err) => {
                    if (err) {
                        console.warn(`⚠️ castles.json 자동 갱신 실패 (${reason}):`, err.message);
                        return;
                    }
                    console.log(`💾 castles.json 자동 갱신 완료 (${reason}, ${snapshot.length}개)`);
                });
            }, 1200);
        }

        // ✏️ [v4.0] castle 즉시 패치 — _castleCache 메모리만 업데이트 (castles.json 파일 의존 제거)
        function patchCastleInStaticFile(op, doc) {
            // op: 'upsert' | 'delete'
            try {
                const idStr = doc._id?.toString ? doc._id.toString() : String(doc._id);
                if (op === 'upsert') {
                    const normalized = { ...doc, _id: idStr };
                    if (_castleCache) {
                        const ci = _castleCache.findIndex(c => String(c._id) === idStr);
                        if (ci >= 0) _castleCache[ci] = normalized;
                        else _castleCache.push(normalized);
                        _castleCacheTime = Date.now();
                    }
                } else if (op === 'delete') {
                    if (_castleCache) {
                        _castleCache = _castleCache.filter(c => String(c._id) !== idStr);
                        _castleCacheTime = Date.now();
                    }
                }
                _castleLastModified = Date.now();
                scheduleCastleStaticFileWrite(op);
                console.log(`✏️ [메모리 패치] castle ${op} — ID: ${idStr}`);
            } catch (e) {
                console.warn('⚠️ castle 메모리 패치 실패 (무시):', e.message);
            }
        }

        async function findDuplicateCastleCandidate(candidate, excludeId = null) {
            const lat = Number(candidate && candidate.lat);
            const lng = Number(candidate && candidate.lng);
            const names = castleDuplicateNameSet(candidate);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || names.size === 0) return null;

            const coordTolerance = 0.01;
            const query = {
                lat: { $gte: lat - coordTolerance, $lte: lat + coordTolerance },
                lng: { $gte: lng - coordTolerance, $lte: lng + coordTolerance },
                $or: [{ deleted: { $exists: false } }, { deleted: false }]
            };
            if (excludeId) {
                const oid = toObjectId(excludeId);
                if (oid) query._id = { $ne: oid };
            }
            const nearby = await collections.castle.find(query, {
                projection: { _id: 1, name: 1, lat: 1, lng: 1, history: 1 }
            }).limit(25).toArray();
            return nearby.find(existing => hasOverlappingCastleName(candidate, existing)) || null;
        }

        // 📦 [v4.1] castle 캐시 재빌드 — MongoDB 조회 → _castleCache 갱신 + castles.json 동기 업데이트
        let _castleRebuildInProgress = false;
        async function rebuildCastleStaticFile(reason) {
            if (_castleRebuildInProgress) {
                console.log(`⏳ [재빌드 스킵] 이미 진행 중 (사유: ${reason})`);
                return;
            }
            _castleRebuildInProgress = true;
            console.log(`🔄 [재빌드 시작] castle 캐시 + castles.json 갱신 중... (사유: ${reason})`);
            const startTime = Date.now();

            // 실제 DB 조회 + 캐시 저장 로직 (재시도 가능하도록 분리)
            async function _doRebuild() {
                const query = { $or: [{ deleted: { $exists: false } }, { deleted: false }] };
                const cursor = collections.castle.find(query).maxTimeMS(270000); // 최대 4.5분
                const castles = [];
                for await (const doc of cursor) {
                    castles.push({ ...doc, _id: doc._id?.toString ? doc._id.toString() : doc._id });
                }
                return castles;
            }

            try {
                let castles;
                try {
                    castles = await _doRebuild();
                } catch (e) {
                    // 타임아웃/연결 끊김 → 재연결 후 1회 재시도
                    if (e.name === 'MongoNetworkTimeoutError' || e.name === 'MongoNetworkError' || /timed out/i.test(e.message)) {
                        console.warn(`⚠️ [재빌드] DB 타임아웃 — 재연결 후 재시도 중...`);
                        await reconnectDatabase();
                        castles = await _doRebuild();
                    } else {
                        throw e;
                    }
                }

                // 1) 메모리 캐시 갱신
                _castleCache = castles;
                _castleCacheTime = Date.now();
                _castleLastModified = Date.now();
                // 2) castles.json 파일도 갱신 — 다음 서버 재시작 시 즉시 로드용
                try {
                    fs.writeFileSync(CASTLE_STATIC_FILE, JSON.stringify(castles));
                    console.log(`💾 castles.json 갱신 완료 (${(JSON.stringify(castles).length/1024/1024).toFixed(1)}MB)`);
                } catch (fe) {
                    console.warn('⚠️ castles.json 쓰기 실패 (메모리 캐시는 정상):', fe.message);
                }
                const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
                console.log(`✅ [재빌드 완료] castle 캐시 갱신: ${castles.length}개 (${elapsed}초)`);
                return castles;
            } catch (e) {
                console.error('❌ [재빌드 실패] castle 캐시 갱신 오류:', e.message);
                invalidateCastleCache();
                throw e;
            } finally {
                _castleRebuildInProgress = false;
            }
        }

        // 🗺️ [영토 타일] 변경 추적 — 변경된 영토 ID Set (증분 재빌드용)
        let _dirtyTerritoryIds = new Set(); // 변경된 영토 _id 문자열
        let _territoryDirty = false;        // 야간 배치용 dirty 플래그 (하위 호환)
        const TILES_DIR = path.join(__dirname, 'public', 'tiles');
        const TILE_SIZE = 10; // 10도 x 10도 타일

        // ─── Douglas-Peucker 단순화 (export_territories_to_tiles.js와 동일 로직) ───
        function _dpSimplify(points, tol) {
            if (points.length <= 2) return points;
            const sq = t => t * t;
            function sqSegDist(p, p1, p2) {
                let x = p1[0], y = p1[1], dx = p2[0]-x, dy = p2[1]-y;
                if (dx !== 0 || dy !== 0) {
                    const t = ((p[0]-x)*dx + (p[1]-y)*dy) / (sq(dx)+sq(dy));
                    if (t > 1) { x = p2[0]; y = p2[1]; }
                    else if (t > 0) { x += dx*t; y += dy*t; }
                }
                return sq(p[0]-x) + sq(p[1]-y);
            }
            const sqTol = sq(tol); let maxD = 0, idx = 0;
            for (let i = 1; i < points.length-1; i++) {
                const d = sqSegDist(points[i], points[0], points[points.length-1]);
                if (d > maxD) { maxD = d; idx = i; }
            }
            if (maxD > sqTol) {
                const l = _dpSimplify(points.slice(0, idx+1), tol);
                const r = _dpSimplify(points.slice(idx), tol);
                return l.slice(0,-1).concat(r);
            }
            return [points[0], points[points.length-1]];
        }
        function _simplifyGeometry(geometry, tol) {
            if (!geometry?.coordinates) return geometry;
            function simplifyCoords(coords) {
                if (!Array.isArray(coords) || coords.length === 0) return coords;
                if (typeof coords[0] === 'number') return coords;
                if (typeof coords[0][0] === 'number') {
                    const s = _dpSimplify(coords, tol);
                    if (s.length >= 2 && (s[0][0] !== s[s.length-1][0] || s[0][1] !== s[s.length-1][1])) s.push(s[0]);
                    return s.length >= 4 ? s : coords;
                }
                return coords.map(c => simplifyCoords(c));
            }
            return { ...geometry, coordinates: simplifyCoords(geometry.coordinates) };
        }

        // 📦 [배치/수동] 영토 타일 재빌드 — dirty일 때만 실행
        // ─── 영토 bbox → 걸치는 타일 키 목록 반환 ────────────────────────────────
        function _getTileKeysForBbox(minLat, maxLat, minLng, maxLng) {
            const keys = new Set();
            const startLat = Math.floor(minLat / TILE_SIZE) * TILE_SIZE;
            const endLat   = Math.ceil(maxLat  / TILE_SIZE) * TILE_SIZE;
            const startLng = Math.floor(minLng / TILE_SIZE) * TILE_SIZE;
            const endLng   = Math.ceil(maxLng  / TILE_SIZE) * TILE_SIZE;
            for (let lat = startLat; lat < endLat; lat += TILE_SIZE)
                for (let lng = startLng; lng < endLng; lng += TILE_SIZE)
                    keys.add(`${lat}_${lng}`);
            return keys;
        }

        // ─── geometry에서 bbox 계산 ──────────────────────────────────────────────
        function _getBboxFromGeometry(geometry) {
            let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
            (function walk(coords) {
                if (!Array.isArray(coords)) return;
                if (typeof coords[0] === 'number') {
                    if (coords[1] < minLat) minLat = coords[1];
                    if (coords[1] > maxLat) maxLat = coords[1];
                    if (coords[0] < minLng) minLng = coords[0];
                    if (coords[0] > maxLng) maxLng = coords[0];
                } else { coords.forEach(walk); }
            })(geometry.coordinates);
            return { minLat, maxLat, minLng, maxLng };
        }

        function _geometryHasSelfIntersection(geometry) {
            const rings = geometry?.type === 'Polygon' ? geometry.coordinates
                : geometry?.type === 'MultiPolygon' ? geometry.coordinates.flat() : [];
            const orient = (a, b, c) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
            const crosses = (a,b,c,d) => {
                const o1=orient(a,b,c),o2=orient(a,b,d),o3=orient(c,d,a),o4=orient(c,d,b);
                return ((o1>1e-10&&o2< -1e-10)||(o1< -1e-10&&o2>1e-10))
                    && ((o3>1e-10&&o4< -1e-10)||(o3< -1e-10&&o4>1e-10));
            };
            return rings.some(ring => {
                const n=(ring?.length||0)-1;
                for(let i=0;i<n;i++)for(let j=i+2;j<n;j++){
                    if(i===0&&j===n-1)continue;
                    if(crosses(ring[i],ring[i+1],ring[j],ring[j+1]))return true;
                }
                return false;
            });
        }

        // ─── 영토 doc → GeoJSON Feature 변환 ────────────────────────────────────
        function _territoryToFeature(territory) {
            const geometry = territory.geometry
                || (territory.type && territory.coordinates
                    ? { type: territory.type, coordinates: territory.coordinates } : null);
            if (!geometry) return null;
            return {
                type: 'Feature',
                // 경계 편집기로 확정한 좌표는 다시 단순화하면 공유 꼭지점이 서로 다르게
                // 탈락해 틈/돌출이 생기므로 원본 좌표열을 그대로 타일에 기록한다.
                geometry: territory.boundary_preserve === true ? geometry : _simplifyGeometry(geometry, 0.005),
                properties: {
                    _id: territory._id.toString(),
                    name: territory.name, name_ko: territory.name_ko,
                    type: territory.type, level: territory.level,
                    // Do not export territory.country_id here. City/province ownership is timeline-based
                    // and is resolved from active castle/history markers at render time.
                    country: territory.country ? territory.country.toString() : null,
                    country_id: territory.country ? territory.country.toString() : null,
                    start_year: territory.start_year || territory.start || null,
                    end_year: territory.end_year || territory.end || null,
                }
            };
        }

        // ─── index.json 다시 쓰기 ────────────────────────────────────────────────
        function _rebuildTileIndex() {
            const files = fs.readdirSync(TILES_DIR).filter(f => f.match(/^tile_-?\d+_-?\d+\.json$/));
            const indexData = files.map(filename => {
                const raw = JSON.parse(fs.readFileSync(path.join(TILES_DIR, filename), 'utf8'));
                return { lat: raw.tile_lat, lng: raw.tile_lng, bounds: raw.bounds, filename, feature_count: raw.feature_count };
            });
            // updated_at: 클라이언트 IndexedDB 캐시 무효화용 타임스탬프
            const output = { updated_at: Date.now(), tiles: indexData };
            fs.writeFileSync(path.join(TILES_DIR, 'index.json'), JSON.stringify(output, null, 2));
            return indexData.length;
        }

        // ─── git add/commit/push (타일 변경분만) ─────────────────────────────────
        async function _gitPushTiles(label) {
            try {
                const { execFileSync } = require('child_process');
                const git = (...args) => execFileSync('git', args, {
                    cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe']
                }).toString().trim();
                git('fetch', 'origin', 'main');
                git('add', '--', 'public/tiles/');
                const diff = git('diff', '--cached', '--name-only', '--', 'public/tiles/');
                if (diff) {
                    const today = new Date().toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });
                    // 다른 편집 작업에서 stage한 코드는 타일 싱크에 포함하지 않는다.
                    git('commit', '--only', '-m', `chore: 영토 타일 증분 갱신 ${label} (${today})`, '--', 'public/tiles/');
                }
                const behind = Number(git('rev-list', '--count', 'HEAD..origin/main'));
                if (behind > 0) {
                    try {
                        // 충돌 검사는 작업 폴더/인덱스를 건드리지 않는 임시 트리에서 한다.
                        git('merge-tree', '--write-tree', 'HEAD', 'origin/main');
                    } catch (error) {
                        return { ok: false, changed: false, message: '원격 main과 로컬 타일에 충돌이 있습니다. 양쪽 변경은 보존했습니다. 충돌을 통합한 뒤 서버 싱크를 다시 실행하세요.' };
                    }
                    try {
                        // Git이 미저장 파일을 덮어쓰는 병합은 거절하게 한다. 자동 stash/강제 push는 하지 않는다.
                        git('merge', '--no-edit', 'origin/main');
                    } catch (error) {
                        return { ok: false, changed: false, message: '원격 변경과 겹치는 미저장 작업이 있어 자동 통합을 중단했습니다. 로컬 작업은 보존했습니다. 변경을 통합한 뒤 다시 싱크하세요.' };
                    }
                }
                const unpushedCount = Number(git('rev-list', '--count', 'origin/main..HEAD'));
                git('push', 'origin', 'HEAD:main');
                console.log(`✅ [서버 싱크] 원격 통합 및 타일 push 완료 (${label})`);
                return { ok: true, changed: unpushedCount > 0,
                    message: unpushedCount > 0 ? '원격 변경 통합 및 타일 싱크 완료' : '서버와 이미 동일합니다.' };
            } catch (error) {
                console.error(`❌ [서버 싱크 실패] ${error.message}`);
                const detail = String(error.stderr || error.message);
                return { ok: false, changed: false, message: /non-fast-forward|fetch first/.test(detail)
                    ? '싱크 도중 원격 main이 갱신됐습니다. 로컬 작업은 보존했습니다. 서버 싱크를 다시 실행하세요.'
                    : error.message };
            }
        }

        let _tileRebuildInProgress = false;
        let _tileRebuildRetryTimer = null;
        let _tileRebuildRetryAttempt = 0;
        let _lastTerritoryTileBuild = null;

        // ─── 증분 타일 재빌드: 변경된 영토 ID Set만 처리 ────────────────────────
        // affectedIds: Set<string> — 비어 있으면 전체 재빌드 (force 모드)
        async function rebuildTerritoryTilesIncremental(reason, affectedIds = null) {
            if (_tileRebuildInProgress) {
                console.log(`⏳ [타일 스킵] 이미 진행 중 (사유: ${reason})`);
                return;
            }
            if (_tileRebuildRetryTimer) {
                clearTimeout(_tileRebuildRetryTimer);
                _tileRebuildRetryTimer = null;
            }
            _tileRebuildInProgress = true;
            const startTime = Date.now();
            const isFullRebuild = !affectedIds || affectedIds.size === 0;
            _lastTerritoryTileBuild = {
                status: 'running', startedAt: startTime,
                mode: isFullRebuild ? '전체' : '증분', reason,
                targetCount: isFullRebuild ? null : affectedIds.size,
                phase: 'starting', phaseLabel: '재빌드 준비',
                progress: 1, current: 0, total: 0, logs: []
            };
            const updateProgress = (phase, phaseLabel, progress, current = 0, total = 0, logMessage = null) => {
                if (!_lastTerritoryTileBuild || _lastTerritoryTileBuild.startedAt !== startTime) return;
                _lastTerritoryTileBuild.phase = phase;
                _lastTerritoryTileBuild.phaseLabel = phaseLabel;
                _lastTerritoryTileBuild.progress = Math.max(0, Math.min(100, Math.round(progress)));
                _lastTerritoryTileBuild.current = current;
                _lastTerritoryTileBuild.total = total;
                if (logMessage) {
                    const logs = _lastTerritoryTileBuild.logs || (_lastTerritoryTileBuild.logs = []);
                    logs.push({ at: Date.now(), message: logMessage });
                    if (logs.length > 40) logs.splice(0, logs.length - 40);
                }
            };
            const dirtyIdsAtStart = new Set(_dirtyTerritoryIds);
            const processedIds = isFullRebuild ? dirtyIdsAtStart : new Set(affectedIds);
            let rebuildSucceeded = false;
            console.log(`🗺️  [타일 ${isFullRebuild ? '전체' : '증분'} 재빌드 시작] (사유: ${reason}, 대상: ${isFullRebuild ? '전체' : affectedIds.size + '개 영토'})`);

            try {
                // 1. 영향받는 타일 키 수집 ──────────────────────────────────────
                let affectedTileKeys; // Set<string> | null(전체)
                if (!isFullRebuild) {
                    affectedTileKeys = new Set();
                    // 현재 타일 파일에서 해당 영토가 들어있는 타일 키 찾기
                    const existingFiles = fs.readdirSync(TILES_DIR).filter(f => f.match(/^tile_-?\d+_-?\d+\.json$/));
                    updateProgress('scan', '기존 타일에서 변경 영토 검색', 5, 0, existingFiles.length,
                        `기존 타일 ${existingFiles.length}개 검색 시작`);
                    for (let fileIndex = 0; fileIndex < existingFiles.length; fileIndex++) {
                        const filename = existingFiles[fileIndex];
                        const raw = JSON.parse(fs.readFileSync(path.join(TILES_DIR, filename), 'utf8'));
                        const hasAffected = (raw.features || []).some(f => affectedIds.has(f.properties?._id));
                        if (hasAffected) {
                            const m = filename.match(/^tile_(-?\d+)_(-?\d+)\.json$/);
                            if (m) affectedTileKeys.add(`${m[1]}_${m[2]}`);
                        }
                        if (fileIndex % 10 === 0 || fileIndex === existingFiles.length - 1) {
                            updateProgress('scan', '기존 타일에서 변경 영토 검색',
                                5 + 20 * ((fileIndex + 1) / Math.max(1, existingFiles.length)),
                                fileIndex + 1, existingFiles.length);
                        }
                    }

                    // 신규 영토는 기존 타일에 ID가 없으므로 DB geometry/bbox에서 대상 타일을 추가한다.
                    const affectedObjectIds = [...affectedIds].map(id => {
                        try { return require('mongodb').ObjectId.createFromHexString(String(id)); }
                        catch (e) { return id; }
                    });
                    const affectedDocs = await collections.territories.find(
                        { _id: { $in: affectedObjectIds } },
                        { projection: { bbox: 1, geometry: 1, type: 1, coordinates: 1 } }
                    ).toArray();
                    for (const territory of affectedDocs) {
                        const geometry = territory.geometry
                            || (territory.type && territory.coordinates
                                ? { type: territory.type, coordinates: territory.coordinates } : null);
                        const bbox = territory.bbox || (geometry ? _getBboxFromGeometry(geometry) : null);
                        if (!bbox) continue;
                        const keys = _getTileKeysForBbox(bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng);
                        keys.forEach(key => affectedTileKeys.add(key));
                    }
                    updateProgress('scan', '영향 타일 확정', 27, affectedTileKeys.size, affectedTileKeys.size,
                        `영향받는 타일 ${affectedTileKeys.size}개 확정`);
                } else {
                    updateProgress('scan', '전체 타일 재생성 준비', 8, 0, 0, '전체 재빌드 대상으로 실행');
                }

                // 2. 영향받는 타일에 포함될 영토 조회 ──────────────────────────
                // 전체 재빌드: 모든 영토
                // 증분: 영향받는 타일 bbox와 겹치는 영토 전체 (타일 내 다른 영토도 유지)
                let territoriesToQuery = {};
                if (!isFullRebuild && affectedTileKeys.size > 0) {
                    // 영향 타일들의 전체 bbox 범위 계산
                    let qMinLat = 90, qMaxLat = -90, qMinLng = 180, qMaxLng = -180;
                    for (const key of affectedTileKeys) {
                        const [lat, lng] = key.split('_').map(Number);
                        if (lat < qMinLat) qMinLat = lat;
                        if (lat + TILE_SIZE > qMaxLat) qMaxLat = lat + TILE_SIZE;
                        if (lng < qMinLng) qMinLng = lng;
                        if (lng + TILE_SIZE > qMaxLng) qMaxLng = lng + TILE_SIZE;
                    }
                    // + 새로 추가된 영토 (기존 타일에 없었을 수 있으므로 affectedIds도 직접 조회)
                    territoriesToQuery = {
                        $or: [
                            { 'bbox.minLat': { $lt: qMaxLat }, 'bbox.maxLat': { $gt: qMinLat },
                              'bbox.minLng': { $lt: qMaxLng }, 'bbox.maxLng': { $gt: qMinLng } },
                            { _id: { $in: [...affectedIds].map(id => { try { return require('mongodb').ObjectId(id); } catch(e) { return id; } }) } }
                        ]
                    };
                }

                const territoryQuery = Object.keys(territoriesToQuery).length > 0
                    ? { $and: [territoriesToQuery, { hidden: { $ne: true } }] }
                    : { hidden: { $ne: true } };
                const territoryTotal = await collections.territories.countDocuments(territoryQuery);
                // 원격 MongoDB에서 큰 geometry 약 100건을 기본 배치로 받으면 다음 getMore가
                // socket timeout에 걸릴 수 있다. 필요한 필드만 10건씩 받아 진행을 유지한다.
                const cursor = collections.territories.find(territoryQuery, {
                    projection: {
                        _id: 1, geometry: 1, coordinates: 1, bbox: 1,
                        name: 1, name_ko: 1, type: 1, level: 1, country: 1,
                        start: 1, start_year: 1, end: 1, end_year: 1,
                        boundary_preserve: 1
                    }
                }).batchSize(10);
                const tileMap = new Map(); // key → { tile_lat, tile_lng, bounds, features[] }
                let territoryDone = 0;
                updateProgress('query', 'DB 영토를 타일에 배치', 30, 0, territoryTotal,
                    `DB 영토 ${territoryTotal}개 처리 시작`);

                for await (const territory of cursor) {
                    territoryDone++;
                    const feature = _territoryToFeature(territory);
                    if (!feature) continue;
                    const geometry = territory.geometry
                        || (territory.type && territory.coordinates ? { type: territory.type, coordinates: territory.coordinates } : null);
                    const bbox = territory.bbox || _getBboxFromGeometry(geometry);
                    const tileKeys = _getTileKeysForBbox(bbox.minLat, bbox.maxLat, bbox.minLng, bbox.maxLng);

                    // 전체 재빌드면 모든 타일, 증분이면 영향 타일만
                    for (const key of tileKeys) {
                        if (!isFullRebuild && !affectedTileKeys.has(key)) continue;
                        if (!tileMap.has(key)) {
                            const [lat, lng] = key.split('_').map(Number);
                            tileMap.set(key, { tile_lat: lat, tile_lng: lng,
                                bounds: { north: lat+TILE_SIZE, south: lat, west: lng, east: lng+TILE_SIZE }, features: [] });
                        }
                        tileMap.get(key).features.push(feature);
                    }
                    if (territoryDone % 25 === 0 || territoryDone === territoryTotal) {
                        updateProgress('query', 'DB 영토를 타일에 배치',
                            30 + 40 * (territoryDone / Math.max(1, territoryTotal)),
                            territoryDone, territoryTotal,
                            `DB 영토 처리 ${territoryDone}/${territoryTotal}`);
                    }
                }
                updateProgress('write', '타일 파일 저장 준비', 72, 0,
                    isFullRebuild ? tileMap.size : affectedTileKeys.size,
                    `생성된 타일 데이터 ${tileMap.size}개`);

                // 3. 전체 재빌드: 기존 파일 삭제 후 전체 저장 ──────────────────
                if (isFullRebuild) {
                    const existing = fs.readdirSync(TILES_DIR).filter(f => f.endsWith('.json'));
                    for (const f of existing) fs.unlinkSync(path.join(TILES_DIR, f));
                    let written = 0;
                    for (const [, tile] of tileMap) {
                        const filename = `tile_${tile.tile_lat}_${tile.tile_lng}.json`;
                        fs.writeFileSync(path.join(TILES_DIR, filename), JSON.stringify({
                            type: 'FeatureCollection', tile_lat: tile.tile_lat, tile_lng: tile.tile_lng,
                            bounds: tile.bounds, features: tile.features, feature_count: tile.features.length
                        }));
                        written++;
                        updateProgress('write', '전체 타일 파일 저장', 72 + 20 * (written / Math.max(1, tileMap.size)), written, tileMap.size);
                    }
                } else {
                    // 4. 증분: 영향받는 타일 파일만 덮어쓰기 ──────────────────
                    let written = 0;
                    for (const key of affectedTileKeys) {
                        const filename = `tile_${key.replace('_', '_')}.json`;
                        const filepath = path.join(TILES_DIR, filename);
                        const tile = tileMap.get(key);
                        if (tile && tile.features.length > 0) {
                            fs.writeFileSync(filepath, JSON.stringify({
                                type: 'FeatureCollection', tile_lat: tile.tile_lat, tile_lng: tile.tile_lng,
                                bounds: tile.bounds, features: tile.features, feature_count: tile.features.length
                            }));
                        } else {
                            // 영토가 없어진 타일은 파일 삭제
                            if (fs.existsSync(filepath)) fs.unlinkSync(filepath);
                        }
                        written++;
                        updateProgress('write', '변경 타일 파일 저장', 72 + 20 * (written / Math.max(1, affectedTileKeys.size)), written, affectedTileKeys.size);
                    }
                    // 새 영토가 새 타일을 만들 수 있으므로 기존 타일 외 신규 타일 저장
                    for (const [key, tile] of tileMap) {
                        if (affectedTileKeys.has(key)) continue; // 이미 처리됨
                        const filename = `tile_${tile.tile_lat}_${tile.tile_lng}.json`;
                        fs.writeFileSync(path.join(TILES_DIR, filename), JSON.stringify({
                            type: 'FeatureCollection', tile_lat: tile.tile_lat, tile_lng: tile.tile_lng,
                            bounds: tile.bounds, features: tile.features, feature_count: tile.features.length
                        }));
                    }
                }

                // 5. index.json 갱신 ────────────────────────────────────────────
                updateProgress('index', '타일 인덱스 갱신', 95, 0, 0, 'index.json 갱신 시작');
                const tileCount = _rebuildTileIndex();
                // 이 빌드가 시작된 뒤 추가로 들어온 ID는 다음 빌드용으로 남겨둔다.
                processedIds.forEach(id => _dirtyTerritoryIds.delete(String(id)));
                _territoryDirty = _dirtyTerritoryIds.size > 0;
                rebuildSucceeded = true;
                _tileRebuildRetryAttempt = 0;
                const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
                console.log(`✅ [타일 재빌드 완료] ${tileCount}개 타일 (${isFullRebuild ? '전체' : '증분'}, ${elapsed}초)`);
                // 서버 반영은 territory_overview.html의 "서버 싱크" 버튼에서만 실행한다.
                // 편집 시에는 로컬 타일만 갱신해 여러 변경을 한 번에 묶어 배포할 수 있다.
                updateProgress('completed', '재빌드 완료', 100, tileCount, tileCount,
                    `로컬 타일 재빌드 완료 (${elapsed}초) · 서버 싱크 대기`);
                _lastTerritoryTileBuild = {
                    ..._lastTerritoryTileBuild, status: 'completed', completedAt: Date.now(),
                    tileCount, elapsedSeconds: Number(elapsed)
                };

            } catch (e) {
                console.error('❌ [타일 재빌드 실패]', e.message);
                const isDbNetworkError = e?.name === 'MongoNetworkTimeoutError'
                    || e?.name === 'MongoNetworkError'
                    || /connection .*timed out|server selection|socket|ECONNRESET/i.test(String(e?.message || ''));
                let reconnectMessage = null;
                if (isDbNetworkError) {
                    try {
                        console.warn('⚠️ [타일 재빌드] DB 연결 오류 — 다음 재시도 전에 연결 풀 재설정 중...');
                        await reconnectDatabase();
                        reconnectMessage = 'DB 연결 풀 재설정 완료 · 다음 재시도 대기';
                        console.log(`✅ [타일 재빌드] ${reconnectMessage}`);
                    } catch (reconnectError) {
                        reconnectMessage = `DB 재연결 실패: ${reconnectError.message}`;
                        console.error(`❌ [타일 재빌드] ${reconnectMessage}`);
                    }
                }
                _lastTerritoryTileBuild = {
                    ..._lastTerritoryTileBuild, status: 'failed', phase: 'failed', phaseLabel: '재빌드 실패',
                    completedAt: Date.now(), error: e.message,
                    logs: [
                        ...(_lastTerritoryTileBuild?.logs || []),
                        { at: Date.now(), message: `실패: ${e.message}` },
                        ...(reconnectMessage ? [{ at: Date.now(), message: reconnectMessage }] : [])
                    ].slice(-40)
                };
                _territoryDirty = true;
                processedIds.forEach(id => _dirtyTerritoryIds.add(String(id)));
                _tileRebuildRetryAttempt += 1;
            } finally {
                _tileRebuildInProgress = false;
                // 진행 중 추가된 요청은 즉시 후속 빌드, DB 등 일시 오류는 지수 backoff 재시도.
                if (_territoryDirty && _dirtyTerritoryIds.size > 0 && !_tileRebuildRetryTimer) {
                    const retryDelay = rebuildSucceeded
                        ? 300
                        : Math.min(60000, 5000 * Math.pow(2, Math.min(_tileRebuildRetryAttempt - 1, 4)));
                    const retryIds = new Set(_dirtyTerritoryIds);
                    console.log(`🔁 [타일 후속 빌드 예약] ${retryIds.size}개, ${Math.round(retryDelay / 1000)}초 후`);
                    _tileRebuildRetryTimer = setTimeout(() => {
                        _tileRebuildRetryTimer = null;
                        rebuildTerritoryTilesIncremental('대기/실패 자동 재시도', new Set(_dirtyTerritoryIds)).catch(error =>
                            console.error('❌ [타일 자동 재시도 실패]', error.message)
                        );
                    }, retryDelay);
                }
            }
        }

        // 하위 호환: 기존 rebuildTerritoryTiles 호출부 지원
        async function rebuildTerritoryTiles(reason, force = false) {
            if (!force && !_territoryDirty) {
                console.log(`⏭️  [타일 스킵] 영토 변경 없음 (사유: ${reason})`);
                return;
            }
            // 야간 배치: dirty ID Set으로 증분, 없으면 전체
            const ids = _dirtyTerritoryIds.size > 0 ? new Set(_dirtyTerritoryIds) : null;
            await rebuildTerritoryTilesIncremental(reason, force ? null : ids);
        }

        // ⏰ [배치 스케줄러] 매일 새벽 3시 — castles.json + 영토 타일(변경시만) 갱신
        (function scheduleDailyRebuild() {
            function msUntilNextBatch() {
                const now = new Date();
                const next = new Date(now);
                next.setHours(3, 0, 0, 0);
                if (next <= now) next.setDate(next.getDate() + 1);
                return next - now;
            }
            function scheduleNext() {
                const delay = msUntilNextBatch();
                const nextTime = new Date(Date.now() + delay).toLocaleString('ko-KR');
                console.log(`⏰ [배치] 다음 야간 재빌드 예약: ${nextTime} (${Math.round(delay / 3600000)}시간 후)`);
                setTimeout(async () => {
                    await rebuildCastleStaticFile('야간 배치 (새벽 3시)');
                    await rebuildTerritoryTiles('야간 배치 (새벽 3시)'); // dirty면 증분, 아니면 skip (타일 push 내장)
                    scheduleNext();
                }, delay);
            }
            scheduleNext();
        })();

        // 🔔 [v3.9] GET: castle 데이터 마지막 수정 시각 — 클라이언트 캐시 무효화용
        // 극초경량(JSON 1줄)이므로 캐시 체크용으로 매 페이지 로드 시 호출해도 무방
        app.get('/api/castle/version', async (req, res) => {
            try {
                res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
                // 최근 수정된 항목 (updatedAt 기준)
                const latestUpdated = await collections.castle.findOne(
                    { updatedAt: { $exists: true } },
                    { sort: { updatedAt: -1 }, projection: { updatedAt: 1 } }
                );
                
                let lastModified = _castleLastModified;
                if (latestUpdated && latestUpdated.updatedAt) {
                    lastModified = new Date(latestUpdated.updatedAt).getTime();
                }

                res.json({ lastModified });
            } catch (err) {
                console.error('[/api/castle/version] 에러:', err);
                // DB 에러 시 기존 메모리 변수 반환
                res.json({ lastModified: _castleLastModified });
            }
        });

        // GET: 모든 성 정보 반환
        app.get('/api/castle', async (req, res) => {
            try {
                const { label_type } = req.query;
                
                // 🚀 [v3.5] label_type 없는 전체 조회 시 서버 캐시 사용
                // 🚀 [v3.7] 캐시가 있어도 DB에서 신규 추가 / 삭제된 항목을 동기화해 병합
                // → Vercel serverless에서 castles.json push 없이도 신규 승인·삭제 마커 즉시 반영
                // Cache-Control: no-store 요청(DB 동기화 직후 등)은 캐시 무시하고 전체 재조회
                const forceRefresh = req.headers['cache-control'] === 'no-store'
                    || req.headers['x-force-refresh'] === '1'
                    || req.query.refresh === '1';
                if (!label_type && !forceRefresh && _castleCache && (Date.now() - _castleCacheTime) < CASTLE_CACHE_TTL) {
                    try {
                        const { ObjectId: ObjId } = require('mongodb');

                        // 1) DB에서 삭제된 항목의 ID 목록 조회 → 캐시에서 제외
                        const deletedDocs = await collections.castle.find(
                            { deleted: true },
                            { projection: { _id: 1 } }
                        ).toArray();
                        const deletedIds = new Set(deletedDocs.map(d => String(d._id)));

                        // 2) 캐시 내 최신 ObjectId 추출 → 그보다 최신인 신규 항목 조회
                        const maxCachedId = _castleCache.reduce((max, c) => {
                            const id = String(c._id);
                            return id > max ? id : max;
                        }, '0');
                        // maxCachedId가 유효한 ObjectId 형식인지 확인
                        const newDocs = ObjId.isValid(maxCachedId) && maxCachedId !== '0'
                            ? await collections.castle.find({
                                $and: [
                                    { $or: [{ deleted: { $exists: false } }, { deleted: false }] },
                                    { _id: { $gt: new ObjId(maxCachedId) } }
                                ]
                            }).toArray()
                            : [];
                        // ✅ updatedAt 기반 수정된 항목 감지 (이름 변경 등)
                        try {
                            const updatedDocs = await collections.castle.find({
                                $and: [
                                    { $or: [{ deleted: { $exists: false } }, { deleted: false }] },
                                    { updatedAt: { $gt: new Date(_castleCacheTime) } }
                                ]
                            }).toArray();
                            if (updatedDocs.length > 0) {
                                console.log(`⚡ [증분 업데이트] ${updatedDocs.length}개 수정 항목 반영`);
                                for (const doc of updatedDocs) {
                                    const idStr = String(doc._id);
                                    const idx = _castleCache ? _castleCache.findIndex(c => String(c._id) === idStr) : -1;
                                    const asStr = { ...doc, _id: idStr };
                                    if (_castleCache && idx >= 0) _castleCache[idx] = asStr;
                                    else if (_castleCache) _castleCache.push(asStr);
                                }
                                _castleCacheTime = Date.now();
                                _castleLastModified = Date.now();
                            }
                        } catch (e) {
                            console.warn('⚠️ updatedAt 체크 실패 (무시):', e.message);
                        }

                        // 3) 캐시에서 삭제된 항목 제외 + 신규 항목 병합
                        const filteredCache = _castleCache.filter(c => !deletedIds.has(String(c._id)));
                        const merged = [...filteredCache, ...newDocs];
                        if (deletedIds.size > 0 || newDocs.length > 0) {
                            console.log(`⚡ Castle 캐시 동기화: 원본 ${_castleCache.length}개 → 삭제 -${deletedIds.size}개, 신규 +${newDocs.length}개 = ${merged.length}개`);
                        }
                        return res.json(merged);
                    } catch (e) {
                        console.warn('⚠️ Castle 동기화 실패, 캐시만 반환:', e.message);
                    }
                    console.log(`⚡ Castle 서버 캐시 사용: ${_castleCache.length}개`);
                    return res.json(_castleCache);
                }
                
                let query = { $or: [{ deleted: { $exists: false } }, { deleted: false }] }; // deleted 필드가 없거나 false인 문서들 (삭제되지 않은 문서들)
                
                if (label_type && label_type !== 'exclude_labels') {
                    // label_type이 지정된 경우 해당 타입만 조회
                    query.label_type = label_type;
                    query.is_label = true; // 라벨 타입인 경우 is_label도 true여야 함
                } else if (label_type === 'exclude_labels') {
                    // 라벨을 제외한 모든 데이터 조회 - deleted 필터와 결합
                    query = {
                        $and: [
                            { $or: [{ deleted: { $exists: false } }, { deleted: false }] },
                            { $or: [{ is_label: false }, { is_label: { $exists: false } }] }
                        ]
                    };
                }
                
                // 🚀 [성능 최적화] 스트리밍 커서로 대용량 castle 컬렉션 조회 (toArray() 행 방지)
                console.log(`📖 Castle 조회 시작 (필터: ${label_type || '전체'})`);
                const startTime = Date.now();
                const cursor = collections.castle.find(query);
                const castles = [];
                for await (const doc of cursor) {
                    castles.push(doc);
                }
                const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
                console.log(`📖 Castle 조회 완료: ${castles.length}개 (${elapsed}초, 필터: ${label_type || '전체'})`);
                
                // 🚀 [v4.0] 전체 조회 결과를 서버 메모리 캐시에 저장 (파일 쓰기 제거)
                if (!label_type) {
                    _castleCache = castles;
                    _castleCacheTime = Date.now();
                    _castleLastModified = Date.now();
                    console.log(`💾 Castle 서버 캐시 저장: ${castles.length}개`);
                }
                
                res.json(castles);
            } catch (error) {
                console.error("Castle 조회 중 오류:", error);
                res.status(500).json({ message: "Castle 조회 실패", error: error.message });
            }
        });

        // POST: 성 정보 추가
        // 🚩 [수정] 일반 사용자도 성을 추가할 수 있도록 verifyAdmin을 verifyToken으로 변경
        app.post('/api/castle', verifyToken, async (req, res) => {
            try {
                const newCastle = req.body;newCastle._editRevision=0;delete newCastle._expectedRevision;
                if (newCastle._id) delete newCastle._id; 
                
                // 🚨 [필수 수정]: 클라이언트가 countryId를 보내도록 가정
                if (newCastle.country_id !== undefined && newCastle.country_id !== null && newCastle.country_id !== '') {
                    const convertedId = toObjectId(newCastle.country_id);
                    if (convertedId) {
                        newCastle.country_id = convertedId;
                    } else {
                        // 잘못된 ID는 null로 설정
                        newCastle.country_id = null;
                    }
                } else if (newCastle.country_id === '' || newCastle.country_id === null) {
                    // 빈 문자열이나 null은 명시적으로 null로 설정
                    newCastle.country_id = null;
                }
                if (newCastle.is_label && newCastle.label_type === 'ethnic') {
                    // 민족 거주지와 국가 연혁의 연결은 소속/영토 산정용 country_id와 독립적이다.
                    newCastle.country_id = null;
                    newCastle.history = [];
                    newCastle.is_capital = false;
                    const linkedId = newCastle.linked_country_id ? toObjectId(newCastle.linked_country_id) : null;
                    if (newCastle.linked_country_id && !linkedId) return res.status(400).json({ message: '연결 국가 ID가 올바르지 않습니다.' });
                    const linkedCountry = linkedId ? await collections.countries.findOne({ _id: linkedId }, { projection: { history: 1 } }) : null;
                    if (linkedId && !linkedCountry) return res.status(400).json({ message: '연결 국가를 찾을 수 없습니다.' });
                    const phaseId = String(newCastle.linked_phase_id || '').trim();
                    if (phaseId && !linkedCountry?.history?.some(phase => String(phase._id) === phaseId)) return res.status(400).json({ message: '연결 국가의 연혁 단계를 찾을 수 없습니다.' });
                    newCastle.linked_country_id = linkedId ? String(linkedId) : null;
                    newCastle.linked_phase_id = phaseId || null;
                } else {
                    newCastle.linked_country_id = null;
                    newCastle.linked_phase_id = null;
                }
                // 기존 newCastle.country 필드가 있다면 삭제 (마이그레이션 구조 유지)
                if (newCastle.country) delete newCastle.country;

                // 🚩 [수정] 군대(military) 마커 신규 생성 시에도 연도 필드 양방향 동기화
                if (newCastle.is_military_flag) {
                    if (newCastle.destroyed_year !== undefined) newCastle.end_year = newCastle.destroyed_year;
                    if (newCastle.end_year !== undefined && newCastle.destroyed_year === undefined) newCastle.destroyed_year = newCastle.end_year;
                    if (newCastle.built_year !== undefined) newCastle.start_year = newCastle.built_year;
                    if (newCastle.start_year !== undefined && newCastle.built_year === undefined) newCastle.built_year = newCastle.start_year;
                    console.log(`🎯 [군대 마커 신규 연도] built=${newCastle.built_year}, destroyed=${newCastle.destroyed_year}`);
                }

                // 🚩 [중복 방지] 괄호 한자/공백 차이가 있는 이름 + 근접 좌표도 같은 마커로 판단
                const duplicateCastle = await findDuplicateCastleCandidate(newCastle);
                if (duplicateCastle) {
                    console.warn(`⚠️ [중복 Castle 차단] '${newCastle.name}' 근접 이름+좌표 castle 이미 존재 (ID: ${duplicateCastle._id}). 기존 castle을 편집해주세요.`);
                    return res.status(409).json({
                        message: `'${newCastle.name}' 이름의 마커가 같은 위치 근처에 이미 있습니다. 기존 항목을 편집해주세요.`,
                        existingId: duplicateCastle._id.toString(),
                        existingName: duplicateCastle.name
                    });
                }

                // timestamp for incremental/changed-only detection
                newCastle.createdByUserId = String(req.user.userId);
                newCastle.createdBy = req.user.username;
                newCastle.updatedAt = new Date();
                const result = await collections.castle.insertOne(newCastle);

                // 🚩 [수정] 삽입된 전체 문서를 다시 조회해서 반환
                const insertedDocument = await collections.castle.findOne({ _id: result.insertedId });
                await syncCastleHistoricalRelations(insertedDocument);

                // ✏️ [v3.8] castles.json 즉시 패치
                patchCastleInStaticFile('upsert', insertedDocument);

                logCRUD('CREATE', 'Castle', newCastle.name, `(ID: ${result.insertedId})`);
                await logActivity(
                    'castle_create',
                    req.user.username,
                    req.user.position || '',
                    insertedDocument.name || '새 마커',
                    {
                        castle_id: result.insertedId.toString(),
                        category: 'geography'
                    },
                    req.user.userId
                );
                res.status(201).json({ 
                    message: "Castle 추가 성공", 
                    id: result.insertedId.toString(),
                    castle: insertedDocument // 삽입된 전체 문서 반환
                });
            } catch (error) {
                logCRUD('ERROR', 'Castle', 'POST', error.message);
                res.status(500).json({ message: "Castle 추가 실패", error: error.message });
            }
        });

        // PUT: 성 정보 업데이트
        // 🚩 [수정] 일반 사용자도 성을 수정할 수 있도록 verifyAdmin을 verifyToken으로 변경
        app.put('/api/castle/:id', verifyToken, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const updatedCastle = req.body;
                const contributorError = await validateContributorUpdate(updatedCastle, req.user, { users:collections.users, toObjectId });
                if (contributorError) return res.status(contributorError.status).json({ message:contributorError.message });
                
                // 🚩 [디버그] 서버가 받은 데이터 확인
                console.log('📥 서버 수신 데이터 (Castle PUT):', JSON.stringify(updatedCastle, null, 2));
                
                if (updatedCastle._id) delete updatedCastle._id;

                // 🚨 [필수 수정]: 클라이언트가 country_id를 보냈다면 ObjectId로 변환하여 업데이트
                if (updatedCastle.country_id !== undefined && updatedCastle.country_id !== null && updatedCastle.country_id !== '') {
                    const convertedId = toObjectId(updatedCastle.country_id);
                    if (convertedId) {
                        updatedCastle.country_id = convertedId;
                    } else {
                        // 잘못된 ID는 null로 설정
                        updatedCastle.country_id = null;
                    }
                } else if (updatedCastle.country_id === '' || updatedCastle.country_id === null) {
                    // 빈 문자열이나 null은 명시적으로 null로 설정 (삭제하지 않음)
                    updatedCastle.country_id = null;
                }
                if (updatedCastle.is_label && updatedCastle.label_type === 'ethnic') {
                    updatedCastle.country_id = null;
                    updatedCastle.history = [];
                    updatedCastle.is_capital = false;
                    const linkedId = updatedCastle.linked_country_id ? toObjectId(updatedCastle.linked_country_id) : null;
                    if (updatedCastle.linked_country_id && !linkedId) return res.status(400).json({ message: '연결 국가 ID가 올바르지 않습니다.' });
                    const linkedCountry = linkedId ? await collections.countries.findOne({ _id: linkedId }, { projection: { history: 1 } }) : null;
                    if (linkedId && !linkedCountry) return res.status(400).json({ message: '연결 국가를 찾을 수 없습니다.' });
                    const phaseId = String(updatedCastle.linked_phase_id || '').trim();
                    if (phaseId && !linkedCountry?.history?.some(phase => String(phase._id) === phaseId)) return res.status(400).json({ message: '연결 국가의 연혁 단계를 찾을 수 없습니다.' });
                    updatedCastle.linked_country_id = linkedId ? String(linkedId) : null;
                    updatedCastle.linked_phase_id = phaseId || null;
                } else if (updatedCastle.is_label !== undefined || updatedCastle.label_type !== undefined) {
                    updatedCastle.linked_country_id = null;
                    updatedCastle.linked_phase_id = null;
                }
                // country 필드가 넘어온다면 삭제 (ID 기반 구조 유지)
                if (updatedCastle.country) delete updatedCastle.country;

                // 🚩 [수정] 군대(military) 마커의 경우 built_year/destroyed_year ↔ start_year/end_year 양방향 동기화
                // 구형 데이터와 신형 데이터 모두 올바르게 저장되도록 보장
                if (updatedCastle.is_military_flag) {
                    // destroyed_year가 명시적으로 전달됐으면 end_year에도 동기화
                    if (updatedCastle.destroyed_year !== undefined) {
                        updatedCastle.end_year = updatedCastle.destroyed_year;
                    }
                    // end_year가 있고 destroyed_year는 없는 경우 역방향 동기화
                    if (updatedCastle.end_year !== undefined && updatedCastle.destroyed_year === undefined) {
                        updatedCastle.destroyed_year = updatedCastle.end_year;
                    }
                    // built_year ↔ start_year 동기화
                    if (updatedCastle.built_year !== undefined) {
                        updatedCastle.start_year = updatedCastle.built_year;
                    }
                    if (updatedCastle.start_year !== undefined && updatedCastle.built_year === undefined) {
                        updatedCastle.built_year = updatedCastle.start_year;
                    }
                    console.log(`🎯 [군대 마커 연도 동기화] built_year=${updatedCastle.built_year}, destroyed_year=${updatedCastle.destroyed_year}, start_year=${updatedCastle.start_year}, end_year=${updatedCastle.end_year}`);
                }

                // 🛡️ [v3.8] is_capital 보호 — 폼이 항상 false로 보내지만
                // history 배열에 is_capital:true 항목이 있으면 true로 복원
                if (updatedCastle.is_capital === false && Array.isArray(updatedCastle.history)) {
                    const hasCapitalHistory = updatedCastle.history.some(h => h.is_capital === true || h.place_type === 'capital');
                    if (hasCapitalHistory) {
                        updatedCastle.is_capital = true;
                    }
                }

                // 🚩 [중복 방지] 이름·역사명·좌표를 실제로 바꾼 경우에만 다른 마커와 충돌 검사.
                // 과거부터 중복이 존재하더라도 설명·연도 등 비식별 정보 수정은 막지 않는다.
                const currentCastle = await collections.castle.findOne(
                    { _id },
                    { projection: { _id: 1, name: 1, lat: 1, lng: 1, history: 1 } }
                );
                const duplicateIdentityChanged = !currentCastle
                    || !hasSameCastleDuplicateIdentity(updatedCastle, currentCastle);
                if (duplicateIdentityChanged) {
                    const duplicateCastle = await findDuplicateCastleCandidate(updatedCastle, id);
                    if (duplicateCastle) {
                        console.warn(`⚠️ [중복 Castle 수정 차단] '${updatedCastle.name}'이 기존 castle과 충돌 (ID: ${duplicateCastle._id}).`);
                        return res.status(409).json({
                            message: `'${updatedCastle.name || '이 마커'}'와 같은 이름/위치의 기존 마커가 있습니다. 기존 항목을 병합하거나 휴지통으로 이동한 뒤 저장해주세요.`,
                            existingId: duplicateCastle._id.toString(),
                            existingName: duplicateCastle.name
                        });
                    }
                }
                
                // mark update time for incremental updates
                updatedCastle.updatedAt = new Date();
                const saved = await mapEditHistory.update([{kind:'marker',id,expected:expectedRevision(req),update:{$set:updatedCastle}}],req.user);
                const result = {matchedCount:1,modifiedCount:1,acknowledged:true};

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "성을 찾을 수 없습니다." });
                }

                // 🚩 [디버그] 업데이트 결과 확인
                console.log('✅ DB 업데이트 결과:', {
                    matchedCount: result.matchedCount,
                    modifiedCount: result.modifiedCount,
                    acknowledged: result.acknowledged
                });

                // 🚩 [수정] 업데이트된 전체 객체를 다시 조회해서 반환
                const updatedDocument = saved.documents[0].document;
                setEditVersion(res,updatedDocument);
                await syncCastleHistoricalRelations(updatedDocument);

                // ✏️ [v3.8] castles.json 즉시 패치 — DB와 파일 동기화
                patchCastleInStaticFile('upsert', updatedDocument);

                logCRUD('UPDATE', 'Castle', updatedCastle.name || id, `(ID: ${id})`);
                await logActivity(
                    'castle_update',
                    req.user.username,
                    req.user.position || '',
                    updatedDocument.name || updatedCastle.name || '지도 마커',
                    {
                        castle_id: id,
                        category: 'geography'
                    },
                    req.user.userId
                );
                res.json({ 
                    message: "Castle 정보 업데이트 성공",
                    castle: updatedDocument // 업데이트된 전체 문서 반환
                });
            } catch (error) {
                logCRUD('ERROR', 'Castle', 'PUT', error.message);
                res.status(error.status||500).json({ message:error.status?error.message:"Castle 정보 업데이트 실패", code:error.code, error:error.message });
            }
        });

        // 지도에서 선택한 여러 성에 동일한 국가 통치 기간을 일괄 삽입한다.
        app.post('/api/castles/bulk-rule-history', verifyAdmin, async (req, res) => {
            try {
                const ids = [...new Set((Array.isArray(req.body?.castle_ids) ? req.body.castle_ids : []).map(String))];
                const countryId = String(req.body?.country_id || '').trim();
                const countryObjectId = toObjectId(countryId);
                const startYear = Number(req.body?.start_year);
                const startMonth = normalizeMonthValue(req.body?.start_month, 1);
                const hasEnd = req.body?.end_year !== null && req.body?.end_year !== undefined && req.body?.end_year !== '';
                const endYear = hasEnd ? Number(req.body.end_year) : null;
                const endMonth = hasEnd ? normalizeMonthValue(req.body?.end_month, 12) : null;
                const dryRun = req.body?.dry_run !== false;
                if (!ids.length || ids.length > 500) return res.status(400).json({ message:'성은 1~500개까지 선택할 수 있습니다.' });
                if (!countryObjectId) return res.status(400).json({ message:'올바른 통치 국가를 선택하세요.' });
                if (!Number.isInteger(startYear) || (hasEnd && !Number.isInteger(endYear))) return res.status(400).json({ message:'연도를 올바르게 입력하세요.' });
                const startTm = startYear * 12 + startMonth - 1;
                const endTm = hasEnd ? endYear * 12 + endMonth - 1 : Infinity;
                if (endTm < startTm) return res.status(400).json({ message:'종료 시점은 시작 시점보다 빠를 수 없습니다.' });

                const objectIds = ids.map(toObjectId).filter(Boolean);
                if (objectIds.length !== ids.length) return res.status(400).json({ message:'선택 목록에 잘못된 성 ID가 있습니다.' });
                const [country, castleDocs] = await Promise.all([
                    collections.countries.findOne({ _id:countryObjectId }, { projection:{ name:1 } }),
                    collections.castle.find({ _id:{ $in:objectIds }, deleted:{ $ne:true } }).toArray()
                ]);
                if (!country) return res.status(404).json({ message:'통치 국가를 찾을 수 없습니다.' });

                const fromTm = record => (Number(record?.start_year) || 0) * 12 + normalizeMonthValue(record?.start_month, 1) - 1;
                const toTm = record => record?.end_year !== null && record?.end_year !== undefined
                    && record?.end_year !== '' && Number.isInteger(Number(record.end_year))
                    ? Number(record.end_year) * 12 + normalizeMonthValue(record?.end_month, 12) - 1 : Infinity;
                const fieldsFromTm = (tm, prefix) => ({ [`${prefix}_year`]:Math.floor(tm / 12), [`${prefix}_month`]:((tm % 12) + 12) % 12 + 1 });
                const plans = castleDocs.map(castle => {
                    const original = Array.isArray(castle.history) ? castle.history.filter(Boolean) : [];
                    const template = original.find(record => fromTm(record) <= startTm && toTm(record) >= startTm)
                        || original.slice().sort((a,b) => Math.abs(fromTm(a)-startTm)-Math.abs(fromTm(b)-startTm))[0]
                        || {};
                    const nextHistory = [];
                    let removed = 0, split = 0, trimmed = 0;
                    original.forEach(record => {
                        const recStart = fromTm(record), recEnd = toTm(record);
                        if (recEnd < startTm || recStart > endTm) { nextHistory.push(record); return; }
                        removed++;
                        if (recStart < startTm) {
                            nextHistory.push({ ...record, ...fieldsFromTm(startTm - 1, 'end') });
                            trimmed++;
                        }
                        if (endTm !== Infinity && recEnd > endTm) {
                            nextHistory.push({ ...record, ...fieldsFromTm(endTm + 1, 'start') });
                            split++;
                        }
                    });
                    const inserted = {
                        ...template,
                        _id: undefined,
                        name:String(template.name || castle.name || '').trim(),
                        country_id:countryId,
                        start_year:startYear,
                        start_month:startMonth,
                        end_year:hasEnd ? endYear : null,
                        end_month:hasEnd ? endMonth : null
                    };
                    Object.keys(inserted).forEach(key => inserted[key] === undefined && delete inserted[key]);
                    nextHistory.push(inserted);
                    nextHistory.sort((a,b) => fromTm(a)-fromTm(b));
                    return { castle, history:nextHistory, removed, split, trimmed };
                });
                const summary = {
                    requested:ids.length,
                    matched:plans.length,
                    missing:ids.length - plans.length,
                    inserted:plans.length,
                    overlapped:plans.reduce((sum, plan) => sum + plan.removed, 0),
                    trimmed:plans.reduce((sum, plan) => sum + plan.trimmed, 0),
                    split:plans.reduce((sum, plan) => sum + plan.split, 0),
                    country:{ _id:countryId, name:country.name || '' },
                    period:{ start_year:startYear, start_month:startMonth, end_year:endYear, end_month:endMonth }
                };
                if (dryRun) return res.json({ dry_run:true, summary, castles:plans.map(plan => ({ _id:String(plan.castle._id), name:plan.castle.name, history_count:plan.history.length })) });

                let savedDocs=[];
                if (plans.length) {
                    const saved=await mapEditHistory.update(plans.map(plan=>({kind:'marker',id:String(plan.castle._id),expected:editRevision(plan.castle),update:{$set:{history:plan.history,country_id:toObjectId(plan.history[0]?.country_id)||plan.history[0]?.country_id||null,lastModifiedBy:req.user.username}}})),req.user);
                    savedDocs=saved.documents.map(item=>item.document);
                    const updatedDocs = await collections.castle.find({ _id:{ $in:plans.map(plan => plan.castle._id) } }).toArray();
                    for (const doc of updatedDocs) {
                        await syncCastleHistoricalRelations(doc);
                        patchCastleInStaticFile('upsert', doc);
                    }
                    await logActivity('castle_update', req.user.username, req.user.position || '', `${country.name || '국가'} 통치 기록 ${plans.length}개 성`, { category:'geography', count:plans.length }, req.user.userId);
                }
                res.json({ok:true,summary,castles:savedDocs});
            } catch (error) {
                console.error('성 통치 기록 일괄 처리 실패:', error);
                res.status(error.status||500).json({ message:error.status?error.message:'성 통치 기록 일괄 처리 실패',code:error.code,error:error.message });
            }
        });
        
        // 편집 검색은 화면에 로드된 마커와 연도/레이어 필터에 의존하지 않습니다.
        const editableObjectHandlers = createEditableObjectHandlers({ collections, toObjectId });
        app.get('/api/editable-objects/search', verifyToken, editableObjectHandlers.search);
        app.get('/api/editable-objects/:source/:id', verifyToken, editableObjectHandlers.detail);

        // GET /api/castle/search?q=검색어&limit=10 — 영웅 위치 지명 검색용
        app.get('/api/castle/search', async (req, res) => {
            try {
                const q = (req.query.q || '').trim();
                if (!q) return res.json([]);
                const limit = Math.min(parseInt(req.query.limit) || 10, 30);
                const escapedQuery = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const regex = new RegExp(escapedQuery, 'i');
                const results = await collections.castle.find(
                    {
                        $and: [
                            { $or: [{ deleted: { $exists: false } }, { deleted: false }] },
                            { $or: [
                                { name: regex },
                                { 'history.name': regex }
                            ] }
                        ]
                    },
                    { projection: { _id: 1, name: 1, name_zh: 1, lat: 1, lng: 1,
                        'location.coordinates': 1, 'history.name': 1,
                        'history.start_year': 1, 'history.end_year': 1 } }
                ).limit(limit).toArray();
                res.json(results.map(castle => {
                    const currentNameMatches = typeof castle.name === 'string' && regex.test(castle.name);
                    const matchedHistory = !currentNameMatches && Array.isArray(castle.history)
                        ? castle.history.find(entry => typeof entry?.name === 'string' && regex.test(entry.name))
                        : null;
                    const { history, ...result } = castle;
                    return {
                        ...result,
                        matched_history_name: matchedHistory?.name || null,
                        matched_history_start_year: matchedHistory?.start_year ?? null,
                        matched_history_end_year: matchedHistory?.end_year ?? null
                    };
                }));
            } catch (err) {
                res.status(500).json({ message: '검색 오류' });
            }
        });

        // GET: 휴지통의 성 목록 (⚠️ /:id 라우트보다 반드시 앞에 위치해야 함)
        app.get('/api/castle/trash', verifyAdmin, async (req, res) => {
            try {
                const castles = await collections.castle.find({ deleted: true }).toArray();
                res.json(castles);
            } catch (error) {
                logCRUD('ERROR', 'Castle', 'GET_TRASH', error.message);
                res.status(500).json({ message: "휴지통 조회 실패", error: error.message });
            }
        });

        // � [신규] GET: 마커 출처 상태 조회 — DB/JSON 존재 여부 확인 (편집창 배지용)
        app.get('/api/castle/:id/source-status', async (req, res) => {
            try {
                const { id } = req.params;
                const objectId = toObjectId(id);

                // DB 존재 여부
                let inDb = false;
                let dbDeleted = false;
                if (objectId) {
                    const dbDoc = await collections.castle.findOne(
                        { _id: objectId },
                        { projection: { _id: 1, deleted: 1 } }
                    );
                    if (dbDoc) {
                        inDb = true;
                        dbDeleted = !!dbDoc.deleted;
                    }
                }

                // JSON(castles.json) 존재 여부 — 메모리 캐시 우선
                let inJson = false;
                const idStr = String(id);
                if (_castleCache) {
                    inJson = _castleCache.some(c => String(c._id) === idStr);
                } else if (fs.existsSync(CASTLE_STATIC_FILE)) {
                    try {
                        const arr = JSON.parse(fs.readFileSync(CASTLE_STATIC_FILE, 'utf8'));
                        inJson = arr.some(c => String(c._id) === idStr);
                    } catch (e) { /* 파싱 실패 시 false */ }
                }

                res.json({ inDb, dbDeleted, inJson });
            } catch (error) {
                res.status(500).json({ message: '출처 상태 조회 실패', error: error.message });
            }
        });

        // GET: 개별 장소 정보 조회 — 활동 피드 등 ID 기반 상세 열기용
        app.get('/api/castle/:id', async (req, res) => {
            try {
                const objectId = toObjectId(req.params.id);
                if (!objectId) {
                    return res.status(400).json({ message: '잘못된 장소 ID입니다.' });
                }
                const castle = await collections.castle.findOne({
                    _id: objectId,
                    $or: [{ deleted: { $exists: false } }, { deleted: false }]
                });
                if (!castle) {
                    return res.status(404).json({ message: '장소 정보를 찾을 수 없습니다.' });
                }
                res.json(castle);
            } catch (error) {
                console.error('[/api/castle/:id] 조회 오류:', error);
                res.status(500).json({ message: '장소 정보 조회 실패', error: error.message });
            }
        });

        // 하위 호환용 전체 장소 조회 (상단 /api/castle 라우트와 동일 경로)
app.get('/api/castle', async (req, res) => {  // ← async 이미 있음
    try {
        // ✅ cold start 시 MongoDB에서 직접 로드
        if (!_castleCache) {
            console.log('🔄 [cold start] MongoDB에서 castles 전체 로드...');
            const allDocs = await collections.castle.find({
                $or: [{ deleted: { $exists: false } }, { deleted: false }]
            }).toArray();
            _castleCache = allDocs.map(d => ({ ...d, _id: String(d._id) }));
            _castleCacheTime = Date.now();
            _castleLastModified = Date.now();
            console.log(`✅ [cold start] ${_castleCache.length}개 로드 완료`);
        }
        res.json(_castleCache);
    } catch (error) {
        console.error("Castle 조회 중 오류:", error);
        res.status(500).json({ message: "Castle 조회 실패", error: error.message });
    }
});

        // DELETE: 성 정보 휴지통으로 이동 (소프트 삭제)
        app.delete('/api/castle/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const result = await collections.castle.updateOne(
                    { _id: _id },
                    {
                        $set: {
                            deleted: true,
                            deletedAt: new Date(),
                            updatedAt: new Date()
                        }
                    }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "성을 찾을 수 없습니다." });
                }

                // ✏️ [v3.8] castles.json 즉시 패치 — 삭제된 항목을 파일에서도 제거
                patchCastleInStaticFile('delete', { _id: id });

                logCRUD('SOFT_DELETE', 'Castle', id);
                res.json({ message: "Castle 정보 휴지통으로 이동됨" });
            } catch (error) {
                logCRUD('ERROR', 'Castle', 'SOFT_DELETE', error.message);
                res.status(500).json({ message: "Castle 정보 휴지통 이동 실패", error: error.message });
            }
        });

        // PUT: 휴지통에서 성 복원
        app.put('/api/castle/:id/restore', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const result = await collections.castle.updateOne(
                    { _id: _id, deleted: true },
                    {
                        $unset: {
                            deleted: "",
                            deletedAt: ""
                        },
                        $set: {
                            updatedAt: new Date()
                        }
                    }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "휴지통에서 성을 찾을 수 없습니다." });
                }

                // 복원된 castle 데이터를 응답에 포함 (클라이언트 캐시 갱신용)
                const restoredCastle = await collections.castle.findOne({ _id: _id });

                // ✏️ [v3.8] castles.json 즉시 패치 — 복원된 항목을 파일에 추가
                patchCastleInStaticFile('upsert', restoredCastle);

                logCRUD('RESTORE', 'Castle', id);
                res.json({ message: "Castle 정보 복원 성공", castle: restoredCastle });
            } catch (error) {
                logCRUD('ERROR', 'Castle', 'RESTORE', error.message);
                res.status(500).json({ message: "Castle 정보 복원 실패", error: error.message });
            }
        });

        // DELETE: 휴지통에서 성 영구 삭제
        app.delete('/api/castle/:id/permanent', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const result = await collections.castle.deleteOne({ _id: _id, deleted: true });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: "휴지통에서 성을 찾을 수 없습니다." });
                }

                // ✏️ [v3.8] castles.json 즉시 패치 — 영구 삭제 항목을 파일에서도 제거
                patchCastleInStaticFile('delete', { _id: id });

                logCRUD('PERMANENT_DELETE', 'Castle', id);
                res.json({ message: "Castle 정보 영구 삭제 성공" });
            } catch (error) {
                logCRUD('ERROR', 'Castle', 'PERMANENT_DELETE', error.message);
                res.status(500).json({ message: "Castle 정보 영구 삭제 실패", error: error.message });
            }
        });

        // ── 📢 [추가] 지도 광고 마커 API — 관리자가 지도 위 원하는 위치에 직접 생성하는 스폰서 마커 ──

        // 🔗 스킴 없는 URL 보정 헬퍼 — "www.example.com" → "https://www.example.com"
        // (스킴이 없으면 클라이언트에서 상대 경로로 해석되는 버그 방지)
        const normalizeAdUrl = (u) => {
            if (!u) return '';
            const t = String(u).trim();
            if (!t) return '';
            if (/^https?:\/\//i.test(t)) return t;
            if (/^\/\//.test(t)) return 'https:' + t;
            return 'https://' + t.replace(/^\/+/, '');
        };

        // GET: 활성화된 광고 마커 전체 조회 (공개 - 지도 렌더링용)
        app.get('/api/ad-markers', async (req, res) => {
            try {
                const markers = await collections.adMarkers.find({ active: { $ne: false } }).toArray();
                res.json(markers);
            } catch (error) {
                console.error('[GET /api/ad-markers] 에러:', error);
                res.status(500).json({ message: "광고 마커 조회 실패", error: error.message });
            }
        });

        // GET: 전체 광고 마커 조회 (비활성 포함 - 관리자 전용, 관리 화면용)
        app.get('/api/admin/ad-markers', verifyAdmin, async (req, res) => {
            try {
                const markers = await collections.adMarkers.find({}).sort({ createdAt: -1 }).toArray();
                res.json(markers);
            } catch (error) {
                console.error('[GET /api/admin/ad-markers] 에러:', error);
                res.status(500).json({ message: "광고 마커 조회 실패", error: error.message });
            }
        });

        // POST: 광고 마커 생성 (관리자 전용)
        app.post('/api/ad-markers', verifyAdmin, async (req, res) => {
            try {
                const { lat, lng, title, imageUrl, linkUrl, description, active } = req.body;
                const latNum = parseFloat(lat);
                const lngNum = parseFloat(lng);
                if (lat == null || lng == null || isNaN(latNum) || isNaN(lngNum)) {
                    return res.status(400).json({ message: "위도(lat)/경도(lng)는 필수입니다." });
                }
                if (!linkUrl || !String(linkUrl).trim()) {
                    return res.status(400).json({ message: "연결 링크(linkUrl)는 필수입니다." });
                }
                const newMarker = {
                    lat: latNum,
                    lng: lngNum,
                    title: (title || '광고').trim(),
                    imageUrl: normalizeAdUrl(imageUrl),
                    linkUrl: normalizeAdUrl(linkUrl),
                    description: (description || '').trim(),
                    active: active !== false,
                    clicks: 0,
                    impressions: 0,
                    createdBy: req.user?.username || req.user?.id || 'admin',
                    createdAt: new Date(),
                    updatedAt: new Date()
                };
                const result = await collections.adMarkers.insertOne(newMarker);
                logCRUD('CREATE', 'AdMarker', newMarker.title, `(ID: ${result.insertedId})`);
                res.status(201).json({ message: "광고 마커 생성 성공", marker: { ...newMarker, _id: result.insertedId } });
            } catch (error) {
                logCRUD('ERROR', 'AdMarker', 'POST', error.message);
                res.status(500).json({ message: "광고 마커 생성 실패", error: error.message });
            }
        });

        // PUT: 광고 마커 수정 (관리자 전용)
        app.put('/api/ad-markers/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const { lat, lng, title, imageUrl, linkUrl, description, active } = req.body;
                const updateDoc = { updatedAt: new Date() };
                const latNum = parseFloat(lat);
                const lngNum = parseFloat(lng);
                if (lat !== undefined && lat !== null && !isNaN(latNum)) updateDoc.lat = latNum;
                if (lng !== undefined && lng !== null && !isNaN(lngNum)) updateDoc.lng = lngNum;
                if (title !== undefined) updateDoc.title = String(title).trim();
                if (imageUrl !== undefined) updateDoc.imageUrl = normalizeAdUrl(imageUrl);
                if (linkUrl !== undefined) updateDoc.linkUrl = normalizeAdUrl(linkUrl);
                if (description !== undefined) updateDoc.description = String(description).trim();
                if (active !== undefined) updateDoc.active = !!active;

                const updatedDoc = await collections.adMarkers.findOneAndUpdate(
                    { _id },
                    { $set: updateDoc },
                    { returnDocument: 'after' }
                );
                // 🚩 mongodb 드라이버 v6+: findOneAndUpdate가 { value } 래핑 없이 문서를 직접 반환함
                if (!updatedDoc) return res.status(404).json({ message: "광고 마커를 찾을 수 없습니다." });

                logCRUD('UPDATE', 'AdMarker', updatedDoc.title || id, `(ID: ${id})`);
                res.json({ message: "광고 마커 수정 성공", marker: updatedDoc });
            } catch (error) {
                logCRUD('ERROR', 'AdMarker', 'PUT', error.message);
                res.status(500).json({ message: "광고 마커 수정 실패", error: error.message });
            }
        });

        // DELETE: 광고 마커 삭제 (관리자 전용)
        app.delete('/api/ad-markers/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const result = await collections.adMarkers.deleteOne({ _id });
                if (result.deletedCount === 0) return res.status(404).json({ message: "광고 마커를 찾을 수 없습니다." });

                logCRUD('DELETE', 'AdMarker', id, '');
                res.json({ message: "광고 마커 삭제 성공" });
            } catch (error) {
                logCRUD('ERROR', 'AdMarker', 'DELETE', error.message);
                res.status(500).json({ message: "광고 마커 삭제 실패", error: error.message });
            }
        });

        // POST: 광고 마커 클릭 카운트 증가 (공개 - 통계용, 실패해도 무방)
        app.post('/api/ad-markers/:id/click', async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                await collections.adMarkers.updateOne({ _id }, { $inc: { clicks: 1 } });
                res.json({ ok: true });
            } catch (error) {
                res.status(200).json({ ok: false }); // 통계 실패는 조용히 무시 (사용자 경험에 영향 없음)
            }
        });

        // ── 🦸 영웅(Hero) API ────────────────────────────────────────────────────

        // Multer: 메모리 스토리지 → Vercel Blob 업로드 패턴 (voice와 동일 방식)
        const heroUpload = multer({
            storage: multer.memoryStorage(),
            // Vercel 요청 본문 한도보다 충분히 낮게 유지한다. 클라이언트에서도 자동 압축한다.
            limits: { fileSize: 3 * 1024 * 1024 }, // 파일당 3 MB
            fileFilter: (req, file, cb) => {
                if (/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) cb(null, true);
                else cb(new Error('이미지 파일(jpg/png/webp/gif)만 업로드 가능합니다.'));
            }
        }).fields([
            { name: 'avatar',       maxCount: 1 },
            { name: 'illustration', maxCount: 1 }
        ]);

        // 이미지 버퍼를 Vercel Blob에 업로드하고 URL 반환
        const uploadHeroImage = async (file, prefix) => {
            if (!file) return null;
            const ext  = file.originalname.split('.').pop().toLowerCase();
            const name = `heroes/${prefix}_${Date.now()}.${ext}`;
            const blob = await blobPut(name, file.buffer, {
                access: 'public',
                contentType: file.mimetype,
                token: process.env.BLOB_READ_WRITE_TOKEN
            });
            return blob.url;
        };

        // 기존 Blob URL 삭제 헬퍼 (에러 무시)
        const deleteHeroImage = async (url) => {
            if (!url || !url.startsWith('http')) return;
            try { await blobDel(url, { token: process.env.BLOB_READ_WRITE_TOKEN }); } catch (_) {}
        };

        // ── 공개 API ──

        // GET /api/heroes?year=:year — 해당 연도에 활동 중인 영웅들의 위치 목록
        app.get('/api/heroes', async (req, res) => {
            try {
                const startedAt = Date.now();
                const year = parseInt(req.query.year) || 0;
                const month = parseInt(req.query.month) || 1;
                const cacheKey = `${year}:${month}`;
                const cached = heroResultCache.get(cacheKey);
                if (cached && Date.now() - cached.at < HERO_RESULT_CACHE_TTL_MS) {
                    setHeroPublicCacheHeaders(res, 'result-hit');
                    return res.json(cached.result);
                }

                const { countryDocs, capitalDocs, kingDocs, cacheHit } = await getHeroBaseData();

                const countryMap = new Map(countryDocs.map(c => [String(c._id), c]));
                const capitalByCountry = new Map();
                capitalDocs.forEach(castle => {
                    const entry = currentCapitalEntryForCastle(castle, year, month);
                    if (!entry?.countryId) return;
                    const previous = capitalByCountry.get(entry.countryId);
                    if (!previous || entry.rank >= previous.rank) {
                        capitalByCountry.set(entry.countryId, entry);
                    }
                });

                const result = [];
                for (const countryDoc of kingDocs) {
                    const countryId = String(countryDoc.country_id || '');
                    const country = countryMap.get(countryId) || null;
                    const kingsList = Array.isArray(countryDoc.kings) ? countryDoc.kings : [];
                    const activeKings = kingsList.filter(king => isKingActiveAtYearMonth(king, year, month));
                    if (!activeKings.length) continue;

                    const royalKings = activeKings.filter(king => {
                        const type = selectActiveCareerPhase(king, year, month)?.hero_type || normalizeKingHeroType(king);
                        return type === 'emperor' || type === 'king' || type === 'khan' || type === 'president';
                    });
                    const selectedRoyalKing = royalKings.length ? royalKings.slice().sort(compareKingReignStart).pop() : null;

                    const visibleKings = activeKings.filter(king => {
                        const type = selectActiveCareerPhase(king, year, month)?.hero_type || normalizeKingHeroType(king);
                        return type !== 'emperor' && type !== 'king' && type !== 'khan' && type !== 'president';
                    });
                    if (selectedRoyalKing) visibleKings.push(selectedRoyalKing);

                    visibleKings.forEach((king, index) => {
                        const activeCareerPhase = selectActiveCareerPhase(king, year, month);
                        const normalized = applyCareerPhase(
                            normalizeKingSchema(king, country, countryId),
                            activeCareerPhase,
                            countryMap
                        );
                        const activeCountryId = String(normalized.source_country_id || countryId);
                        const activeCapitalEntry = capitalByCountry.get(activeCountryId) || null;
                        const capital = activeCapitalEntry?.castle || null;
                        const capitalRecord = activeCapitalEntry?.record || null;
                        const startYear = normalized.start_year;
                        const endYear = normalized.end_year;
                        const heroId = `king:${countryId}:${king._id ? String(king._id) : index}`;
                        const heroType = normalized.hero_type;
                        const capitalPosition = isRoyalHeroType(heroType) && capital && Number.isFinite(Number(capital.lat)) && Number.isFinite(Number(capital.lng))
                            ? {
                                hero_id: heroId,
                                year: startYear,
                                start_year: startYear,
                                end_year: endYear,
                                start_month: normalized.start_month,
                                end_month: normalized.end_month,
                                type: 'STAY',
                                event_title: normalized.title || normalized.name_ko || (country?.name || '왕'),
                                location_name: capitalRecord?.name || capital.name || country?.name || '',
                                geometry: { type: 'Point', coordinates: [Number(capital.lng), Number(capital.lat)] },
                                source_kind: 'capital'
                            }
                            : null;

                        result.push({
                            _id: heroId,
                            ...normalized,
                            birth_year: startYear,
                            death_year: endYear == null || Number.isNaN(endYear) ? year : endYear,
                            position: capitalPosition,
                            vote_count: king.vote_count || 0,
                            worst_vote_count: king.worst_vote_count || 0,
                            sort_year: startYear,
                            sort_month: normalized.start_month || 1,
                            sort_order: index
                        });
                    });
                }
                const heroIds = result.map(hero => String(hero._id)).filter(Boolean);
                if (heroIds.length) {
                    const storedPositions = await collections.heroPositions
                        .find({ hero_id: { $in: heroIds } }, { projection: { source_text: 0 } })
                        .sort({ start_year: 1, year: 1, createdAt: 1 })
                        .toArray();
                    const positionsByHero = new Map();
                    storedPositions.forEach((pos) => {
                        const key = String(pos.hero_id || '');
                        if (!positionsByHero.has(key)) positionsByHero.set(key, []);
                        positionsByHero.get(key).push(pos);
                    });
                    result.forEach((hero) => {
                        const savedPositions = positionsByHero.get(String(hero._id)) || [];
                        const activePosition = selectActiveHeroPosition(savedPositions, year, month);
                        // 관리자가 등록한 명시적 위치 이벤트는 왕·황제에게도 수도 자동 위치보다 우선한다.
                        if (activePosition) hero.position = activePosition;
                    });
                }

                result.sort((a, b) => (
                    (a.sort_year ?? 0) - (b.sort_year ?? 0) ||
                    (a.sort_month ?? 1) - (b.sort_month ?? 1) ||
                    (a.sort_order ?? 0) - (b.sort_order ?? 0)
                ));

                heroResultCache.set(cacheKey, {
                    at: Date.now(),
                    result
                });
                if (heroResultCache.size > 120) {
                    const firstKey = heroResultCache.keys().next().value;
                    heroResultCache.delete(firstKey);
                }
                setHeroPublicCacheHeaders(res, cacheHit ? 'base-hit' : 'miss');
                console.log(`[GET /api/heroes] ${year}-${month} result=${result.length} baseCache=${cacheHit ? 'hit' : 'miss'} ${Date.now() - startedAt}ms`);
                res.json(result);
            } catch (err) {
                console.error('[GET /api/heroes] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // GET /api/heroes/base — 영웅 렌더링용 전체 베이스 데이터
        app.get('/api/heroes/base', async (req, res) => {
            try {
                const startedAt = Date.now();
                const payload = await buildHeroBasePayload();
                setHeroPublicCacheHeaders(res, payload.cacheHit ? 'base-dataset-hit' : 'base-dataset-miss');
                console.log(`[GET /api/heroes/base] figures=${payload.figures.length} positions=${payload.positions.length} capitals=${payload.capitals.length} ${Date.now() - startedAt}ms`);
                res.json(payload);
            } catch (err) {
                console.error('[GET /api/heroes/base] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // GET /api/heroes/:id — 영웅 상세 + 연도 히스토리 + 댓글
        app.get('/api/heroes/:id', async (req, res) => {
            try {
                const id = normalizeRouteId(req.params.id);
                const kingMatch = parseKingHeroId(id);
                if (kingMatch) {
                    const { countryId, sourceRefId } = kingMatch;
                    const found = await findKingFigure(countryId, sourceRefId);
                    if (!found) return res.status(404).json({ message: '영웅을 찾을 수 없습니다.' });
                    const { country, king } = found;
                    const normalized = normalizeKingSchema(king, country, countryId);
                    const startYear = normalized.start_year;
                    const endYear = normalized.end_year;
                    const heroId = kingHeroId(countryId, sourceRefId);
                    const countryIdObject = toObjectId(countryId);
                    const capitalCountryIds = countryIdObject ? [countryIdObject, countryId] : [countryId];
                    const capitalCandidatesPromise = collections.castles.find({
                        country_id: { $in: capitalCountryIds }
                    }, { projection: { _id: 1, name: 1, country_id: 1, lat: 1, lng: 1, built_year: 1, built_month: 1, destroyed_year: 1, destroyed_month: 1, is_capital: 1, place_type: 1, history: 1 } }).toArray();
                    const identityPromise = getFigureIdentityContext(found);
                    const savedPositionsPromise = collections.heroPositions
                        .find({ hero_id: heroId }, { projection: { source_text: 0 } })
                        .sort({ start_year: 1, year: 1 }).toArray();
                    const [capitalCandidates, identity, savedPositions] = await Promise.all([
                        capitalCandidatesPromise,
                        identityPromise,
                        savedPositionsPromise
                    ]);
                    const capitalEntry = capitalCandidates
                        .map(c => currentCapitalEntryForCastle(c, startYear, normalized.start_month || 1, countryId))
                        .filter(Boolean)
                        .sort((a, b) => a.rank - b.rank)
                        .pop() || null;
                    const capital = capitalEntry?.castle || null;
                    const capitalRecord = capitalEntry?.record || null;
                    const hero = {
                        _id: heroId,
                        ...normalized,
                        birth_year: startYear,
                        death_year: endYear,
                        source_ref_id: sourceRefId,
                        vote_count: parseInt(king.vote_count || 0) || 0,
                        worst_vote_count: parseInt(king.worst_vote_count || 0) || 0
                    };
                    if (king.source_kind === 'hero_research' && king.createdBy) {
                        hero.recorded_by = String(king.createdBy);
                    }
                    hero.vote_count = Math.max(0, ...identity.records.map(record => parseInt(record.king.vote_count || 0)));
                    hero.worst_vote_count = Math.max(0, ...identity.records.map(record => parseInt(record.king.worst_vote_count || 0)));
                    hero.identity_id = identity.storageId;
                    hero.career_phases = identity.records
                        .flatMap(record => {
                            const phase = normalizeKingSchema(record.king, null, record.countryId);
                            const embedded = normalizeCareerHistory(record.king.career_history);
                            if (embedded.length) return embedded.map((career, careerIndex) => ({
                                _id: `${kingHeroId(record.countryId, record.king._id ? String(record.king._id) : String(record.index))}#${career.phase_id || careerIndex}`,
                                country_id: career.country_id || record.countryId,
                                faction: career.faction || phase.faction,
                                name_ko: career.name_ko || phase.name_ko,
                                name_zh: career.name_zh || phase.name_zh,
                                era_name: phase.era_name,
                                aliases: phase.aliases,
                                hero_type: career.hero_type || phase.hero_type,
                                title: career.title || phase.title,
                                description: career.description || phase.description,
                                source: career.source || '',
                                start_year: career.start_year,
                                start_month: career.start_month,
                                end_year: career.end_year,
                                end_month: career.end_month
                            }));
                            return [{
                                _id: kingHeroId(
                                    record.countryId,
                                    record.king._id ? String(record.king._id) : String(record.index)
                                ),
                                country_id: record.countryId,
                                faction: phase.faction,
                                name_ko: phase.name_ko,
                                name_zh: phase.name_zh,
                                era_name: phase.era_name,
                                aliases: phase.aliases,
                                hero_type: phase.hero_type,
                                title: phase.title,
                                description: phase.description,
                                start_year: phase.start_year,
                                start_month: phase.start_month,
                                end_year: phase.end_year,
                                end_month: phase.end_month
                            }];
                        })
                        .sort((a, b) => (
                            (a.start_year ?? 0) - (b.start_year ?? 0) ||
                            (a.start_month ?? 1) - (b.start_month ?? 1)
                        ));
                    const positions = savedPositions.slice();
                    if (!positions.length && capital && Number.isFinite(Number(capital.lat)) && Number.isFinite(Number(capital.lng))) {
                        positions.push({
                            hero_id: hero._id,
                            year: startYear,
                            start_year: startYear,
                            end_year: endYear,
                            start_month: normalized.start_month,
                            end_month: normalized.end_month,
                            type: 'STAY',
                            event_title: normalized.title || normalized.name_ko || hero.faction || '',
                            location_name: capitalRecord?.name || capital.name || hero.faction || '',
                            geometry: { type: 'Point', coordinates: [Number(capital.lng), Number(capital.lat)] }
                        });
                    }
                    const comments = await collections.heroComments
                        .find({ hero_id: { $in: identity.aliasIds } })
                        .sort({ createdAt: -1 }).limit(50).toArray();
                    return res.json({ hero, positions, comments: serializeHeroComments(req, comments) });
                }
                res.status(410).json({ message: 'heroes 컬렉션 기반 영웅은 kings 기반 인물 데이터로 대체되었습니다.' });
            } catch (err) {
                console.error('[GET /api/heroes/:id] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // POST /api/heroes/:id/vote — 인기투표 +1 (비로그인 가능, 중복 방지)
        app.post('/api/heroes/:id/vote', async (req, res) => {
            try {
                const id = normalizeRouteId(req.params.id);
                const kingMatch = parseKingHeroId(id);
                if (!kingMatch) return res.status(410).json({ message: 'heroes 컬렉션 기반 투표는 더 이상 사용하지 않습니다.' });
                const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
                if (!found) return res.status(404).json({ message: '영웅 없음' });
                const identity = await getFigureIdentityContext(found);
                const userId = getHeroVoteVoterId(req);
                const votedBy = [...new Set(identity.records.flatMap(record =>
                    Array.isArray(record.king.voted_by) ? record.king.voted_by.map(String) : []
                ))];
                const currentVoteCount = Math.max(0, ...identity.records.map(record => parseInt(record.king.vote_count || 0)));
                if (userId && votedBy.includes(userId)) {
                    return res.json({ vote_count: currentVoteCount, already_voted: true, person_id: identity.personId });
                }
                const nextVoteCount = currentVoteCount + 1;
                const updates = await Promise.all(identity.records.map(record => collections.kings.updateOne(
                    { _id: record.doc._id },
                    { $set: { [`kings.${record.index}.vote_count`]: nextVoteCount, updatedAt: new Date() }, $addToSet: { [`kings.${record.index}.voted_by`]: userId } }
                )));
                if (!updates.some(result => result.modifiedCount === 1)) {
                    return res.status(409).json({ message: '투표가 반영되지 않았습니다. 다시 시도해주세요.' });
                }
                invalidateHeroCaches();
                invalidateRankingsCache();
                res.json({ vote_count: nextVoteCount, person_id: identity.personId });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // POST /api/heroes/:id/worst-vote — 빌런 투표 +1 (비로그인 가능, 중복 방지)
        app.post('/api/heroes/:id/worst-vote', async (req, res) => {
            try {
                const id = normalizeRouteId(req.params.id);
                const kingMatch = parseKingHeroId(id);
                if (!kingMatch) return res.status(410).json({ message: 'heroes 컬렉션 기반 투표는 더 이상 사용하지 않습니다.' });
                const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
                if (!found) return res.status(404).json({ message: '영웅 없음' });
                const identity = await getFigureIdentityContext(found);
                const userId = getHeroVoteVoterId(req);
                const votedBy = [...new Set(identity.records.flatMap(record =>
                    Array.isArray(record.king.worst_voted_by) ? record.king.worst_voted_by.map(String) : []
                ))];
                const currentVoteCount = Math.max(0, ...identity.records.map(record => parseInt(record.king.worst_vote_count || 0)));
                if (userId && votedBy.includes(userId)) {
                    return res.json({ worst_vote_count: currentVoteCount, already_voted: true, person_id: identity.personId });
                }
                const nextVoteCount = currentVoteCount + 1;
                const updates = await Promise.all(identity.records.map(record => collections.kings.updateOne(
                    { _id: record.doc._id },
                    { $set: { [`kings.${record.index}.worst_vote_count`]: nextVoteCount, updatedAt: new Date() }, $addToSet: { [`kings.${record.index}.worst_voted_by`]: userId } }
                )));
                if (!updates.some(result => result.modifiedCount === 1)) {
                    return res.status(409).json({ message: '투표가 반영되지 않았습니다. 다시 시도해주세요.' });
                }
                invalidateHeroCaches();
                invalidateRankingsCache();
                res.json({ worst_vote_count: nextVoteCount, person_id: identity.personId });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // POST /api/heroes/:id/comments — 인물평 작성 (일반 계정과 게스트 모두 가능)
        app.post('/api/heroes/:id/comments', verifyToken, async (req, res) => {
            try {
                const id = normalizeRouteId(req.params.id);
                const kingMatch = parseKingHeroId(id);
                if (!kingMatch) return res.status(410).json({ message: 'heroes 컬렉션 기반 댓글은 더 이상 사용하지 않습니다.' });
                const { content, stance } = req.body;
                if (!content || !content.trim()) return res.status(400).json({ message: '댓글 내용을 입력하세요.' });
                if (!['hero', 'villain'].includes(stance)) {
                    return res.status(400).json({ message: '영웅평 또는 빌런평을 선택하세요.' });
                }
                const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
                if (!found) return res.status(404).json({ message: '영웅 없음' });
                const identity = await getFigureIdentityContext(found);
                const comment = {
                    hero_id: identity.storageId,
                    author: req.user.username,
                    author_id: String(req.user.userId || req.user.id || req.user._id || ''),
                    author_key: getHeroVoteVoterId(req),
                    stance,
                    content: content.trim().slice(0, 500),
                    createdAt: new Date()
                };
                const inserted = await collections.heroComments.insertOne(comment);
                await notifyHistorianMentions(collections, comment.content, comment.author_id, comment.author, 'hero-comment', identity.storageId);
                updateHeroCommentCountCache(identity.storageId, 1);
                const [serialized] = serializeHeroComments(req, [{ ...comment, _id: inserted.insertedId }]);
                res.status(201).json(serialized);
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // PUT /api/heroes/:id/comments/:commentId — 작성자 본인 평가 수정
        app.put('/api/heroes/:id/comments/:commentId', verifyToken, async (req, res) => {
            try {
                const heroId = normalizeRouteId(req.params.id);
                const commentId = toObjectId(req.params.commentId);
                if (!commentId) return res.status(400).json({ message: '올바르지 않은 평가 ID입니다.' });
                const kingMatch = parseKingHeroId(heroId);
                const found = kingMatch ? await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId) : null;
                const identity = found ? await getFigureIdentityContext(found) : { aliasIds: [heroId] };
                const comment = await collections.heroComments.findOne({ _id: commentId, hero_id: { $in: identity.aliasIds } });
                if (!comment) return res.status(404).json({ message: '평가를 찾을 수 없습니다.' });
                if (!getHeroCommentPermissions(req, comment).can_edit) {
                    return res.status(403).json({ message: '본인이 작성한 평가만 수정할 수 있습니다.' });
                }
                const content = String(req.body?.content || '').trim();
                const stance = String(req.body?.stance || '');
                if (!content) return res.status(400).json({ message: '평가 내용을 입력하세요.' });
                if (!['hero', 'villain'].includes(stance)) {
                    return res.status(400).json({ message: '영웅평 또는 빌런평을 선택하세요.' });
                }
                await collections.heroComments.updateOne(
                    { _id: commentId },
                    { $set: { content: content.slice(0, 500), stance, updatedAt: new Date() } }
                );
                res.json({ message: '평가를 수정했습니다.' });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // DELETE /api/heroes/:id/comments/:commentId — 관리자 평가 삭제
        app.delete('/api/heroes/:id/comments/:commentId', verifyToken, async (req, res) => {
            try {
                const heroId = normalizeRouteId(req.params.id);
                const commentId = toObjectId(req.params.commentId);
                if (!commentId) return res.status(400).json({ message: '올바르지 않은 평가 ID입니다.' });
                const kingMatch = parseKingHeroId(heroId);
                const found = kingMatch ? await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId) : null;
                const identity = found ? await getFigureIdentityContext(found) : { aliasIds: [heroId] };
                const comment = await collections.heroComments.findOne({ _id: commentId, hero_id: { $in: identity.aliasIds } });
                if (!comment) return res.status(404).json({ message: '평가를 찾을 수 없습니다.' });
                if (!getHeroCommentPermissions(req, comment).can_delete) {
                    return res.status(403).json({ message: '관리자만 평가를 삭제할 수 있습니다.' });
                }
                await collections.heroComments.deleteOne({ _id: commentId });
                updateHeroCommentCountCache(comment.hero_id, -1);
                res.json({ message: '평가를 삭제했습니다.' });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // ── 관리자 CRUD ──

        // POST /api/admin/heroes — 영웅 생성 (이미지 업로드 포함)
        app.post('/api/admin/heroes', verifyAdmin, (req, res) => {
            heroUpload(req, res, async (err) => {
                if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
                    message: err.code === 'LIMIT_FILE_SIZE' ? '이미지 한 장의 크기는 3MB 이하여야 합니다.' : err.message
                });
                try {
                    const { name_ko, name_zh, birth_year, death_year, title, description } = req.body;
                    if (!name_ko || !birth_year || !death_year)
                        return res.status(400).json({ message: 'name_ko, birth_year, death_year는 필수입니다.' });
                    const country = await resolveCountryForFigure(req.body);
                    if (!country) return res.status(400).json({ message: '소속 국가/세력을 먼저 선택하세요.' });
                    const avatarFile = req.files?.avatar?.[0];
                    const illFile   = req.files?.illustration?.[0];
                    const [avatar_url, illustration_url] = await Promise.all([
                        uploadHeroImage(avatarFile, 'avatar'),
                        uploadHeroImage(illFile,    'illust')
                    ]);
                    const now = new Date();
                    const figure = buildFigureFromBody(
                        { ...req.body, name_ko, name_zh, birth_year, death_year, title, description, faction: country.name, faction_color: req.body.faction_color || country.color },
                        { avatar_url: avatar_url || '', illustration_url: illustration_url || '' },
                        { createdAt: now }
                    );
                    const result = await collections.kings.updateOne(
                        { country_id: country._id },
                        { $push: { kings: figure }, $set: { updatedAt: now }, $setOnInsert: { country_id: country._id } },
                        { upsert: true }
                    );
                    invalidateHeroCaches();
                    const heroId = kingHeroId(country._id, figure._id);
                    await logActivity(
                        'hero_create',
                        req.user.username,
                        req.user.position || '',
                        figure.name_ko || name_ko,
                        {
                            hero_id: heroId,
                            category: 'hero'
                        },
                        req.user.userId
                    );
                    res.status(201).json({
                        message: '인물 생성 성공',
                        hero: {
                            _id: heroId,
                            ...normalizeKingSchema(figure, country, String(country._id))
                        }
                    });
                } catch (e) {
                    console.error('[POST /api/admin/heroes] 오류:', e);
                    res.status(500).json({ message: '서버 오류' });
                }
            });
        });

        // PUT /api/admin/heroes/:id — 영웅 수정 (이미지 재업로드 가능)
        app.put('/api/admin/heroes/:id', verifyAdmin, (req, res) => {
            heroUpload(req, res, async (err) => {
                if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
                    message: err.code === 'LIMIT_FILE_SIZE' ? '이미지 한 장의 크기는 3MB 이하여야 합니다.' : err.message
                });
                try {
                    const id = normalizeRouteId(req.params.id);
                    const kingMatch = parseKingHeroId(id);
                    if (!kingMatch) return res.status(410).json({ message: 'heroes 컬렉션 기반 영웅 수정은 더 이상 사용하지 않습니다.' });
                    const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
                    if (!found) return res.status(404).json({ message: '영웅 없음' });

                    const { name_ko, name_zh, birth_year, death_year, title, description } = req.body;
                    const uploads = {};

                    // 새 이미지가 업로드된 경우 기존 삭제 후 교체
                    if (req.files?.avatar?.[0]) {
                        await deleteHeroImage(found.king.avatar_url);
                        uploads.avatar_url = await uploadHeroImage(req.files.avatar[0], 'avatar');
                    }
                    if (req.files?.illustration?.[0]) {
                        await deleteHeroImage(found.king.illustration_url);
                        uploads.illustration_url = await uploadHeroImage(req.files.illustration[0], 'illust');
                    }

                    const updatedFigure = buildFigureFromBody(
                        { ...req.body, name_ko, name_zh, birth_year, death_year, title, description },
                        uploads,
                        found.king
                    );
                    await collections.kings.updateOne(
                        { _id: found.kingDoc._id },
                        { $set: { [`kings.${found.index}`]: updatedFigure, updatedAt: new Date() } }
                    );
                    invalidateHeroCaches();
                    res.json({
                        message: '인물 수정 성공',
                        hero: {
                            _id: id,
                            ...normalizeKingSchema(updatedFigure, found.country, found.countryId)
                        }
                    });
                } catch (e) {
                    console.error('[PUT /api/admin/heroes/:id] 오류:', e);
                    res.status(500).json({ message: '서버 오류' });
                }
            });
        });

        // PATCH /api/admin/heroes/bulk — 여러 영웅 공통 필드 일괄 수정
        app.patch('/api/admin/heroes/bulk', verifyAdmin, async (req, res) => {
            try {
                const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
                if (rows.length) {
                    let updated = 0;
                    let moved = 0;
                    const failed = [];
                    for (const row of rows) {
                        const id = normalizeRouteId(row?.id || row?._id || '');
                        const fields = row?.fields && typeof row.fields === 'object' ? row.fields : {};
                        if (!id) {
                            failed.push({ id: '', message: 'ID 없음' });
                            continue;
                        }
                        const result = await updateKingFigureFields(id, fields);
                        if (!result.ok) {
                            failed.push({ id, message: result.message || '수정 실패' });
                            continue;
                        }
                        updated += 1;
                        if (result.moved) moved += 1;
                    }
                    invalidateHeroCaches();
                    return res.json({
                        message: `${updated}명 테이블 일괄 수정 완료${moved ? ` (${moved}명 국가 이동)` : ''}`,
                        updated,
                        moved,
                        failed
                    });
                }

                const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(normalizeRouteId).filter(Boolean) : [];
                const fields = req.body?.fields && typeof req.body.fields === 'object' ? req.body.fields : {};
                if (!ids.length) return res.status(400).json({ message: '수정할 영웅을 선택하세요.' });

                const allowedFields = new Set(['hero_type', 'title', 'description', 'faction_color']);
                const setFields = {};
                Object.keys(fields).forEach((key) => {
                    if (!allowedFields.has(key)) return;
                    if (key === 'hero_type') {
                        setFields.hero_type = normalizeHeroType(fields.hero_type);
                        setFields.type = setFields.hero_type;
                        return;
                    }
                    if (key === 'description') {
                        const value = String(fields.description || '').trim();
                        setFields.description = value;
                        setFields.summary = value;
                        return;
                    }
                    if (key === 'title') {
                        setFields.title = String(fields.title || '').trim();
                        return;
                    }
                    if (key === 'faction_color') {
                        const color = String(fields.faction_color || '').trim();
                        if (/^#[0-9a-f]{6}$/i.test(color)) setFields.faction_color = color;
                        return;
                    }
                });

                const targetCountry = await resolveCountryForFigure(fields);
                const shouldMoveCountry = !!targetCountry && (
                    fields.country_id || fields.source_country_id || fields.faction
                );
                if (targetCountry) {
                    setFields.faction = targetCountry.name;
                    if (!setFields.faction_color && targetCountry.color) setFields.faction_color = targetCountry.color;
                }
                if (!Object.keys(setFields).length && !shouldMoveCountry) {
                    return res.status(400).json({ message: '적용할 필드를 선택하세요.' });
                }

                let updated = 0;
                let moved = 0;
                const failed = [];
                const now = new Date();

                for (const id of ids) {
                    const kingMatch = parseKingHeroId(id);
                    if (!kingMatch) {
                        failed.push({ id, message: '지원하지 않는 영웅 ID' });
                        continue;
                    }
                    const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
                    if (!found) {
                        failed.push({ id, message: '영웅 없음' });
                        continue;
                    }

                    const figure = {
                        ...found.king,
                        _id: found.king._id || new ObjectId(),
                        ...setFields,
                        updatedAt: now
                    };
                    const sameCountry = !shouldMoveCountry || String(targetCountry._id) === String(found.countryId);
                    if (sameCountry) {
                        await collections.kings.updateOne(
                            { _id: found.kingDoc._id },
                            { $set: { [`kings.${found.index}`]: figure, updatedAt: now } }
                        );
                    } else {
                        const oldHeroId = kingHeroId(found.countryId, found.sourceRefId);
                        const newHeroId = kingHeroId(targetCountry._id, figure._id);
                        await collections.kings.updateOne(
                            { _id: found.kingDoc._id },
                            { $pull: { kings: { _id: found.king._id } }, $set: { updatedAt: now } }
                        );
                        await collections.kings.updateOne(
                            { country_id: targetCountry._id },
                            { $push: { kings: figure }, $set: { updatedAt: now }, $setOnInsert: { country_id: targetCountry._id } },
                            { upsert: true }
                        );
                        await Promise.all([
                            collections.heroPositions.updateMany({ hero_id: oldHeroId }, { $set: { hero_id: newHeroId, updatedAt: now } }),
                            collections.heroComments.updateMany({ hero_id: oldHeroId }, { $set: { hero_id: newHeroId } })
                        ]);
                        moved += 1;
                    }
                    updated += 1;
                }

                invalidateHeroCaches();
                res.json({
                    message: `${updated}명 일괄 수정 완료${moved ? ` (${moved}명 국가 이동)` : ''}`,
                    updated,
                    moved,
                    failed
                });
            } catch (err) {
                console.error('[PATCH /api/admin/heroes/bulk] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // DELETE /api/admin/heroes/:id — 영웅 및 연관 데이터 완전 삭제
        app.delete('/api/admin/heroes/:id', verifyAdmin, async (req, res) => {
            try {
                const id = normalizeRouteId(req.params.id);
                const kingMatch = parseKingHeroId(id);
                if (!kingMatch) return res.status(410).json({ message: 'heroes 컬렉션 기반 영웅 삭제는 더 이상 사용하지 않습니다.' });
                const found = await findKingFigure(kingMatch.countryId, kingMatch.sourceRefId);
                if (!found) return res.status(404).json({ message: '영웅 없음' });
                // 이미지 파일 삭제
                await Promise.all([
                    deleteHeroImage(found.king.avatar_url),
                    deleteHeroImage(found.king.illustration_url)
                ]);
                // 연관 데이터 삭제
                await Promise.all([
                    collections.kings.updateOne({ _id: found.kingDoc._id }, { $pull: { kings: { _id: found.king._id } }, $set: { updatedAt: new Date() } }),
                    collections.heroPositions.deleteMany({ hero_id: id }),
                    collections.heroComments.deleteMany({ hero_id: id })
                ]);
                invalidateHeroCaches();
                res.json({ message: '인물 및 연관 데이터 삭제 완료' });
            } catch (err) {
                console.error('[DELETE /api/admin/heroes/:id] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // ── 영웅 위치(Position) CRUD ──

        // GET /api/admin/heroes/:id/positions — 특정 영웅 전체 위치 히스토리
        app.get('/api/admin/heroes/:id/positions', verifyAdmin, async (req, res) => {
            try {
                const hero_id = heroIdStorageValue(req.params.id);
                if (!hero_id) return res.status(400).json({ message: '잘못된 ID' });
                const positions = await collections.heroPositions
                    .find({ hero_id }).sort({ start_year: 1, year: 1 }).toArray();
                res.json(positions);
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // POST /api/admin/heroes/:id/positions — 위치 이벤트 추가
        app.post('/api/admin/heroes/:id/positions', verifyAdmin, async (req, res) => {
            try {
                const hero_id = heroIdStorageValue(req.params.id);
                if (!hero_id) return res.status(400).json({ message: '잘못된 ID' });
                const { year, start_year, end_year, start_month, end_month, type, event_title, location_name, lat, lng, source_text } = req.body;
                const sYear = parseInt(start_year || year);
                const eYear = end_year ? parseInt(end_year) : null;
                if (!sYear || !lat || !lng) return res.status(400).json({ message: 'start_year(year), lat, lng 필수' });
                const pos = {
                    hero_id,
                    start_year: sYear,
                    end_year:   eYear,
                    start_month: normalizeMonthValue(start_month, 1),
                    end_month: normalizeMonthValue(end_month, 12),
                    year:       sYear, // 하위 호환 유지
                    type: type || 'STAY',
                    event_title: event_title || '',
                    location_name: location_name || '',
                    geometry: { type: 'Point', coordinates: [parseFloat(lng), parseFloat(lat)] },
                    source_text: source_text || '',
                    createdAt: new Date()
                };
                const result = await collections.heroPositions.insertOne(pos);
                invalidateHeroCaches();
                res.status(201).json({ ...pos, _id: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // DELETE /api/admin/positions/:posId — 위치 이벤트 단건 삭제
        app.delete('/api/admin/positions/:posId', verifyAdmin, async (req, res) => {
            try {
                const _id = toObjectId(req.params.posId);
                if (!_id) return res.status(400).json({ message: '잘못된 ID' });
                await collections.heroPositions.deleteOne({ _id });
                invalidateHeroCaches();
                res.json({ message: '위치 삭제 완료' });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // PUT /api/admin/positions/:posId — 위치 이벤트 단건 수정
        app.put('/api/admin/positions/:posId', verifyAdmin, async (req, res) => {
            try {
                const _id = toObjectId(req.params.posId);
                if (!_id) return res.status(400).json({ message: '잘못된 ID' });
                const { start_year, end_year, start_month, end_month, lat, lng, type, location_name, event_title, source_text } = req.body;
                if (!start_year || !lat || !lng) return res.status(400).json({ message: 'start_year, lat, lng 필수' });
                const update = {
                    start_year: parseInt(start_year),
                    end_year:   end_year ? parseInt(end_year) : null,
                    start_month: normalizeMonthValue(start_month, 1),
                    end_month: normalizeMonthValue(end_month, 12),
                    year:       parseInt(start_year),
                    type:       type || 'STAY',
                    location_name: location_name || '',
                    event_title:   event_title || '',
                    geometry: { type: 'Point', coordinates: [parseFloat(lng), parseFloat(lat)] },
                    updatedAt: new Date()
                };
                if (source_text !== undefined) update.source_text = source_text;
                await collections.heroPositions.updateOne({ _id }, { $set: update });
                invalidateHeroCaches();
                res.json({ message: '위치 수정 완료' });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // GET /api/admin/heroes — 관리자용 영웅 목록 (page/limit 사용 시 페이지형 응답)
        app.get('/api/admin/heroes', verifyAdmin, async (req, res) => {
            try {
                const now = Date.now();
                if (!adminHeroCountryCache || now - adminHeroCountryCache.at > HERO_BASE_CACHE_TTL_MS) {
                    adminHeroCountryCache = {
                        at: now,
                        docs: await collections.countries
                            .find({}, { projection: { _id: 1, name: 1, color: 1 } })
                            .toArray()
                    };
                }
                const countryDocs = adminHeroCountryCache.docs;
                const countryMap = new Map(countryDocs.map(c => [String(c._id), c]));
                const usesPagination = req.query.page !== undefined || req.query.limit !== undefined || req.query.q !== undefined;
                res.set('Cache-Control', 'no-store');

                if (usesPagination) {
                    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
                    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit, 10) || 50));
                    const query = String(req.query.q || '').normalize('NFKC').trim();
                    const typeFilter = String(req.query.type || '').trim().toLowerCase();
                    const factionFilter = String(req.query.faction || '').normalize('NFKC').trim();
                    const startYearFilter = req.query.startYear === undefined || req.query.startYear === ''
                        ? null : parseInt(req.query.startYear, 10);
                    const endYearFilter = req.query.endYear === undefined || req.query.endYear === ''
                        ? null : parseInt(req.query.endYear, 10);
                    const cacheKey = [requestedPage, limit, query.toLocaleLowerCase('ko-KR'), typeFilter,
                        factionFilter.toLocaleLowerCase('ko-KR'), startYearFilter ?? '', endYearFilter ?? ''].join(':');
                    const cachedPage = adminHeroPageCache.get(cacheKey);
                    if (cachedPage && now - cachedPage.at < 60 * 1000) {
                        res.set('X-Admin-Hero-Cache', 'hit');
                        return res.json(cachedPage.payload);
                    }
                    const pipeline = [
                        { $unwind: { path: '$kings', includeArrayIndex: 'kingIndex' } },
                        {
                            $set: {
                                sortYear: { $convert: { input: '$kings.start', to: 'int', onError: 0, onNull: 0 } },
                                sortMonth: { $convert: { input: '$kings.start_month', to: 'int', onError: 1, onNull: 1 } }
                            }
                        }
                    ];
                    if (typeFilter) {
                        pipeline.push({
                            $match: {
                                $or: [
                                    { 'kings.hero_type': typeFilter },
                                    { 'kings.type': typeFilter },
                                    { 'kings.role_type': typeFilter }
                                ]
                            }
                        });
                    }
                    if (factionFilter) {
                        const escapedFaction = factionFilter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const factionRegex = new RegExp(escapedFaction, 'i');
                        const factionCountryIds = countryDocs
                            .filter(country => String(country.name || '').normalize('NFKC').toLocaleLowerCase('ko-KR')
                                .includes(factionFilter.toLocaleLowerCase('ko-KR')))
                            .flatMap(country => countryIdQueryValues(country._id));
                        pipeline.push({
                            $match: {
                                $or: [
                                    { 'kings.faction': factionRegex },
                                    ...(factionCountryIds.length ? [{ country_id: { $in: factionCountryIds } }] : [])
                                ]
                            }
                        });
                    }
                    const yearMatch = {};
                    if (Number.isFinite(startYearFilter)) yearMatch.$gte = startYearFilter;
                    if (Number.isFinite(endYearFilter)) yearMatch.$lte = endYearFilter;
                    if (Object.keys(yearMatch).length) pipeline.push({ $match: { sortYear: yearMatch } });
                    if (query) {
                        const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const regex = new RegExp(escaped, 'i');
                        const matchingCountryIds = countryDocs
                            .filter(country => String(country.name || '').normalize('NFKC').toLocaleLowerCase('ko-KR')
                                .includes(query.toLocaleLowerCase('ko-KR')))
                            .flatMap(country => countryIdQueryValues(country._id));
                        pipeline.push({
                            $match: {
                                $or: [
                                    { 'kings.name': regex },
                                    { 'kings.name_ko': regex },
                                    { 'kings.name_zh': regex },
                                    { 'kings.era_name': regex },
                                    { 'kings.faction': regex },
                                    { 'kings.title': regex },
                                    ...(matchingCountryIds.length ? [{ country_id: { $in: matchingCountryIds } }] : [])
                                ]
                            }
                        });
                    }
                    pipeline.push({
                        $facet: {
                            metadata: [{ $count: 'total' }],
                            rows: [
                                { $sort: { sortYear: 1, sortMonth: 1, 'kings.name_ko': 1, 'kings.name': 1 } },
                                { $skip: (requestedPage - 1) * limit },
                                { $limit: limit },
                                { $project: { country_id: 1, king: '$kings', kingIndex: 1 } }
                            ]
                        }
                    });
                    let [pageResult = { metadata: [], rows: [] }] = await collections.kings.aggregate(pipeline).toArray();
                    const total = pageResult.metadata?.[0]?.total || 0;
                    const totalPages = Math.max(1, Math.ceil(total / limit));
                    const page = Math.min(requestedPage, totalPages);
                    if (page !== requestedPage && total > 0) {
                        const retryPipeline = pipeline.slice(0, -1);
                        retryPipeline.push({
                            $sort: { sortYear: 1, sortMonth: 1, 'kings.name_ko': 1, 'kings.name': 1 }
                        }, { $skip: (page - 1) * limit }, { $limit: limit }, {
                            $project: { country_id: 1, king: '$kings', kingIndex: 1 }
                        });
                        pageResult = { metadata: [{ total }], rows: await collections.kings.aggregate(retryPipeline).toArray() };
                    }
                    const heroes = (pageResult.rows || []).map(row => {
                        const countryId = String(row.country_id || '');
                        const normalized = normalizeKingSchema(row.king || {}, countryMap.get(countryId) || null, countryId);
                        const refId = row.king?._id ? String(row.king._id) : String(row.kingIndex);
                        return {
                            _id: kingHeroId(countryId, refId),
                            ...normalized,
                            birth_year: normalized.start_year,
                            death_year: normalized.end_year,
                            sort_year: normalized.start_year ?? 0,
                            sort_month: normalized.start_month ?? 1
                        };
                    });
                    const payload = { heroes, pagination: { page, limit, total, totalPages } };
                    adminHeroPageCache.set(cacheKey, { at: Date.now(), payload });
                    if (adminHeroPageCache.size > 100) {
                        adminHeroPageCache.delete(adminHeroPageCache.keys().next().value);
                    }
                    res.set('X-Admin-Hero-Cache', 'miss');
                    return res.json(payload);
                }

                const kingDocs = await collections.kings.find({}).toArray();
                const visibleHeroes = [];
                kingDocs.forEach(doc => {
                    const countryId = String(doc.country_id || '');
                    const country = countryMap.get(countryId) || null;
                    (Array.isArray(doc.kings) ? doc.kings : []).forEach((king, index) => {
                        const refId = king._id ? String(king._id) : String(index);
                        const normalized = normalizeKingSchema(king, country, countryId);
                        visibleHeroes.push({
                            _id: kingHeroId(countryId, refId),
                            ...normalized,
                            birth_year: normalized.start_year,
                            death_year: normalized.end_year,
                            sort_year: normalized.start_year ?? 0,
                            sort_month: normalized.start_month ?? 1
                        });
                    });
                });
                visibleHeroes.sort((a, b) => (
                    (a.sort_year ?? 0) - (b.sort_year ?? 0) ||
                    (a.sort_month ?? 1) - (b.sort_month ?? 1) ||
                    String(a.name_ko || '').localeCompare(String(b.name_ko || ''))
                ));
                res.json(visibleHeroes);
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        app.get('/api/admin/heroes/all', verifyAdmin, async (req, res) => {
            res.status(410).json({ message: '/api/admin/heroes/all은 더 이상 사용하지 않습니다. /api/admin/heroes를 사용하세요.' });
        });

        // ── 음성 API (realhistory.voice) ─────────────────────────────────────────

        // GET /api/voice/marker-ids — 음성이 등록된 마커 ID 목록 (공개)
        // 지도 렌더링 시 마커마다 /api/voice를 호출하지 않도록 배지용 ID만 일괄 제공한다.
        app.get('/api/voice/marker-ids', async (req, res) => {
            try {
                const docs = await collections.voice.find(
                    { audio_url: { $exists: true, $nin: [null, ''] } },
                    { projection: { _id: 0, castle_id: 1 } }
                ).toArray();
                const markerIds = [...new Set(docs
                    .map(d => d.castle_id ? String(d.castle_id) : '')
                    .filter(Boolean))];
                res.json({ marker_ids: markerIds });
            } catch (err) {
                console.error('[voice/marker-ids] 조회 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // GET /api/voice?id=<castleId>  — 지도에서 마커 클릭 시 음성 조회 (공개)
        app.get('/api/voice', async (req, res) => {
            try {
                const id = req.query.id;
                if (!id) return res.status(400).json({ message: 'id 파라미터 필요' });
                const doc = await collections.voice.findOne({ castle_id: toObjectId(id) });
                if (!doc) return res.json({ audio_url: null });
                res.json({ audio_url: doc.audio_url, speaker: doc.speaker || '사관' });
            } catch (err) {
                console.error('[voice] 조회 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // GET /api/admin/voice  — 전체 목록 + castle 이름 join (관리자)
        app.get('/api/admin/voice', verifyAdmin, async (req, res) => {
            try {
                const docs = await collections.voice.find({}).toArray();
                const withNames = await Promise.all(docs.map(async d => {
                    let castleName = '';
                    try {
                        const c = await collections.castle.findOne({ _id: d.castle_id }, { projection: { name: 1 } });
                        castleName = c?.name || '';
                    } catch (_) {}
                    return {
                        _id: String(d._id),
                        castle_id: String(d.castle_id),
                        castle_name: castleName,
                        audio_url: d.audio_url,
                        speaker: d.speaker || '사관',
                        created_at: d.created_at
                    };
                }));
                res.json(withNames);
            } catch (err) {
                console.error('[admin/voice] 목록 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // POST /api/admin/voice/upload-url  — Blob 업로드 토큰 발급 (관리자, 하위호환 유지)
        app.post('/api/admin/voice/upload-url', verifyAdmin, async (req, res) => {
            try {
                res.json({ blobToken: process.env.BLOB_READ_WRITE_TOKEN });
            } catch (err) {
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // POST /api/admin/voice/upload  — 서버사이드 Blob 업로드 + DB 저장 one-shot (관리자)
        //   Body JSON: { castle_id, audioBase64, filename, contentType, speaker? }
        app.post('/api/admin/voice/upload', verifyAdmin, async (req, res) => {
            try {
                const { castle_id, audioBase64, filename, contentType, speaker } = req.body;
                if (!castle_id || !audioBase64 || !filename) {
                    return res.status(400).json({ message: 'castle_id, audioBase64, filename 필수' });
                }
                const buf = Buffer.from(audioBase64, 'base64');
                const safeFilename = `${Date.now()}_${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
                const blob = await blobPut(safeFilename, buf, {
                    access: 'public',
                    contentType: contentType || 'audio/mpeg',
                    token: process.env.BLOB_READ_WRITE_TOKEN
                });
                // DB 저장 (기존 레코드 있으면 덮어쓰기)
                const existing = await collections.voice.findOne({ castle_id: toObjectId(castle_id) });
                if (existing) {
                    try { await blobDel(existing.audio_url, { token: process.env.BLOB_READ_WRITE_TOKEN }); } catch (_) {}
                    await collections.voice.updateOne(
                        { _id: existing._id },
                        { $set: { audio_url: blob.url, speaker: speaker || '사관', updated_at: new Date() } }
                    );
                } else {
                    await collections.voice.insertOne({
                        castle_id: toObjectId(castle_id),
                        audio_url: blob.url,
                        speaker: speaker || '사관',
                        created_at: new Date()
                    });
                }
                res.json({ url: blob.url });
            } catch (err) {
                console.error('[voice/upload] 오류:', err);
                res.status(500).json({ message: err.message || '서버 오류' });
            }
        });

        // POST /api/admin/voice  — DB에 음성 레코드 저장 (관리자)
        app.post('/api/admin/voice', verifyAdmin, async (req, res) => {
            try {
                const { castle_id, audio_url, speaker } = req.body;
                if (!castle_id || !audio_url) return res.status(400).json({ message: 'castle_id, audio_url 필요' });
                const existing = await collections.voice.findOne({ castle_id: toObjectId(castle_id) });
                if (existing) {
                    try { await blobDel(existing.audio_url, { token: process.env.BLOB_READ_WRITE_TOKEN }); } catch (_) {}
                    await collections.voice.updateOne(
                        { _id: existing._id },
                        { $set: { audio_url, speaker: speaker || '사관', updated_at: new Date() } }
                    );
                    return res.json({ message: '음성 업데이트 완료', id: String(existing._id) });
                }
                const result = await collections.voice.insertOne({
                    castle_id: toObjectId(castle_id),
                    audio_url,
                    speaker: speaker || '사관',
                    created_at: new Date()
                });
                res.status(201).json({ message: '음성 등록 완료', id: String(result.insertedId) });
            } catch (err) {
                console.error('[admin/voice POST] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // PATCH /api/admin/voice/:id  — URL 또는 speaker 수정 (관리자)
        app.patch('/api/admin/voice/:id', verifyAdmin, async (req, res) => {
            try {
                const { audio_url, speaker } = req.body;
                const doc = await collections.voice.findOne({ _id: toObjectId(req.params.id) });
                if (!doc) return res.status(404).json({ message: '레코드 없음' });
                const update = { updated_at: new Date() };
                if (audio_url && audio_url !== doc.audio_url) {
                    try { await blobDel(doc.audio_url, { token: process.env.BLOB_READ_WRITE_TOKEN }); } catch (_) {}
                    update.audio_url = audio_url;
                }
                if (speaker) update.speaker = speaker;
                await collections.voice.updateOne({ _id: toObjectId(req.params.id) }, { $set: update });
                res.json({ message: '수정 완료' });
            } catch (err) {
                console.error('[admin/voice PATCH] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // DELETE /api/admin/voice/:id  — DB + Blob 동시 삭제 (관리자)
        app.delete('/api/admin/voice/:id', verifyAdmin, async (req, res) => {
            try {
                const doc = await collections.voice.findOne({ _id: toObjectId(req.params.id) });
                if (!doc) return res.status(404).json({ message: '레코드 없음' });
                try { await blobDel(doc.audio_url, { token: process.env.BLOB_READ_WRITE_TOKEN }); } catch (_) {}
                await collections.voice.deleteOne({ _id: toObjectId(req.params.id) });
                res.json({ message: '삭제 완료' });
            } catch (err) {
                console.error('[admin/voice DELETE] 오류:', err);
                res.status(500).json({ message: '서버 오류' });
            }
        });

        // ─────────────────────────────────────────────────────────────────────────
        // 🖼️ POST /api/admin/upload-image — GitHub 이미지 업로드 (관리자)
        //   Body JSON: { filename, contentBase64, mimeType }
        //   Returns: { url }  (raw.githubusercontent.com URL)
        // ─────────────────────────────────────────────────────────────────────────
        app.post('/api/admin/upload-image', verifyAdmin, async (req, res) => {
            try {
                const { filename, contentBase64, mimeType, sourceUrl } = req.body;
                const githubToken = process.env.GITHUB_TOKEN;
                if (!githubToken || githubToken === 'YOUR_GITHUB_PAT_HERE') {
                    return res.status(503).json({ message: 'GITHUB_TOKEN 환경변수가 설정되지 않았습니다.' });
                }
                const axios = require('axios');
                const owner = 'projeffmanager-design';
                const repo = 'img';
                const branch = 'main';

                let base64Content = contentBase64;
                let resolvedFilename = filename;

                // sourceUrl 방식: 서버에서 이미지 다운로드 후 업로드 (403 우회)
                if (sourceUrl && !contentBase64) {
                    const ext = sourceUrl.split('?')[0].split('.').pop().toLowerCase().replace(/[^a-z]/g, '') || 'jpg';
                    resolvedFilename = filename || `img_${Date.now()}.${ext}`;
                    const imgRes = await axios.get(sourceUrl, {
                        responseType: 'arraybuffer',
                        timeout: 15000,
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
                            'Accept': 'image/*,*/*'
                        }
                    });
                    base64Content = Buffer.from(imgRes.data).toString('base64');
                }

                if (!resolvedFilename || !base64Content) {
                    return res.status(400).json({ message: 'filename+contentBase64 또는 sourceUrl 필수' });
                }

                const safeFilename = `${Date.now()}_${resolvedFilename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
                const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${safeFilename}`;

                // 기존 파일 sha 확인 (덮어쓰기 시 필요)
                let sha;
                try {
                    const existing = await axios.get(apiUrl, {
                        headers: { Authorization: `Bearer ${githubToken}`, 'User-Agent': 'historymap-server' }
                    });
                    sha = existing.data.sha;
                } catch (_) { /* 신규 파일이면 sha 불필요 */ }

                const body = { message: `Upload ${safeFilename}`, content: base64Content, branch };
                if (sha) body.sha = sha;
                await axios.put(apiUrl, body, {
                    headers: { Authorization: `Bearer ${githubToken}`, 'User-Agent': 'historymap-server', 'Content-Type': 'application/json' }
                });
                const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${safeFilename}`;
                res.json({ url: rawUrl });
            } catch (err) {
                console.error('[upload-image] 오류:', err?.response?.data || err.message);
                res.status(500).json({ message: err?.response?.data?.message || '업로드 실패' });
            }
        });
        // ─────────────────────────────────────────────────────────────────────────

// ----------------------------------------------------
// ⚔️ GENERAL (장수) API 엔드포인트 (NEW)
// ----------------------------------------------------

// GET: 앱 버전 반환 (login.html 등 외부 페이지용)
app.get('/api/app-version', (req, res) => {
    res.json({ version: '5.0.0' });
});

// GET: 모든 장수 정보 반환
app.get('/api/general', async (req, res) => {
    try {
        const generals = await collections.general.find({}).toArray();
        res.json(generals);
    } catch (error) {
        console.error("General 조회 중 오류:", error);
        res.status(500).json({ message: "General 조회 실패", error: error.message });
    }
});

// POST: 장수 정보 추가
app.post('/api/general', verifyAdmin, async (req, res) => {
    try {
        const newGeneral = req.body;
        if (newGeneral._id) delete newGeneral._id;
        const result = await collections.general.insertOne(newGeneral);
        res.status(201).json({ message: "General 추가 성공", id: result.insertedId.toString() });
    } catch (error) {
        console.error("General 저장 중 오류:", error);
        res.status(500).json({ message: "General 저장 실패", error: error.message });
    }
});

// PUT: 장수 정보 수정 (ObjectId 사용)
app.put('/api/general/:id', verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const updatedGeneral = req.body;
        if (updatedGeneral._id) delete updatedGeneral._id;

        const result = await collections.general.updateOne(
            { _id: toObjectId(id) },
            { $set: updatedGeneral }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ message: "장수를 찾을 수 없습니다." });
        }

        res.json({ message: "General 정보 업데이트 성공" });
    } catch (error) {
        console.error("General 정보 업데이트 중 오류:", error);
        res.status(500).json({ message: "General 정보 업데이트 실패", error: error.message });
    }
});

// DELETE: 장수 정보 삭제
app.delete('/api/general/:id', verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const result = await collections.general.deleteOne({ _id: toObjectId(id) });
        if (result.deletedCount === 0) {
            return res.status(404).json({ message: "장수를 찾을 수 없습니다." });
        }
        res.json({ message: "General 정보 삭제 성공" });
    } catch (error) {
        console.error("General 정보 삭제 중 오류:", error);
        res.status(500).json({ message: "General 정보 삭제 실패", error: error.message });
    }
});

        // ----------------------------------------------------
        // 🌍 COUNTRIES API 엔드포인트 (생략 - 기본 기능으로 가정)
        // ----------------------------------------------------

// ============================================================
// 🏯 PALACE PLACEMENTS API — 3D 성 배치 데이터
// GET  /api/palace-placements       : 전체 배치 목록 조회
// PUT  /api/palace-placements       : 전체 배치 목록 저장 (admin only)
// ============================================================
app.get('/api/palace-placements', async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const db = collections.users.s.db;
        const doc = await db.collection('palace_placements').findOne({ _id: 'main' });
        res.json(doc ? doc.placements : []);
    } catch (e) {
        console.error('[PalacePlacements] 조회 오류:', e);
        res.status(500).json({ message: '조회 실패', error: e.message });
    }
});

app.put('/api/palace-placements', verifyAdmin, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const db = collections.users.s.db;
        const placements = req.body;
        if (!Array.isArray(placements)) return res.status(400).json({ message: 'placements 배열 필요' });
        await db.collection('palace_placements').updateOne(
            { _id: 'main' },
            { $set: { placements, updatedAt: new Date() } },
            { upsert: true }
        );
        res.json({ message: '저장 완료', count: placements.length });
    } catch (e) {
        console.error('[PalacePlacements] 저장 오류:', e);
        res.status(500).json({ message: '저장 실패', error: e.message });
    }
});

// ═══ /api/resources — 산지·서식지 데이터 CRUD ═══
app.get('/api/power-markers', async (req,res) => {
    try {
        const data=await collections.castle.find({hidden:{$ne:true}}).project({
            _id:1,name:1,lat:1,lng:1,location:1,country_id:1,place_type:1,built:1,destroyed:1,
            is_natural_feature:1,is_label:1,is_military_flag:1,is_battle:1,is_capital:1,
            'history.name':1,'history.country_id':1,'history.start_year':1,'history.start':1,
            'history.end_year':1,'history.end':1,'history.start_month':1,'history.end_month':1,
            'history.place_type':1,'history.is_capital':1,'history.is_battle':1
        }).toArray();
        res.json(data);
    }catch(error){console.error('국력 마커 조회 실패:',error);res.status(500).json({message:'성·도시 자료 조회 실패'});}
});

app.get('/api/resources', async (req, res) => {
  try {
    const { type } = req.query;
    const db = collections.countries.s.db;
    const filter = type ? { resource_type: { $in: type.split(',').map(t => t.trim()) } } : {};
    const data = await db.collection('resources').find(filter).toArray();
    res.json(mergeDuckHabitats(data, type));
  } catch (err) {
    console.error('/api/resources 오류:', err);
    res.status(500).json({ error: err.message });
  }
});

// 신규 추가
app.post('/api/resources', verifyAdmin, async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const doc = req.body;
    if (!doc.resource_type) return res.status(400).json({ error: 'resource_type 필수' });
    delete doc._id;
    doc.createdByUserId = String(req.user.userId);
    doc.createdBy = req.user.username;
    if (doc.lat != null && doc.lng != null) {
      doc.location = { type: 'Point', coordinates: [parseFloat(doc.lng), parseFloat(doc.lat)] };
    }
    doc.lat = parseFloat(doc.lat); doc.lng = parseFloat(doc.lng);
    const result = await db.collection('resources').insertOne(doc);
    res.json({ ok: true, insertedId: result.insertedId });
  } catch (err) {
    console.error('POST /api/resources 오류:', err);
    res.status(500).json({ error: err.message });
  }
});

// 수정
app.put('/api/resources/:id', verifyAdmin, async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const { ObjectId } = require('mongodb');
    const doc = { ...req.body };
    delete doc._id;
    if (doc.lat != null && doc.lng != null) {
      doc.location = { type: 'Point', coordinates: [parseFloat(doc.lng), parseFloat(doc.lat)] };
    }
    if (doc.lat) doc.lat = parseFloat(doc.lat);
    if (doc.lng) doc.lng = parseFloat(doc.lng);
    const builtin = getBuiltinDuckHabitat(req.params.id);
    delete doc.catalog_deleted;
    if (builtin && doc.resource_type && doc.resource_type !== 'duck') {
      return res.status(400).json({ error: '기본 오리 서식지의 유형은 duck으로 유지해 주세요.' });
    }
    await db.collection('resources').updateOne(
      { _id: new ObjectId(req.params.id) },
      builtin ? duckHabitatUpdate(req.params.id, doc) : { $set: doc },
      builtin ? { upsert: true } : {}
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('PUT /api/resources/:id 오류:', err);
    res.status(500).json({ error: err.message });
  }
});

// 삭제
app.delete('/api/resources/:id', verifyAdmin, async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const { ObjectId } = require('mongodb');
    const col = db.collection('resources');
    if (getBuiltinDuckHabitat(req.params.id)) {
      await col.updateOne({ _id: new ObjectId(req.params.id) },
        { $set: { resource_type: 'duck', catalog_deleted: true } }, { upsert: true });
    } else {
      await col.deleteOne({ _id: new ObjectId(req.params.id) });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/resources/:id 오류:', err);
    res.status(500).json({ error: err.message });
  }
});

// ═══ /api/crops — 농업 데이터 CRUD ═══
app.get('/api/crops', async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const data = await db.collection('crops').find({}).toArray();
    res.json(data);
  } catch (err) {
    console.error('/api/crops 오류:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/crops', verifyAdmin, async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const doc = req.body;
    if (doc.lat != null && doc.lng != null) {
      doc.location = { type: 'Point', coordinates: [parseFloat(doc.lng), parseFloat(doc.lat)] };
    }
    if (doc.lat) doc.lat = parseFloat(doc.lat);
    if (doc.lng) doc.lng = parseFloat(doc.lng);
    const result = await db.collection('crops').insertOne(doc);
    res.json({ ok: true, insertedId: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/crops/:id', verifyAdmin, async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const { ObjectId } = require('mongodb');
    const doc = { ...req.body };
    delete doc._id;
    if (doc.lat != null && doc.lng != null) {
      doc.location = { type: 'Point', coordinates: [parseFloat(doc.lng), parseFloat(doc.lat)] };
    }
    if (doc.lat) doc.lat = parseFloat(doc.lat);
    if (doc.lng) doc.lng = parseFloat(doc.lng);
    await db.collection('crops').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: doc }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/crops/:id', verifyAdmin, async (req, res) => {
  try {
    const db = collections.countries.s.db;
    const { ObjectId } = require('mongodb');
    await db.collection('crops').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
        app.get('/api/countries', async (req, res) => {
    try {
        const countries = await collections.countries.find({}).toArray();
        res.json(countries.map(sanitizeCountryFlag));
    } catch (error) {
        console.error("Country 조회 중 오류:", error);
        res.status(500).json({ message: "Country 조회 실패", error: error.message });
    }
});

// POST: 국가 정보 추가 (새 국가 저장)
app.post('/api/countries', verifyAdmin, async (req, res) => {
    try {
        const newCountry = req.body;
        if (newCountry._id) delete newCountry._id; 
        // 🚩 [추가] is_main_dynasty 필드가 boolean 타입인지 확인
        newCountry.is_main_dynasty = typeof newCountry.is_main_dynasty === 'boolean' ? newCountry.is_main_dynasty : false;
        // ✨ NEW: ethnicity 필드 추가
        newCountry.ethnicity = newCountry.ethnicity || null;
        // ✨ NEW: description 필드 추가
        newCountry.description = newCountry.description || null;
        newCountry.aliases = (Array.isArray(newCountry.aliases) ? newCountry.aliases : String(newCountry.aliases || '').split(/[,\n]/))
            .map(value => String(value).trim()).filter(Boolean);
        newCountry.history = normalizeCountryHistory(newCountry.history);
        newCountry.predecessor_relations = normalizeCountryPredecessors(newCountry.predecessor_relations);
        const predecessorIds = [...new Set(newCountry.predecessor_relations.map(relation => relation.predecessor_country_id))]
            .map(id => toObjectId(id));
        if (predecessorIds.some(id => !id)) {
            return res.status(400).json({ message: '연결 국가 ID 형식이 올바르지 않습니다.' });
        }
        if (predecessorIds.length && await collections.countries.countDocuments({ _id: { $in: predecessorIds } }) !== predecessorIds.length) {
            return res.status(400).json({ message: '존재하지 않는 연결 국가가 포함되어 있습니다.' });
        }
        if (newCountry.flag === BLOCKED_FLAG_URL) newCountry.flag = null;

        const result = await collections.countries.insertOne(newCountry);
        invalidateHeroCaches();
        // 클라이언트에서 countryOriginalName 필드를 사용하여 신규 여부를 확인하므로, 
        // 응답 시 해당 필드를 함께 반환하는 것이 좋습니다.
        logCRUD('CREATE', 'Country', newCountry.name, `(ID: ${result.insertedId})`);
        res.status(201).json({ message: "Country 추가 성공", id: result.insertedId.toString(), countryOriginalName: newCountry.name }); 
    } catch (error) {
        logCRUD('ERROR', 'Country', 'POST', error.message);
        res.status(500).json({ message: "Country 추가 실패", error: error.message });
    }
});

// 국가 관계도용 표준 간선 목록. 뿌리·종주 관계를 저장하고 후속·종속 관계는 역산한다.
app.get('/api/country-relations', async (req, res) => {
    try {
        const countryDocs = await collections.countries.find({}, {
            projection: { _id: 1, name: 1, start: 1, end: 1, predecessor_relations: 1 }
        }).toArray();
        const countryMap = new Map(countryDocs.map(country => [String(country._id), country]));
        const relations = countryDocs.flatMap(successor => (
            normalizeCountryPredecessors(successor.predecessor_relations).map(relation => {
                const predecessor = countryMap.get(String(relation.predecessor_country_id));
                return {
                    _id: relation._id,
                    from_country_id: String(relation.predecessor_country_id),
                    from_country_name: relation.predecessor_name || predecessor?.name || '',
                    predecessor_name: relation.predecessor_name || '',
                    predecessor_phase_id: relation.predecessor_phase_id || '',
                    to_country_id: String(successor._id),
                    to_country_name: successor.name || '',
                    relation_type: relation.relation_type,
                    year: relation.year,
                    month: relation.month,
                    end_year: relation.end_year,
                    end_month: relation.end_month,
                    confidence: relation.confidence,
                    label: relation.label,
                    description: relation.description,
                    sources: relation.sources
                };
            })
        ));
        res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=1800');
        res.json({ countries: countryDocs.map(country => ({
            _id: String(country._id), name: country.name || '', start: country.start, end: country.end
        })), relations });
    } catch (error) {
        console.error('국가 관계 조회 중 오류:', error);
        res.status(500).json({ message: '국가 관계 조회 실패', error: error.message });
    }
});

// 국가 객체 통합용: 성·도시와 인물의 국가 참조만 다른 국가 ID로 일괄 교체한다.
// 지명, 기간, 장소 유형, 인물 신분 등 나머지 데이터는 그대로 보존한다.
app.post('/api/countries/:sourceId/replace-castle-references', verifyAdmin, async (req, res) => {
    try {
        const sourceId = String(req.params.sourceId || '').trim();
        const targetId = String(req.body?.target_country_id || '').trim();
        const sourceObjectId = toObjectId(sourceId);
        const targetObjectId = toObjectId(targetId);
        if (!sourceObjectId || !targetObjectId) {
            return res.status(400).json({ message: '원본 또는 대상 국가 ID 형식이 올바르지 않습니다.' });
        }
        if (sourceObjectId.equals(targetObjectId)) {
            return res.status(400).json({ message: '같은 국가로는 대체할 수 없습니다.' });
        }

        const [sourceCountry, targetCountry] = await Promise.all([
            collections.countries.findOne({ _id: sourceObjectId }, { projection: { name: 1 } }),
            collections.countries.findOne({ _id: targetObjectId }, { projection: { name: 1 } })
        ]);
        if (!sourceCountry) return res.status(404).json({ message: '원본 국가를 찾을 수 없습니다.' });
        if (!targetCountry) return res.status(404).json({ message: '대상 국가를 찾을 수 없습니다.' });

        const sourceValues = countryIdQueryValues(sourceId);
        const [affected, affectedKingDocs] = await Promise.all([
            collections.castle.find({
                $or: [
                    { country_id: { $in: sourceValues } },
                    { 'history.country_id': { $in: sourceValues } }
                ]
            }, { projection: { country_id: 1, history: 1 } }).toArray(),
            collections.kings.find({
                $or: [
                    { country_id: { $in: sourceValues } },
                    { 'kings.country_id': { $in: sourceValues } },
                    { 'kings.source_country_id': { $in: sourceValues } },
                    { 'kings.career_history.country_id': { $in: sourceValues } },
                    { 'kings.career_history.source_country_id': { $in: sourceValues } }
                ]
            }).toArray()
        ]);

        let directReferences = 0;
        let historyReferences = 0;
        const referenceUpdatedAt = new Date();
        const operations = affected.map(castle => {
            const update = {};
            if (String(castle.country_id || '') === sourceId) {
                update.country_id = targetId;
                directReferences++;
            }
            if (Array.isArray(castle.history)) {
                let changed = false;
                const history = castle.history.map(record => {
                    if (!record || String(record.country_id || '') !== sourceId) return record;
                    changed = true;
                    historyReferences++;
                    return { ...record, country_id: targetId };
                });
                if (changed) update.history = history;
            }
            return Object.keys(update).length ? {
                updateOne: {
                    filter: { _id: castle._id },
                    update: {
                        $set: {
                            ...update,
                            updatedAt: referenceUpdatedAt,
                            lastModifiedBy: req.user.username
                        }
                    }
                }
            } : null;
        }).filter(Boolean);

        let movedFigures = 0;
        let figureCountryReferences = 0;
        let careerReferences = 0;
        const affectedFigureNames = new Set();
        const sourceKingDocs = affectedKingDocs.filter(doc => String(doc.country_id || '') === sourceId);
        const movedFigureRows = sourceKingDocs.flatMap(doc => Array.isArray(doc.kings) ? doc.kings : []);
        movedFigures = movedFigureRows.length;
        movedFigureRows.forEach(figure => {
            const name = String(figure?.name_ko || figure?.name || figure?.title || '').trim();
            if (name) affectedFigureNames.add(name);
        });
        const mapFigureCountryReferences = (figure) => {
            let changed = false;
            const mapped = { ...figure };
            if (String(mapped.country_id || '') === sourceId) {
                mapped.country_id = targetId;
                figureCountryReferences++;
                changed = true;
            }
            if (String(mapped.source_country_id || '') === sourceId) {
                mapped.source_country_id = targetId;
                figureCountryReferences++;
                changed = true;
            }
            if (Array.isArray(mapped.career_history)) {
                mapped.career_history = mapped.career_history.map(phase => {
                    if (!phase) return phase;
                    const next = { ...phase };
                    let phaseChanged = false;
                    if (String(next.country_id || '') === sourceId) {
                        next.country_id = targetId;
                        careerReferences++;
                        phaseChanged = true;
                    }
                    if (String(next.source_country_id || '') === sourceId) {
                        next.source_country_id = targetId;
                        careerReferences++;
                        phaseChanged = true;
                    }
                    if (phaseChanged) changed = true;
                    return phaseChanged ? next : phase;
                });
            }
            if (changed) {
                const name = String(mapped.name_ko || mapped.name || mapped.title || '').trim();
                if (name) affectedFigureNames.add(name);
            }
            return { figure: changed ? mapped : figure, changed };
        };

        // 먼저 실제 영향 건수를 센다. dry_run 요청은 어떤 데이터도 수정하지 않는다.
        const mappedKingDocs = affectedKingDocs.map(doc => {
            let changed = false;
            const mappedKings = (Array.isArray(doc.kings) ? doc.kings : []).map(figure => {
                const mapped = mapFigureCountryReferences(figure);
                if (mapped.changed) changed = true;
                return mapped.figure;
            });
            return { doc, mappedKings, changed };
        });
        const impactPayload = {
            affected_markers: operations.length,
            direct_references: directReferences,
            history_references: historyReferences,
            moved_figures: movedFigures,
            figure_country_references: figureCountryReferences,
            career_references: careerReferences,
            figure_names: [...affectedFigureNames].slice(0, 50)
        };
        if (req.body?.dry_run === true) {
            return res.json({ message: '국가 ID 대체 영향 범위', dry_run: true, ...impactPayload });
        }

        if (operations.length) {
            await collections.castle.bulkWrite(operations, { ordered: false });
            // 일괄 갱신도 일반 CRUD와 동일하게 브라우저 버전 검사와 서버 캐시에 반영한다.
            // 다음 /api/castle 요청은 MongoDB를 다시 읽으므로 기존 국가 ID가 남지 않는다.
            _castleCache = null;
            _castleCacheTime = 0;
            _castleLastModified = referenceUpdatedAt.getTime();
        }
        const sourceKingDocIds = new Set(sourceKingDocs.map(doc => String(doc._id)));
        const targetKingDoc = await collections.kings.findOne({ country_id: { $in: countryIdQueryValues(targetId) } });
        const targetMappedEntry = mappedKingDocs.find(entry => String(entry.doc._id) === String(targetKingDoc?._id));
        const targetExistingKings = targetMappedEntry
            ? targetMappedEntry.mappedKings
            : (Array.isArray(targetKingDoc?.kings) ? targetKingDoc.kings : []);
        const movedMappedKings = movedFigureRows.map(figure => {
            const mapped = mapFigureCountryReferences(figure).figure;
            // 국가별 인물 문서 자체가 이동하므로 명시 필드가 없던 인물도 새 소속 ID를 갖게 한다.
            return { ...mapped, source_country_id: targetId };
        });
        const existingFigureIds = new Set(targetExistingKings.map(figure => String(figure?._id || figure?.source_ref_id || '')));
        const mergedKings = targetExistingKings.concat(movedMappedKings.filter(figure => {
            const id = String(figure?._id || figure?.source_ref_id || '');
            if (!id || !existingFigureIds.has(id)) {
                if (id) existingFigureIds.add(id);
                return true;
            }
            return false;
        }));

        await collections.kings.updateOne(
            targetKingDoc ? { _id: targetKingDoc._id } : { country_id: targetObjectId },
            {
                $set: { kings: mergedKings, country_name: targetCountry.name || '', updatedAt: new Date() },
                $setOnInsert: { country_id: targetObjectId }
            },
            { upsert: true }
        );
        const otherKingUpdates = mappedKingDocs
            .filter(entry => !sourceKingDocIds.has(String(entry.doc._id)))
            .filter(entry => String(entry.doc._id) !== String(targetKingDoc?._id))
            .filter(entry => entry.changed)
            .map(entry => ({
                updateOne: {
                    filter: { _id: entry.doc._id },
                    update: { $set: { kings: entry.mappedKings, updatedAt: new Date() } }
                }
            }));
        if (otherKingUpdates.length) await collections.kings.bulkWrite(otherKingUpdates, { ordered: false });
        if (sourceKingDocs.length) {
            await collections.kings.deleteMany({ _id: { $in: sourceKingDocs.map(doc => doc._id) } });
        }
        if (movedFigureRows.length) {
            await Promise.all(movedFigureRows.map(figure => {
                const sourceRefId = String(figure?.source_ref_id || figure?._id || '');
                if (!sourceRefId) return null;
                const oldHeroId = kingHeroId(sourceId, sourceRefId);
                const newHeroId = kingHeroId(targetId, sourceRefId);
                return Promise.all([
                    collections.heroPositions.updateMany(
                        { hero_id: oldHeroId },
                        { $set: { hero_id: newHeroId, updatedAt: new Date() } }
                    ),
                    collections.heroComments.updateMany(
                        { hero_id: oldHeroId },
                        { $set: { hero_id: newHeroId } }
                    )
                ]);
            }).filter(Boolean));
        }
        invalidateHeroCaches();
        invalidateKingsListCache();
        logCRUD(
            'UPDATE',
            'CountryReferences',
            sourceCountry.name || sourceId,
            `→ ${targetCountry.name || targetId}; markers=${operations.length}, figures=${movedFigures}, direct=${directReferences}, history=${historyReferences}, careers=${careerReferences}`
        );
        res.json({
            message: '성·도시·인물 국가 ID 일괄 대체 성공',
            source_country_id: sourceId,
            target_country_id: targetId,
            ...impactPayload
        });
    } catch (error) {
        logCRUD('ERROR', 'CountryReferences', 'REPLACE', error.message);
        res.status(500).json({ message: '성·도시 국가 ID 일괄 대체 실패', error: error.message });
    }
});

// 🚩 [신규 추가] GET: 개별 국가 정보 조회
app.get('/api/countries/:name', async (req, res) => {
    try {
        const { name } = req.params;
        
        // 🚩 [수정] _id 또는 name으로 검색
        let query;
        const objectId = toObjectId(name);
        if (objectId) {
            query = { _id: objectId };
        } else {
            query = { name: decodeURIComponent(name) };
        }
        
        const country = await collections.countries.findOne(query);
        
        if (!country) {
            return res.status(404).json({ message: "국가를 찾을 수 없습니다." });
        }
        
        res.json(sanitizeCountryFlag(country));
    } catch (error) {
        console.error("Country 조회 중 오류:", error);
        res.status(500).json({ message: "Country 조회 실패", error: error.message });
    }
});

// PUT: 국가 정보 업데이트 (기존 국가 수정)
app.put('/api/countries/:name', verifyAdmin, async (req, res) => {
    try {
        const { name } = req.params; // 원본 국가 이름 또는 _id
        const updatedCountry = req.body;
        
        // 🚩 [추가] is_main_dynasty 필드가 boolean 타입인지 확인
        updatedCountry.is_main_dynasty = typeof updatedCountry.is_main_dynasty === 'boolean' ? updatedCountry.is_main_dynasty : false;
        // ✨ NEW: ethnicity 필드 추가
        updatedCountry.ethnicity = updatedCountry.ethnicity || null;
        // ✨ NEW: description 필드 추가
        updatedCountry.description = updatedCountry.description || null;
        updatedCountry.aliases = (Array.isArray(updatedCountry.aliases) ? updatedCountry.aliases : String(updatedCountry.aliases || '').split(/[,\n]/))
            .map(value => String(value).trim()).filter(Boolean);
        if (Object.prototype.hasOwnProperty.call(updatedCountry, 'history')) {
            updatedCountry.history = normalizeCountryHistory(updatedCountry.history);
        }
        if (Object.prototype.hasOwnProperty.call(updatedCountry, 'predecessor_relations')) {
            updatedCountry.predecessor_relations = normalizeCountryPredecessors(updatedCountry.predecessor_relations);
        }
        if (updatedCountry.flag === BLOCKED_FLAG_URL) updatedCountry.flag = null;
        
        // 🚩 [수정] _id 또는 name으로 검색 (이름 변경 시에도 안전)
        let query;
        const objectId = toObjectId(name);
        if (objectId) {
            query = { _id: objectId };
        } else {
            query = { name: decodeURIComponent(name) };
        }

        if (updatedCountry.predecessor_relations) {
            const predecessorIds = [...new Set(updatedCountry.predecessor_relations.map(relation => relation.predecessor_country_id))]
                .map(id => toObjectId(id));
            if (predecessorIds.some(id => !id)) {
                return res.status(400).json({ message: '연결 국가 ID 형식이 올바르지 않습니다.' });
            }
            if (objectId && predecessorIds.some(id => id.equals(objectId))) {
                return res.status(400).json({ message: '자기 자신을 관계 국가로 연결할 수 없습니다.' });
            }
            if (predecessorIds.length && await collections.countries.countDocuments({ _id: { $in: predecessorIds } }) !== predecessorIds.length) {
                return res.status(400).json({ message: '존재하지 않는 연결 국가가 포함되어 있습니다.' });
            }
            if (objectId && await countryPredecessorCycleExists(objectId, updatedCountry.predecessor_relations)) {
                return res.status(400).json({ message: '국가 계승 관계에 순환 연결이 생기므로 저장할 수 없습니다.' });
            }
        }
        
        // 업데이트할 데이터에서 _id 제거 (MongoDB는 _id 변경 불가)
        delete updatedCountry._id;
        
        const result = await collections.countries.updateOne(
            query,
            { $set: updatedCountry }
        );

        if (result.matchedCount === 0) {
            // 원본 이름이 바뀌었거나 찾을 수 없을 때
            return res.status(404).json({ message: `국가 '${name}'을(를) 찾을 수 없습니다.` });
        }

        invalidateHeroCaches();
        logCRUD('UPDATE', 'Country', name, `→ ${updatedCountry.name || name}`);
        res.json({ message: "Country 정보 업데이트 성공" });
    } catch (error) {
        logCRUD('ERROR', 'Country', 'PUT', error.message);
        res.status(500).json({ message: "Country 정보 업데이트 실패", error: error.message });
    }
});

// DELETE: 국가 정보 삭제
app.delete('/api/countries/:name', verifyAdmin, async (req, res) => {
    try {
        const { name } = req.params;

        // 🚩 [수정] _id 또는 name으로 검색
        let query;
        const objectId = toObjectId(name);
        if (objectId) {
            query = { _id: objectId };
        } else {
            query = { name: decodeURIComponent(name) };
        }

        const result = await collections.countries.deleteOne(query);

        if (result.deletedCount === 0) {
            return res.status(404).json({ message: "국가를 찾을 수 없습니다." });
        }

        res.json({ message: "Country 정보 삭제 성공" });
    } catch (error) {
        console.error("Country 정보 삭제 중 오류:", error);
        res.status(500).json({ message: "Country 정보 삭제 실패", error: error.message });
    }
});

// ----------------------------------------------------
// � NEWSLETTER (사관청 소식) API 엔드포인트
// ----------------------------------------------------

require('./lib/newsletterRoutes').registerNewsletterRoutes(app, { connectToDatabase, verifyToken, toObjectId });

// ----------------------------------------------------
// 📍 NEARBY API — 특정 좌표 반경 내 성/사료 검색
// ----------------------------------------------------
app.get('/api/nearby', async (req, res) => {
    try {
        const lat    = parseFloat(req.query.lat);
        const lng    = parseFloat(req.query.lng);
        const radius = parseFloat(req.query.radius) || 100; // km
        const type   = req.query.type || 'both';            // 'castle' | 'contrib' | 'both'
        const limit  = Math.min(parseInt(req.query.limit) || 50, 200);

        if (isNaN(lat) || isNaN(lng)) {
            return res.status(400).json({ error: 'lat, lng 파라미터가 필요합니다.' });
        }

        // Haversine 거리 계산 (km)
        const haversine = (lat1, lng1, lat2, lng2) => {
            const R = 6371;
            const dLat = (lat2 - lat1) * Math.PI / 180;
            const dLng = (lng2 - lng1) * Math.PI / 180;
            const a = Math.sin(dLat/2)**2 +
                      Math.cos(lat1 * Math.PI/180) * Math.cos(lat2 * Math.PI/180) *
                      Math.sin(dLng/2)**2;
            return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        };

        // 위/경도 bounding box 사전 필터 (radius km → 대략적 도(°) 변환)
        const latDelta = radius / 111;
        const lngDelta = radius / (111 * Math.cos(lat * Math.PI / 180));
        const bbox = {
            lat: { $gte: lat - latDelta, $lte: lat + latDelta },
            lng: { $gte: lng - lngDelta, $lte: lng + lngDelta }
        };

        let castleResults = [];
        let contribResults = [];

        // ── 성/유적 검색 ──────────────────────────────────────────
        if (type === 'castle' || type === 'both') {
            const docs = await collections.castle.find({
                ...bbox,
                $or: [{ deleted: { $exists: false } }, { deleted: false }]
            }, {
                projection: { name: 1, lat: 1, lng: 1, start_year: 1, end_year: 1,
                              built_year: 1, destroyed_year: 1, label_type: 1 }
            }).toArray();

            castleResults = docs
                .map(c => ({
                    ...c,
                    distanceKm: Math.round(haversine(lat, lng, c.lat, c.lng) * 10) / 10
                }))
                .filter(c => c.distanceKm <= radius)
                .sort((a, b) => a.distanceKm - b.distanceKm)
                .slice(0, limit);
        }

        // ── 사료(기여) 검색 ───────────────────────────────────────
        if (type === 'contrib' || type === 'both') {
            const docs = await collections.contributions.find({
                ...bbox,
                lat:      { $exists: true, $ne: null },
                lng:      { $exists: true, $ne: null },
                category: { $ne: 'historical_record' },
                status:   { $in: ['approved', 'pending', null, undefined] }
            }, {
                projection: { name: 1, lat: 1, lng: 1, category: 1,
                              start_year: 1, end_year: 1, year: 1, status: 1 }
            }).toArray();

            contribResults = docs
                .map(c => ({
                    ...c,
                    distanceKm: Math.round(haversine(lat, lng, c.lat, c.lng) * 10) / 10
                }))
                .filter(c => c.distanceKm <= radius)
                .sort((a, b) => a.distanceKm - b.distanceKm)
                .slice(0, limit);
        }

        res.json({ castles: castleResults, contributions: contribResults });
    } catch (err) {
        console.error('GET /api/nearby 오류:', err);
        res.status(500).json({ error: err.message });
    }
});

// ----------------------------------------------------
// �👑 KINGS (왕) API 엔드포인트 (수정된 로직)
// ----------------------------------------------------

// GET: 모든 왕 정보 반환 (변경 없음)
app.get('/api/kings', async (req, res) => {
     try {
        const now = Date.now();
        if (kingsListResponseCache && now - kingsListResponseCache.at < KINGS_LIST_CACHE_TTL_MS) {
            res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=600');
            res.set('X-Data-Cache', 'HIT');
            return res.json(kingsListResponseCache.data);
        }

        const [countries, kings] = await Promise.all([
            collections.countries.find({}, { projection: { _id: 1, name: 1, color: 1 } }).toArray(),
            collections.kings.find({}, { projection: { _id: 1, country_id: 1, country_name: 1, kings: 1 } }).toArray()
        ]);
        const countryMap = new Map(countries.map(c => [String(c._id), c]));
        const kingsByCountry = new Map();
        kings.forEach(doc => {
            const countryId = String(doc.country_id || '');
            if (!countryId) return;
            const country = countryMap.get(countryId) || null;
            if (!kingsByCountry.has(countryId)) {
                kingsByCountry.set(countryId, {
                    _id: doc._id,
                    country_id: doc.country_id,
                    country_name: doc.country_name || country?.name || '',
                    kings: []
                });
            }
            const target = kingsByCountry.get(countryId);
            const seenIds = new Set(target.kings.map(king => String(king._id || king.source_ref_id || '')));
            (Array.isArray(doc.kings) ? doc.kings : [])
                .filter(king => {
                    const type = normalizeKingHeroType(king);
                    return type === 'king' || type === 'emperor' || type === 'khan';
                })
                .forEach(king => {
                    const normalized = {
                        ...king,
                        ...normalizeKingSchema(king, country, countryId)
                    };
                    const identity = String(normalized._id || normalized.source_ref_id || '');
                    if (identity && seenIds.has(identity)) return;
                    if (identity) seenIds.add(identity);
                    target.kings.push(normalized);
                });
        });
        const payload = [...kingsByCountry.values()].map(item => ({
            ...item,
            kings: item.kings.sort(compareKingReignStart)
        }));
        kingsListResponseCache = { at: Date.now(), data: payload };
        res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=600');
        res.set('X-Data-Cache', 'MISS');
        res.json(payload);
     } catch (error) {
         res.status(500).json({ message: "Kings 조회 실패" });
     }
});

// POST: 왕 정보 추가 (countryName 대신 countryId 참조)
app.post('/api/kings', verifyAdmin, async (req, res) => {
    try {
        // 클라이언트에서 countryId를 받아 ObjectId로 변환합니다.
        const { countryId, ...newKing } = req.body;
        const _countryId = toObjectId(countryId); // ObjectId로 변환
        if (!_countryId) {
            return res.status(400).json({ message: "유효하지 않은 countryId 입니다." });
        }
        
        // 새로운 왕 레코드에 고유한 ObjectId를 할당합니다.
        const newKingWithId = { 
            _id: new ObjectId(), // 배열 내 객체에 새 _id 할당
            ...newKing 
        };
        
        // country_id를 기준으로 문서를 찾거나 새로 생성하고 kings 배열에 push합니다.
        const result = await collections.kings.updateOne(
            { country_id: _countryId }, // 🚨 country_id 필드로 변경
            { $push: { kings: newKingWithId } },
            { upsert: true } // 국가 문서가 없으면 새로 생성
        );

        if (result.modifiedCount === 0 && result.upsertedCount === 0) {
            throw new Error("국가 찾기/추가 실패");
        }
        invalidateHeroCaches();
        invalidateKingsListCache();
        
        res.status(201).json({ 
            message: "King 추가 성공", 
            id: newKingWithId._id.toString() 
        });
    } catch (error) {
        console.error("King 저장 중 오류:", error);
        res.status(500).json({ 
            message: "King 저장 실패", 
            error: error.message 
        });
    }
});

// 🚩 [신규 추가] GET: 개별 왕 정보 조회
app.get('/api/kings/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const objectId = toObjectId(id);
        
        if (!objectId) {
            return res.status(400).json({ message: "잘못된 ID 형식입니다." });
        }
        
        // 1) 최상위 문서 _id로 조회
        const countryDocs = await collections.countries.find({}, { projection: { _id: 1, name: 1, color: 1 } }).toArray();
        const countryMap = new Map(countryDocs.map(c => [String(c._id), c]));
        let doc = await collections.kings.findOne({ _id: objectId });
        if (doc) {
            return res.json({
                ...doc,
                kings: (Array.isArray(doc.kings) ? doc.kings : []).map(king => ({
                    ...king,
                    ...normalizeKingSchema(king, countryMap.get(String(doc.country_id || '')) || null, String(doc.country_id || ''))
                }))
            });
        }

        // 2) kings 배열 내 개별 왕 _id로 조회 → 해당 왕 객체만 반환
        doc = await collections.kings.findOne({ "kings._id": objectId });
        if (!doc) {
            return res.status(404).json({ message: "왕 정보를 찾을 수 없습니다." });
        }
        const king = doc.kings.find(k => k._id.toString() === id);
        if (!king) {
            return res.status(404).json({ message: "왕 정보를 찾을 수 없습니다." });
        }
        // 클라이언트 동기화에 필요한 country_id도 함께 반환
        return res.json({
            ...king,
            ...normalizeKingSchema(king, countryMap.get(String(doc.country_id || '')) || null, String(doc.country_id || '')),
            country_id: doc.country_id.toString()
        });
    } catch (error) {
        console.error("King 조회 중 오류:", error);
        res.status(500).json({ message: "King 조회 실패", error: error.message });
    }
});

        // PUT: 왕 정보 업데이트 (기존 로직 유지, ObjectId 사용)
app.put('/api/kings/:id', verifyAdmin, async (req, res) => {
// ... 기존 PUT 로직 유지 (kings 배열 내의 _id를 찾아 업데이트)
// 이 로직은 ObjectId를 참조하므로 큰 변경 없이 사용할 수 있습니다.
    try {
        const { id } = req.params; // 수정할 왕 레코드의 _id (문자열)
        const _id = toObjectId(id); 
        if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

        const dataToUpdate = req.body;
        // 클라이언트에서 보낸 countryId는 업데이트할 필드가 아니므로 제거
        delete dataToUpdate.countryId; 
        if (dataToUpdate._id) delete dataToUpdate._id; 

        // 동적으로 $set 연산자를 구성하여, 전송된 필드만 업데이트하고 _id를 보존합니다.
        const setOperators = {};
        for (const key in dataToUpdate) {
            // 예: "kings.$[kingElem].name": dataToUpdate.name 와 같이 설정
            setOperators[`kings.$[kingElem].${key}`] = dataToUpdate[key];
        }
        
        if (Object.keys(setOperators).length === 0) {
             return res.status(400).json({ message: "업데이트할 내용이 없습니다." });
        }

        // $set 연산과 arrayFilters를 사용하여 kings 배열 내의 특정 원소의 필드만 업데이트합니다.
        const result = await collections.kings.updateOne(
            { "kings._id": _id }, 
            { $set: setOperators }, 
            {
                arrayFilters: [ { "kingElem._id": _id } ] 
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ message: "해당 ID를 가진 왕 레코드를 찾을 수 없습니다." });
        }
        invalidateHeroCaches();
        invalidateKingsListCache();

        res.json({ message: "King 정보 업데이트 성공" });
    } catch (error) {
        console.error("King 정보 업데이트 중 오류:", error);
        res.status(500).json({ message: "King 정보 업데이트 실패", error: error.message });
    }
});

// DELETE: 왕 정보 삭제 (기존 로직 유지, ObjectId 사용)
app.delete('/api/kings/:id', verifyAdmin, async (req, res) => {
// ... 기존 DELETE 로직 유지 (kings 배열 내의 _id를 찾아 삭제)
    try {
        const { id } = req.params; // 삭제할 왕 레코드의 _id (문자열)
        const _id = toObjectId(id); 

        if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

        // 🎯 쿼리: kings 배열에 해당 _id를 가진 요소가 있는 문서를 찾습니다.
        const result = await collections.kings.updateOne(
            { "kings._id": _id }, 
            { $pull: { kings: { _id: _id } } }
        );
        
        if (result.modifiedCount === 0) {
             return res.status(404).json({ message: "해당 ID를 가진 왕 레코드를 찾을 수 없거나 이미 삭제되었습니다." });
        }
        invalidateHeroCaches();
        invalidateKingsListCache();

        res.json({ message: "King 정보 삭제 성공" });
    } catch (error) {
        console.error("King 정보 삭제 중 오류:", error);
        res.status(500).json({ message: "King 정보 삭제 실패", error: error.message });
    }
});
        // ----------------------------------------------------
        // 🕸️ HISTORICAL RELATIONS — 인물·장소·국가·사료 관계 그래프
        // ----------------------------------------------------
        const normalizeRelationEntity = (entity = {}) => ({
            type: String(entity.type || '').trim(),
            id: String(entity.id || '').trim(),
            label: String(entity.label || '').trim()
        });
        const relationKey = (subject, predicate, object, contextKey = '') =>
            `${subject.type}:${subject.id}|${predicate}|${object.type}:${object.id}|${contextKey}`;
        const upsertHistoricalRelation = async ({ subject, predicate, object, period = {}, context = {}, source = 'manual' }) => {
            subject = normalizeRelationEntity(subject);
            object = normalizeRelationEntity(object);
            predicate = String(predicate || 'related_to').trim();
            if (!subject.type || !subject.id || !object.type || !object.id) return null;
            const contextKey = String(context.key || context.castle_history_id || '');
            const key = relationKey(subject, predicate, object, contextKey);
            const now = new Date();
            await collections.historicalRelations.updateOne(
                { relation_key: key },
                { $set: { relation_key:key, subject, predicate, object, period, context, source, updatedAt: now }, $setOnInsert: { createdAt: now } },
                { upsert: true }
            );
            return key;
        };
        const syncExplicitRecordRelations = async (recordType, recordId, record = {}) => {
            const ownerType = recordType === 'source' ? 'source_record' : 'history_record';
            const owner = { type: ownerType, id: String(recordId), label: record.title || record.event_name || '' };
            const sourceKey = `${ownerType}:${owner.id}`;
            await collections.historicalRelations.deleteMany({ source_key: sourceKey });
            const text = JSON.stringify(record);
            const pattern = /\[\[(person|place|country):([^|\]]+)\|([^\]]+)\]\]/g;
            let match;
            const operations = [];
            while ((match = pattern.exec(text)) !== null) {
                const object = { type: match[1], id: match[2], label: match[3] };
                const key = relationKey(owner, 'mentions', object, sourceKey);
                operations.push(collections.historicalRelations.updateOne(
                    { relation_key: key },
                    { $set: {
                        relation_key: key, subject: owner, predicate: 'mentions', object,
                        period: { year: Number(record.year), month: Number(record.month) || 1 },
                        context: { key: sourceKey }, source: 'explicit_record_link', source_key: sourceKey, updatedAt: new Date()
                    }, $setOnInsert: { createdAt: new Date() } },
                    { upsert: true }
                ));
            }
            await Promise.all(operations);
        };
        const syncCastleHistoricalRelations = async (castle = {}, session) => {
            const castleId = String(castle._id || '');
            if (!castleId) return;
            const sourceKey = `castle:${castleId}`;
            await collections.historicalRelations.deleteMany({ source_key: sourceKey }, { session });
            const place = { type:'place', id:castleId, label:castle.name || '' };
            const operations = [];
            (Array.isArray(castle.history) ? castle.history : []).forEach((phase, phaseIndex) => {
                const phaseKey = `${sourceKey}:phase:${phase._id || phaseIndex}`;
                if (phase.country_id) {
                    const country = { type:'country', id:String(phase.country_id), label:phase.country_name || '' };
                    const key = relationKey(place, 'belonged_to', country, phaseKey);
                    operations.push({ updateOne:{ filter:{ relation_key:key }, update:{ $set:{
                        relation_key:key, subject:place, predicate:'belonged_to', object:country,
                        period:{ start_year:phase.start_year, start_month:phase.start_month || 1, end_year:phase.end_year, end_month:phase.end_month || 12 },
                        context:{ key:phaseKey, castle_history_id:String(phase._id || '') }, source:'castle_history', source_key:sourceKey, updatedAt:new Date()
                    }, $setOnInsert:{ createdAt:new Date() } }, upsert:true } });
                }
                (Array.isArray(phase.linked_records) ? phase.linked_records : []).forEach(linked => {
                    if (!linked?.id) return;
                    const documentEntity = { type:linked.type === 'source' ? 'source_record' : 'history_record', id:String(linked.id), label:linked.title || '' };
                    const key = relationKey(place, 'documented_in', documentEntity, phaseKey);
                    operations.push({ updateOne:{ filter:{ relation_key:key }, update:{ $set:{
                        relation_key:key, subject:place, predicate:'documented_in', object:documentEntity,
                        period:{ start_year:phase.start_year, start_month:phase.start_month || 1, end_year:phase.end_year, end_month:phase.end_month || 12 },
                        context:{ key:phaseKey, castle_history_id:String(phase._id || '') }, source:'castle_history_link', source_key:sourceKey, updatedAt:new Date()
                    }, $setOnInsert:{ createdAt:new Date() } }, upsert:true } });
                });
            });
            if (operations.length) await collections.historicalRelations.bulkWrite(operations, { ordered:true, session });
        };

        app.get('/api/historical-relations', async (req, res) => {
            try {
                const entityType = String(req.query.entityType || '').trim();
                const entityIds = String(req.query.entityId || '').split(',').map(value => value.trim()).filter(Boolean).slice(0, 50);
                if (!entityType || !entityIds.length) return res.status(400).json({ message:'entityType과 entityId가 필요합니다.' });
                const storedRelations = await collections.historicalRelations.find({ $or:[
                    { 'subject.type':entityType, 'subject.id':{ $in:entityIds } },
                    { 'object.type':entityType, 'object.id':{ $in:entityIds } }
                ] }).sort({ 'period.start_year':1, 'period.year':1 }).limit(500).toArray();
                let relations = storedRelations;
                if (entityType === 'person') {
                    const rawNames = Array.isArray(req.query.name) ? req.query.name : [req.query.name];
                    const names = [...new Set(rawNames.flatMap(value => String(value || '').split(/[\n,]/))
                        .map(value => value.trim()).filter(value => value.length >= 2 && value.length <= 30))]
                        .sort((a, b) => b.length - a.length).slice(0, 30);
                    if (names.length) {
                        const escapedNames = names.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                        const containsName = { $regex:escapedNames.join('|'), $options:'i' };
                        const [historyMatches, sourceMatches] = await Promise.all([
                            collections.history.find({ $or:[
                                { event_name:containsName }, { comment:containsName },
                                { 'records.korean.source':containsName }, { 'records.korean.content':containsName },
                                { 'records.chinese.source':containsName }, { 'records.chinese.content':containsName },
                                { 'records.foreign.source':containsName }, { 'records.foreign.content':containsName },
                                { 'records.true_history.content':containsName }
                            ] }, { projection:{ event_name:1, year:1, month:1 } }).limit(300).toArray(),
                            collections.sourceRecords.find({ $or:[
                                { title:containsName }, { content:containsName }, { source:containsName }
                            ] }, { projection:{ title:1, year:1, month:1, link_exclusions:1 } }).limit(300).toArray()
                        ]);
                        const startYear = Number(req.query.startYear);
                        const endYear = Number(req.query.endYear);
                        const yearIsActive = record => {
                            const recordYear = Number(record.year);
                            if (!Number.isFinite(recordYear)) return true;
                            if (Number.isFinite(startYear) && recordYear < startYear) return false;
                            if (Number.isFinite(endYear) && recordYear > endYear) return false;
                            return true;
                        };
                        const targetPerson = { type:'person', id:entityIds[0], label:names[0] || '' };
                        const automaticRelations = [
                            ...historyMatches.filter(yearIsActive).map(record => ({
                                relation_key:`auto:history_record:${record._id}|person:${entityIds[0]}`,
                                subject:{ type:'history_record', id:String(record._id), label:record.event_name || '역사 기록' },
                                predicate:'mentions', object:targetPerson,
                                period:{ year:Number(record.year), month:Number(record.month) || 1 }, source:'automatic_name_match'
                            })),
                            ...sourceMatches.filter(yearIsActive).filter(record => !(Array.isArray(record.link_exclusions) && record.link_exclusions.some(key =>
                                entityIds.some(id => String(key).startsWith(`person:${id}:`))
                            ))).map(record => ({
                                relation_key:`auto:source_record:${record._id}|person:${entityIds[0]}`,
                                subject:{ type:'source_record', id:String(record._id), label:record.title || '원전 사료' },
                                predicate:'mentions', object:targetPerson,
                                period:{ year:Number(record.year), month:Number(record.month) || 1 }, source:'automatic_name_match'
                            }))
                        ];
                        const seenDocuments = new Set();
                        relations = [...storedRelations, ...automaticRelations].filter(relation => {
                            const document = [relation.subject, relation.object].find(entity => entity?.type === 'history_record' || entity?.type === 'source_record');
                            if (!document) return true;
                            const key = `${document.type}:${document.id}`;
                            if (seenDocuments.has(key)) return false;
                            seenDocuments.add(key);
                            return true;
                        }).sort((a, b) => Number(a.period?.year ?? a.period?.start_year ?? Infinity) - Number(b.period?.year ?? b.period?.start_year ?? Infinity));
                    }
                }
                res.set('Cache-Control', 'no-store');
                res.json(relations);
            } catch (error) {
                res.status(500).json({ message:'역사 관계 조회 실패', error:error.message });
            }
        });

        app.post('/api/historical-relations', verifyAdmin, async (req, res) => {
            try {
                const key = await upsertHistoricalRelation({ ...req.body, source:'manual' });
                if (!key) return res.status(400).json({ message:'올바른 관계 주체와 대상이 필요합니다.' });
                const relation = await collections.historicalRelations.findOne({ relation_key:key });
                res.status(201).json({ relation });
            } catch (error) {
                res.status(500).json({ message:'역사 관계 저장 실패', error:error.message });
            }
        });

        app.post('/api/historical-relations/rebuild', verifyAdmin, async (req, res) => {
            try {
                await collections.historicalRelations.createIndex({ relation_key:1 }, { unique:true });
                await collections.historicalRelations.createIndex({ 'subject.type':1, 'subject.id':1 });
                await collections.historicalRelations.createIndex({ 'object.type':1, 'object.id':1 });
                let castleCount = 0;
                let recordCount = 0;
                for await (const castle of collections.castle.find({ 'history.0':{ $exists:true } })) {
                    await syncCastleHistoricalRelations(castle);
                    castleCount++;
                }
                for await (const record of collections.history.find({})) {
                    await syncExplicitRecordRelations('history', record._id, record);
                    recordCount++;
                }
                for await (const record of collections.sourceRecords.find({})) {
                    await syncExplicitRecordRelations('source', record._id, record);
                    recordCount++;
                }
                const relationCount = await collections.historicalRelations.countDocuments({});
                res.json({ message:'역사 관계 재구축 완료', castleCount, recordCount, relationCount });
            } catch (error) {
                res.status(500).json({ message:'역사 관계 재구축 실패', error:error.message });
            }
        });

        app.delete('/api/historical-relations/:id', verifyAdmin, async (req, res) => {
            try {
                const _id = toObjectId(req.params.id);
                if (!_id) return res.status(400).json({ message:'잘못된 ID입니다.' });
                const result = await collections.historicalRelations.deleteOne({ _id });
                res.json({ deleted:result.deletedCount === 1 });
            } catch (error) {
                res.status(500).json({ message:'역사 관계 삭제 실패', error:error.message });
            }
        });

        // ----------------------------------------------------
        // 📜 HISTORY (역사) API 엔드포인트
        // ----------------------------------------------------
        app.get('/api/history', async (req, res) => {
             // 임시로 기본 성공 응답을 가정합니다.
             try {
                const history = await collections.history.find({}).toArray();
                res.json(history);
             } catch (error) {
                 res.status(500).json({ message: "History 조회 실패" });
             }
        });

        // GET: 연도별 역사기록 조회 (공개, 패널용)
        app.get('/api/history-by-year', async (req, res) => {
            try {
                const { year } = req.query;
                if (year === undefined) return res.status(400).json({ message: "year 파라미터 필요" });
                const y = parseInt(year);
                const records = await collections.history
                    .find({ year: y })
                    .sort({ month: 1 })
                    .limit(200)
                    .toArray();
                res.set('Cache-Control', 'public, max-age=300'); // 5분 캐시
                res.json(records);
            } catch (error) {
                res.status(500).json({ message: "History 조회 실패", error: error.message });
            }
        });

        // 역사기록 패널의 연구 기록·원전 사료별 사관 댓글
        app.get('/api/history-comments/counts', async (req, res) => {
            try {
                // 초기 버전과 운영 데이터에 record_id가 ObjectId/문자열로 섞여 있을 수 있다.
                // 문자열로 정규화해 목록 API와 동일한 기사를 확실히 집계한다.
                const parseIds = value => String(value || '')
                    .split(',')
                    .map(id => id.trim())
                    .filter(id => ObjectId.isValid(id))
                    .slice(0, 200);
                const historyIds = parseIds(req.query.historyIds);
                const sourceIds = parseIds(req.query.sourceIds);
                const conditions = [];
                if (historyIds.length) conditions.push({
                    record_type:'history',
                    $expr:{ $in:[{ $toString:'$record_id' }, historyIds] }
                });
                if (sourceIds.length) conditions.push({
                    record_type:'source',
                    $expr:{ $in:[{ $toString:'$record_id' }, sourceIds] }
                });
                if (!conditions.length) return res.json({ history:{}, source:{} });
                const rows = await collections.historyComments.aggregate([
                    { $match: { $or:conditions } },
                    { $group: { _id:{ type:'$record_type', id:{ $toString:'$record_id' } }, count:{ $sum:1 } } }
                ]).toArray();
                const counts = { history:{}, source:{} };
                rows.forEach(row => {
                    if (counts[row._id.type]) counts[row._id.type][String(row._id.id)] = row.count;
                });
                res.set('Cache-Control', 'no-store');
                res.json(counts);
            } catch (error) {
                res.status(500).json({ message:'댓글 수 조회 실패', error:error.message });
            }
        });

        app.get('/api/history-comments', async (req, res) => {
            try {
                const recordType = String(req.query.recordType || '');
                const recordId = toObjectId(req.query.recordId);
                if (!['history', 'source'].includes(recordType) || !recordId) {
                    return res.status(400).json({ message: '올바르지 않은 기사 정보입니다.' });
                }
                const user = getOptionalAuthUser(req);
                const isAdmin = user?.role === 'admin' || user?.role === 'superuser';
                const userId = String(user?.userId || user?.id || user?._id || '');
                const comments = await collections.historyComments
                    .find({ record_type: recordType, record_id: recordId })
                    .sort({ created_at: 1 })
                    .limit(200)
                    .toArray();
                res.json(comments.map(comment => ({
                    _id: comment._id,
                    author: comment.author,
                    author_position: comment.author_position || '',
                    text: comment.text,
                    created_at: comment.created_at,
                    can_delete: Boolean(isAdmin || (userId && userId === String(comment.author_id || '')))
                })));
            } catch (error) {
                res.status(500).json({ message: '댓글 조회 실패', error: error.message });
            }
        });

        app.post('/api/history-comments', verifyToken, async (req, res) => {
            try {
                if (req.user?.isGuest) return res.status(403).json({ message: '게스트 계정은 댓글을 작성할 수 없습니다.' });
                const recordType = String(req.body?.recordType || '');
                const recordId = toObjectId(req.body?.recordId);
                const text = String(req.body?.text || '').trim();
                if (!['history', 'source'].includes(recordType) || !recordId) {
                    return res.status(400).json({ message: '올바르지 않은 기사 정보입니다.' });
                }
                if (!text) return res.status(400).json({ message: '댓글 내용을 입력하세요.' });
                if (text.length > 500) return res.status(400).json({ message: '댓글은 500자까지 작성할 수 있습니다.' });
                const targetCollection = recordType === 'history' ? collections.history : collections.sourceRecords;
                const target = await targetCollection.findOne({ _id: recordId }, { projection: {
                    event_name:1, title:1, author_id:1, userId:1, createdBy:1, author:1, username:1, created_by:1
                } });
                if (!target) return res.status(404).json({ message: '기사를 찾을 수 없습니다.' });
                const comment = {
                    record_type: recordType,
                    record_id: recordId,
                    author: req.user.username,
                    author_id: String(req.user.userId || req.user.id || req.user._id || ''),
                    author_position: req.user.position || '',
                    text,
                    created_at: new Date()
                };
                const result = await collections.historyComments.insertOne(comment);
                await notifyHistorianMentions(collections, text, comment.author_id, comment.author, 'history-comment', target.event_name || target.title || '역사 기록');
                await logActivity('comment', req.user.username, req.user.position || '', target.event_name || target.title || '역사 기록', { record_type: recordType, record_id: String(recordId) }, req.user.userId);

                // 마커 의견과 공통 규칙: 30자 이상, 하루 합산 5회, 자기 기록 제외 시 +1P
                let pointAwarded = false;
                try {
                    const userId = String(req.user.userId || req.user.id || req.user._id || '');
                    const userObjectId = toObjectId(userId);
                    const targetOwnerId = String(target.author_id || target.userId || '');
                    const targetOwnerName = String(target.author || target.username || target.created_by || target.createdBy || '');
                    const isOwnRecord = (targetOwnerId && targetOwnerId === userId)
                        || (targetOwnerName && targetOwnerName === String(req.user.username || ''));
                    if (text.length >= RANK_CONFIG.limits.commentMinLength && !isOwnRecord && userObjectId) {
                        const todayStart = new Date();
                        todayStart.setHours(0, 0, 0, 0);
                        const authorIds = [userId, userObjectId];
                        const [markerScoreCount, historyScoreCount] = await Promise.all([
                            collections.markerComments.countDocuments({
                                author_id:{ $in:authorIds }, created_at:{ $gte:todayStart }, scored:true
                            }),
                            collections.historyComments.countDocuments({
                                author_id:{ $in:authorIds }, created_at:{ $gte:todayStart }, scored:true,
                                _id:{ $ne:result.insertedId }
                            })
                        ]);
                        if (markerScoreCount + historyScoreCount < RANK_CONFIG.limits.dailyComments) {
                            await collections.users.updateOne(
                                { _id:userObjectId },
                                { $inc:{ commentScore:RANK_CONFIG.scoreWeights.commentCount } }
                            );
                            await collections.historyComments.updateOne(
                                { _id:result.insertedId },
                                { $set:{ scored:true } }
                            );
                            pointAwarded = true;
                        }
                    }
                } catch (_) { /* 점수 처리 실패가 의견 등록을 막지 않도록 한다. */ }

                res.status(201).json({ ...comment, _id: result.insertedId, can_delete: true, pointAwarded });
            } catch (error) {
                res.status(500).json({ message: '댓글 등록 실패', error: error.message });
            }
        });

        app.delete('/api/history-comments/:commentId', verifyToken, async (req, res) => {
            try {
                const commentId = toObjectId(req.params.commentId);
                if (!commentId) return res.status(400).json({ message: '올바르지 않은 댓글 ID입니다.' });
                const comment = await collections.historyComments.findOne({ _id: commentId });
                if (!comment) return res.status(404).json({ message: '댓글을 찾을 수 없습니다.' });
                const userId = String(req.user.userId || req.user.id || req.user._id || '');
                const isAdmin = req.user.role === 'admin' || req.user.role === 'superuser';
                if (!isAdmin && (!userId || userId !== String(comment.author_id || ''))) {
                    return res.status(403).json({ message: '삭제 권한이 없습니다.' });
                }
                await collections.historyComments.deleteOne({ _id: commentId });
                res.json({ message: '댓글을 삭제했습니다.' });
            } catch (error) {
                res.status(500).json({ message: '댓글 삭제 실패', error: error.message });
            }
        });

        app.get('/api/history/search/sources', async (req, res) => {
            try {
                res.set('Cache-Control', 'private, max-age=30');
                res.json(await listHistorySources(collections));
            } catch (error) { res.status(500).json({ message: '사료 목록 조회 실패' }); }
        });

        // GET: 역사 기록 키워드 검색
        app.get('/api/history/search', async (req, res) => {
            try {
                // 패널의 사료·연도 필터는 키워드 없이도 전체 결과를 페이지로 탐색한다.
                if (req.query.paged === '1') {
                    res.set('Cache-Control', 'no-store');
                    return res.json(await searchHistoryRecords(collections, req.query));
                }
                const searchStartedAt = Date.now();
                const { q, limit: limitParam, type } = req.query;
                if (!q || q.trim().length < 1) return res.json([]);
                const keyword = q.trim();
                const maxResults = Math.min(parseInt(limitParam) || 30, 100);
                // 연도 내림차순으로 maxResults만 바로 자르면 고려사처럼 후대 기록이
                // 많은 사료가 결과를 독점해 삼국사기 등 앞 시대 사료가 사라진다.
                // 먼저 넉넉한 후보를 가져온 뒤 사서 계열별로 균형 있게 추린다.
                const candidateLimit = Math.min(Math.max(maxResults * 5, 150), 500);
                const escapedKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                // MongoDB text 검색은 한국어 조사·한자·부분 문자열에 약하다. 관리자 편집 검색은
                // 전체 1천 건 미만 규모이므로 모든 실제 입력 필드를 정규식으로 확실하게 찾는다.
                const contains = { $regex: escapedKeyword, $options: 'i' };
                const historyQuery = { $or: [
                    { event_name: contains }, { comment: contains },
                    { 'records.korean.source': contains }, { 'records.korean.content': contains },
                    { 'records.chinese.source': contains }, { 'records.chinese.content': contains },
                    { 'records.foreign.source': contains }, { 'records.foreign.content': contains },
                    { 'records.true_history.content': contains }
                ]};
                const sourceQuery = { $or: [
                    { title: contains }, { content: contains }, { source: contains }
                ]};

                // 두 컬렉션 동시 검색
                const [historyResults, sourceResults] = await Promise.all([
                    collections.history.find(historyQuery, {
                        // 목록에서는 대용량 원문을 보내지 않는다. 미리보기 클릭 시 단건 API로 조회한다.
                        projection: {
                            event_name: 1, year: 1, month: 1, comment: 1,
                            'records.korean.source': 1,
                            'records.chinese.source': 1,
                            'records.foreign.source': 1
                        }
                    }).sort({ year: -1, month: -1 }).limit(candidateLimit).toArray(),

                    collections.sourceRecords.find(sourceQuery, {
                        projection: { title: 1, source: 1, year: 1, month: 1 }
                    }).sort({ year: -1, month: -1 }).limit(candidateLimit).toArray(),
                ]);

                // 결과 병합
                const merged = [
                    ...historyResults.map(h => {
                        const { records, ...summary } = h;
                        return {
                            ...summary,
                            source: records?.korean?.source || records?.chinese?.source || records?.foreign?.source || '',
                            type: 'history'
                        };
                    }),
                    ...sourceResults.map(s => ({
                        _id: s._id,
                        event_name: s.title,
                        year: s.year,
                        month: s.month,
                        source: s.source,
                        content_preview: '',
                        type: 'source'
                    }))
                ];
                const eligible = type === 'history' ? merged.filter(item => item.type === 'history') : merged;
                const sourceFamily = item => {
                    const source = String(item.source || '').replace(/[《》『』\s]/g, '');
                    if (/삼국사기|三國史記/.test(source)) return '삼국사기';
                    if (/삼국유사|三國遺事/.test(source)) return '삼국유사';
                    if (/고려사절요|高麗史節要/.test(source)) return '고려사절요';
                    if (/고려사|高麗史/.test(source)) return '고려사';
                    return source.replace(/[（(].*$/, '') || (item.type === 'history' ? '연구 기록' : '기타 사료');
                };
                const groups = new Map();
                eligible.forEach(item => {
                    const family = sourceFamily(item);
                    if (!groups.has(family)) groups.set(family, []);
                    groups.get(family).push(item);
                });
                const payload = [];
                if (groups.size) {
                    const quota = Math.max(1, Math.floor(maxResults / groups.size));
                    groups.forEach(items => payload.push(...items.splice(0, quota)));
                    // 소규모 사료의 몫을 먼저 보장한 뒤 남은 자리는 각 사료에서
                    // 한 건씩 순환하며 채워 특정 시대가 다시 독점하지 않게 한다.
                    const remainingGroups = [...groups.values()];
                    while (payload.length < maxResults && remainingGroups.some(items => items.length)) {
                        remainingGroups.forEach(items => {
                            if (payload.length < maxResults && items.length) payload.push(items.shift());
                        });
                    }
                }
                res.set('Cache-Control', 'private, max-age=30');
                const elapsed = Date.now() - searchStartedAt;
                if (elapsed > 500) console.warn(`[history/search] 느린 검색 ${elapsed}ms q="${keyword}" results=${payload.length}`);
                res.json(payload);
            } catch (error) {
                res.status(500).json({ message: "역사 기록 검색 실패", error: error.message });
            }
        });

        // GET: 특정 history 기록 단건 조회
        app.get('/api/history/:id', async (req, res) => {
            try {
                const _id = toObjectId(req.params.id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const record = await collections.history.findOne({ _id });
                if (!record) return res.status(404).json({ message: "기록을 찾을 수 없습니다." });
                res.json(record);
            } catch (error) {
                res.status(500).json({ message: "History 단건 조회 실패", error: error.message });
            }
        });

        // POST: 새 역사 기록 추가
        app.post('/api/history', verifyAdmin, async (req, res) => {
            try {
                const newHistory = req.body;
                if (newHistory._id) delete newHistory._id;
                // 🚩 [추가] 이벤트 발생 플래그가 boolean 타입인지 확인
                newHistory.create_event = typeof newHistory.create_event === 'boolean' ? newHistory.create_event : false;
                newHistory.createdAt = new Date();
                newHistory.updatedAt = new Date();

                const result = await collections.history.insertOne(newHistory);
                const insertedHistory = await collections.history.findOne({ _id: result.insertedId });
                await syncExplicitRecordRelations('history', result.insertedId, insertedHistory);
                res.status(201).json({ message: "History 추가 성공", id: result.insertedId.toString(), history: insertedHistory });
            } catch (error) {
                console.error("History 추가 중 오류:", error);
                res.status(500).json({ message: "History 추가 실패", error: error.message });
            }
        });

        // PUT: 역사 기록 업데이트
        app.put('/api/history/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const updatedHistory = req.body;
                if (updatedHistory._id) delete updatedHistory._id;
                // 🚩 [추가] 이벤트 발생 플래그가 boolean 타입인지 확인
                updatedHistory.create_event = typeof updatedHistory.create_event === 'boolean' ? updatedHistory.create_event : false;
                updatedHistory.updatedAt = new Date();

                const result = await collections.history.updateOne(
                    { _id: _id },
                    { $set: updatedHistory }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "역사 기록을 찾을 수 없습니다." });
                }

                const savedHistory = await collections.history.findOne({ _id });
                await syncExplicitRecordRelations('history', _id, savedHistory);
                res.json({ message: "History 정보 업데이트 성공", history: savedHistory });
            } catch (error) {
                console.error("History 정보 업데이트 중 오류:", error);
                res.status(500).json({ message: "History 정보 업데이트 실패", error: error.message });
            }
        });

        // DELETE: 역사 기록 삭제
        app.delete('/api/history/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const result = await collections.history.deleteOne({ _id: _id });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: "역사 기록을 찾을 수 없습니다." });
                }

                res.json({ message: "History 정보 삭제 성공" });
            } catch (error) {
                console.error("History 정보 삭제 중 오류:", error);
                res.status(500).json({ message: "History 정보 삭제 실패", error: error.message });
            }
        });

        // ----------------------------------------------------
        // 🎉 EVENTS API 엔드포인트 (NEW)
        // ----------------------------------------------------

        // GET: 모든 이벤트 조회
        app.get('/api/events', async (req, res) => {
            try {
                const events = await collections.events.find({}).sort({ year: 1, month: 1 }).toArray();

                // 🚩 [추가] history_id가 있고 lat/lng가 없는 이벤트에 castle 좌표 자동 join
                const needsCoords = events.filter(ev => ev.history_id && (ev.lat == null || ev.lng == null));
                if (needsCoords.length > 0) {
                    const { ObjectId } = require('mongodb');
                    const ids = needsCoords.map(ev => {
                        try { return new ObjectId(ev.history_id); } catch(e) { return null; }
                    }).filter(Boolean);
                    if (ids.length > 0) {
                        const castleMap = new Map();
                        const castleDocs = await collections.castle.find(
                            { _id: { $in: ids } },
                            { projection: { _id: 1, lat: 1, lng: 1, name: 1 } }
                        ).toArray();
                        castleDocs.forEach(c => castleMap.set(c._id.toString(), c));
                        events.forEach(ev => {
                            if (ev.history_id && (ev.lat == null || ev.lng == null)) {
                                const c = castleMap.get(ev.history_id);
                                if (c && c.lat != null && c.lng != null) {
                                    ev.lat = c.lat;
                                    ev.lng = c.lng;
                                    ev._castle_name = c.name || null;
                                }
                            }
                        });
                    }
                }

                res.json(events);
            } catch (error) {
                console.error("Events 조회 중 오류:", error);
                res.status(500).json({ message: "Events 조회 실패", error: error.message });
            }
        });

        // POST: 새 이벤트 추가
        app.post('/api/events', verifyAdmin, async (req, res) => {
            try {
                const newEvent = req.body;
                if (newEvent._id) delete newEvent._id;
                const result = await collections.events.insertOne(newEvent);
                res.status(201).json({ message: "Event 추가 성공", id: result.insertedId.toString() });
            } catch (error) {
                console.error("Event 추가 중 오류:", error);
                res.status(500).json({ message: "Event 추가 실패", error: error.message });
            }
        });

        // 🚩 [신규 추가] GET: 개별 이벤트 정보 조회
        app.get('/api/events/:id', async (req, res) => {
            try {
                const { id } = req.params;
                const objectId = toObjectId(id);
                
                if (!objectId) {
                    return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                }
                
                const event = await collections.events.findOne({ _id: objectId });
                
                if (!event) {
                    return res.status(404).json({ message: "이벤트를 찾을 수 없습니다." });
                }

                // 🚩 [추가] history_id가 있고 lat/lng가 없으면 castle 좌표 join (전체 조회와 동일)
                if (event.history_id && (event.lat == null || event.lng == null)) {
                    try {
                        const { ObjectId } = require('mongodb');
                        const castleId = new ObjectId(event.history_id);
                        const castle = await collections.castle.findOne(
                            { _id: castleId },
                            { projection: { _id: 1, lat: 1, lng: 1, name: 1 } }
                        );
                        if (castle && castle.lat != null && castle.lng != null) {
                            event.lat = castle.lat;
                            event.lng = castle.lng;
                            event._castle_name = castle.name || null;
                        }
                    } catch(e) { /* ObjectId 변환 실패 무시 */ }
                }
                
                res.json(event);
            } catch (error) {
                console.error("Event 조회 중 오류:", error);
                res.status(500).json({ message: "Event 조회 실패", error: error.message });
            }
        });

        // PUT: 이벤트 정보 업데이트
        app.put('/api/events/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const updatedEvent = req.body;
                if (updatedEvent._id) delete updatedEvent._id;

                // 🚩 null 값 필드는 $unset, 나머지는 $set으로 처리 (lat/lng/history_id 덮어쓰기 방지)
                const setFields = {};
                const unsetFields = {};
                for (const [key, val] of Object.entries(updatedEvent)) {
                    if (val === null || val === undefined) {
                        unsetFields[key] = '';
                    } else {
                        setFields[key] = val;
                    }
                }
                const updateOp = {};
                if (Object.keys(setFields).length > 0) updateOp.$set = setFields;
                if (Object.keys(unsetFields).length > 0) updateOp.$unset = unsetFields;

                const result = await collections.events.updateOne({ _id: _id }, updateOp);
                if (result.matchedCount === 0) return res.status(404).json({ message: "이벤트를 찾을 수 없습니다." });
                res.json({ message: "Event 정보 업데이트 성공" });
            } catch (error) {
                console.error("Event 정보 업데이트 중 오류:", error);
                res.status(500).json({ message: "Event 정보 업데이트 실패", error: error.message });
            }
        });

        // DELETE: 이벤트 정보 삭제
        app.delete('/api/events/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const result = await collections.events.deleteOne({ _id: _id });
                if (result.deletedCount === 0) return res.status(404).json({ message: "이벤트를 찾을 수 없습니다." });
                res.json({ message: "Event 정보 삭제 성공" });
            } catch (error) {
                console.error("Event 정보 삭제 중 오류:", error);
                res.status(500).json({ message: "Event 정보 삭제 실패", error: error.message });
            }
        });

        // ----------------------------------------------------
        // 📜 SOURCE RECORDS API 엔드포인트 (사료 원전 기록)
        // ----------------------------------------------------

        const translationService = createTranslationService({
            collections, toObjectId, getMongoClient, ranks:RANK_CONFIG,
            invalidate:() => invalidateTranslationRankings()
        });
        app.post('/api/translation-proposals', verifyToken, async (req, res) => {
            try { res.status(201).json(await translationService.submit(req.user, req.body)); }
            catch (error) { res.status(error.status || 500).json({ message:error.message }); }
        });
        app.put('/api/translation-proposals/:id', verifyToken, async (req, res) => {
            try { res.json(await translationService.edit(req.params.id, req.user, req.body)); }
            catch (error) { res.status(error.status || 500).json({ message:error.message }); }
        });
        app.get('/api/translation-proposals/counts', async (req, res) => {
            try {
                res.set('Cache-Control', 'no-store');
                res.json(await translationService.counts(req.query));
            } catch (error) { res.status(error.status || 500).json({ message:error.message }); }
        });
        app.get('/api/translation-proposals', async (req, res) => {
            try {
                const { targetType, targetId } = req.query;
                if (!['source', 'history'].includes(targetType) || !toObjectId(targetId)) {
                    return res.status(400).json({ message:'기록 유형 또는 ID를 확인해 주세요.' });
                }
                const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
                const query = { category:TRANSLATION_CATEGORY, targetType, targetId };
                const [proposals, total, pending] = await Promise.all([
                    collections.contributions.find(query, { projection:{
                        userId:1, username:1, content:1, evidence:1, status:1, createdAt:1, updatedAt:1, revision:1, revisionOf:1,
                        reviewComment:1, rejectComment:1, approverUsername:1, approvedAt:1
                    } }).sort({ createdAt:-1, _id:-1 }).skip(offset).limit(20).toArray(),
                    collections.contributions.countDocuments(query),
                    collections.contributions.countDocuments({ ...query, status:{ $in:['pending', 'reviewed'] } })
                ]);
                res.set('Cache-Control', 'no-store');
                res.json({ proposals, total, pending, offset, limit:20 });
            } catch (error) { res.status(500).json({ message:'번역 제안 조회 실패' }); }
        });

        app.get('/api/translation-proposals/:id', verifyToken, async (req, res) => {
            try { res.json(await translationService.getOwn(req.params.id, req.user)); }
            catch (error) { res.status(error.status || 500).json({ message:error.message }); }
        });

        // GET: 연도 범위로 사료 기록 조회 (인증 불필요 - 공개 데이터)
        app.get('/api/source-records', async (req, res) => {
            try {
                const { year, yearFrom, yearTo, source, limit } = req.query;
                const query = {};
                if (year !== undefined) {
                    query.year = parseInt(year);
                } else if (yearFrom !== undefined || yearTo !== undefined) {
                    query.year = {};
                    if (yearFrom !== undefined) query.year.$gte = parseInt(yearFrom);
                    if (yearTo !== undefined) query.year.$lte = parseInt(yearTo);
                }
                if (source) query.source = { $regex: source, $options: 'i' };
                const lim = limit ? Math.min(parseInt(limit), 500) : 100;
                const records = await collections.sourceRecords
                    .find(query)
                    .sort({ year: 1, month: 1 })
                    .limit(lim)
                    .toArray();
                res.set('Cache-Control', 'public, max-age=300'); // 5분 캐시
                res.json(records);
            } catch (error) {
                console.error("Source records 조회 중 오류:", error);
                res.status(500).json({ message: "Source records 조회 실패", error: error.message });
            }
        });

        // GET: source_records의 연도 목록 (중복 제거, 이전/다음 탐색용)
        app.get('/api/source-records/years', async (req, res) => {
            try {
                const years = await collections.sourceRecords.distinct('year');
                years.sort((a, b) => a - b);
                res.json(years);
            } catch (error) {
                console.error("Source records 연도 목록 조회 오류:", error);
                res.status(500).json({ message: "Source records 연도 목록 조회 실패", error: error.message });
            }
        });

        // GET: source_records 단건 조회 — 연결된 장소/인물에서 정확한 사료로 이동할 때 사용
        app.get('/api/source-records/:id', async (req, res) => {
            try {
                const _id = toObjectId(req.params.id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const record = await collections.sourceRecords.findOne({ _id });
                if (!record) return res.status(404).json({ message: "사료 기록을 찾을 수 없습니다." });
                res.set('Cache-Control', 'no-store');
                res.json(record);
            } catch (error) {
                res.status(500).json({ message: "사료 기록 조회 실패", error:error.message });
            }
        });

        // DELETE: source_records 단건 삭제 (관리자 전용)
        app.delete('/api/source-records/:id', verifyAdmin, async (req, res) => {
            try {
                const _id = toObjectId(req.params.id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const result = await collections.sourceRecords.deleteOne({ _id });
                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: "사료 기록을 찾을 수 없습니다." });
                }
                res.json({ message: "사료 기록 삭제 성공" });
            } catch (error) {
                console.error("Source records 삭제 오류:", error);
                res.status(500).json({ message: "사료 기록 삭제 실패", error: error.message });
            }
        });

        // POST: source_records 추가 (관리자 전용)
        app.post('/api/source-records', verifyAdmin, async (req, res) => {
            try {
                const data = req.body;
                if (data._id) delete data._id;
                const result = await collections.sourceRecords.insertOne(data);
                const sourceRecord = await collections.sourceRecords.findOne({ _id:result.insertedId });
                await syncExplicitRecordRelations('source', result.insertedId, sourceRecord);
                res.status(201).json({ id: result.insertedId });
            } catch (error) {
                console.error("Source records 추가 오류:", error);
                res.status(500).json({ message: "사료 기록 추가 실패", error: error.message });
            }
        });

        // PUT: source_records 수정 (관리자 전용)
        app.put('/api/source-records/:id', verifyAdmin, async (req, res) => {
            try {
                const _id = toObjectId(req.params.id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const data = req.body;
                if (data._id) delete data._id;
                data.updatedAt = new Date();
                const result = await collections.sourceRecords.updateOne({ _id }, { $set: data });
                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "사료 기록을 찾을 수 없습니다." });
                }
                const sourceRecord = await collections.sourceRecords.findOne({ _id });
                await syncExplicitRecordRelations('source', _id, sourceRecord);
                res.set('Cache-Control', 'no-store');
                res.json({ message: "사료 기록 수정 성공", sourceRecord });
            } catch (error) {
                console.error("Source records 수정 오류:", error);
                res.status(500).json({ message: "사료 기록 수정 실패", error: error.message });
            }
        });

        // ----------------------------------------------------
        // 🗺️ DRAWINGS API 엔드포인트 (NEW)
        // ----------------------------------------------------

        // GET: 모든 그리기 정보 조회
        app.get('/api/drawings', async (req, res) => {
            try {
                const drawings = await collections.drawings.find({}).toArray();
                res.json(drawings);
            } catch (error) {
                console.error("Drawings 조회 중 오류:", error);
                res.status(500).json({ message: "Drawings 조회 실패", error: error.message });
            }
        });

        // POST: 새 그리기 정보 추가
        app.post('/api/drawings', verifyAdmin, async (req, res) => {
            try {
                const newDrawing = req.body;newDrawing._editRevision=0;delete newDrawing._expectedRevision;
                if (newDrawing._id) delete newDrawing._id;
                const result = await collections.drawings.insertOne(newDrawing);
                res.status(201).json({ message: "Drawing 추가 성공", id: result.insertedId.toString() });
            } catch (error) {
                console.error("Drawing 추가 중 오류:", error);
                res.status(500).json({ message: "Drawing 추가 실패", error: error.message });
            }
        });

        // 🚩 [신규 추가] GET: 개별 그리기 정보 조회
        app.get('/api/drawings/:id', async (req, res) => {
            try {
                const { id } = req.params;
                const objectId = toObjectId(id);
                
                if (!objectId) {
                    return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                }
                
                const drawing = await collections.drawings.findOne({ _id: objectId });
                
                if (!drawing) {
                    return res.status(404).json({ message: "그리기 정보를 찾을 수 없습니다." });
                }
                
                res.json(drawing);
            } catch (error) {
                console.error("Drawing 조회 중 오류:", error);
                res.status(500).json({ message: "Drawing 조회 실패", error: error.message });
            }
        });

        // PUT: 그리기 정보 업데이트
        app.put('/api/drawings/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const updatedDrawing = req.body;
                if (updatedDrawing._id) delete updatedDrawing._id;

                const saved=await mapEditHistory.update([{kind:'drawing',id,expected:expectedRevision(req),update:{$set:updatedDrawing}}],req.user);
                const result={matchedCount:1};
                setEditVersion(res,saved.documents[0].document);
                if (result.matchedCount === 0) return res.status(404).json({ message: "그리기 정보를 찾을 수 없습니다." });
                res.json({ message: "Drawing 정보 업데이트 성공",drawing:saved.documents[0].document });
            } catch (error) {
                console.error("Drawing 정보 업데이트 중 오류:", error);
                res.status(error.status||500).json({ message:error.status?error.message:"Drawing 정보 업데이트 실패",code:error.code,error:error.message });
            }
        });

        // DELETE: 그리기 정보 삭제
        app.delete('/api/drawings/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const result = await collections.drawings.deleteOne({ _id: _id });
                if (result.deletedCount === 0) return res.status(404).json({ message: "그리기 정보를 찾을 수 없습니다." });
                res.json({ message: "Drawing 정보 삭제 성공" });
            } catch (error) {
                console.error("Drawing 정보 삭제 중 오류:", error);
                res.status(500).json({ message: "Drawing 정보 삭제 실패", error: error.message });
            }
        });

        // GET: Territory Tiles (Topojson compressed + tile-based) - Optimized
        app.get('/api/territory-tiles', async (req, res) => {
            try {
                const { minLat, maxLat, minLng, maxLng } = req.query;
                
                let query = {};
                
                if (minLat && maxLat && minLng && maxLng) {
                    const bounds = {
                        minLat: parseFloat(minLat),
                        maxLat: parseFloat(maxLat),
                        minLng: parseFloat(minLng),
                        maxLng: parseFloat(maxLng)
                    };
                    
                    query = {
                        $and: [
                            { "bounds.maxLat": { $gte: bounds.minLat } },
                            { "bounds.minLat": { $lte: bounds.maxLat } },
                            { "bounds.maxLng": { $gte: bounds.minLng } },
                            { "bounds.minLng": { $lte: bounds.maxLng } }
                        ]
                    };
                }
                
                console.log(`🗺️ Territory Tiles query start... (bounds: ${minLat ? 'O' : 'X'})`);
                const startTime = Date.now();
                
                const tiles = await collections.territory_tiles.find(query).toArray();
                
                const elapsed = Date.now() - startTime;
                const totalSize = tiles.reduce((sum, t) => sum + (t.compressed_size || 0), 0);
                console.log(`🗺️ Territory Tiles complete: ${tiles.length} tiles, ${(totalSize/1024).toFixed(2)}KB (${elapsed}ms)`);
                
                res.json(tiles);
            } catch (error) {
                console.error("Territory Tiles error:", error);
                res.status(500).json({ message: "Territory Tiles failed", error: error.message });
            }
        });

        // � [추가] ----------------------------------------------------
        // 🗺️ TERRITORIES API 엔드포인트 (행정구역 영토 폴리곤)
        // ----------------------------------------------------
        
        // 🚀 [최적화] 서버 메모리 캐시 - MongoDB Atlas 네트워크 지연 해결
        let territoriesCache = null;
        let territoriesCacheTime = null;
        let powerRegionGeometryCache = null;
        const CACHE_TTL = 30 * 60 * 1000; // 30분 캐시

        // GET: 영토 폴리곤 조회 (뷰포트 bounds 필터링 지원)
        // 🗺️ [공개 API] Territories 조회 - 인증 불필요 (공개 데이터)
        // National-power analysis needs every region, but not editing precision. Geometry is
        // built from the map tile export; Mongo only supplies small, current statistic fields.
        app.get('/api/power-regions', async (req,res) => {
            try {
                if(!powerRegionGeometryCache)powerRegionGeometryCache=JSON.parse(fs.readFileSync(path.join(__dirname,'public','power-regions.json'),'utf8'));
                const projection={_id:1,name:1,name_ko:1,country:1,'properties.country_id':1,bbox:1,level:1,
                    population_series:1,population_source:1,population_method:1,population_confidence:1,modern_population:1,population_scale:1,population_overrides:1,population_revision:1,production_series:1,
                    productivity_coefficient:1,training_coefficient:1,logistics_coefficient:1,defense_coefficient:1};
                const metadata=await collections.territories.find({hidden:{$ne:true}}).project(projection).toArray();
                const byId=new Map(metadata.map(t=>[String(t._id),t]));
                const output=powerRegionGeometryCache.flatMap(boundary=>{
                    const t=byId.get(String(boundary._id));if(!t)return [];
                    return [withResidentPopulation({...boundary,name:t.name||boundary.name,name_ko:t.name_ko||boundary.name_ko,country:t.country??boundary.country,
                        properties:{country_id:t.properties?.country_id||null},bbox:t.bbox||boundary.bbox,level:t.level||boundary.level,
                        population_series:t.population_series,population_source:t.population_source,population_method:t.population_method,population_confidence:t.population_confidence,modern_population:t.modern_population,population_scale:t.population_scale,
                        population_overrides:t.population_overrides,population_revision:t.population_revision||0,production_series:t.production_series,
                        productivity_coefficient:t.productivity_coefficient,training_coefficient:t.training_coefficient,logistics_coefficient:t.logistics_coefficient,defense_coefficient:t.defense_coefficient})];
                });
                res.set('Cache-Control','private, max-age=300').json(output);
            }catch(error){console.error('국력 영토 조회 실패:',error);res.status(500).json({message:'국력 계산용 영토 조회 실패'});}
        });

        app.get('/api/territories', async (req, res) => {
            try {
                const { minLat, maxLat, minLng, maxLng, lightweight, nocache, include_hidden } = req.query;
                
                // 🚀 캐시 사용 (bounds 없고, lightweight 아니고, nocache 아닌 경우)
                const useCache = !minLat && !lightweight && nocache !== 'true' && include_hidden !== 'true';
                
                if (useCache && territoriesCache && territoriesCacheTime) {
                    const cacheAge = Date.now() - territoriesCacheTime;
                    if (cacheAge < CACHE_TTL) {
                        console.log(`🚀 Territories 캐시 사용 (${(cacheAge/1000).toFixed(0)}초 전 데이터, ${territoriesCache.length}개)`);
                        return res.json(territoriesCache);
                    }
                }
                
                let query = {};
                
                // 숨김 처리된 영토 제외 (include_hidden=true 파라미터 없는 경우)
                if (include_hidden !== 'true') {
                    query.hidden = { $ne: true };
                }

                // 🚩 bounds 파라미터가 있으면 지리적 범위로 필터링
                if (minLat && maxLat && minLng && maxLng) {
                    const bounds = {
                        minLat: parseFloat(minLat),
                        maxLat: parseFloat(maxLat),
                        minLng: parseFloat(minLng),
                        maxLng: parseFloat(maxLng)
                    };
                    
                    query = {
                        $or: [
                            { "bbox": { $exists: false } },
                            {
                                $and: [
                                    { "bbox.maxLat": { $gte: bounds.minLat } },
                                    { "bbox.minLat": { $lte: bounds.maxLat } },
                                    { "bbox.maxLng": { $gte: bounds.minLng } },
                                    { "bbox.minLng": { $lte: bounds.maxLng } }
                                ]
                            }
                        ]
                    };
                }
                
                console.log(`🗺️ Territories 쿼리 시작... (bounds: ${minLat ? 'O' : 'X'}, lightweight: ${lightweight || 'X'})`);
                const startTime = Date.now();

                // ─── 서버 측 Douglas-Peucker 좌표 단순화 ───────────────────
                // tolerance=0.001 ≈ ~100m 정밀도 (지도 뷰에 충분)
                function dpSimplify(points, tolerance) {
                    if (points.length <= 2) return points;
                    const sq = t => t * t;
                    function sqSegDist(p, p1, p2) {
                        let x = p1[0], y = p1[1], dx = p2[0] - x, dy = p2[1] - y;
                        if (dx !== 0 || dy !== 0) {
                            const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (sq(dx) + sq(dy));
                            if (t > 1) { x = p2[0]; y = p2[1]; }
                            else if (t > 0) { x += dx * t; y += dy * t; }
                        }
                        return sq(p[0] - x) + sq(p[1] - y);
                    }
                    const sqTol = sq(tolerance);
                    let maxSqDist = 0, idx = 0;
                    for (let i = 1; i < points.length - 1; i++) {
                        const d = sqSegDist(points[i], points[0], points[points.length - 1]);
                        if (d > maxSqDist) { maxSqDist = d; idx = i; }
                    }
                    if (maxSqDist > sqTol) {
                        const l = dpSimplify(points.slice(0, idx + 1), tolerance);
                        const r = dpSimplify(points.slice(idx), tolerance);
                        return l.slice(0, -1).concat(r);
                    }
                    return [points[0], points[points.length - 1]];
                }
                function simplifyCoords(coords, tol) {
                    if (!Array.isArray(coords)) return coords;
                    if (typeof coords[0] === 'number') return coords; // single point
                    if (typeof coords[0][0] === 'number') return dpSimplify(coords, tol); // ring
                    return coords.map(c => simplifyCoords(c, tol)); // Polygon/MultiPolygon
                }
                function truncCoords(coords) {
                    if (!Array.isArray(coords)) return coords;
                    if (typeof coords[0] === 'number') {
                        return [Math.round(coords[0] * 10000) / 10000,
                                Math.round(coords[1] * 10000) / 10000];
                    }
                    return coords.map(truncCoords);
                }
                const SIMPLIFY_TOL = 0.001; // ~100m — 지도 표시에 충분
                // ──────────────────────────────────────────────────────────────

                // lightweight 모드: geometry 제외, 메타데이터만
                if (lightweight === 'true') {
                    const territories = await collections.territories.find(query).project({
                        _id: 1, name: 1, name_ko: 1, name_en: 1, name_type: 1,
                        bbox: 1, start: 1, start_year: 1, end: 1, end_year: 1, level: 1, type: 1,
                        hidden: 1, osm_id: 1, code: 1
                    }).toArray();
                    const elapsed = Date.now() - startTime;
                    console.log(`🗺️ Territories(lightweight) 완료: ${territories.length}개 (${elapsed}ms)`);
                    return res.json(territories);
                }

                // 🚀 Streaming cursor — toArray() 대신 cursor로 순회해 메모리 절감
                const result = [];
                const cursor = collections.territories.find(query).batchSize(10);
                for await (const t of cursor) {
                    // geometry 좌표 단순화 + 정밀도 축소
                    const geomCoords = t.geometry?.coordinates || t.coordinates;
                    const geomType  = t.geometry?.type || t.type;
                    const simplified = geomCoords
                        ? truncCoords(simplifyCoords(geomCoords, SIMPLIFY_TOL))
                        : geomCoords;

                    // ObjectId → hex string
                    const country = (t.country && typeof t.country === 'object' && t.country._id === undefined)
                        ? String(t.country) : t.country;
                    const props = t.properties ? { ...t.properties } : t.properties;
                    if (props?.country_id && typeof props.country_id === 'object') {
                        props.country_id = String(props.country_id);
                    }

                    result.push({
                        _id: t._id,
                        name: t.name,
                        name_ko: t.name_ko,
                        name_en: t.name_en,
                        name_type: t.name_type,
                        type: geomType,
                        coordinates: simplified,
                        bbox: t.bbox,
                        level: t.level,
                        country,
                        properties: props,
                        population_series: t.population_series,
                        population_source: t.population_source,
                        modern_population: t.modern_population,
                        population_scale: t.population_scale,
                        population_overrides: t.population_overrides,
                        population_revision: t.population_revision || 0,
                        production_series: t.production_series,
                        productivity_coefficient: t.productivity_coefficient,
                        training_coefficient: t.training_coefficient,
                        logistics_coefficient: t.logistics_coefficient,
                        defense_coefficient: t.defense_coefficient,
                        osm_id: t.osm_id,
                        start: t.start || t.start_year,
                        end: t.end || t.end_year
                    });
                }

                const elapsed = Date.now() - startTime;
                const sizeMB = (JSON.stringify(result).length / 1024 / 1024).toFixed(2);
                console.log(`🗺️ Territories 조회 완료: ${result.length}개 (${elapsed}ms, ${sizeMB}MB)`);

                // 🚀 캐시 저장 (bounds 없는 전체 조회인 경우만)
                if (useCache) {
                    territoriesCache = result;
                    territoriesCacheTime = Date.now();
                    console.log(`💾 Territories 캐시 저장됨 (${result.length}개)`);
                }

                res.json(result);
            } catch (error) {
                console.error("Territories 조회 중 오류:", error);
                res.status(500).json({ message: "Territories 조회 실패", error: error.message });
            }
        });

        // POST: 새 영토 폴리곤 추가 (배치 import 지원) - 자동 검증 및 필드 추가
        app.post('/api/territories', verifyAdmin, async (req, res) => {
            try {
                const newTerritories = Array.isArray(req.body) ? req.body : [req.body];
                
                console.log(`📍 Territory 추가 요청: ${newTerritories.length}개`);
                
                // 각 영토 데이터 검증 및 보완
                const processedTerritories = newTerritories.map((territory, index) => {
                    // _id 필드 제거
                    if (territory._id) delete territory._id;
                    territory._editRevision = 0;
                    delete territory._expectedRevision;
                    
                    // 1. 필수 필드 검증
                    if (!territory.name) {
                        throw new Error(`Territory ${index}: name 필드가 필요합니다`);
                    }
                    if (!territory.geometry || !territory.geometry.coordinates) {
                        throw new Error(`Territory ${index} (${territory.name}): geometry.coordinates가 필요합니다`);
                    }
                    
                    // 2. bbox 자동 계산 (없으면)
                    if (!territory.bbox) {
                        console.log(`  🔧 ${territory.name}: bbox 자동 계산 중...`);
                        territory.bbox = calculateBBoxFromGeometry(territory.geometry);
                    }
                    
                    // 2-1. GeoJSON 링 자동 닫기 (첫 좌표 ≠ 마지막 좌표인 경우 보정)
                    const closeRings = (coords, depth) => {
                        if (depth === 0) {
                            // 개별 링: Array of [lng, lat]
                            if (coords.length >= 3) {
                                const first = coords[0];
                                const last  = coords[coords.length - 1];
                                if (first[0] !== last[0] || first[1] !== last[1]) {
                                    coords.push([...first]);
                                }
                            }
                        } else {
                            coords.forEach(c => closeRings(c, depth - 1));
                        }
                    };
                    const gtype = territory.geometry.type;
                    if (gtype === 'Polygon') {
                        closeRings(territory.geometry.coordinates, 1);
                    } else if (gtype === 'MultiPolygon') {
                        closeRings(territory.geometry.coordinates, 2);
                    }
                    
                    // 3. 시간 필드 자동 설정 (없으면)
                    if (territory.start_year === undefined) {
                        territory.start_year = territory.start || -3000;
                    }
                    if (territory.end_year === undefined) {
                        territory.end_year = territory.end || 3000;
                    }
                    if (territory.start === undefined) {
                        territory.start = territory.start_year;
                    }
                    if (territory.end === undefined) {
                        territory.end = territory.end_year;
                    }
                    
                    // 4. 기본 타입 설정
                    if (!territory.type) {
                        territory.type = 'admin_area';
                    }
                    if (!territory.admin_level) {
                        territory.admin_level = 2;
                    }
                    
                    console.log(`  ✓ ${territory.name}: 검증 완료 (bbox: ${territory.bbox ? 'O' : 'X'}, time: ${territory.start_year}~${territory.end_year})`);
                    
                    return territory;
                });
                
                const result = await collections.territories.insertMany(processedTerritories);
                
                console.log(`✅ Territory 추가 완료: ${result.insertedCount}개`);
                
                res.status(201).json({ 
                    message: "Territory 추가 성공", 
                    count: result.insertedCount,
                    ids: Object.values(result.insertedIds).map(id => id.toString()),
                    insertedId: result.insertedIds[0] // 단일 추가 시 호환성
                });
                
                // 🚀 캐시 무효화 + 즉시 증분 타일 재빌드 (백그라운드)
                territoriesCache = null;
                territoriesCacheTime = null;
                const newIds = new Set(Object.values(result.insertedIds).map(id => id.toString()));
                for (const id of newIds) _dirtyTerritoryIds.add(id);
                _territoryDirty = true;
                console.log('🗑️ Territories 캐시 무효화됨 (POST)');
                rebuildTerritoryTilesIncremental('영토 추가', newIds).catch(e =>
                    console.error('❌ [즉시 타일 재빌드 실패]', e.message));
            } catch (error) {
                console.error("Territory 추가 중 오류:", error);
                if (error?.code === 11000) {
                    const duplicateOsmId = error?.keyValue?.osm_id
                        || (Array.isArray(req.body) ? req.body : [req.body]).find(item => item?.osm_id)?.osm_id;
                    let existing = null;
                    if (duplicateOsmId) {
                        try {
                            existing = await collections.territories.findOne(
                                { osm_id: duplicateOsmId },
                                { projection: { _id: 1, name: 1, name_ko: 1, name_en: 1, osm_id: 1, type: 1, admin_level: 1 } }
                            );
                        } catch (lookupError) {
                            console.warn('중복 Territory 기존 문서 조회 실패:', lookupError.message);
                        }
                    }
                    return res.status(409).json({
                        message: duplicateOsmId
                            ? `OSM ${duplicateOsmId}은(는) 이미 등록된 영토입니다.`
                            : '동일한 고유값을 가진 영토가 이미 등록되어 있습니다.',
                        code: 'DUPLICATE_TERRITORY',
                        field: error?.keyPattern ? Object.keys(error.keyPattern)[0] : null,
                        existing: existing ? {
                            _id: existing._id.toString(),
                            name: existing.name,
                            name_ko: existing.name_ko,
                            name_en: existing.name_en,
                            osm_id: existing.osm_id,
                            type: existing.type,
                            admin_level: existing.admin_level
                        } : null
                    });
                }
                res.status(500).json({ message: "Territory 추가 실패", error: error.message });
            }
        });

        // POST: 영역 교차 검색 (bbox 기반) - territory_manager에서 사용
        app.post('/api/territories/intersect', verifyAdmin, async (req, res) => {
            try {
                const { bbox, point, include_geometry, limit, exclude_id, level, year, snap_tolerance } = req.body;
                if (!bbox || bbox.minLat === undefined || bbox.maxLat === undefined || bbox.minLng === undefined || bbox.maxLng === undefined) {
                    return res.status(400).json({ message: "bbox (minLat, maxLat, minLng, maxLng) 필드가 필요합니다." });
                }
                if (point && (!Number.isFinite(Number(point.lng)) || !Number.isFinite(Number(point.lat)))) {
                    return res.status(400).json({ message: 'point 좌표가 올바르지 않습니다.' });
                }

                console.log(`🔎 영역 교차 검색: lat ${bbox.minLat}~${bbox.maxLat}, lng ${bbox.minLng}~${bbox.maxLng}`);

                // bbox가 겹치는 영토 검색 (두 사각형이 겹치는 조건)
                const query = {
                    'bbox.minLat': { $lte: bbox.maxLat },
                    'bbox.maxLat': { $gte: bbox.minLat },
                    'bbox.minLng': { $lte: bbox.maxLng },
                    'bbox.maxLng': { $gte: bbox.minLng },
                    hidden: { $ne: true }
                };
                if (exclude_id) {
                    const excludedObjectId = toObjectId(exclude_id);
                    if (excludedObjectId) query._id = { $ne: excludedObjectId };
                }
                if (level) query.level = String(level);
                if (Number.isFinite(Number(year))) {
                    const y = Number(year);
                    query.$and = [
                        { $or: [{ start_year: { $exists: false } }, { start_year: null }, { start_year: { $lte: y } }] },
                        { $or: [{ end_year: { $exists: false } }, { end_year: null }, { end_year: { $gte: y } }] }
                    ];
                }

                const projection = {
                        _id: 1,
                        name: 1,
                        name_ko: 1,
                        name_en: 1,
                        type: 1,
                        start_year: 1,
                        end_year: 1,
                        osm_id: 1,
                        admin_level: 1,
                        country: 1,
                        level: 1,
                        bbox: 1
                };
                if (include_geometry === true || point) {
                    projection.geometry = 1;
                    projection.coordinates = 1; // 구형 type+coordinates 문서도 스냅 대상으로 지원
                }
                const resultLimit = Math.min(200, Math.max(1, Number(limit) || 100));
                // For point lookups, bbox is only a coarse prefilter. Limiting before
                // point-in-polygon can discard the polygon actually under the click.
                let territories = await (point
                    ? collections.territories.find(query, { projection }).toArray()
                    : collections.territories.find(query, { projection }).limit(resultLimit).toArray());
                if (point) {
                    const { geometryContainsPoint } = require('./lib/territoryPointContainment');
                    const lng = Number(point.lng), lat = Number(point.lat);
                    territories = territories.filter(territory => {
                        const geometry = territory.geometry || (territory.type && territory.coordinates
                            ? { type: territory.type, coordinates: territory.coordinates } : null);
                        return geometryContainsPoint(geometry, lng, lat);
                    }).slice(0, resultLimit);
                    if (include_geometry !== true) territories = territories.map(({ geometry, coordinates, ...territory }) => territory);
                }
                if (include_geometry === true) {
                    const tolerance = Math.min(0.01, Math.max(0.0002, Number(snap_tolerance) || 0.0015));
                    territories = territories.map(territory => {
                        const rawGeometry = territory.geometry
                            || (territory.type && territory.coordinates
                                ? { type: territory.type, coordinates: territory.coordinates } : null);
                        return {
                            ...territory,
                            geometry: rawGeometry ? _simplifyGeometry(rawGeometry, tolerance) : null,
                            coordinates: undefined,
                            snap_simplified: true
                        };
                    });
                }

                console.log(`✅ 교차 검색 결과: ${territories.length}개`);
                res.json({ territories });
            } catch (error) {
                console.error("영역 교차 검색 중 오류:", error);
                res.status(500).json({ message: "영역 교차 검색 실패", error: error.message });
            }
        });

        // 고정 경로를 /:id보다 먼저 등록해야 shared-boundaries가 ID로 해석되지 않는다.
        app.get('/api/territories/shared-boundaries', verifyAdmin, async (req, res) => {
            try {
                const territoryId = toObjectId(req.query.territoryId);
                if (!territoryId) return res.status(400).json({ message: '영토 ID가 올바르지 않습니다.' });
                const boundaryCollection = collections.territories.s.db.collection('territory_shared_boundaries');
                // 한 영토에 직접 연결된 그룹뿐 아니라, 그 이웃이 참여한 그룹까지
                // 모두 불러와야 다음 저장 때 연결된 경계의 버전/좌표가 누락되지 않는다.
                const memberIds = new Set([String(territoryId)]);
                const groupsById = new Map();
                let frontier = [String(territoryId)];
                while (frontier.length) {
                    const groups = await boundaryCollection.find({ memberIds: { $in: frontier } })
                        .project({ memberIds: 1, lines: 1, version: 1, updatedAt: 1 }).limit(26).toArray();
                    const next = [];
                    for (const group of groups) {
                        groupsById.set(String(group._id), group);
                        for (const id of group.memberIds || []) {
                            if (!memberIds.has(id)) { memberIds.add(id); next.push(id); }
                        }
                    }
                    if (memberIds.size > 25 || groupsById.size > 25 || groups.length > 25) {
                        return res.status(409).json({ message: '연결된 공유 경계 그룹이 한 번에 편집할 수 있는 25개 영토/그룹을 초과합니다.' });
                    }
                    frontier = next;
                }
                res.json([...groupsById.values()].map(group => ({ ...group, _id: String(group._id) })));
            } catch (error) {
                res.status(500).json({ message: '공유 경계 조회 실패', error: error.message });
            }
        });

        // 추가/제외 결과만 계산한다. 실제 DB/타일 변경은 기존 경계 저장에서 수행한다.
        app.post('/api/territories/geometry-preview', verifyAdmin, polygonPreviewHandler);

        // GET: 영토 단건 조회 (full geometry 포함)
        app.get('/api/territories/:id', async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const territory = await collections.territories.findOne({ _id });
                if (!territory) return res.status(404).json({ message: "영토 정보를 찾을 수 없습니다." });
                res.json(territory);
            } catch (error) {
                console.error("영토 단건 조회 중 오류:", error);
                res.status(500).json({ message: "영토 조회 실패", error: error.message });
            }
        });

        // POST: 기존 영토 폴리곤 복제 (OSM/code 고유 식별자는 복사하지 않음)
        app.post('/api/territories/:id/clone', verifyAdmin, async (req, res) => {
            try {
                const _id = toObjectId(req.params.id);
                if (!_id) return res.status(400).json({ message: '잘못된 ID 형식입니다.' });
                const source = await collections.territories.findOne({ _id });
                if (!source) return res.status(404).json({ message: '복사할 영토를 찾을 수 없습니다.' });

                const clone = { ...source, _editRevision: 0 };
                delete clone._expectedRevision;
                delete clone._id;
                delete clone.osm_id;
                delete clone.code;
                delete clone.createdAt;
                delete clone.updatedAt;
                const suffix = ' (복사본)';
                clone.name = `${source.name || source.name_en || source.name_ko || 'Territory'}${suffix}`;
                if (source.name_en) clone.name_en = `${source.name_en}${suffix}`;
                if (source.name_ko) clone.name_ko = `${source.name_ko}${suffix}`;
                clone.cloned_from = source._id.toString();
                clone.created_at = new Date();

                const result = await collections.territories.insertOne(clone);
                const created = { ...clone, _id: result.insertedId.toString() };
                territoriesCache = null;
                territoriesCacheTime = null;
                _dirtyTerritoryIds.add(created._id);
                _territoryDirty = true;
                console.log(`📄 Territory 복사 완료: ${source._id} → ${created._id}`);
                res.status(201).json({ message: '영토 폴리곤 복사 완료', territory: created });
            } catch (error) {
                console.error('Territory 복사 중 오류:', error);
                res.status(500).json({ message: '영토 폴리곤 복사 실패', error: error.message });
            }
        });

        app.delete('/api/territories/shared-boundaries', verifyAdmin, async (req, res) => {
            try {
                const territoryId = toObjectId(req.query.territoryId);
                if (!territoryId) return res.status(400).json({ message: '영토 ID가 올바르지 않습니다.' });
                const result = await collections.territories.s.db.collection('territory_shared_boundaries')
                    .deleteMany({ memberIds: String(territoryId) });
                res.json({ message: `공유 경계 연결 ${result.deletedCount}개를 해제했습니다. 영토 도형은 변경하지 않았습니다.`, deletedCount: result.deletedCount });
            } catch (error) {
                res.status(500).json({ message: '공유 경계 연결 해제 실패', error: error.message });
            }
        });

        // PUT: 영토 폴리곤 업데이트
        app.put('/api/territories/shared-boundary', verifyAdmin, async (req, res) => {
            try {
                const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
                if (updates.length < 2 || updates.length > 25) return res.status(400).json({ message: '공유 경계 저장에는 서로 다른 영토 2~25개가 필요합니다.' });
                if (updates.some(update => _geometryHasSelfIntersection(update.geometry))) return res.status(400).json({ message: '자기교차가 포함된 영토는 저장할 수 없습니다.' });
                const ids = new Set();
                const operations = updates.map(update => {
                    const _id = toObjectId(update.id);
                    if (!_id || !update.geometry || !update.bbox) throw new Error('영토 ID 또는 geometry/bbox가 올바르지 않습니다.');
                    ids.add(String(update.id));
                    return { updateOne: { filter: { _id }, update: { $set: { geometry: update.geometry, bbox: update.bbox, boundary_preserve: true } } } };
                });
                if (ids.size !== updates.length) return res.status(400).json({ message: '공유 경계 그룹에 중복된 영토 ID가 있습니다.' });
                const objectIds = operations.map(operation => operation.updateOne.filter._id);
                const existing = await collections.territories.find({ _id: { $in: objectIds } }, { projection: { name: 1, name_ko: 1, geometry: 1 } }).toArray();
                if (existing.length !== updates.length) return res.status(404).json({ message: '공유 경계 대상 영토 일부를 찾지 못했습니다.' });
                const originals = new Map(existing.map(territory => [String(territory._id), territory]));
                const unsafe = updates.find(update => geometryAreaChange(originals.get(String(update.id))?.geometry, update.geometry).unsafe);
                if (unsafe) {
                    const territory = originals.get(String(unsafe.id));
                    return res.status(409).json({ message: `${territory?.name_ko || territory?.name || unsafe.id}의 면적이 크게 변했습니다. 잘못된 경계 구간 선택 가능성이 있어 저장을 중단했습니다.` });
                }
                const saved=await mapEditHistory.update(updates.map(update=>({kind:'territory',id:update.id,expected:update._expectedRevision??update._editRevision,update:{$set:{geometry:update.geometry,bbox:update.bbox,boundary_preserve:true}}})),req.user);
                territoriesCache = null; territoriesCacheTime = null;
                ids.forEach(id => _dirtyTerritoryIds.add(id));
                _territoryDirty = true;
                rebuildTerritoryTilesIncremental('공유 경계 수정', ids).catch(error =>
                    console.error('❌ [공유 경계 타일 재빌드 실패]', error.message));
                res.json({ message: `영토 ${updates.length}개 경계 좌표 저장 완료`, ids: [...ids],revisions:saved.revisions });
            } catch (error) {
                console.error('공유 경계 저장 실패:', error);
                const conflict = Boolean(error.status || error.code === 11000);
                res.status(error.status || (error.code === 11000 ? 409 : 500)).json({
                    message: conflict ? error.message : '공유 경계 저장 실패', error: error.message
                });
            }
        });

        // PUT: 영토 폴리곤 업데이트
        app.patch('/api/territories/:id/population', verifyAdmin,
            require('./lib/territoryPopulation').createAdjustmentHandler({
                collection:collections.territories,toObjectId,
                invalidate:()=>{territoriesCache=null;territoriesCacheTime=null;}
            }));

        // Spreadsheet round-trip: validate first, then apply the same payload.
        app.post('/api/admin/territory-populations/import', verifyAdmin, async (req,res)=>{
            try{
                const {validatePopulationImport}=require('./lib/territoryPopulationImport');
                const input=validatePopulationImport(req.body);
                const objectIds=input.rows.map(row=>toObjectId(row.id));
                const documents=await collections.territories.find({_id:{$in:objectIds}}).project({name:1,name_ko:1,population_series:1,population_source:1,population_method:1,population_confidence:1,population_revision:1}).toArray();
                const byId=new Map(documents.map(doc=>[String(doc._id),doc]));
                const conflicts=[],plans=[];
                for(const row of input.rows){
                    const doc=byId.get(row.id),revision=Number(doc?.population_revision||0);
                    if(!doc)conflicts.push({id:row.id,reason:'영토 없음'});
                    else if(revision!==row.revision)conflicts.push({id:row.id,name:doc.name_ko||doc.name,reason:`자료 버전 불일치 (${row.revision} → ${revision})`});
                    else{
                        const series={...(doc.population_series||{}),...row.values};
                        row.clear.forEach(year=>delete series[String(year)]);
                        plans.push({row,doc,series});
                    }
                }
                if(conflicts.length)return res.status(409).json({ok:false,conflicts});
                const summary={ok:true,dry_run:input.dryRun,rows:plans.length,values:plans.reduce((sum,p)=>sum+Object.keys(p.row.values).length,0),cleared:plans.reduce((sum,p)=>sum+p.row.clear.length,0)};
                if(input.dryRun)return res.json(summary);
                await collections.territories.s.db.collection('population_import_batches').insertOne({created_at:new Date(),actor_id:String(req.user.userId||''),rows:plans.map(p=>({territory_id:p.row.id,before:{population_series:p.doc.population_series,population_source:p.doc.population_source,population_method:p.doc.population_method,population_confidence:p.doc.population_confidence,population_revision:p.doc.population_revision}}))});
                const operations=plans.map(p=>({updateOne:{filter:{_id:p.doc._id,...((p.doc.population_revision||0)===0?{$or:[{population_revision:0},{population_revision:{$exists:false}}]}:{population_revision:p.doc.population_revision})},update:{$set:{population_series:p.series,...(p.row.source?{population_source:p.row.source}:{}),...(p.row.confidence!==null?{population_confidence:p.row.confidence}:{}),population_method:'spreadsheet_import',population_updated_at:new Date()},$inc:{population_revision:1}}}}));
                const result=await collections.territories.bulkWrite(operations,{ordered:true});
                territoriesCache=null;territoriesCacheTime=null;
                res.json({...summary,dry_run:false,matched:result.matchedCount,modified:result.modifiedCount});
            }catch(error){res.status(400).json({ok:false,message:error.message});}
        });

        app.put('/api/territories/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const updatedTerritory = req.body;
                const polygonOperations = updatedTerritory.geometry_operations;
                delete updatedTerritory.geometry_operations;
                if (updatedTerritory._id) delete updatedTerritory._id;
                if (updatedTerritory.geometry && _geometryHasSelfIntersection(updatedTerritory.geometry)) return res.status(400).json({ message: '자기교차가 포함된 영토는 저장할 수 없습니다.' });
                if (updatedTerritory.geometry) {
                    const original = await collections.territories.findOne({ _id }, { projection: { geometry: 1 } });
                    if (!original) return res.status(404).json({ message: '영토를 찾을 수 없습니다.' });
                    let areaChange;
                    try {
                        areaChange = polygonEditAreaChange(original.geometry, updatedTerritory.geometry, polygonOperations);
                    } catch (error) {
                        return res.status(400).json({ message: error.message });
                    }
                    if (areaChange.unsafe) {
                        return res.status(409).json({ message: '영토 면적이 크게 변했습니다. 잘못된 경계 선택 가능성이 있어 저장을 중단했습니다.' });
                    }
                }
                if (updatedTerritory.geometry) updatedTerritory.boundary_preserve = true;

                // null 값은 $unset, 나머지는 $set으로 분리
                const setFields = {}, unsetFields = {};
                for (const [k, v] of Object.entries(updatedTerritory)) {
                    if (v === null) unsetFields[k] = '';
                    else setFields[k] = v;
                }
                const updateOp = {};
                if (Object.keys(setFields).length)   updateOp.$set   = setFields;
                if (Object.keys(unsetFields).length) updateOp.$unset = unsetFields;
                if (!Object.keys(updateOp).length) return res.json({ message: "변경 사항 없음" });

                const saved=await mapEditHistory.update([{kind:'territory',id,expected:expectedRevision(req),update:updateOp}],req.user);
                const result={matchedCount:1};setEditVersion(res,saved.documents[0].document);
                if (result.matchedCount === 0) return res.status(404).json({ message: "영토 정보를 찾을 수 없습니다." });
                
                // 🚀 캐시 무효화 + 즉시 증분 타일 재빌드 (백그라운드)
                territoriesCache = null;
                territoriesCacheTime = null;
                _dirtyTerritoryIds.add(id);
                _territoryDirty = true;
                console.log('🗑️ Territories 캐시 무효화됨 (PUT)');
                rebuildTerritoryTilesIncremental('영토 수정', new Set([id])).catch(e =>
                    console.error('❌ [즉시 타일 재빌드 실패]', e.message));
                
                res.json({ message: "Territory 정보 업데이트 성공",territory:saved.documents[0].document });
            } catch (error) {
                console.error("Territory 정보 업데이트 중 오류:", error);
                res.status(error.status||500).json({ message:error.status?error.message:"Territory 정보 업데이트 실패",code:error.code,error:error.message });
            }
        });

        // POST: 기존 simplify_territory.js를 관리자 UI에서 현재 영토에 실행
        app.post('/api/territories/:id/simplify', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: '잘못된 ID 형식입니다.' });
                const targetVertices = Math.min(5000, Math.max(50, Number(req.body?.targetVertices) || 500));
                const existing = await collections.territories.findOne({ _id }, { projection: { _id: 1, geometry: 1 } });
                if (!existing?.geometry) return res.status(404).json({ message: '단순화할 영토 geometry를 찾을 수 없습니다.' });

                const {calculateSimplification}=require('./simplify_territory');
                const simplified=calculateSimplification(existing.geometry,targetVertices);
                const saved=await mapEditHistory.update([{kind:'territory',id,expected:expectedRevision(req),update:{$set:{geometry:simplified.geometry,bbox:simplified.bbox,boundary_preserve:true}}}],req.user);
                const updated=saved.documents[0].document;setEditVersion(res,updated);
                const beforeVertices=simplified.beforeVertices,afterVertices=simplified.afterVertices,output='이력을 기록하며 단순화했습니다.';
                territoriesCache = null;
                territoriesCacheTime = null;
                _dirtyTerritoryIds.add(id);
                _territoryDirty = true;
                rebuildTerritoryTilesIncremental('영토 단순화', new Set([id])).catch(error =>
                    console.error('❌ [단순화 타일 재빌드 실패]', error.message));

                res.json({
                    message: '영토 단순화 완료',
                    id,
                    targetVertices,
                    beforeVertices,
                    afterVertices,
                    _editRevision:editRevision(updated),
                    geometry: updated?.geometry,
                    bbox: updated?.bbox,
                    output
                });
            } catch (error) {
                console.error('영토 단순화 실패:', error);
                res.status(error.status||500).json({ message:error.status?error.message:'영토 단순화 실패',code:error.code,error:error.message });
            }
        });

        // PATCH: 영토 숨김/숨김해제 토글 (관리자 전용)
        app.patch('/api/territories/:id/hidden', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const { hidden } = req.body; // true or false
                const val = hidden === true || hidden === 'true';
                const saved=await mapEditHistory.update([{kind:'territory',id,expected:expectedRevision(req),update:{$set:{hidden:val}}}],req.user);
                setEditVersion(res,saved.documents[0].document);
                // 캐시 무효화 + 타일 재빌드 (숨김 변경은 렌더링에 영향)
                territoriesCache = null;
                territoriesCacheTime = null;
                _dirtyTerritoryIds.add(id);
                _territoryDirty = true;
                rebuildTerritoryTilesIncremental(`영토 숨김 ${val}`, new Set([id])).catch(e =>
                    console.error('❌ [타일 재빌드 실패]', e.message));
                console.log(`👁️ Territory ${id} hidden=${val}`);
                res.json({ message: `영토 숨김 ${val ? '처리' : '해제'} 완료`, hidden: val });
            } catch (error) {
                console.error("Territory 숨김 처리 중 오류:", error);
                res.status(error.status||500).json({ message:error.status?error.message:"숨김 처리 실패",code:error.code,error:error.message });
            }
        });

        // DELETE: 영토 폴리곤 삭제
        app.delete('/api/territories/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                const result = await collections.territories.deleteOne({ _id: _id });
                if (result.deletedCount === 0) return res.status(404).json({ message: "영토 정보를 찾을 수 없습니다." });
                
                // 🚀 캐시 무효화 + 즉시 증분 타일 재빌드 (백그라운드)
                territoriesCache = null;
                territoriesCacheTime = null;
                _dirtyTerritoryIds.add(id);
                _territoryDirty = true;
                console.log('🗑️ Territories 캐시 무효화됨 (DELETE)');
                rebuildTerritoryTilesIncremental('영토 삭제', new Set([id])).catch(e =>
                    console.error('❌ [즉시 타일 재빌드 실패]', e.message));
                
                res.json({ message: "Territory 정보 삭제 성공" });
            } catch (error) {
                console.error("Territory 정보 삭제 중 오류:", error);
                res.status(500).json({ message: "Territory 정보 삭제 실패", error: error.message });
            }
        });

        // DELETE: 영토 폴리곤 삭제 by OSM ID (관리자 전용)
        // 사용 예: DELETE /api/territories/by-osm/2697305 또는 /api/territories/by-osm/r2697305
        app.delete('/api/territories/by-osm/:osm', verifyAdmin, async (req, res) => {
            try {
                const { osm } = req.params;
                if (!osm) return res.status(400).json({ message: "osm 파라미터가 필요합니다." });

                // 지원 포맷: '2697305' 또는 'r2697305'
                const variants = new Set();
                variants.add(osm);
                if (osm.startsWith('r')) variants.add(osm.slice(1));
                else variants.add('r' + osm);

                const query = { osm_id: { $in: Array.from(variants) } };
                console.log(`🧹 OSM 기반 삭제 요청: ${osm} -> 쿼리: ${JSON.stringify(query)}`);

                // 삭제 전 ID 수집 (증분 타일 재빌드용)
                const toDelete = await collections.territories.find(query, { projection: { _id: 1 } }).toArray();
                const deletedIds = new Set(toDelete.map(t => t._id.toString()));

                const result = await collections.territories.deleteMany(query);
                console.log(`✅ OSM 기반 삭제 완료: ${result.deletedCount}개 삭제`);
                
                // 🚀 캐시 무효화 + 즉시 증분 타일 재빌드 (백그라운드)
                territoriesCache = null;
                territoriesCacheTime = null;
                for (const id of deletedIds) _dirtyTerritoryIds.add(id);
                _territoryDirty = true;
                console.log('🗑️ Territories 캐시 무효화됨 (DELETE by OSM)');
                if (deletedIds.size > 0) {
                    rebuildTerritoryTilesIncremental('영토 삭제(OSM)', deletedIds).catch(e =>
                        console.error('❌ [즉시 타일 재빌드 실패]', e.message));
                }

                res.json({ message: 'OSM 기반 영토 삭제 완료', deletedCount: result.deletedCount });
            } catch (error) {
                console.error('OSM 기반 영토 삭제 중 오류:', error);
                res.status(500).json({ message: 'OSM 기반 영토 삭제 실패', error: error.message });
            }
        });

        // GET: 사전 계산된 영토 캐시 조회 (특정 연도/월) - 🚩 인증 불필요 (공개 읽기)
        app.get('/api/territory-cache', async (req, res) => {
            try {
                const { year, month } = req.query;
                console.log('🔍 [캐시 조회] year:', year, 'month:', month);
                
                if (!year) return res.status(400).json({ message: "year 파라미터가 필요합니다." });
                
                // 📝 수정: 연도별 캐시만 있으므로 month를 무시하고 year만으로 조회
                const query = { year: parseInt(year) };
                
                console.log('🔍 [캐시 쿼리]', JSON.stringify(query));
                const cached = await collections.territoryCache.find(query).toArray();
                console.log('🔍 [캐시 조회 결과]', cached.length, '개 반환');
                
                res.json(cached);
            } catch (error) {
                console.error("Territory 캐시 조회 중 오류:", error);
                res.status(500).json({ message: "Territory 캐시 조회 실패", error: error.message });
            }
        });

        // DELETE: 영토 캐시 삭제 (특정 연도 또는 전체) - 관리자 전용
        app.delete('/api/territory-cache', verifyAdmin, async (req, res) => {
            try {
                const { year, month } = req.query;
                
                let query = {};
                if (year) {
                    query.year = parseInt(year);
                    if (month) query.month = parseInt(month);
                }
                
                const result = await collections.territoryCache.deleteMany(query);
                res.json({ 
                    message: "캐시 삭제 성공", 
                    deletedCount: result.deletedCount 
                });
            } catch (error) {
                console.error("Territory 캐시 삭제 중 오류:", error);
                res.status(500).json({ message: "Territory 캐시 삭제 실패", error: error.message });
            }
        });

        // 🌊 GET: 자연 지형지물 (강, 산맥 등) 조회 - 🚩 인증 불필요 (공개 읽기)
        // 🚀 [최적화] 서버 메모리 캐시 - Atlas 콜드스타트 8초 병목 해결
        let naturalFeaturesCache = null;
        let naturalFeaturesCacheTime = null;
        const NATURAL_FEATURES_CACHE_TTL = 10 * 60 * 1000; // 10분

        app.get('/api/natural-features', async (req, res) => {
            try {
                const { type } = req.query; // type: 'river', 'mountain', etc.

                // type 없는 전체 조회만 캐시 적용 (type 지정 쿼리는 캐시 우회)
                if (!type && naturalFeaturesCache && naturalFeaturesCacheTime) {
                    const age = Date.now() - naturalFeaturesCacheTime;
                    if (age < NATURAL_FEATURES_CACHE_TTL) {
                        console.log(`🚀 [natural-features 캐시] ${(age/1000).toFixed(0)}초 전 데이터, ${naturalFeaturesCache.length}개`);
                        return res.json(naturalFeaturesCache);
                    }
                }

                const query = type ? { type } : {};
                
                const features = await collections.naturalFeatures.find(query).toArray();
                console.log(`🌊 [자연 지형지물 조회] type: ${type || 'all'}, ${features.length}개 반환`);

                // 전체 조회 결과만 캐시 저장
                if (!type) {
                    naturalFeaturesCache = features;
                    naturalFeaturesCacheTime = Date.now();
                }

                res.json(features);
            } catch (error) {
                console.error("자연 지형지물 조회 중 오류:", error);
                res.status(500).json({ message: "자연 지형지물 조회 실패", error: error.message });
            }
        });

        // 🌊 GET: 자연 지형지물 단건 조회
        app.get('/api/natural-features/:id', verifyToken, async (req, res) => {
            try {
                const { ObjectId } = require('mongodb');
                const feature = await collections.naturalFeatures.findOne({ _id: new ObjectId(req.params.id) });
                if (!feature) return res.status(404).json({ message: '자연 지형지물을 찾을 수 없습니다.' });
                res.json(feature);
            } catch (error) {
                console.error('자연 지형지물 단건 조회 오류:', error);
                res.status(500).json({ message: '조회 실패', error: error.message });
            }
        });

        // 🌊 PUT: 자연 지형지물 수정
        app.put('/api/natural-features/:id', verifyToken, async (req, res) => {
            try {
                const { ObjectId } = require('mongodb');
                const update = req.body;
                delete update._id;
                const saved=await mapEditHistory.update([{kind:'natural',id:req.params.id,expected:expectedRevision(req),update:{$set:update}}],req.user);
                const result=saved.documents[0].document;setEditVersion(res,result);
                if (!result) return res.status(404).json({ message: '자연 지형지물을 찾을 수 없습니다.' });
                naturalFeaturesCache = null;
                naturalFeaturesCacheTime = null;
                logCRUD('UPDATE', 'NaturalFeature', update.name || req.params.id, `(ID: ${req.params.id})`);
                res.json(result);
            } catch (error) {
                console.error('자연 지형지물 수정 오류:', error);
                res.status(error.status||500).json({ message:error.status?error.message:'수정 실패',code:error.code,error:error.message });
            }
        });

        // 🌊 DELETE: 자연 지형지물 삭제
        app.delete('/api/natural-features/:id', verifyToken, async (req, res) => {
            try {
                const { ObjectId } = require('mongodb');
                const result = await collections.naturalFeatures.deleteOne({ _id: new ObjectId(req.params.id) });
                if (result.deletedCount === 0) return res.status(404).json({ message: '자연 지형지물을 찾을 수 없습니다.' });
                naturalFeaturesCache = null;
                naturalFeaturesCacheTime = null;
                logCRUD('DELETE', 'NaturalFeature', req.params.id, '');
                res.json({ message: '삭제 완료', id: req.params.id });
            } catch (error) {
                console.error('자연 지형지물 삭제 오류:', error);
                res.status(500).json({ message: '삭제 실패', error: error.message });
            }
        });

        // 🌊 POST: 자연 지형지물 추가
        app.post('/api/natural-features', verifyToken, async (req, res) => {
            try {
                const newFeature = req.body;newFeature._editRevision=0;delete newFeature._expectedRevision;
                if (newFeature._id) delete newFeature._id;
                
                // Validation
                if (!newFeature.name || !newFeature.coordinates) {
                    return res.status(400).json({ message: "자연 지형지물 이름과 좌표가 필요합니다." });
                }
                newFeature.createdByUserId = String(req.user.userId);
                newFeature.createdBy = req.user.username;
                const result = await collections.naturalFeatures.insertOne(newFeature);
                naturalFeaturesCache = null; // 캐시 무효화
                naturalFeaturesCacheTime = null;
                logCRUD('CREATE', 'NaturalFeature', newFeature.name, `(ID: ${result.insertedId})`);
                res.status(201).json({ 
                    message: "자연 지형지물이 성공적으로 생성되었습니다.", 
                    id: result.insertedId.toString()
                });
            } catch (error) {
                console.error("자연 지형지물 생성 중 오류:", error);
                logCRUD('ERROR', 'NaturalFeature', 'POST', error.message);
                res.status(500).json({ message: "자연 지형지물 생성 실패", error: error.message });
            }
        });

        // POST: 영토 캐시 재계산 (관리자 전용 - 특정 연도 범위)
        app.post('/api/territory-cache/recalculate', verifyAdmin, async (req, res) => {
            try {
                const { startYear, endYear, monthly } = req.body;
                
                if (!startYear || !endYear) {
                    return res.status(400).json({ message: "startYear와 endYear가 필요합니다." });
                }

                // 비동기로 계산 시작 (응답은 즉시 반환)
                res.json({ 
                    message: "영토 캐시 계산이 시작되었습니다.",
                    startYear,
                    endYear,
                    monthly: !!monthly,
                    status: "processing"
                });

                // 백그라운드에서 계산 실행
                setImmediate(async () => {
                    try {
                        // DB 연결 확인 및 collections 재확인
                        await connectToDatabase();
                        if (!collections || !collections.castle) {
                            console.error('❌ collections가 초기화되지 않았습니다.');
                            return;
                        }

                        console.log(`\n🚀 영토 캐시 재계산 시작: ${startYear}년 ~ ${endYear}년 (${monthly ? '월별' : '연도별'})`);
                        
                        const totalYears = endYear - startYear + 1;
                        let completed = 0;

                        for (let year = startYear; year <= endYear; year++) {
                            if (monthly) {
                                for (let month = 1; month <= 12; month++) {
                                    await precalculateForPeriodInternal(collections, year, month);
                                }
                            } else {
                                await precalculateForPeriodInternal(collections, year, null);
                            }
                            
                            completed++;
                            const progress = (completed / totalYears * 100).toFixed(1);
                            console.log(`📊 진행률: ${completed}/${totalYears} (${progress}%)`);
                        }

                        console.log(`✅ 영토 캐시 재계산 완료!`);
                    } catch (error) {
                        console.error('❌ 영토 캐시 재계산 중 오류:', error);
                    }
                });

            } catch (error) {
                console.error("Territory 캐시 재계산 시작 중 오류:", error);
                res.status(500).json({ message: "Territory 캐시 재계산 실패", error: error.message });
            }
        });

        // 내부 함수: 특정 시기의 영토 계산
        async function precalculateForPeriodInternal(collectionsRef, year, month = null) {
            console.log(`\n📅 ${year}년 ${month ? month + '월' : ''} 계산 중...`);

            // 해당 시기의 모든 성 데이터 가져오기
            const query = month 
                ? { 
                    built_year: { $lte: year }, 
                    $or: [{ destroyed_year: null }, { destroyed_year: { $gte: year } }],
                    built_month: { $lte: month },
                    $or: [{ destroyed_month: null }, { destroyed_month: { $gte: month } }]
                  }
                : { 
                    built_year: { $lte: year }, 
                    $or: [{ destroyed_year: null }, { destroyed_year: { $gte: year } }]
                  };
            
            const castles = await collectionsRef.castle.find(query).toArray();
            const territories = await collectionsRef.territories.find({}).toArray();
            
            // 국가 정보 조회 (한 번만)
            const countries = await collectionsRef.countries.find({}).toArray();
            const countryMap = new Map(countries.map(c => [c._id.toString(), c]));

            // 🔍 디버깅
            console.log(`  🔍 성 개수: ${castles.length}, 영토 개수: ${territories.length}, 국가 개수: ${countries.length}`);
            if (castles.length > 0) {
                console.log(`  🔍 첫 번째 성 샘플:`, castles[0].name, `(${castles[0].built_year}~${castles[0].destroyed_year})`);
            }

            const bulkOps = [];
            
            let processedCount = 0;
            let savedCount = 0;

            for (const territory of territories) {
                const dominantResult = calculateDominantCountryServer(territory, castles, countryMap);
                
                processedCount++;
                
                if (!dominantResult) {
                    // 마커가 없는 영토는 캐시에서 삭제
                    bulkOps.push({
                        deleteMany: {
                            filter: { 
                                territoryId: territory._id, 
                                year: year,
                                ...(month !== null && { month: month })
                            }
                        }
                    });
                    continue;
                }

                // 캐시 저장 (upsert)
                const cacheDoc = {
                    territoryId: territory._id,
                    territoryName: territory.name,
                    year: year,
                    ...(month !== null && { month: month }),
                    dominantCountryId: dominantResult.countryId,
                    countryName: dominantResult.countryName,
                    countryColor: dominantResult.color,
                    markerCount: dominantResult.count,
                    calculatedAt: new Date()
                };

                bulkOps.push({
                    updateOne: {
                        filter: { 
                            territoryId: territory._id, 
                            year: year,
                            ...(month !== null && { month: month })
                        },
                        update: { $set: cacheDoc },
                        upsert: true
                    }
                });
                
                savedCount++;
                
                // 🔍 첫 번째 저장 항목 디버깅
                if (savedCount === 1) {
                    console.log(`  🔍 첫 저장: ${territory.name} → ${dominantResult.countryName} (${dominantResult.count}개)`);
                }
            }

            // Bulk write 실행
            if (bulkOps.length > 0) {
                const result = await collectionsRef.territoryCache.bulkWrite(bulkOps);
                console.log(`  ✅ ${result.upsertedCount + result.modifiedCount}개 저장, ${result.deletedCount}개 삭제 (처리: ${processedCount}, 저장 대상: ${savedCount})`);
            } else {
                console.log(`  ⚠️ 저장할 데이터 없음 (처리한 영토: ${processedCount})`);
            }
        }

        // 내부 함수: 영토 내 지배 국가 계산
        function calculateDominantCountryServer(territory, castles, countryMap) {
            const geometry = territory.geojson.geometry;
            if (!geometry || !geometry.coordinates) return null;

            // 폴리곤 데이터 준비
            let polygonData = [];
            if (geometry.type === 'Polygon') {
                const converted = geometry.coordinates[0].map(coord => [coord[1], coord[0]]);
                const bounds = calculateBoundsServer(converted);
                polygonData = [{ coords: converted, bounds }];
            } else if (geometry.type === 'MultiPolygon') {
                polygonData = geometry.coordinates.map(poly => {
                    const converted = poly[0].map(coord => [coord[1], coord[0]]);
                    const bounds = calculateBoundsServer(converted);
                    return { coords: converted, bounds };
                });
            }

            // 국가별 마커 카운트
            const countryCounts = {};

            castles.forEach(castle => {
                let isInside = false;
                
                for (const polygon of polygonData) {
                    if (castle.lat < polygon.bounds.minLat || 
                        castle.lat > polygon.bounds.maxLat ||
                        castle.lng < polygon.bounds.minLng || 
                        castle.lng > polygon.bounds.maxLng) {
                        continue;
                    }

                    if (isPointInPolygonServer([castle.lat, castle.lng], polygon.coords)) {
                        isInside = true;
                        break;
                    }
                }

                if (isInside) {
                    // 🔧 수정: country_id 사용 (언더스코어)
                    const countryId = castle.country_id?.toString() || castle.countryId?.toString() || 'unknown';
                    // 🔧 수정: is_capital 사용 (언더스코어)
                    const weight = castle.is_capital ? 3 : 1;
                    countryCounts[countryId] = (countryCounts[countryId] || 0) + weight;
                }
            });

            // 최다 마커 국가 찾기
            let maxCount = 0;
            let dominantCountryId = null;

            for (const [countryId, count] of Object.entries(countryCounts)) {
                if (count > maxCount) {
                    maxCount = count;
                    dominantCountryId = countryId;
                }
            }

            if (!dominantCountryId) return null;

            // 🔧 수정: countryMap에서 국가 정보 조회
            const country = countryMap.get(dominantCountryId);
            
            return {
                countryId: toObjectId(dominantCountryId),
                countryName: country?.name || 'Unknown',
                color: country?.color || '#808080',
                count: maxCount
            };
        }

        function calculateBoundsServer(coords) {
            let minLat = Infinity, maxLat = -Infinity;
            let minLng = Infinity, maxLng = -Infinity;
            for (const [lat, lng] of coords) {
                if (lat < minLat) minLat = lat;
                if (lat > maxLat) maxLat = lat;
                if (lng < minLng) minLng = lng;
                if (lng > maxLng) maxLng = lng;
            }
            return { minLat, maxLat, minLng, maxLng };
        }

        function isPointInPolygonServer(point, polygon) {
            const [lat, lng] = point;
            let inside = false;
            for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
                const [latI, lngI] = polygon[i];
                const [latJ, lngJ] = polygon[j];
                const intersect = ((lngI > lng) !== (lngJ > lng)) &&
                    (lat < (latJ - latI) * (lng - lngI) / (lngJ - lngI) + latI);
                if (intersect) inside = !inside;
            }
            return inside;
        }

        // 💡 [추가] ----------------------------------------------------
        // 🔐 AUTH & USERS API 엔드포인트
        // ----------------------------------------------------

        // POST: 사용자 등록 (관리자만 가능)
        app.post('/api/auth/register', verifyAdminOnly, async (req, res) => {
            try {
                const { username, password, email, role, position } = req.body;
                if (!username || !password || !email) {
                    return res.status(400).json({ message: "사용자 이름, 이메일, 비밀번호를 모두 입력해주세요." });
                }

                const existingUser = await collections.users.findOne({ username });
                if (existingUser) {
                    return res.status(409).json({ message: "이미 존재하는 사용자 이름입니다." });
                }
                // 🚩 [추가] 이메일 중복 확인
                const normalizedEmail = normalizeUserEmail(email);
                const existingEmail = await collections.users.findOne(userEmailDuplicateQuery(normalizedEmail));
                if (existingEmail) {
                    return res.status(409).json({ message: "이미 사용 중인 이메일입니다." });
                }

                const hashedPassword = await bcrypt.hash(password, 10);
                await collections.users.insertOne({
                    username,
                    email: normalizedEmail,
                    email_normalized: normalizedEmail,
                    password: hashedPassword,
                    role: role || 'user', // 기본 역할은 'user'
                    position: position || '참봉', // 기본 직급은 '참봉'
                    reviewScore: 0, // 검토 점수
                    approvalScore: 0, // 승인 점수
                    createdAt: new Date(), // 🚩 [추가] 생성일 기록
                    lastLogin: null
                });

                // 🚩 [추가] 임관 액티비티 로그
                await logActivity('register', username, position || '참봉', null, {});

                res.status(201).json({ message: "사용자 등록 성공" });
            } catch (error) {
                if (error?.code === 11000) {
                    return res.status(409).json({ message: "이미 사용 중인 사용자 이름 또는 이메일입니다." });
                }
                res.status(500).json({ message: "서버 오류가 발생했습니다.", error: error.message });
            }
        });

        // POST: 로그인
        app.post('/api/auth/login', async (req, res) => {
            try {
                const { username, password } = req.body;
                const user = await collections.users.findOne({ username });
                if (!user) {
                    return res.status(401).json({ message: "사용자 이름 또는 비밀번호가 잘못되었습니다." });
                }

                // 🚩 [수정] 비밀번호 필드가 없는 경우 방어 처리
                if (!user.password) {
                    return res.status(401).json({ message: "사용자 이름 또는 비밀번호가 잘못되었습니다." });
                }

                if (user.isActive === false) {
                    return res.status(403).json({ message: "탈퇴 처리된 계정입니다. 관리자에게 문의하세요." });
                }

                const isMatch = await bcrypt.compare(password, user.password);
                if (!isMatch) {
                    return res.status(401).json({ message: "사용자 이름 또는 비밀번호가 잘못되었습니다." });
                }

                // 🚩 [추가] 계정 잠금 상태 확인
                if (user.isLocked) {
                    return res.status(403).json({ message: "계정이 잠겨있습니다. 관리자에게 문의하세요." });
                }

                // 회원가입 뒤 처음으로 정상 로그인한 경우에만 온보딩을 표시한다.
                // 로그인 성공 처리 마지막에 lastLogin을 갱신하므로, 갱신 전 값을 사용해야 한다.
                const isFirstLogin = !user.lastLogin;

                // 🚩 [추가] 로그인 로그 기록
                await collections.loginLogs.insertOne({
                    userId: user._id,
                    timestamp: new Date()
                });

                // 🚩 [추가] 사용자 공적 점수 계산 (출석 처리 전에 먼저)
                let score = 0;
                try {
                    // userId(ObjectId) 또는 username 문자열 양쪽으로 저장된 기여도 모두 집계
                    const contribAgg = await collections.contributions.aggregate([
                        { $match: { $or: [{ userId: user._id }, { username: user.username }] } },
                        { $group: {
                            _id: null,
                            totalCount:    { $sum: 1 },
                            approvedCount: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
                            totalVotes:    { $sum: { $ifNull: ['$votes', 0] } }
                        }}
                    ]).toArray();
                    const stats = contribAgg[0] || { totalCount: 0, approvedCount: 0, totalVotes: 0 };
                    score = (stats.totalCount    * RANK_CONFIG.scoreWeights.submitCount)
                          + (stats.approvedCount * RANK_CONFIG.scoreWeights.approvedCount)
                          + stats.totalVotes
                          + (user.reviewScore      || 0)
                          + (user.approvalScore    || 0)
                          + (user.attendancePoints || 0)
                          + (user.commentScore     || 0);
                } catch (error) {
                    console.error('점수 계산 에러:', error);
                    score = 0;
                }

                // 실시간 직급 계산 (admin 지정 재상급 우선, 없으면 점수 기반)
                // 항상 실시간 재계산 — 이전에 저장된 position 값은 무시
                const position = getRealtimePosition(score, null, user.designated_rank || null);

                // 🚩 [추가] 출석 포인트 처리 (하루에 1회 1점)
                // KST(UTC+9) 기준 날짜 계산 (Vercel 서버는 UTC 사용)
                const nowKST = new Date(Date.now() + 9 * 60 * 60 * 1000);
                const today = nowKST.toISOString().split('T')[0]; // YYYY-MM-DD (KST 기준)
                let attendancePoints = 0;
                
                // 게스트는 출석 점수 부여 대상에서 제외
                if (user.isGuest) {
                    return res.json({ attended: false, message: '게스트 계정은 출석 점수를 받을 수 없습니다.' });
                }

                if (!user.lastAttendanceDate || user.lastAttendanceDate !== today) {
                    // 출석하지 않은 경우 1점 지급
                    attendancePoints = 1;
                    await collections.users.updateOne(
                        { _id: user._id },
                        { 
                            $set: { lastAttendanceDate: today, position: position },
                            $inc: { attendancePoints: 1 } // 출석 포인트 누적
                        }
                    );
                    console.log(`출석 포인트 지급: ${user.username} (+1점)`);
                    // 출석 활동 로그 기록 (첫 출석 시에만)
                    await logActivity('checkin', user.username, position, null, { points: 1 });
                } else {
                    // 오늘 이미 출석한 경우 — 최근 5분 내 중복 checkin 방지
                    await collections.users.updateOne(
                        { _id: user._id },
                        { $set: { position: position } }
                    );
                    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
                    const recentCheckin = await collections.activityLogs.findOne({
                        type: 'checkin',
                        actor: user.username,
                        createdAt: { $gte: fiveMinutesAgo }
                    });
                    if (!recentCheckin) {
                        await logActivity('checkin', user.username, position, null, {});
                    }
                }

                // 🚩 [추가] 마지막 로그인 시간 업데이트
                await collections.users.updateOne(
                    { _id: user._id },
                    { $set: { lastLogin: new Date() } }
                );

                const token = jwt.sign(
                    { userId: user._id, username: user.username, role: user.role, position: position },
                    jwtSecret,
                    { expiresIn: '365d' } // 토큰 유효기간 365일 (1년)
                );

                res.json({
                    message: "로그인 성공",
                    token,
                    isFirstLogin,
                    attendancePoints,          // 0 이면 오늘 이미 출석, 1 이면 오늘 첫 출석
                    username: user.username,
                    position: getDesignatedPosition(user) || position
                });
            } catch (error) {
                res.status(500).json({ message: "서버 오류가 발생했습니다.", error: error.message });
            }
        });

        // 🚩 [추가] POST: 퇴청 로그 기록 (로그아웃 버튼 클릭 시에만)
        app.post('/api/auth/logout', verifyToken, async (req, res) => {
            try {
                const username = req.user.username;
                const position = req.user.position || '';
                await logActivity('checkout', username, position, null, {});
                res.json({ message: '퇴청 기록 완료' });
            } catch (e) {
                res.json({ message: 'ok' });
            }
        });

        // beacon-logout 엔드포인트 제거 — pagehide 기반 퇴청 완전 폐기
        app.post('/api/auth/beacon-logout', (req, res) => res.status(200).send('ok'));

        // 🚩 [추가] POST: 출석 체크 (토큰만 있으면 하루 1회 1점, 로그인 없이도 호출 가능)
        app.post('/api/auth/attendance', verifyToken, async (req, res) => {
            try {
                const uid = req.user.userId;
                const user = await collections.users.findOne({ _id: new ObjectId(uid) });
                if (!user) return res.status(404).json({ message: '사용자를 찾을 수 없습니다.' });

                // 🚩 게스트(서긍)는 공적점수 부여 제외
                if (user.isGuest) {
                    return res.json({ attended: false, message: '게스트 계정은 출석 점수를 받을 수 없습니다.' });
                }

                // KST(UTC+9) 기준 오늘 날짜
                const nowKST = new Date(Date.now() + 9 * 60 * 60 * 1000);
                const today = nowKST.toISOString().split('T')[0];

                if (!user.lastAttendanceDate || user.lastAttendanceDate !== today) {
                    // 오늘 첫 출석 — 점수 지급
                    // 실시간 점수/직급 계산
                    let score = 0;
                    try {
                        const contribAgg = await collections.contributions.aggregate([
                            { $match: { $or: [{ userId: user._id }, { username: user.username }] } },
                            { $group: {
                                _id: null,
                                totalCount:    { $sum: 1 },
                                approvedCount: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
                                totalVotes:    { $sum: { $ifNull: ['$votes', 0] } }
                            }}
                        ]).toArray();
                        const stats = contribAgg[0] || { totalCount: 0, approvedCount: 0, totalVotes: 0 };
                        score = (stats.totalCount    * RANK_CONFIG.scoreWeights.submitCount)
                              + (stats.approvedCount * RANK_CONFIG.scoreWeights.approvedCount)
                              + stats.totalVotes
                              + (user.reviewScore    || 0)
                              + (user.approvalScore  || 0)
                              + (user.attendancePoints || 0) + 1; // +1 오늘 점수 포함
                    } catch (e) { /* 점수 계산 실패 시 무시 */ }

                    const position = getRealtimePosition(score, null, user.designated_rank || null);

                    await collections.users.updateOne(
                        { _id: user._id },
                        {
                            $set: { lastAttendanceDate: today, position: position },
                            $inc: { attendancePoints: 1 }
                        }
                    );
                    await logActivity('checkin', user.username, position, null, { points: 1 });
                    invalidateRankingsCache(); // 출석 점수 변경 → 랭킹 캐시 무효화
                    return res.json({ attended: true, message: '출석 완료 (+1점)' });
                } else {
                    // 이미 출석한 날
                    return res.json({ attended: false, message: '오늘 이미 출석했습니다.' });
                }
            } catch (error) {
                res.status(500).json({ message: '서버 오류', error: error.message });
            }
        });

        // 🚩 [추가] POST: 게스트 로그인 (비밀번호 없이 입장)
        app.post('/api/auth/guest-login', async (req, res) => {
            try {
                // 'guest' 사용자 찾기
                const guestName = '서긍';
                let guestUser = await collections.users.findOne({ username: guestName });

                if (!guestUser) {
                    // 게스트 계정이 없으면 자동 생성
                    const hashedPassword = await bcrypt.hash(Math.random().toString(36), 10); // 랜덤 비밀번호
                    const result = await collections.users.insertOne({
                        username: guestName,
                        email: 'seogeung@koreamanri.com', // 더미 이메일
                        password: hashedPassword,
                        role: 'user', // 일반 사용자 권한
                        position: '송나라 사신', // 기본 직급
                        createdAt: new Date(),
                        lastLogin: new Date(),
                        isGuest: true // 게스트 식별 플래그
                    });
                    guestUser = await collections.users.findOne({ _id: result.insertedId });
                } else {
                    // 게스트 계정이 있으면 마지막 로그인 시간만 업데이트
                    await collections.users.updateOne(
                        { _id: guestUser._id },
                        { $set: { lastLogin: new Date() } }
                    );
                }

                // 게스트 접속도 일반 로그인과 동일하게 영구 통계 로그에 남긴다.
                // 활동 피드는 표시용으로 개수가 제한되므로 접속 통계의 원본으로 사용할 수 없다.
                await collections.loginLogs.insertOne({
                    userId: guestUser._id,
                    username: guestName,
                    isGuest: true,
                    source: 'guest-login',
                    timestamp: new Date()
                });

                // 토큰 발급 (24일 유효)
                const token = jwt.sign(
                    { userId: guestUser._id, username: guestUser.username, role: guestUser.role, isGuest: true },
                    jwtSecret,
                    { expiresIn: '24d' }
                );

                // 🚩 [입청] 게스트 로그인 활동소식 즉시 기록 (30초 내 중복 방지)
                try {
                    const thirtySecAgo = new Date(Date.now() - 30 * 1000);
                    const recentEnter = await collections.activityLogs.findOne({
                        type: 'guest_enter',
                        actor: guestName,
                        createdAt: { $gte: thirtySecAgo }
                    });
                    if (!recentEnter) {
                        await logActivity('guest_enter', guestName, '송나라 사신', null, {});
                        console.log(`🧳 [게스트 입청] ${guestName} 활동소식 기록 완료`);
                    } else {
                        console.log(`🧳 [게스트 입청] ${guestName} 30초 내 중복 — 스킵`);
                    }
                } catch (e) {
                    console.warn('⚠️ [게스트 입청] 활동 로그 실패:', e.message);
                }

                res.json({ message: "게스트 로그인 성공", token });
            } catch (error) {
                res.status(500).json({ message: "서버 오류가 발생했습니다.", error: error.message });
            }
        });



        // 🚩 GET: 관리자 대시보드 통합 통계
        app.get('/api/admin/dashboard', verifyAdminOnly, async (req, res) => {
            try {
                const now = new Date();
                const sevenDaysAgo = new Date(now); sevenDaysAgo.setDate(now.getDate() - 7);
                const thirtyDaysAgo = new Date(now); thirtyDaysAgo.setDate(now.getDate() - 30);

                const dashboardTasks = [
                    collections.users.countDocuments({ isGuest: { $ne: true } }),
                    collections.contributions.countDocuments({}),
                    collections.contributions.aggregate([
                        { $group: { _id: '$status', count: { $sum: 1 } } }
                    ]).toArray(),
                    collections.contributions.aggregate([
                        { $group: {
                            _id: '$username', total: { $sum: 1 },
                            approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
                            votes: { $sum: { $convert: { input: '$votes', to: 'double', onError: 0, onNull: 0 } } }
                        }},
                        { $sort: { approved: -1 } }, { $limit: 10 }
                    ]).toArray(),
                    collections.contributions.aggregate([
                        { $group: { _id: '$category', count: { $sum: 1 } } }, { $sort: { count: -1 } }
                    ]).toArray(),
                    collections.contributions.aggregate([
                        { $set: { _createdDate: { $convert: { input: '$createdAt', to: 'date', onError: null, onNull: null } } } },
                        { $match: { _createdDate: { $gte: thirtyDaysAgo } } },
                        { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$_createdDate' } }, count: { $sum: 1 } } },
                        { $sort: { _id: 1 } }
                    ]).toArray(),
                    collections.contributions.aggregate([
                        { $set: { _createdDate: { $convert: { input: '$createdAt', to: 'date', onError: null, onNull: null } } } },
                        { $match: { _createdDate: { $gte: sevenDaysAgo } } },
                        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$_createdDate' } }, count: { $sum: 1 } } },
                        { $sort: { _id: 1 } }
                    ]).toArray(),
                    collections.users.aggregate([
                        { $match: { isGuest: { $ne: true } } },
                        { $group: { _id: '$position', count: { $sum: 1 } } }, { $sort: { count: -1 } }
                    ]).toArray(),
                    collections.contributions.aggregate([
                        { $group: {
                            _id: null,
                            totalVotes: { $sum: { $convert: { input: '$votes', to: 'double', onError: 0, onNull: 0 } } },
                            avgVotes: { $avg: { $convert: { input: '$votes', to: 'double', onError: 0, onNull: 0 } } }
                        } }
                    ]).toArray()
                ];
                const dashboardFallbacks = [0, 0, [], [], [], [], [], [], []];
                const dashboardSettled = await Promise.allSettled(dashboardTasks);
                dashboardSettled.forEach((result, index) => {
                    if (result.status === 'rejected') {
                        console.warn(`대시보드 개별 통계 ${index + 1} 실패:`, result.reason?.message || result.reason);
                    }
                });
                const [
                    totalUsers,
                    totalContribs,
                    statusStats,
                    topContributors,
                    categoryStats,
                    monthlyTrend,
                    recentActivity,
                    rankDistribution,
                    voteStats,
                ] = dashboardSettled.map((result, index) =>
                    result.status === 'fulfilled' ? result.value : dashboardFallbacks[index]
                );

                // 최근 7일 신규 사용자 수
                const newUsers7d = await collections.users.countDocuments({
                    createdAt: { $gte: sevenDaysAgo },
                    isGuest: { $ne: true }
                });

                // DB 컬렉션별 도큐먼트 수
                const [
                    dbCastle,
                    dbContribs,
                    dbUsers,
                    dbCountries,
                    dbActivityLogs,
                    dbLoginLogs,
                ] = await Promise.all([
                    collections.castle.countDocuments({}),
                    collections.contributions.countDocuments({}),
                    collections.users.countDocuments({}),
                    collections.countries.countDocuments({}),
                    collections.activityLogs.countDocuments({}),
                    collections.loginLogs ? collections.loginLogs.countDocuments({}) : Promise.resolve(0),
                ]);

                res.json({
                    summary: {
                        totalUsers,
                        newUsers7d,
                        totalContribs,
                        approvedContribs: (statusStats.find(s => s._id === 'approved') || {}).count || 0,
                        pendingContribs: (statusStats.find(s => s._id === 'pending') || {}).count || 0,
                        reviewedContribs: (statusStats.find(s => s._id === 'reviewed') || {}).count || 0,
                        rejectedContribs: (statusStats.find(s => s._id === 'rejected') || {}).count || 0,
                        totalVotes: (voteStats[0] || {}).totalVotes || 0,
                        avgVotes: Math.round(((voteStats[0] || {}).avgVotes || 0) * 10) / 10,
                    },
                    topContributors,
                    categoryStats,
                    monthlyTrend,
                    recentActivity,
                    rankDistribution,
                    dbStats: {
                        castle:       dbCastle,
                        contributions: dbContribs,
                        users:        dbUsers,
                        countries:    dbCountries,
                        activityLogs: dbActivityLogs,
                        loginLogs:    dbLoginLogs,
                        total:        dbCastle + dbContribs + dbUsers + dbCountries + dbActivityLogs + dbLoginLogs,
                    },
                });
            } catch (error) {
                console.error('대시보드 통계 오류:', error);
                res.status(500).json({ message: '통계 조회 실패', error: error.message });
            }
        });

        // 🚩 [추가] GET: 최근 7일간 일일 접속자 수 (관리자 전용)
        app.get('/api/stats/daily-logins', verifyAdminOnly, async (req, res) => {
            try {
                const sevenDaysAgo = new Date();
                sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
                sevenDaysAgo.setHours(0, 0, 0);

                const dailyLogins = await collections.loginLogs.aggregate([
                    { $match: { timestamp: { $gte: sevenDaysAgo } } },
                    {
                        $group: {
                            _id: {
                                year: { $year: "$timestamp" },
                                month: { $month: "$timestamp" },
                                day: { $dayOfMonth: "$timestamp" }
                            },
                            uniqueUsers: { $addToSet: "$userId" }
                        }
                    },
                    { $project: { date: "$_id", count: { $size: "$uniqueUsers" }, _id: 0 } },
                    { $sort: { "date.year": 1, "date.month": 1, "date.day": 1 } }
                ]).toArray();

                res.json(dailyLogins);
            } catch (error) {
                console.error("일일 접속자 수 통계 조회 중 오류:", error);
                res.status(500).json({ message: "통계 조회 실패", error: error.message });
            }
        });

        // GET: 서긍(게스트) 날짜별 접속 횟수와 최근 접속 시각 (관리자 전용)
        app.get('/api/stats/guest-logins', verifyAdminOnly, async (req, res) => {
            try {
                const daysParam = parseInt(req.query.days, 10);
                const days = Number.isFinite(daysParam) ? Math.min(Math.max(daysParam, 1), 90) : 30;
                const guestUser = await collections.users.findOne(
                    { $or: [{ username: '서긍' }, { isGuest: true }] },
                    { projection: { _id: 1, username: 1 } }
                );
                if (!guestUser) return res.json({ labels: [], counts: [], total: 0, peak: null, recent: [] });

                const now = new Date();
                const nowKst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
                const todayKstStartUtc = new Date(Date.UTC(
                    nowKst.getUTCFullYear(), nowKst.getUTCMonth(), nowKst.getUTCDate(), -9
                ));
                const startDate = new Date(todayKstStartUtc);
                startDate.setUTCDate(startDate.getUTCDate() - (days - 1));
                const guestFilter = {
                    $or: [
                        { userId: guestUser._id },
                        { username: guestUser.username, isGuest: true },
                        { source: 'guest-login' }
                    ]
                };

                const [grouped, recent] = await Promise.all([
                    collections.loginLogs.aggregate([
                        { $match: guestFilter },
                        { $set: { _timestampDate: { $convert: { input: '$timestamp', to: 'date', onError: null, onNull: null } } } },
                        { $match: { _timestampDate: { $gte: startDate } } },
                        { $group: {
                            _id: { $dateToString: { format: '%Y-%m-%d', date: '$_timestampDate', timezone: '+09:00' } },
                            count: { $sum: 1 }
                        } },
                        { $sort: { _id: 1 } }
                    ]).toArray(),
                    collections.loginLogs.aggregate([
                        { $match: guestFilter },
                        { $set: { timestamp: { $convert: { input: '$timestamp', to: 'date', onError: null, onNull: null } } } },
                        { $match: { timestamp: { $gte: startDate } } },
                        { $sort: { timestamp: -1 } },
                        { $limit: 30 },
                        { $project: { _id: 0, timestamp: 1 } }
                    ]).toArray()
                ]);

                const labels = Array.from({ length: days }, (_, index) => {
                    const date = new Date(todayKstStartUtc);
                    date.setUTCDate(todayKstStartUtc.getUTCDate() - (days - 1) + index);
                    const labelKst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
                    return labelKst.toISOString().slice(0, 10);
                });
                const countMap = new Map(grouped.map(item => [item._id, item.count]));
                const counts = labels.map(label => countMap.get(label) || 0);
                const total = counts.reduce((sum, count) => sum + count, 0);
                const peakCount = Math.max(0, ...counts);
                const peakIndex = counts.lastIndexOf(peakCount);

                res.json({
                    labels,
                    counts,
                    total,
                    peak: peakCount > 0 ? { date: labels[peakIndex], count: peakCount } : null,
                    recent: recent.map(item => item.timestamp),
                    timezone: 'Asia/Seoul'
                });
            } catch (error) {
                console.error('게스트 접속 통계 조회 중 오류:', error);
                res.status(500).json({ message: '게스트 접속 통계 조회 실패', error: error.message });
            }
        });

        // 🚩 [추가] GET: 페이지 뷰 통계 (관리자 전용)
        app.get('/api/stats/page-views', verifyAdminOnly, async (req, res) => {
            try {
                const daysParam = parseInt(req.query.days, 10);
                const days = Number.isFinite(daysParam) ? Math.min(Math.max(daysParam, 1), 90) : 30;
                const monthsParam = parseInt(req.query.months, 10);
                const months = Number.isFinite(monthsParam) ? Math.min(Math.max(monthsParam, 1), 24) : 12;
                const topParam = parseInt(req.query.top, 10);
                const maxPages = Number.isFinite(topParam) ? Math.min(Math.max(topParam, 1), 10) : 5;

                const now = new Date();
                const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
                const startDateUtc = new Date(todayUtc);
                startDateUtc.setUTCDate(startDateUtc.getUTCDate() - (days - 1));
                const monthStartUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
                const queryStartUtc = monthStartUtc < startDateUtc ? monthStartUtc : startDateUtc;

                const pageViewDocs = await collections.pageViews
                    .find({ date: { $gte: queryStartUtc } })
                    .toArray();

                const dailyDocs = pageViewDocs.filter(doc => doc.date >= startDateUtc);

                const labels = Array.from({ length: days }, (_, index) => {
                    const labelDate = new Date(startDateUtc);
                    labelDate.setUTCDate(startDateUtc.getUTCDate() + index);
                    return labelDate.toISOString().split('T')[0];
                });

                const datasetMap = new Map();
                dailyDocs.forEach(doc => {
                    if (!doc || !doc.date || typeof doc.count !== 'number') return;
                    const dateKey = doc.date.toISOString().split('T')[0];
                    const labelIndex = labels.indexOf(dateKey);
                    if (labelIndex === -1) return;

                    const pathKey = doc.path || 'unknown';
                    if (!datasetMap.has(pathKey)) {
                        datasetMap.set(pathKey, Array(days).fill(0));
                    }
                    const counts = datasetMap.get(pathKey);
                    counts[labelIndex] += doc.count;
                });

                const totals = Array.from(datasetMap.entries())
                    .map(([pathKey, counts]) => ({
                        path: pathKey,
                        totalCount: counts.reduce((sum, value) => sum + value, 0)
                    }))
                    .sort((a, b) => b.totalCount - a.totalCount);

                const selectedTotals = totals.slice(0, Math.min(maxPages, totals.length));
                const datasets = selectedTotals.map(item => ({
                    path: item.path,
                    counts: datasetMap.get(item.path)
                }));

                if (totals.length > selectedTotals.length) {
                    const otherCounts = Array(days).fill(0);
                    totals.slice(selectedTotals.length).forEach(item => {
                        const counts = datasetMap.get(item.path);
                        counts.forEach((value, idx) => {
                            otherCounts[idx] += value;
                        });
                    });
                    datasets.push({ path: '기타', counts: otherCounts });
                }

                // KST 24시간 분포. 이 필드는 배포 이후 기록부터 누적되므로 데이터 유무도 함께 반환한다.
                const hourlyMap = new Map();
                dailyDocs.forEach(doc => {
                    const pathKey = doc.path || 'unknown';
                    if (!hourlyMap.has(pathKey)) hourlyMap.set(pathKey, Array(24).fill(0));
                    const counts = hourlyMap.get(pathKey);
                    const hours = doc.hoursKst || {};
                    Object.entries(hours).forEach(([hour, count]) => {
                        const index = parseInt(hour, 10);
                        if (index >= 0 && index < 24 && Number.isFinite(Number(count))) counts[index] += Number(count);
                    });
                });
                const hourlyDatasets = selectedTotals.map(item => ({
                    path: item.path,
                    counts: hourlyMap.get(item.path) || Array(24).fill(0)
                }));
                const hourlyRecordedCount = hourlyDatasets.reduce(
                    (total, dataset) => total + dataset.counts.reduce((sum, count) => sum + count, 0), 0
                );

                // 최근 N개월 월별 합계. 과거 일별 문서도 즉시 활용할 수 있다.
                const monthlyLabels = Array.from({ length: months }, (_, index) => {
                    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1) + index, 1));
                    return date.toISOString().slice(0, 7);
                });
                const monthlyMap = new Map();
                pageViewDocs.forEach(doc => {
                    if (!doc?.date || typeof doc.count !== 'number') return;
                    const monthKey = doc.date.toISOString().slice(0, 7);
                    const monthIndex = monthlyLabels.indexOf(monthKey);
                    if (monthIndex < 0) return;
                    const pathKey = doc.path || 'unknown';
                    if (!monthlyMap.has(pathKey)) monthlyMap.set(pathKey, Array(months).fill(0));
                    monthlyMap.get(pathKey)[monthIndex] += doc.count;
                });
                const monthlyTotals = Array.from(monthlyMap.entries())
                    .map(([path, counts]) => ({ path, counts, totalCount: counts.reduce((sum, count) => sum + count, 0) }))
                    .sort((a, b) => b.totalCount - a.totalCount)
                    .slice(0, maxPages)
                    .map(({ path, counts }) => ({ path, counts }));

                res.json({
                    labels,
                    datasets,
                    totals,
                    hourly: {
                        labels: Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}시`),
                        datasets: hourlyDatasets,
                        recordedCount: hourlyRecordedCount,
                        timezone: 'Asia/Seoul'
                    },
                    monthly: { labels: monthlyLabels, datasets: monthlyTotals }
                });
            } catch (error) {
                console.error("페이지 뷰 통계 조회 중 오류:", error);
                res.status(500).json({ message: "페이지 뷰 통계 조회 실패", error: error.message });
            }
        });

        // 🚩 [추가] PUT: 사용자 비밀번호 변경 (로그인한 사용자 본인)
        app.put('/api/auth/change-password', verifyToken, async (req, res) => {
            try {
                const { userId } = req.user;
                const { currentPassword, newPassword } = req.body;

                if (!currentPassword || !newPassword) {
                    return res.status(400).json({ message: "현재 비밀번호와 새 비밀번호를 모두 입력해주세요." });
                }
                if (newPassword.length < 4) {
                    return res.status(400).json({ message: "새 통행패는 4자 이상이어야 합니다." });
                }

                const user = await collections.users.findOne({ _id: toObjectId(userId) });
                if (!user) {
                    return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                }

                const isMatch = await bcrypt.compare(currentPassword, user.password);
                if (!isMatch) {
                    return res.status(401).json({ message: "현재 비밀번호가 일치하지 않습니다." });
                }

                const hashedNewPassword = await bcrypt.hash(newPassword, 10);

                const result = await collections.users.updateOne(
                    { _id: toObjectId(userId) },
                    { $set: { password: hashedNewPassword } }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "사용자 정보 업데이트 중 오류가 발생했습니다." });
                }

                res.json({ message: "비밀번호가 성공적으로 변경되었습니다." });
            } catch (error) {
                res.status(500).json({ message: "서버 오류가 발생했습니다.", error: error.message });
            }
        });

        // PUT: 본인 계정 탈퇴(자료 보존을 위한 소프트 비활성화)
        app.put('/api/auth/deactivate', verifyToken, async (req, res) => {
            try {
                const userId = toObjectId(req.user.userId);
                const reason = String(req.body?.reason || '').trim();
                if (!userId) return res.status(400).json({ message: "잘못된 사용자 정보입니다." });
                if (!reason) return res.status(400).json({ message: "탈퇴 이유를 입력해주세요." });
                if (reason.length > 1000) return res.status(400).json({ message: "탈퇴 이유는 1,000자 이하로 입력해주세요." });
                const user = await collections.users.findOne({ _id: userId });
                if (!user) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                if (user.isGuest) return res.status(403).json({ message: "게스트 계정은 탈퇴할 수 없습니다." });
                await collections.users.updateOne({ _id: userId }, { $set: {
                    isActive: false, deactivationReason: reason, deactivatedAt: new Date(), deactivatedBy: 'self'
                } });
                res.json({ message: "탈퇴 처리되었습니다. 기존에 제출한 사관 자료와 역사 기록은 그대로 남습니다." });
            } catch (error) {
                res.status(500).json({ message: "탈퇴 처리 중 오류가 발생했습니다.", error: error.message });
            }
        });

        // ─── 비밀번호 찾기 ───────────────────────────────────────────
        // POST /api/auth/forgot-password  : 아이디+이메일 확인 → 재설정 토큰 발급
        app.post('/api/auth/forgot-password', async (req, res) => {
            try {
                const { username, email } = req.body;
                if (!username || !email) {
                    return res.status(400).json({ message: '아이디와 이메일을 모두 입력해주세요.' });
                }

                // 아이디 존재 여부 먼저 확인
                const userByName = await collections.users.findOne({ username: username.trim() });
                if (!userByName) {
                    return res.status(404).json({ ok: false, field: 'username', message: `'${username.trim()}' 아이디를 찾을 수 없습니다.` });
                }

                // 이메일 일치 여부 확인
                const storedEmail = (userByName.email || '').trim().toLowerCase();
                const inputEmail = email.trim().toLowerCase();
                if (!storedEmail) {
                    return res.status(400).json({ ok: false, field: 'email', message: '해당 계정에 등록된 이메일이 없습니다. 관리자에게 문의하세요.' });
                }
                if (storedEmail !== inputEmail) {
                    return res.status(400).json({ ok: false, field: 'email', message: '이메일이 등록된 정보와 일치하지 않습니다.' });
                }

                const user = userByName;

                // 재설정 토큰 (1시간 유효)
                const crypto = require('crypto');
                const resetToken = crypto.randomBytes(32).toString('hex');
                const resetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1hr

                await collections.users.updateOne(
                    { _id: user._id },
                    { $set: { resetToken, resetExpires } }
                );

                const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
                const resetUrl = `${baseUrl}/reset-password.html?token=${resetToken}`;

                // 이메일 발송 (SMTP 설정 있을 때만)
                const smtpUser = process.env.SMTP_USER;
                const smtpPass = process.env.SMTP_PASS;
                if (smtpUser && smtpPass) {
                    const nodemailer = require('nodemailer');
                    const transporter = nodemailer.createTransport({
                        host: process.env.SMTP_HOST || 'smtp.gmail.com',
                        port: parseInt(process.env.SMTP_PORT || '587'),
                        secure: false,
                        auth: { user: smtpUser, pass: smtpPass }
                    });
                    await transporter.sendMail({
                        from: `"고려만리지도" <${smtpUser}>`,
                        to: user.email,
                        subject: '[고려만리지도] 비밀번호 재설정 안내',
                        html: `
                          <div style="font-family:sans-serif;max-width:480px;margin:0 auto;">
                            <h2 style="color:#8b2020;">고려만리지도 비밀번호 재설정</h2>
                            <p>안녕하세요, <b>${user.username}</b>님.</p>
                            <p>아래 버튼을 클릭하여 1시간 내로 비밀번호를 재설정하세요.</p>
                            <a href="${resetUrl}" style="display:inline-block;padding:10px 24px;background:#8b2020;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold;">비밀번호 재설정</a>
                            <p style="color:#888;font-size:12px;margin-top:16px;">이 요청을 하지 않으셨다면 무시하셔도 됩니다.</p>
                          </div>`
                    });
                    console.log(`[비밀번호 재설정] 이메일 발송: ${user.email}`);
                    res.json({ ok: true, emailSent: true, message: `${user.email} 로 재설정 링크를 발송했습니다. 받은편지함을 확인해주세요. (스팸함도 확인)` });
                } else {
                    // SMTP 미설정: 링크를 응답으로 직접 반환
                    console.log(`[비밀번호 재설정 링크] ${user.username} → ${resetUrl}`);
                    res.json({ ok: true, emailSent: false, resetUrl, message: '이메일 서버 미설정 상태입니다. 아래 링크로 직접 접속하세요.' });
                }
            } catch (err) {
                console.error('[forgot-password]', err);
                res.status(500).json({ message: '서버 오류가 발생했습니다.' });
            }
        });

        // POST /api/auth/reset-password  : 토큰 검증 → 새 비밀번호 저장
        app.post('/api/auth/reset-password', async (req, res) => {
            try {
                const { token, newPassword } = req.body;
                if (!token || !newPassword) {
                    return res.status(400).json({ message: '토큰과 새 비밀번호를 입력해주세요.' });
                }
                if (newPassword.length < 6) {
                    return res.status(400).json({ message: '비밀번호는 6자 이상이어야 합니다.' });
                }

                const user = await collections.users.findOne({
                    resetToken: token,
                    resetExpires: { $gt: new Date() }
                });

                if (!user) {
                    return res.status(400).json({ message: '유효하지 않거나 만료된 링크입니다. 다시 요청해주세요.' });
                }

                const hashed = await bcrypt.hash(newPassword, 10);
                await collections.users.updateOne(
                    { _id: user._id },
                    { $set: { password: hashed }, $unset: { resetToken: '', resetExpires: '' } }
                );

                console.log(`[비밀번호 재설정 완료] ${user.username}`);
                res.json({ ok: true, message: '비밀번호가 성공적으로 변경되었습니다. 로그인 페이지로 이동합니다.' });
            } catch (err) {
                console.error('[reset-password]', err);
                res.status(500).json({ message: '서버 오류가 발생했습니다.' });
            }
        });

        app.get('/api/admin/contributor-members', verifyAdmin, createContributorMemberSearch({ collections }));

        // GET: 모든 사용자 목록 (관리자 전용)
        app.get('/api/users', verifyAdminOnly, async (req, res) => {
            try {
                res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
                res.set('Pragma', 'no-cache');
                const users = await collections.users.find({}, { projection: { password: 0 } }).toArray();
                
                // 🚩 [추가] 각 사용자의 로그인 횟수 및 점수 집계
                const usersWithStats = await Promise.all(users.map(async (user) => {
                    const loginCount = await collections.loginLogs.countDocuments({ userId: user._id });
                    
                    // 기여도 통계 계산 (userId ObjectId 또는 username 문자열 양쪽 집계)
                    const contributionStats = await collections.contributions.aggregate([
                        { $match: { $or: [{ userId: user._id }, { username: user.username }] } },
                        {
                            $group: {
                                _id: null,
                                totalCount: { $sum: 1 },
                                approvedCount: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
                                totalVotes: { $sum: "$votes" }
                            }
                        }
                    ]).toArray();
                    
                    const stats = contributionStats[0] || { totalCount: 0, approvedCount: 0, totalVotes: 0 };
                    
                    // 점수 계산: RANK_CONFIG.scoreWeights 기준
                    const score = (stats.totalCount * RANK_CONFIG.scoreWeights.submitCount)
                                + (stats.approvedCount * RANK_CONFIG.scoreWeights.approvedCount)
                                + stats.totalVotes
                                + (user.reviewScore || 0)
                                + (user.approvalScore || 0)
                                + (user.attendancePoints || 0);
                    
                    // 🚩 최근 기여 날짜 조회 (마지막 활동 시각 계산용)
                    const lastContrib = await collections.contributions
                        .find({ userId: user._id })
                        .sort({ createdAt: -1 })
                        .limit(1)
                        .toArray();
                    const lastContributionAt = lastContrib.length > 0 ? lastContrib[0].createdAt : null;

                    return { 
                        ...user, 
                        loginCount,
                        score,
                        totalCount: stats.totalCount,
                        approvedCount: stats.approvedCount,
                        totalVotes: stats.totalVotes,
                        lastContributionAt
                    };
                }));

                res.json(usersWithStats);
            } catch (error) {
                res.status(500).json({ message: "사용자 목록 조회 실패", error: error.message });
            }
        });

        // 🚩 [추가] PUT: 사용자 정보 업데이트 (관리자 전용)
        app.put('/api/users/:id', verifyAdminOnly, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) {
                    return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                }

                const { username, email, role, password } = req.body;
                const normalizedEmail = normalizeUserEmail(email);
                if (!username || !normalizedEmail) {
                    return res.status(400).json({ message: "사용자 이름과 이메일을 입력해주세요." });
                }
                const updateData = { username, email: normalizedEmail, email_normalized: normalizedEmail, role };
                // position은 /designated-position API로 별도 처리

                // 사용자 이름 중복 확인 (자신 제외)
                const existingUser = await collections.users.findOne({ username, _id: { $ne: _id } });
                if (existingUser) {
                    return res.status(409).json({ message: "이미 존재하는 사용자 이름입니다." });
                }

                // 이메일 중복 확인 (자신 제외)
                const existingEmail = await collections.users.findOne(userEmailDuplicateQuery(normalizedEmail, _id));
                if (existingEmail) {
                    return res.status(409).json({ message: "이미 사용 중인 이메일입니다." });
                }

                // 비밀번호가 제공된 경우에만 해시하여 업데이트 객체에 추가
                if (password) {
                    updateData.password = await bcrypt.hash(password, 10);
                }

                const result = await collections.users.updateOne(
                    { _id: _id },
                    { $set: updateData }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                }

                res.json({ message: "사용자 정보 업데이트 성공" });
            } catch (error) {
                console.error("사용자 정보 업데이트 중 오류:", error);
                if (error?.code === 11000) {
                    return res.status(409).json({ message: "이미 사용 중인 사용자 이름 또는 이메일입니다." });
                }
                res.status(500).json({ message: "사용자 정보 업데이트 실패", error: error.message });
            }
        });

        // DELETE: 사용자 삭제 (관리자 전용)
        app.delete('/api/users/:id', verifyAdminOnly, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) {
                    return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                }
                const result = await collections.users.deleteOne({ _id: _id });
                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                }
                res.json({ message: "사용자 삭제 성공" });
            } catch (error) {
                res.status(500).json({ message: "사용자 삭제 실패", error: error.message });
            }
        });

        // PUT: 사용자 역할 수정 (관리자/최상위 관리자 전용)
        app.put('/api/users/:id/role', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const { role } = req.body;
                const _id = toObjectId(id);

                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                if (!['user', 'admin', 'superuser'].includes(role)) {
                    return res.status(400).json({ message: "유효하지 않은 역할입니다." });
                }

                const result = await collections.users.updateOne(
                    { _id: _id },
                    { $set: { role: role } }
                );

                if (result.matchedCount === 0) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                res.json({ message: "사용자 역할이 성공적으로 업데이트되었습니다." });
            } catch (error) {
                res.status(500).json({ message: "사용자 역할 업데이트 실패", error: error.message });
            }
        });

        // 🚩 [추가] admin 직급 강제 지정/해제 API (정3품~종9품만, 재상급 제외)
        app.put('/api/users/:id/designated-position', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const { designated_position } = req.body; // 직급명 문자열 또는 null(해제)
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });

                const validPositions = [
                    '수찬관', '직수찬관', '사관수찬', '시강학사',
                    '기거주', '기거사', '기거랑', '기거도위',
                    '수찬', '직문한', '주서', '검열', '정자', '수분권지'
                ];
                if (designated_position !== null && !validPositions.includes(designated_position)) {
                    return res.status(400).json({ message: "유효하지 않은 직급입니다." });
                }

                const result = await collections.users.updateOne(
                    { _id },
                    designated_position === null
                        ? { $unset: { designated_position: '' } }
                        : { $set: { designated_position } }
                );
                if (result.matchedCount === 0) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                invalidateRankingsCache();

                res.json({
                    message: designated_position === null
                        ? '직급 강제 지정이 해제되었습니다.'
                        : `직급이 [${designated_position}](으)로 강제 지정되었습니다.`
                });
            } catch (error) {
                res.status(500).json({ message: "직급 지정 실패", error: error.message });
            }
        });

        // 🚩 [추가] admin 재상급 직급 지정/해제 API
        app.put('/api/users/:id/designated-rank', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const { designated_rank } = req.body; // 1~4 숫자, 또는 null(해제)
                const _id = toObjectId(id);

                if (!_id) return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                if (designated_rank !== null && ![1,2,3,4].includes(designated_rank)) {
                    return res.status(400).json({ message: "재상급 순위는 1~4 또는 null이어야 합니다." });
                }

                const result = await collections.users.updateOne(
                    { _id },
                    designated_rank === null
                        ? { $unset: { designated_rank: '' } }
                        : { $set: { designated_rank } }
                );

                if (result.matchedCount === 0) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                invalidateRankingsCache();

                const rankNames = { 1: '정1품 감수국사', 2: '종1품 판사관사', 3: '정2품 수국사', 4: '종2품 동수국사' };

                // 🚩 [추가] 직급 지정 액티비티 로그
                if (designated_rank !== null) {
                    const targetUser = await collections.users.findOne({ _id }, { projection: { username: 1 } });
                    if (targetUser) {
                        await logActivity('rankup', targetUser.username, rankNames[designated_rank], null, { newPosition: rankNames[designated_rank] });
                    }
                }

                res.json({
                    message: designated_rank === null
                        ? '재상급 지정이 해제되었습니다.'
                        : `${rankNames[designated_rank]}(으)로 지정되었습니다.`
                });
            } catch (error) {
                res.status(500).json({ message: "재상급 지정 실패", error: error.message });
            }
        });

        // 🚩 [추가] 사용자 계정 잠금/해제
        app.put('/api/users/:id/lock', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const { lock } = req.body; // true: 잠금, false: 해제
                const _id = toObjectId(id);

                if (!_id) {
                    return res.status(400).json({ message: "잘못된 ID 형식입니다." });
                }
                if (typeof lock !== 'boolean') {
                    return res.status(400).json({ message: "잠금 상태(lock)는 boolean 값이어야 합니다." });
                }

                const result = await collections.users.updateOne(
                    { _id: _id },
                    { $set: { isLocked: lock } }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                }

                res.json({ message: `사용자 계정이 성공적으로 ${lock ? '잠금' : '해제'}되었습니다.` });
            } catch (error) {
                res.status(500).json({ message: "사용자 계정 상태 변경 실패", error: error.message });
            }
        });

        // 🚩 [추가] ----------------------------------------------------
        // 🏆 CONTRIBUTIONS (역사 복원 참여) API
        // ----------------------------------------------------

        // GET: 기여 목록 조회 (필터링 지원)
        app.get('/api/contributions', async (req, res) => {
            try {
                const { status, userId } = req.query;
                const query = {};
                if (status && status !== 'all') {
                    query.status = status;
                } else if (!status) {
                    // 기본 조회: approved/rejected는 제외 (지도에서 불필요)
                    query.status = { $in: ['pending', 'reviewed'] };
                }
                // status=all 이면 필터 없이 전체 반환 (관리자 페이지용)
                if (userId) {
                    try { query.userId = toObjectId(userId); }
                    catch (e) { query.userId = userId; }
                }

                const contributions = await collections.contributions.find(query)
                    .sort({ createdAt: -1 })
                    .toArray();

                if (contributions.length === 0) return res.json([]);

                // ⚡ 배치 처리: userId 집합을 한 번에 조회 (N+1 → 1쿼리)
                const allUserIds = [...new Set(contributions.flatMap(c => {
                    const ids = [];
                    if (c.userId)     ids.push(String(c.userId));
                    if (c.reviewerId) ids.push(String(c.reviewerId));
                    if (c.reviewedBy) ids.push(String(c.reviewedBy));
                    if (c.approverId) ids.push(String(c.approverId));
                    if (c.votedBy)    c.votedBy.forEach(id => ids.push(String(id)));
                    return ids;
                }))];

                const userDocs = await collections.users.find(
                    { _id: { $in: allUserIds.map(id => { try { return toObjectId(id); } catch { return id; } }) } },
                    { projection: { username: 1 } }
                ).toArray();
                const userMap = Object.fromEntries(userDocs.map(u => [String(u._id), u.username]));

                const result = contributions.map(contrib => {
                    const r = { ...contrib };

                    // username 보정
                    if (!r.username && r.userId) r.username = userMap[String(r.userId)] || null;

                    // votedBy → 이름 배열
                    if (r.votedBy && r.votedBy.length > 0) {
                        r.votedBy = r.votedBy.map(id => userMap[String(id)] || String(id));
                    }

                    // 검토자
                    if (contrib.reviewerId && contrib.reviewedAt) {
                        r.reviewerUsername = userMap[String(contrib.reviewerId)] || null;
                        r.reviewComment    = contrib.reviewComment || null;
                    }

                    // 승인자 (reviewedBy 필드)
                    if (contrib.reviewedBy) {
                        r.approverUsername = userMap[String(contrib.reviewedBy)] || null;
                    }

                    // 댓글 수
                    r.commentCount = (contrib.comments || []).length;

                    return r;
                });

                res.json(result);
            } catch (error) {
                res.status(500).json({ message: "기여 목록 조회 실패", error: error.message });
            }
        });

        // POST: 기여 제출 (역사 복원 핀 꼽기)
        app.post('/api/contributions', verifyToken, async (req, res) => {
            try {
                // 🚩 [추가] 게스트(서긍)는 사관 기록 제출 불가
                if (req.user.isGuest) {
                    return res.status(403).json({ message: '송나라 사신은 사관 기록을 제출할 수 없습니다.' });
                }

                const { name, lat, lng, description, category, evidence, year, month, source, content, heroResearch,
                        placeType, is_natural_feature, natural_feature_type, country_id, start_year, end_year, is_capital, new_country_name,
                        _forceUsername, _forceUserId } = req.body;
                const recordCategories = new Set(['historical_record', 'hero_research']);
                if (category === TRANSLATION_CATEGORY) return res.status(400).json({ message:'기사의 번역 제안 버튼을 이용해 주세요.' });

                // 지도 마커 연구는 위치를 지정한 경우에만 접수합니다.
                if (!recordCategories.has(category)) {
                    if (typeof lat !== 'number' || typeof lng !== 'number'
                        || !Number.isFinite(lat) || !Number.isFinite(lng)
                        || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
                        return res.status(400).json({ message: '지도에서 위치를 선택해 주세요. 유효한 위도(-90~90)와 경도(-180~180)가 필요합니다.' });
                    }
                }

                // 🚩 [추가] 관리자가 대신 기여자 이름/ID를 지정할 수 있음
                const isAdmin = req.user.position === 'admin';
                let effectiveUsername = req.user.username;
                let effectiveUserId = req.user.userId;
                if (isAdmin && _forceUsername) {
                    effectiveUsername = _forceUsername;
                    // _forceUserId가 있으면 사용, 없으면 admin userId 유지
                    if (_forceUserId) {
                        try { effectiveUserId = _forceUserId; } catch(e) {}
                    }
                }
                
                // 🚩 [검증] 성/도시인 경우 연도와 국가 필수
                if (!is_natural_feature && !recordCategories.has(category)) {
                    if (!start_year && start_year !== 0) {
                        return res.status(400).json({ message: "성/도시의 경우 시작 연도를 입력해야 합니다." });
                    }
                    if (!country_id) {
                        return res.status(400).json({ message: "성/도시의 경우 소속 국가를 선택해야 합니다." });
                    }
                }
                
                // 🚩 [추가] 사관 기록의 경우 다른 필드 구조 사용
                let newContribution;
                if (recordCategories.has(category)) {
                    const sanitizedHeroResearch = category === 'hero_research' && heroResearch ? {
                        create_new_hero: !!heroResearch.create_new_hero,
                        name_ko: String(heroResearch.name_ko || '').trim(),
                        name_zh: String(heroResearch.name_zh || '').trim(),
                        hero_type: String(heroResearch.hero_type || 'general').trim(),
                        faction: String(heroResearch.faction || '').trim(),
                        start_year: heroResearch.start_year != null && !Number.isNaN(parseInt(heroResearch.start_year)) ? parseInt(heroResearch.start_year) : null,
                        end_year: heroResearch.end_year != null && !Number.isNaN(parseInt(heroResearch.end_year)) ? parseInt(heroResearch.end_year) : null,
                        title: String(heroResearch.title || '').trim()
                    } : null;
                    if (sanitizedHeroResearch?.create_new_hero && (!sanitizedHeroResearch.name_ko || !sanitizedHeroResearch.faction || sanitizedHeroResearch.start_year == null || Number.isNaN(sanitizedHeroResearch.start_year))) {
                        return res.status(400).json({ message: "신규 영웅 생성에는 이름, 소속/국가, 활동 시작 연도가 필요합니다." });
                    }
                    newContribution = {
                        userId: toObjectId(effectiveUserId),
                        username: effectiveUsername,
                        name, year,
                        month: Math.min(12, Math.max(1, parseInt(month, 10) || 1)),
                        source, content, category, evidence,
                        heroResearch: sanitizedHeroResearch,
                        status: 'pending',
                        votes: 0,
                        votedBy: [],
                        reviewerId: null,
                        reviewedAt: null,
                        createdAt: new Date()
                    };
                } else {
                    // 지도 기반 기여 (성/도시 + 자연지물)
                    newContribution = {
                        userId: toObjectId(effectiveUserId),
                        username: effectiveUsername,
                        name: (name || '').trim(),
                        lat, lng, description, category, evidence,
                        placeType: placeType || 'city',
                        is_natural_feature: !!is_natural_feature,
                        natural_feature_type: natural_feature_type || null,
                        country_id: country_id || null,
                        start_year: is_natural_feature ? -5000 : (start_year != null ? parseInt(start_year) : null),
                        end_year: is_natural_feature ? null : (end_year != null ? parseInt(end_year) : null),
                        is_capital: is_natural_feature ? false : (!!is_capital),
                        new_country_name: (!is_natural_feature && new_country_name) ? new_country_name.trim() : null,
                        status: 'pending',
                        votes: 0,
                        votedBy: [],
                        reviewerId: null,
                        reviewedAt: null,
                        createdAt: new Date()
                    };
                }

                // 수찬관 이상의 사용자를 검토자로 할당 (랜덤, 본인 제외)
                const reviewerPositions = RANK_CONFIG.roles.assignable;
                const availableReviewers = await collections.users.find({
                    position: { $in: reviewerPositions },
                    _id: { $ne: toObjectId(req.user.userId) } // 자신 제외
                }).toArray();

                if (availableReviewers.length > 0) {
                    const randomReviewer = availableReviewers[Math.floor(Math.random() * availableReviewers.length)];
                    newContribution.reviewerId = randomReviewer._id;
                }
                // 검토자가 없으면 관리자가 직접 승인하도록 함

                const result = await collections.contributions.insertOne(newContribution);
                // 🚩 [수정] 생성된 객체 반환 (ID 포함)
                const createdContribution = { ...newContribution, _id: result.insertedId };

                // 🚩 [추가] 기여 제출 액티비티 로그
                await logActivity('submit', effectiveUsername, req.user.position || '', newContribution.name || '사관 기록', { category }, req.user.userId);
                
                res.status(201).json({ 
                    message: recordCategories.has(category) ? "사관 기록이 접수되었습니다. 검토 후 반영됩니다." : "역사 복원 제안이 접수되었습니다. 검토 후 지도에 반영됩니다.",
                    contribution: createdContribution 
                });
            } catch (error) {
                res.status(500).json({ message: "제안 접수 실패", error: error.message });
            }
        });

        // PUT: 기여 추천 (투표)
        app.put('/api/contributions/:id/vote', verifyToken, async (req, res) => {
            try {
                // 🚩 [추가] 게스트(서긍)는 추천 불가
                if (req.user.isGuest) {
                    return res.status(403).json({ message: '송나라 사신은 추천할 수 없습니다.' });
                }

                const { id } = req.params;
                const userId = req.user.userId;
                const _id = toObjectId(id);

                const contribution = await collections.contributions.findOne({ _id });
                if (!contribution) return res.status(404).json({ message: "항목을 찾을 수 없습니다." });

                // 이미 투표했는지 확인
                if (contribution.votedBy && contribution.votedBy.includes(userId)) {
                    return res.status(400).json({ message: "이미 추천했습니다." });
                }

                // 🚩 [추가] 일일 추천 제한 10회 체크
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const tomorrow = new Date(today);
                tomorrow.setDate(tomorrow.getDate() + 1);

                const todayVoteCount = await collections.contributions.countDocuments({
                    votedBy: userId,
                    updatedAt: { $gte: today, $lt: tomorrow }
                });

                // 오늘 이미 본인이 추천한 총 횟수 계산 (더 정확한 방법)
                const allContributions = await collections.contributions.find({
                    votedBy: userId
                }).toArray();
                
                // 각 contribution의 votedBy에서 userId가 오늘 추가되었는지 확인하기 어려우므로
                // users 컬렉션에 dailyVoteCount 필드를 사용
                const user = await collections.users.findOne({ _id: toObjectId(userId) });
                const lastVoteDate = user?.lastVoteDate ? new Date(user.lastVoteDate) : null;
                let dailyVoteCount = user?.dailyVoteCount || 0;

                // 날짜가 바뀌었으면 카운트 리셋
                if (!lastVoteDate || lastVoteDate < today) {
                    dailyVoteCount = 0;
                }

                if (dailyVoteCount >= RANK_CONFIG.limits.dailyVotes) {
                    return res.status(400).json({ message: `일일 추천 제한(${RANK_CONFIG.limits.dailyVotes}회)을 초과했습니다. 내일 다시 시도해주세요.` });
                }

                await collections.contributions.updateOne(
                    { _id },
                    { $inc: { votes: 1 }, $push: { votedBy: userId } }
                );

                // 🚩 [추가] 일일 추천 카운트 업데이트
                await collections.users.updateOne(
                    { _id: toObjectId(userId) },
                    { 
                        $set: { lastVoteDate: new Date() },
                        $inc: { dailyVoteCount: 1 }
                    }
                );

                // 최신 데이터 조회
                const updatedContribution = await collections.contributions.findOne({ _id });
                invalidateRankingsCache();
                res.json({ 
                    message: "추천하였습니다.", 
                    votes: updatedContribution.votes || 0, 
                    action: 'vote',
                    remainingVotes: RANK_CONFIG.limits.dailyVotes - dailyVoteCount - 1  // 남은 추천 횟수
                });
            } catch (error) {
                res.status(500).json({ message: "투표 실패", error: error.message });
            }
        });

        // PUT: 기여 상태 변경 (동수국사 이상 승인/거절)
        app.put('/api/contributions/:id/status', verifyApprover, async (req, res) => {
            try {
                const { id } = req.params;
                const { status } = req.body; // 'approved' or 'rejected'
                const adminUserId = req.user.userId;
                
                const contribution = await collections.contributions.findOne({ _id: toObjectId(id) });
                if (!contribution) return res.status(404).json({ message: "항목을 찾을 수 없습니다." });

                if (contribution.category === TRANSLATION_CATEGORY) {
                    if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ message:'잘못된 심사 상태입니다.' });
                    return handleTranslationTransition(req, res, status === 'approved' ? 'approve' : 'reject');
                }

                // 같은 상태로의 재요청은 점수·활동 로그·마커 생성을 반복하지 않는다.
                // 이미 승인된 기여에서 생성된 마커를 일반 수정할 때 발생하던 중복 승인 방어.
                if (contribution.status === status) {
                    return res.json({ message: status === 'approved' ? '이미 승인된 항목입니다.' : '이미 처리된 항목입니다.', unchanged: true });
                }
                
                await collections.contributions.updateOne(
                    { _id: toObjectId(id) },
                    { 
                        $set: { 
                            status,
                            reviewedAt: new Date(),
                            reviewedBy: adminUserId // 승인/거절한 관리자 ID
                        } 
                    }
                );
                
                // 승인 시 검토자와 승인자에게 보너스 점수 부여
                if (status === 'approved') {
                    // 검토자에게 reviewBonus 부여
                    if (contribution.reviewerId) {
                        await collections.users.updateOne(
                            { _id: contribution.reviewerId },
                            { $inc: { reviewScore: RANK_CONFIG.limits.reviewBonus } }
                        );
                    }
                    
                    // 승인한 관리자에게 approvalBonus 부여
                    await collections.users.updateOne(
                        { _id: toObjectId(adminUserId) },
                        { $inc: { approvalScore: RANK_CONFIG.limits.approvalBonus } }
                    );
                    
                    // 🚩 [핵심] 승인 시 castle 컬렉션에 자동 삽입 (지도 기반 기여만)
                    if (contribution.lat && contribution.lng && contribution.category !== 'historical_record') {
                        try {
                            const isNatural = !!contribution.is_natural_feature;
                            // 시간 기반 자연지물(고분/묘 등)은 실제 연도 사용, 그 외 지형은 -5000 (항상 표시)
                            const naturalTimeTypes = ['tomb', 'construction', 'hunting', 'buffalo', 'horse', 'camel', 'mongky'];
                            const natType = contribution.natural_feature_type || 'other';
                            const isTimeBased = isNatural && naturalTimeTypes.includes(natType);
                            const startYear = isNatural
                                ? (isTimeBased ? (contribution.start_year != null ? contribution.start_year : -5000) : -5000)
                                : (contribution.start_year != null ? contribution.start_year : -5000);
                            const endYear = isNatural
                                ? (isTimeBased ? (contribution.end_year != null ? contribution.end_year : null) : null)
                                : (contribution.end_year != null ? contribution.end_year : null);
                            const countryId = contribution.country_id || null;
                            
                            // history 배열 구성 (자연지물은 빈 배열)
                            const history = [];
                            if (!isNatural && countryId) {
                                history.push({
                                    name: (contribution.name || '').trim(),
                                    country_id: countryId,
                                    start_year: startYear,
                                    start_month: 1,
                                    end_year: endYear,
                                    end_month: endYear ? 12 : null,
                                    is_capital: false,
                                    is_battle: false
                                });
                            }
                            
                // 🚩 [중복 방지] 이미 같은 contribution에서 생성된 castle이 있으면 스킵
                const existingCastle = await collections.castle.findOne({
                    originContributionId: contribution._id.toString(),
                    $or: [{ deleted: { $exists: false } }, { deleted: false }]
                });
                if (existingCastle) {
                    console.log(`⚠️ [승인→Castle 스킵] '${contribution.name}' 이미 castle 존재 (ID: ${existingCastle._id})`);
                    const message = '검토가 완료되었습니다.';
                    await logActivity('approve', req.user.username, req.user.position || '', contribution.name || '사관 기록', {
                        category: contribution.category || null, isNew: false, castle_id: existingCastle._id.toString()
                    }, req.user.userId);
                    return res.json({ message, castle: existingCastle });
                }

                const newCastle = {
                    name: (contribution.name || '').trim(),
                    lat: contribution.lat,
                    lng: contribution.lng,
                    photo: null,
                    desc: contribution.description || '',
                    is_capital: false,
                    is_battle: false,
                    is_military_flag: false,
                    is_natural_feature: isNatural,
                    is_label: false,
                    label_type: null,
                    label_color: '#ffffff',
                    label_size: 'medium',
                    natural_feature_type: contribution.natural_feature_type || null,
                    built_year: startYear,
                    built_month: 1,
                    destroyed_year: endYear,
                    destroyed_month: endYear ? 12 : null,
                    custom_icon: null,
                    icon_width: null,
                    icon_height: null,
                    originContributionId: contribution._id.toString(),
                    history: history,
                    country_id: countryId ? toObjectId(countryId) : null,
                    createdBy: contribution.username,
                    path_data: []
                };
                
                const castleResult = await collections.castle.insertOne(newCastle);
                logCRUD('CREATE', 'Castle (from contribution)', newCastle.name, `(ID: ${castleResult.insertedId}, ContribID: ${contribution._id})`);
                console.log(`✅ [승인→Castle] '${newCastle.name}' castle에 자동 삽입 완료 (is_natural: ${isNatural})`);
                            const insertedCastle = await collections.castle.findOne({ _id: castleResult.insertedId });
                // 🔄 [자동화] 기여 승인 castle 생성 → 메모리 캐시 즉시 패치
                if (insertedCastle) patchCastleInStaticFile('upsert', insertedCastle);
                            const message = '검토가 완료되었습니다.';
                            // 🚩 [수정] logActivity를 return 전에 await 호출
                            await logActivity('approve', req.user.username, req.user.position || '', contribution.name || '사관 기록', {
                                category: contribution.category || null, isNew: true, castle_id: castleResult.insertedId.toString()
                            }, req.user.userId);
                            return res.json({ message, castle: insertedCastle });
                        } catch (castleError) {
                            console.error('❌ [승인→Castle] castle 삽입 실패:', castleError.message);
                            // castle 삽입 실패해도 승인 자체는 성공으로 처리
                        }
                    }
                }
                
                const message = status === 'approved' ? '검토가 완료되었습니다.' : '검토가 거부되었습니다.';
                // 🚩 [추가] 승인 시 활동 소식 피드에 기록
                if (status === 'approved') {
                    await logActivity('approve', req.user.username, req.user.position || '', contribution.name || '사관 기록', {
                        category: contribution.category || null, isNew: false
                    }, req.user.userId);
                }
                invalidateRankingsCache(); // 점수 변경 → 랭킹 캐시 무효화
                res.json({ message });
            } catch (error) {
                res.status(500).json({ message: "상태 변경 실패", error: error.message });
            }
        });

        // 🚩 [추가] DELETE: 본인 사료 삭제 (승인 전에만 가능)
        app.delete('/api/contributions/:id/my', verifyToken, async (req, res) => {
            try {
                const { id } = req.params;
                const userId = req.user.userId;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: '잘못된 ID 형식입니다.' });

                const contribution = await collections.contributions.findOne({ _id });
                if (!contribution) return res.status(404).json({ message: '항목을 찾을 수 없습니다.' });

                // 본인 사료인지 확인
                if (contribution.userId.toString() !== userId) {
                    return res.status(403).json({ message: '본인이 제출한 사료만 삭제할 수 있습니다.' });
                }

                // 승인된 사료는 삭제 불가
                if (contribution.status === 'approved') {
                    return res.status(400).json({ message: '이미 승인된 사료는 삭제할 수 없습니다.' });
                }

                const result = await collections.contributions.deleteOne({ _id });
                if (result.deletedCount === 0) {
                    return res.status(500).json({ message: '삭제에 실패했습니다.' });
                }

                // 제출자의 totalCount 감소
                await collections.users.updateOne(
                    { _id: toObjectId(userId) },
                    { $inc: { totalCount: -1 } }
                );

                res.json({ message: '사료가 삭제되었습니다.' });
            } catch (error) {
                res.status(500).json({ message: '삭제 실패', error: error.message });
            }
        });

        // DELETE: 기여 삭제 (관리자 전용)
        app.delete('/api/contributions/:id', verifyAdmin, async (req, res) => {
            try {
                const { id } = req.params;
                const _id = toObjectId(id);
                if (!_id) return res.status(400).json({ message: '잘못된 ID 형식입니다.' });

                const contribution = await collections.contributions.findOne({ _id });
                if (!contribution) return res.status(404).json({ message: '항목을 찾을 수 없습니다.' });

                const result = await collections.contributions.deleteOne({ _id });
                if (result.deletedCount === 0) {
                    return res.status(500).json({ message: '삭제에 실패했습니다.' });
                }

                // 승인된 항목인 경우 검토자/승인자의 점수를 되돌립니다.
                if (contribution.status === 'approved') {
                    try {
                        if (contribution.reviewerId) {
                            await collections.users.updateOne(
                                { _id: toObjectId(contribution.reviewerId) },
                                { $inc: { reviewScore: -5 } }
                            );
                        }
                        if (contribution.reviewedBy) {
                            await collections.users.updateOne(
                                { _id: toObjectId(contribution.reviewedBy) },
                                { $inc: { approvalScore: -5 } }
                            );
                        }
                    } catch (scoreErr) {
                        // 점수 되돌리기 실패는 로그만 남기고 삭제는 성공으로 처리
                        console.error('기여 삭제 후 점수 되돌리기 실패:', scoreErr.message);
                    }
                }

                res.json({ message: '사료가 삭제되었습니다.' });
            } catch (error) {
                res.status(500).json({ message: '삭제 실패', error: error.message });
            }
        });

        // GET: 명예의 전당 (랭킹)
        // ⚡ 캐시: 3분간 유지 (매 요청마다 heavy aggregation 재실행 방지)
        let _rankingsCache = null;
        let _rankingsCacheTime = 0;
        const RANKINGS_CACHE_TTL = 3 * 60 * 1000; // 3분
        function invalidateRankingsCache() { _rankingsCache = null; }
        invalidateTranslationRankings = invalidateRankingsCache;

        app.get('/api/rankings', async (req, res) => {
            try {
                // 캐시 히트
                if (_rankingsCache && Date.now() - _rankingsCacheTime < RANKINGS_CACHE_TTL) {
                    return res.json(_rankingsCache);
                }
                console.log('🏆 [랭킹 조회] 시작');
                
                // 랭킹에서 숨길 계정 (관리용 계정 등 비회원)
                const RANKING_HIDDEN_USERS = ['서긍'];

                // 🚩 [수정] users 컬렉션 기반으로 랭킹 계산 (승인만 한 사용자도 포함)
                const rankings = await collections.users.aggregate([
                    {
                        $match: { username: { $nin: RANKING_HIDDEN_USERS } }
                    },
                    {
                        $lookup: {
                            from: "contributions",
                            let: { userId: "$_id" },
                            pipeline: [
                                {
                                    $match: {
                                        $expr: { $eq: ["$userId", "$$userId"] }
                                    }
                                },
                                {
                                    $group: {
                                        _id: null,
                                        totalCount: { $sum: 1 },
                                        approvedCount: {
                                            $sum: {
                                                $cond: [{ $eq: ["$status", "approved"] }, 1, 0]
                                            }
                                        },
                                        totalVotes: { $sum: "$votes" }
                                    }
                                }
                            ],
                            as: "contributionStats"
                        }
                    },
                    {
                        $lookup: {
                            from: "contributions",
                            let: { userId: "$_id" },
                            pipeline: [
                                {
                                    $match: {
                                        $expr: { $eq: ["$reviewerId", "$$userId"] }
                                    }
                                },
                                {
                                    $count: "reviewedCount"
                                }
                            ],
                            as: "reviewStats"
                        }
                    },
                    {
                        $lookup: {
                            from: "contributions",
                            let: { userId: "$_id" },
                            pipeline: [
                                {
                                    $match: {
                                        $expr: { $eq: ["$approverId", "$$userId"] }
                                    }
                                },
                                {
                                    $count: "approvedByCount"
                                }
                            ],
                            as: "approvalStats"
                        }
                    },
                    {
                        $unwind: {
                            path: "$contributionStats",
                            preserveNullAndEmptyArrays: true
                        }
                    },
                    {
                        $unwind: {
                            path: "$reviewStats",
                            preserveNullAndEmptyArrays: true
                        }
                    },
                    {
                        $unwind: {
                            path: "$approvalStats",
                            preserveNullAndEmptyArrays: true
                        }
                    },
                    {
                        $project: {
                            username: 1,
                            role: 1,
                            designated_rank: 1,
                            designated_position: 1,
                            totalCount: { $ifNull: ["$contributionStats.totalCount", 0] },
                            approvedCount: { $ifNull: ["$contributionStats.approvedCount", 0] },
                            totalVotes: { $ifNull: ["$contributionStats.totalVotes", 0] },
                            reviewedCount: { $ifNull: ["$reviewStats.reviewedCount", 0] },
                            approvedByCount: { $ifNull: ["$approvalStats.approvedByCount", 0] },
                            reviewScore: { $ifNull: ["$reviewScore", 0] },
                            approvalScore: { $ifNull: ["$approvalScore", 0] },
                            attendancePoints: { $ifNull: ["$attendancePoints", 0] },
                            position: { $switch: buildPositionSwitch() },
                            score: {
                                $add: [
                                    { $multiply: [{ $ifNull: ["$contributionStats.totalCount", 0] }, RANK_CONFIG.scoreWeights.submitCount] },
                                    { $multiply: [{ $ifNull: ["$contributionStats.approvedCount", 0] }, RANK_CONFIG.scoreWeights.approvedCount] },
                                    { $ifNull: ["$contributionStats.totalVotes", 0] },
                                    { $ifNull: ["$reviewScore", 0] },
                                    { $ifNull: ["$approvalScore", 0] },
                                    { $ifNull: ["$attendancePoints", 0] }
                                ]
                            }
                        }
                    },
                    // { $match: { score: { $gt: 0 } } },  // 점수가 0인 사용자도 포함
                    { $sort: { score: -1 } }
                    // { $limit: 100 }  // 제한 제거 - 모든 사용자 표시
                ]).toArray();

                const rankingUserIds = new Set(rankings.map(user => String(user._id)));
                const voteParticipationByUser = new Map();
                const addVoteParticipation = (rawUserId) => {
                    const userId = String(rawUserId || '');
                    if (!userId || !rankingUserIds.has(userId)) return;
                    voteParticipationByUser.set(userId, (voteParticipationByUser.get(userId) || 0) + 1);
                };

                const [contributionVoteDocs, kingVoteDocs] = await Promise.all([
                    collections.contributions.find(
                        { votedBy: { $exists: true, $ne: [] } },
                        { projection: { votedBy: 1 } }
                    ).toArray(),
                    collections.kings.find(
                        {},
                        { projection: { 'kings.voted_by': 1, 'kings.worst_voted_by': 1 } }
                    ).toArray()
                ]);

                contributionVoteDocs.forEach((contribution) => {
                    if (!Array.isArray(contribution.votedBy)) return;
                    contribution.votedBy.forEach(addVoteParticipation);
                });

                kingVoteDocs.forEach((doc) => {
                    const kingsList = Array.isArray(doc.kings) ? doc.kings : [];
                    kingsList.forEach((king) => {
                        if (Array.isArray(king.voted_by)) king.voted_by.forEach(addVoteParticipation);
                        if (Array.isArray(king.worst_voted_by)) king.worst_voted_by.forEach(addVoteParticipation);
                    });
                });

                rankings.forEach((user) => {
                    const participationCount = voteParticipationByUser.get(String(user._id)) || 0;
                    const participationScore = participationCount * RANK_CONFIG.scoreWeights.voteParticipation;
                    user.voteParticipationCount = participationCount;
                    user.voteParticipationScore = participationScore;
                    user.score = (user.score || 0) + participationScore;
                });

                rankings.sort((a, b) => (b.score || 0) - (a.score || 0));

                console.log(`🏆 [랭킹 조회] ${rankings.length}명 조회 완료`);
                if (rankings.length > 0) {
                    console.log('🏆 [랭킹 첫 번째 사용자 샘플]:', {
                        username: rankings[0].username,
                        totalCount: rankings[0].totalCount,
                        approvedCount: rankings[0].approvedCount,
                        totalVotes: rankings[0].totalVotes,
                        voteParticipationCount: rankings[0].voteParticipationCount,
                        reviewScore: rankings[0].reviewScore,
                        approvalScore: rankings[0].approvalScore,
                        score: rankings[0].score
                    });
                }

                // ⚡ aggregation $switch의 position은 attendancePoints 누락 가능성 있으므로
                // JS 단계에서 실제 score 기준으로 일반 직급을 재설정 (재상급은 아래에서 덮어씀)
                rankings.forEach((user) => {
                    if (!user.designated_rank && !user.designated_position) {
                        user.position = getPosition(user.score);
                    }
                });

                // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
                // 재상급 직급 결정 규칙
                //  · designated_rank(admin 수동 지정)는 점수 무관 우선 적용
                //  · 그 외: 종2품 최소 점수(3100) 이상인 사람 중 점수 상위 4명
                //    → 각각 rank 1~4 타이틀 부여 (감수국사~동수국사)
                //  · 재상급 조건 미충족 → 정3품 수찬관으로 자동 강등
                // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

                // 1단계: designated_position / designated_rank 적용
                // 구버전 형식(품계 없음) → 품계 포함 형식으로 정규화하는 서버 헬퍼
                const normalizePositionServer = (pos) => {
                    if (!pos) return pos;
                    if (/^(정|종)[0-9]품/.test(pos)) return pos; // 이미 품계 포함
                    // 이름만 있는 경우 tiers에서 찾아 grade 붙이기
                    for (const t of RANK_CONFIG.tiers) {
                        if (pos === t.name || pos === t.fullName) return `${t.grade} ${t.fullName}`;
                    }
                    for (const mt of RANK_CONFIG.ministerTiers) {
                        if (pos === mt.name || pos === mt.fullName) return `${mt.grade} ${mt.fullName}`;
                    }
                    return pos;
                };

                const designatedSlots = new Set();
                rankings.forEach((user) => {
                    if (user.designated_position) {
                        user.position = normalizePositionServer(user.designated_position);
                        user.isDesignatedPosition = true;
                    }
                    if (user.designated_rank) {
                        const mt = RANK_CONFIG.ministerTiers.find(t => t.rank === user.designated_rank);
                        if (mt) {
                            user.position = `${mt.grade} ${mt.fullName}`;
                            user.isMinister = true;
                            user.isDesignated = true;
                            designatedSlots.add(user.designated_rank);
                        }
                    }
                });

                // 2단계: 점수 경쟁으로 빈 재상급 자리 채우기
                //   · designated_position / designated_rank 적용된 사용자 제외
                //   · 종2품 최소 점수(3100) 이상이어야 재상급 자격
                //   · rankings는 이미 score 내림차순 정렬되어 있음
                const MINISTER_MIN_SCORE = RANK_CONFIG.ministerTiers[RANK_CONFIG.ministerTiers.length - 1].minScore; // 3100
                let competitiveRank = 1;
                rankings.forEach((user) => {
                    if (user.isDesignated || user.isDesignatedPosition) return;

                    // 빈 slot 찾기 (designated로 채워진 slot 건너뜀)
                    while (competitiveRank <= RANK_CONFIG.ministerTiers.length && designatedSlots.has(competitiveRank)) {
                        competitiveRank++;
                    }

                    if (competitiveRank <= RANK_CONFIG.ministerTiers.length && user.score >= MINISTER_MIN_SCORE) {
                        // 해당 slot의 개별 minScore도 충족해야 함
                        const mt = RANK_CONFIG.ministerTiers.find(t => t.rank === competitiveRank);
                        if (mt && user.score >= mt.minScore) {
                            user.position = `${mt.grade} ${mt.fullName}`;
                            user.isMinister = true;
                            competitiveRank++;
                        } else {
                            // 이 slot의 minScore 미달 → 더 이상 재상급 없음 (이후 모두 탈락)
                            competitiveRank = RANK_CONFIG.ministerTiers.length + 1;
                            // 이 사용자는 점수 기반 일반 직급으로
                            user.position = getPosition(user.score);
                            user.isMinister = false;
                        }
                    } else {
                        // 종2품 최소 점수 미달 또는 모든 slot 채워짐 → 일반 직급
                        user.position = getPosition(user.score);
                        user.isMinister = false;
                    }
                });

                // rank 최종 정리
                rankings.forEach((user, index) => { user.rank = index + 1; });

                // 캐시 저장
                _rankingsCache = rankings;
                _rankingsCacheTime = Date.now();

                // 모든 사용자 반환
                res.json(rankings);
            } catch (error) {
                res.status(500).json({ message: "랭킹 조회 실패", error: error.message });
            }
        });

        // 첫 화면 카드용: 전체 랭킹을 만들지 않고 kings 배열에서 후보 1명만 추출한다.
        app.get('/api/hero-rankings/random', async (req, res) => {
            try {
                const voterId = getHeroVoteVoterId(req);
                const candidates = await collections.kings.aggregate([
                    { $match: { 'kings.0': { $exists: true } } },
                    { $sample: { size: 8 } },
                    { $unwind: { path: '$kings', includeArrayIndex: 'kingIndex' } },
                    { $sample: { size: 12 } },
                    { $project: { country_id: 1, king: '$kings', kingIndex: 1 } }
                ]).toArray();
                if (!candidates.length) return res.status(404).json({ message: '표시할 인물이 없습니다.' });

                const candidate = candidates.find(item => {
                    const heroVoters = Array.isArray(item.king?.voted_by) ? item.king.voted_by.map(String) : [];
                    const villainVoters = Array.isArray(item.king?.worst_voted_by) ? item.king.worst_voted_by.map(String) : [];
                    return !heroVoters.includes(voterId) && !villainVoters.includes(voterId);
                }) || candidates[0];
                const countryId = String(candidate.country_id || '');
                const country = await collections.countries.findOne(
                    { _id: { $in: countryIdQueryValues(countryId) } },
                    { projection: { _id: 1, name: 1, color: 1, ethnicity: 1 } }
                );
                const king = candidate.king || {};
                const normalized = normalizeKingSchema(king, country, countryId);
                const sourceRefId = king._id ? String(king._id) : String(candidate.kingIndex);
                const heroId = kingHeroId(countryId, sourceRefId);
                res.set('Cache-Control', 'no-store');
                res.json({
                    _id: heroId,
                    name_ko: normalized.name_ko || king.name || '이름 미상',
                    name_zh: normalized.name_zh || '',
                    faction: normalized.faction || country?.name || '',
                    hero_type: normalized.hero_type,
                    birth_year: normalized.birth_year,
                    death_year: normalized.death_year,
                    avatar_url: normalized.avatar_url || '',
                    has_voted: Array.isArray(king.voted_by) && king.voted_by.map(String).includes(voterId),
                    has_worst_voted: Array.isArray(king.worst_voted_by) && king.worst_voted_by.map(String).includes(voterId)
                });
            } catch (error) {
                console.error('[GET /api/hero-rankings/random] 오류:', error);
                res.status(500).json({ message: '랜덤 인물 조회 실패' });
            }
        });

        // 랜덤 카드 다음 후보용: 상세 데이터 없이 ID 10개만 가볍게 반환한다.
        app.get('/api/hero-rankings/random-batch', async (req, res) => {
            try {
                const voterId = getHeroVoteVoterId(req);
                const limit = Math.min(10, Math.max(1, parseInt(req.query.limit, 10) || 10));
                const excludedIds = new Set(
                    String(req.query.exclude || '').split(',').map(value => value.trim()).filter(Boolean).slice(0, 30)
                );
                const candidates = await collections.kings.aggregate([
                    { $match: { 'kings.0': { $exists: true } } },
                    { $sample: { size: 16 } },
                    { $unwind: { path: '$kings', includeArrayIndex: 'kingIndex' } },
                    { $sample: { size: Math.max(40, limit * 4) } },
                    {
                        $project: {
                            country_id: 1,
                            kingIndex: 1,
                            source_ref_id: '$kings._id',
                            voted_by: '$kings.voted_by',
                            worst_voted_by: '$kings.worst_voted_by'
                        }
                    }
                ]).toArray();
                const ids = [];
                const seen = new Set(excludedIds);
                for (const row of candidates) {
                    const sourceRefId = row.source_ref_id ? String(row.source_ref_id) : String(row.kingIndex);
                    const heroId = kingHeroId(String(row.country_id || ''), sourceRefId);
                    if (seen.has(heroId)) continue;
                    const heroVoters = Array.isArray(row.voted_by) ? row.voted_by.map(String) : [];
                    const villainVoters = Array.isArray(row.worst_voted_by) ? row.worst_voted_by.map(String) : [];
                    if (heroVoters.includes(voterId) || villainVoters.includes(voterId)) continue;
                    seen.add(heroId);
                    ids.push(heroId);
                    if (ids.length >= limit) break;
                }
                res.set('Cache-Control', 'private, no-store');
                res.json({ ids });
            } catch (error) {
                console.error('[GET /api/hero-rankings/random-batch] 오류:', error);
                res.status(500).json({ message: '랜덤 후보 묶음 조회 실패' });
            }
        });

        // 개인 투표 상태만 반환한다. 공개 랭킹 응답과 분리해 CDN 캐시를 가능하게 한다.
        app.get('/api/hero-rankings/vote-state', async (req, res) => {
            try {
                const voterId = getHeroVoteVoterId(req);
                const rows = await collections.kings.aggregate([
                    {
                        $match: {
                            $or: [
                                { 'kings.voted_by': voterId },
                                { 'kings.worst_voted_by': voterId }
                            ]
                        }
                    },
                    { $unwind: { path: '$kings', includeArrayIndex: 'kingIndex' } },
                    {
                        $match: {
                            $or: [
                                { 'kings.voted_by': voterId },
                                { 'kings.worst_voted_by': voterId }
                            ]
                        }
                    },
                    {
                        $project: {
                            country_id: 1,
                            kingIndex: 1,
                            person_id: '$kings.person_id',
                            source_ref_id: '$kings._id',
                            has_voted: { $in: [voterId, { $ifNull: ['$kings.voted_by', []] }] },
                            has_worst_voted: { $in: [voterId, { $ifNull: ['$kings.worst_voted_by', []] }] }
                        }
                    }
                ]).toArray();
                const heroVoteKeys = new Set();
                const villainVoteKeys = new Set();
                rows.forEach(row => {
                    const sourceRefId = row.source_ref_id ? String(row.source_ref_id) : String(row.kingIndex);
                    const identityKey = row.person_id
                        ? canonicalPersonHeroId(row.person_id)
                        : kingHeroId(String(row.country_id || ''), sourceRefId);
                    if (row.has_voted) heroVoteKeys.add(identityKey);
                    if (row.has_worst_voted) villainVoteKeys.add(identityKey);
                });
                res.set('Cache-Control', 'private, no-store');
                res.json({
                    hero_vote_keys: [...heroVoteKeys],
                    villain_vote_keys: [...villainVoteKeys]
                });
            } catch (error) {
                console.error('[GET /api/hero-rankings/vote-state] 오류:', error);
                res.status(500).json({ message: '개인 투표 상태 조회 실패' });
            }
        });

        // 랭킹 첫 화면/검색/페이지용 경량 API. 선택 범위만 DB에서 읽고 현재 화면에
        // 필요한 인물의 평가글 수만 집계해 전체 공개 API의 cold-start 비용을 피한다.
        app.get('/api/hero-rankings/page', async (req, res) => {
            const requestStartedAt = performance.now();
            const timings = {};
            const finishStage = (name, startedAt) => {
                timings[name] = Math.round((performance.now() - startedAt) * 10) / 10;
            };
            try {
                const scope = ['our', 'foreign', 'all'].includes(String(req.query.scope))
                    ? String(req.query.scope)
                    : 'our';
                const page = Math.max(1, parseInt(req.query.page, 10) || 1);
                const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 15));
                const query = String(req.query.query || '').trim().toLocaleLowerCase('ko-KR');
                const sort = ['rank', 'name', 'faction', 'type', 'period', 'vote_count', 'worst_vote_count']
                    .includes(String(req.query.sort)) ? String(req.query.sort) : 'vote_count';
                const direction = String(req.query.direction) === 'asc' ? 1 : -1;
                const cacheKey = [scope, page, limit, query, sort, direction].join('|');
                const cachedPage = heroRankingPageCache.get(cacheKey);
                if (cachedPage && Date.now() - cachedPage.at < 60 * 1000) {
                    const cacheDuration = Math.round((performance.now() - requestStartedAt) * 10) / 10;
                    res.set('Server-Timing', `cache;dur=${cacheDuration}`);
                    res.set('X-Hero-Page-Cache', 'HIT');
                    res.set('Cache-Control', 'public, max-age=15, s-maxage=60, stale-while-revalidate=300');
                    return res.json(cachedPage.payload);
                }

                let stageStartedAt = performance.now();
                let cachedScope = heroRankingScopeCache.get(scope);
                const cachedAllScope = heroRankingScopeCache.get('all');
                if (
                    !cachedScope && scope !== 'all' && cachedAllScope &&
                    Date.now() - cachedAllScope.at < HERO_RANKINGS_CACHE_TTL_MS
                ) {
                    const derivedHeroes = cachedAllScope.heroes.filter(hero => (
                        scope === 'our' ? hero.is_our_ethnicity === true : hero.is_our_ethnicity !== true
                    ));
                    cachedScope = { at: Date.now(), heroes: derivedHeroes };
                    heroRankingScopeCache.set(scope, cachedScope);
                }
                let heroes;
                if (cachedScope && Date.now() - cachedScope.at < HERO_RANKINGS_CACHE_TTL_MS) {
                    heroes = [...cachedScope.heroes];
                    finishStage('scope_cache_ms', stageStartedAt);
                } else {
                const countryDocs = await collections.countries.find({}, {
                    projection: { _id: 1, name: 1, color: 1, ethnicity: 1 }
                }).toArray();
                finishStage('countries_ms', stageStartedAt);
                const countryMap = new Map(countryDocs.map(country => [String(country._id), country]));
                const selectedCountryIds = countryDocs
                    .filter(country => {
                        const isOur = /동이|東夷/.test(String(country.ethnicity || ''));
                        return scope === 'all' || (scope === 'our' ? isOur : !isOur);
                    })
                    .flatMap(country => [country._id, String(country._id)]);

                stageStartedAt = performance.now();
                const kingDocs = await collections.kings.find(
                    scope === 'all' ? {} : { country_id: { $in: selectedCountryIds } },
                    {
                        projection: {
                            country_id: 1,
                            'kings._id': 1,
                            'kings.person_id': 1,
                            'kings.name': 1,
                            'kings.name_ko': 1,
                            'kings.name_zh': 1,
                            'kings.title': 1,
                            'kings.start': 1,
                            'kings.end': 1,
                            'kings.faction': 1,
                            'kings.faction_color': 1,
                            'kings.hero_type': 1,
                            'kings.type': 1,
                            'kings.source_ref_id': 1,
                            'kings.avatar_url': 1,
                            'kings.vote_count': 1,
                            'kings.worst_vote_count': 1
                        }
                    }
                ).toArray();
                finishStage('heroes_db_ms', stageStartedAt);

                stageStartedAt = performance.now();
                const heroesByIdentity = new Map();
                kingDocs.forEach(doc => {
                    const countryId = String(doc.country_id || '');
                    const country = countryMap.get(countryId) || null;
                    (Array.isArray(doc.kings) ? doc.kings : []).forEach((king, index) => {
                        const normalized = normalizeKingSchema(king, country, countryId);
                        const sourceRefId = king._id ? String(king._id) : String(index);
                        const heroId = kingHeroId(countryId, sourceRefId);
                        const identityKey = normalized.person_id ? canonicalPersonHeroId(normalized.person_id) : heroId;
                        const hero = {
                            _id: heroId,
                            person_id: normalized.person_id || '',
                            vote_identity: identityKey,
                            comment_storage_id: identityKey,
                            name_ko: normalized.name_ko || king.name || '이름 미상',
                            name_zh: normalized.name_zh || '',
                            title: normalized.title || '',
                            faction: normalized.faction || country?.name || '',
                            faction_color: normalized.faction_color || country?.color || '#c8860a',
                            ethnicity: country?.ethnicity || '',
                            is_our_ethnicity: /동이|東夷/.test(String(country?.ethnicity || '')),
                            hero_type: normalized.hero_type,
                            birth_year: normalized.birth_year,
                            death_year: normalized.death_year,
                            avatar_url: normalized.avatar_url || '',
                            vote_count: parseInt(king.vote_count || 0, 10) || 0,
                            worst_vote_count: parseInt(king.worst_vote_count || 0, 10) || 0
                        };
                        const previous = heroesByIdentity.get(identityKey);
                        if (!previous) {
                            heroesByIdentity.set(identityKey, hero);
                            return;
                        }
                        const displayHero = (hero.birth_year ?? -Infinity) >= (previous.birth_year ?? -Infinity)
                            ? hero : previous;
                        heroesByIdentity.set(identityKey, {
                            ...displayHero,
                            person_id: hero.person_id || previous.person_id,
                            vote_identity: identityKey,
                            comment_storage_id: identityKey,
                            birth_year: Math.min(previous.birth_year ?? Infinity, hero.birth_year ?? Infinity),
                            death_year: Math.max(previous.death_year ?? -Infinity, hero.death_year ?? -Infinity),
                            vote_count: Math.max(previous.vote_count || 0, hero.vote_count || 0),
                            worst_vote_count: Math.max(previous.worst_vote_count || 0, hero.worst_vote_count || 0)
                        });
                    });
                });
                heroes = [...heroesByIdentity.values()].map(hero => ({
                    ...hero,
                    birth_year: Number.isFinite(hero.birth_year) ? hero.birth_year : null,
                    death_year: Number.isFinite(hero.death_year) ? hero.death_year : null
                }));
                finishStage('scope_build_ms', stageStartedAt);
                heroRankingScopeCache.set(scope, { at: Date.now(), heroes });
                }
                stageStartedAt = performance.now();
                if (query) {
                    heroes = heroes.filter(hero => [
                        hero.name_ko, hero.name_zh, hero.title, hero.faction,
                        hero.ethnicity, hero.hero_type, hero.birth_year, hero.death_year
                    ].filter(value => value !== null && value !== undefined).join(' ')
                        .toLocaleLowerCase('ko-KR').includes(query));
                }
                const numeric = (hero, key, fallback = 0) => Number.isFinite(Number(hero[key])) ? Number(hero[key]) : fallback;
                heroes.sort((a, b) => {
                    let comparison = 0;
                    if (sort === 'rank' || sort === 'vote_count') comparison = numeric(a, 'vote_count') - numeric(b, 'vote_count');
                    else if (sort === 'worst_vote_count') comparison = numeric(a, 'worst_vote_count') - numeric(b, 'worst_vote_count');
                    else if (sort === 'period') comparison = numeric(a, 'birth_year', 999999) - numeric(b, 'birth_year', 999999);
                    else if (sort === 'name') comparison = String(a.name_ko || '').localeCompare(String(b.name_ko || ''), 'ko');
                    else if (sort === 'faction') comparison = String(a.faction || '').localeCompare(String(b.faction || ''), 'ko');
                    else if (sort === 'type') comparison = String(a.hero_type || '').localeCompare(String(b.hero_type || ''), 'ko');
                    return comparison * direction || String(a.name_ko || '').localeCompare(String(b.name_ko || ''), 'ko');
                });
                const total = heroes.length;
                const totalVotes = heroes.reduce((sum, hero) => sum + hero.vote_count, 0);
                const totalWorstVotes = heroes.reduce((sum, hero) => sum + hero.worst_vote_count, 0);
                const heroTop3 = [...heroes].sort((a, b) => b.vote_count - a.vote_count).slice(0, 3);
                const villainTop3 = [...heroes].filter(hero => hero.worst_vote_count > 0)
                    .sort((a, b) => b.worst_vote_count - a.worst_vote_count).slice(0, 3);
                const pageItems = heroes.slice((page - 1) * limit, page * limit);
                finishStage('transform_ms', stageStartedAt);

                stageStartedAt = performance.now();
                const visibleHeroes = [...new Map(
                    [...heroTop3, ...villainTop3, ...pageItems].map(hero => [hero.vote_identity, hero])
                ).values()];
                const visibleIds = visibleHeroes.map(hero => String(hero.comment_storage_id || hero._id));
                const commentRows = visibleIds.length ? await collections.heroComments.aggregate([
                    { $match: { hero_id: { $in: visibleIds } } },
                    { $group: { _id: '$hero_id', count: { $sum: 1 } } }
                ]).toArray() : [];
                const commentCounts = new Map(commentRows.map(row => [String(row._id), Number(row.count) || 0]));
                const expose = hero => {
                    const { comment_storage_id, ...publicHero } = hero;
                    return { ...publicHero, comment_count: commentCounts.get(String(comment_storage_id || hero._id)) || 0 };
                };
                finishStage('comments_ms', stageStartedAt);
                timings.total_ms = Math.round((performance.now() - requestStartedAt) * 10) / 10;
                console.log('[RankAPI/page]', { scope, page, limit, query: !!query, total, timings });
                const responsePayload = {
                    summary: { total, total_votes: totalVotes, total_worst_votes: totalWorstVotes },
                    page,
                    limit,
                    total_pages: Math.max(1, Math.ceil(total / limit)),
                    hero_top3: heroTop3.map(expose),
                    villain_top3: villainTop3.map(expose),
                    items: pageItems.map(expose),
                    timings
                };
                heroRankingPageCache.set(cacheKey, { at: Date.now(), payload: responsePayload });
                while (heroRankingPageCache.size > 100) {
                    heroRankingPageCache.delete(heroRankingPageCache.keys().next().value);
                }
                res.set('Server-Timing', Object.entries(timings).map(([name, value]) => `${name};dur=${value}`).join(', '));
                res.set('X-Hero-Page-Cache', 'MISS');
                res.set('Cache-Control', 'public, max-age=15, s-maxage=60, stale-while-revalidate=300');
                res.json(responsePayload);
            } catch (error) {
                console.error('[GET /api/hero-rankings/page] 오류:', error);
                res.status(500).json({ message: '영웅 랭킹 페이지 조회 실패' });
            }
        });

        app.get(['/api/hero-rankings/public', '/api/hero-rankings'], async (req, res) => {
            try {
                let baseHeroes = heroRankingsBaseCache
                    && Date.now() - heroRankingsBaseCache.at < HERO_RANKINGS_CACHE_TTL_MS
                    ? heroRankingsBaseCache.heroes
                    : null;

                if (!baseHeroes) {
                    const [countryDocs, kingDocs] = await Promise.all([
                        collections.countries.find({}, { projection: { _id: 1, name: 1, color: 1, ethnicity: 1 } }).toArray(),
                        // 공개 랭킹에는 사용자별 투표자 목록이 필요 없다. 큰 배열을 DB에서
                        // 전송하지 않아 cold cache 응답과 서버 메모리 사용량을 줄인다.
                        collections.kings.find({}, {
                            projection: {
                                country_id: 1,
                                'kings._id': 1,
                                'kings.person_id': 1,
                                'kings.name': 1,
                                'kings.name_ko': 1,
                                'kings.name_zh': 1,
                                'kings.title': 1,
                                'kings.start': 1,
                                'kings.end': 1,
                                'kings.faction': 1,
                                'kings.faction_color': 1,
                                'kings.hero_type': 1,
                                'kings.type': 1,
                                'kings.source_kind': 1,
                                'kings.source_ref_id': 1,
                                'kings.source_country_id': 1,
                                'kings.avatar_url': 1,
                                'kings.vote_count': 1,
                                'kings.worst_vote_count': 1
                            }
                        }).toArray()
                    ]);
                    const countryMap = new Map(countryDocs.map(country => [String(country._id), country]));
                    baseHeroes = [];

                    kingDocs.forEach((doc) => {
                        const countryId = String(doc.country_id || '');
                        const country = countryMap.get(countryId) || null;
                        const kingsList = Array.isArray(doc.kings) ? doc.kings : [];
                        kingsList.forEach((king, index) => {
                            const normalized = normalizeKingSchema(king, country, countryId);
                            const sourceRefId = king._id ? String(king._id) : String(index);
                            const voteCount = parseInt(king.vote_count || 0);
                            const worstVoteCount = parseInt(king.worst_vote_count || 0);
                            baseHeroes.push({
                                _id: kingHeroId(countryId, sourceRefId),
                                person_id: normalized.person_id || '',
                                name_ko: normalized.name_ko || king.name || '이름 미상',
                                name_zh: normalized.name_zh || '',
                                title: normalized.title || '',
                                faction: normalized.faction || country?.name || '',
                                faction_color: normalized.faction_color || country?.color || '#c8860a',
                                ethnicity: country?.ethnicity || '',
                                is_our_ethnicity: /동이|東夷/.test(String(country?.ethnicity || '')),
                                hero_type: normalized.hero_type,
                                birth_year: normalized.birth_year,
                                death_year: normalized.death_year,
                                avatar_url: normalized.avatar_url || '',
                                vote_count: Number.isFinite(voteCount) ? voteCount : 0,
                                worst_vote_count: Number.isFinite(worstVoteCount) ? worstVoteCount : 0
                            });
                        });
                    });

                    const heroesByIdentity = new Map();
                    baseHeroes.forEach(hero => {
                        const identityKey = hero.person_id ? canonicalPersonHeroId(hero.person_id) : hero._id;
                        const previous = heroesByIdentity.get(identityKey);
                        if (!previous) {
                            heroesByIdentity.set(identityKey, {
                                ...hero,
                                vote_identity: identityKey,
                                comment_storage_id: identityKey
                            });
                            return;
                        }
                        const displayHero = (hero.birth_year ?? -Infinity) >= (previous.birth_year ?? -Infinity) ? hero : previous;
                        heroesByIdentity.set(identityKey, {
                            ...displayHero,
                            person_id: hero.person_id || previous.person_id,
                            vote_identity: identityKey,
                            comment_storage_id: identityKey,
                            birth_year: Math.min(previous.birth_year ?? Infinity, hero.birth_year ?? Infinity),
                            death_year: Math.max(previous.death_year ?? -Infinity, hero.death_year ?? -Infinity),
                            vote_count: Math.max(previous.vote_count || 0, hero.vote_count || 0),
                            worst_vote_count: Math.max(previous.worst_vote_count || 0, hero.worst_vote_count || 0)
                        });
                    });
                    baseHeroes = [...heroesByIdentity.values()].map(hero => ({
                        ...hero,
                        birth_year: Number.isFinite(hero.birth_year) ? hero.birth_year : null,
                        death_year: Number.isFinite(hero.death_year) ? hero.death_year : null
                    }));

                    baseHeroes.sort((a, b) => (
                        (b.vote_count || 0) - (a.vote_count || 0) ||
                        String(a.name_ko || '').localeCompare(String(b.name_ko || ''), 'ko') ||
                        (a.birth_year ?? 999999) - (b.birth_year ?? 999999)
                    ));
                    baseHeroes.forEach((hero, index) => { hero.rank = index + 1; });
                    heroRankingsBaseCache = { at: Date.now(), heroes: baseHeroes };
                }

                // 평가글 수 전체 집계는 5분간 재사용하고 등록/삭제 때 해당 값만 증분 갱신한다.
                const heroCommentCountMap = await getHeroCommentCountMap();

                const heroes = baseHeroes.map(({ comment_storage_id, ...hero }) => ({
                    ...hero,
                    comment_count: heroCommentCountMap.get(String(comment_storage_id || hero._id)) || 0
                }));

                res.set('Cache-Control', 'public, max-age=15, s-maxage=60, stale-while-revalidate=300');
                res.json(heroes);
            } catch (error) {
                console.error('[GET /api/hero-rankings] 오류:', error);
                res.status(500).json({ message: '영웅 & 빌런 투표 조회 실패', error: error.message });
            }
        });

        // � [Admin API] castles.json 수동 재빌드 (즉시 실행)
        // 급하게 최신 데이터가 필요할 때 admin이 직접 트리거
        app.post('/api/admin/rebuild-castles', verifyAdmin, async (req, res) => {
            if (_castleRebuildInProgress) {
                return res.status(409).json({ message: '이미 재빌드가 진행 중입니다. 잠시 후 다시 시도하세요.' });
            }
            try {
                // 완료될 때까지 기다린 후 응답 — 클라이언트가 즉시 /api/castle 호출해도 최신 캐시 반환
                const castles = await rebuildCastleStaticFile('admin 수동 트리거');
                res.json({
                    message: `✅ castle 캐시 재빌드 완료`,
                    count: castles ? castles.length : _castleCache?.length ?? 0
                });
            } catch (e) {
                console.error('❌ [수동 재빌드 실패]', e.message);
                res.status(500).json({ message: `재빌드 실패: ${e.message}` });
            }
        });

        app.post('/api/admin/rebuild-tiles', verifyAdmin, async (req, res) => {
            if (_tileRebuildInProgress) {
                return res.status(409).json({ message: '이미 타일 재빌드가 진행 중입니다. 잠시 후 다시 시도하세요.' });
            }
            res.json({ message: '🗺️ 영토 타일 재빌드 시작. 서버 로그를 확인하세요.' });
            rebuildTerritoryTiles('admin 수동 트리거', true).catch(e =>
                console.error('❌ [타일 수동 재빌드 실패]', e.message)
            );
        });

        // 로컬에서 재빌드해 둔 타일 변경분을 사용자가 명시적으로 서버에 싱크한다.
        app.post('/api/admin/sync-territory-tiles', verifyAdmin, async (req, res) => {
            if (_tileRebuildInProgress) {
                return res.status(409).json({ message: '타일 재빌드가 진행 중입니다. 완료 후 싱크하세요.' });
            }
            const result = await _gitPushTiles('관리자 수동 서버 싱크');
            if (!result.ok) return res.status(500).json({ message: '서버 싱크 실패', error: result.message });
            res.json({
                message: result.changed
                    ? '✅ 영토 타일 서버 싱크 완료 · Vercel 배포가 시작됩니다.'
                    : '✅ 서버와 이미 동일합니다. 싱크할 타일 변경분이 없습니다.',
                changed: result.changed
            });
        });

        // 🔔 내부 webhook: Vercel API 호출 후 로컬 서버에 증분 재빌드 알림 (localhost 전용)
        app.post('/api/internal/tile-notify', async (req, res) => {
            const ip = req.ip || req.connection?.remoteAddress || '';
            const isLocalhost = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
            if (!isLocalhost) {
                return res.status(403).json({ message: 'localhost에서만 사용 가능합니다.' });
            }
            const { action, ids } = req.body; // action: 'add'|'update'|'delete', ids: [string, ...]
            if (!action) return res.status(400).json({ message: 'action 필드가 필요합니다.' });

            if (_tileRebuildInProgress) {
                // 이미 진행 중이면 dirty 목록에 추가만 하고 OK 반환
                if (Array.isArray(ids)) ids.forEach(id => _dirtyTerritoryIds.add(id));
                _territoryDirty = true;
                return res.json({ message: '재빌드 진행 중 - dirty 목록에 추가됨', queued: true });
            }

            const affectedIds = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
            if (affectedIds) affectedIds.forEach(id => _dirtyTerritoryIds.add(id));
            _territoryDirty = true;

            res.json({ message: `🗺️ 증분 타일 재빌드 시작 (${action}, ${affectedIds ? affectedIds.size : '전체'}개)` });
            rebuildTerritoryTilesIncremental(`외부 알림(${action})`, affectedIds).catch(e =>
                console.error('❌ [webhook 타일 재빌드 실패]', e.message)
            );
        });

        // 🔔 내부 타일 재빌드 상태 조회 (localhost 전용)
        app.get('/api/internal/tile-status', (req, res) => {
            const ip = req.ip || req.connection?.remoteAddress || '';
            const isLocalhost = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
            if (!isLocalhost) {
                return res.status(403).json({ message: 'localhost에서만 사용 가능합니다.' });
            }
            res.json({
                inProgress: _tileRebuildInProgress,
                dirty: _territoryDirty,
                dirtyCount: _dirtyTerritoryIds.size,
                dirtyIds: [..._dirtyTerritoryIds].slice(0, 200),
                lastBuild: _lastTerritoryTileBuild,
                retryScheduled: !!_tileRebuildRetryTimer,
                retryAttempt: _tileRebuildRetryAttempt
            });
        });

        // 🚀 배포 상태 API: 로컬 타일 빌드 + GitHub 마지막 커밋 + Vercel 배포 상태
        app.get('/api/internal/deploy-status', async (req, res) => {
            const ip = req.ip || req.connection?.remoteAddress || '';
            const isLocalhost = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
            if (!isLocalhost) return res.status(403).json({ message: 'localhost에서만 사용 가능합니다.' });

            const { execSync } = require('child_process');
            const https = require('https');

            // 1. 로컬 git 상태
            let gitInfo = {};
            try {
                const lastCommit  = execSync('git log -1 --format="%H|%s|%ci"', { cwd: __dirname }).toString().trim();
                const [sha, msg, date] = lastCommit.split('|');
                const unpushed = execSync('git log origin/main..HEAD --oneline 2>/dev/null || true', { cwd: __dirname }).toString().trim();
                const dirtyFiles = execSync('git status --porcelain public/tiles/ 2>/dev/null | wc -l', { cwd: __dirname }).toString().trim();
                gitInfo = { sha: sha?.slice(0,7), msg, date, unpushedCount: unpushed ? unpushed.split('\n').filter(Boolean).length : 0, localDirtyTiles: parseInt(dirtyFiles) || 0 };
            } catch(e) { gitInfo = { error: e.message }; }

            // 2. GitHub API — 최신 커밋의 check runs (Vercel deployment check)
            const ghFetch = (url) => new Promise((resolve, reject) => {
                https.get(url, { headers: { 'User-Agent': 'historymap-server', 'Accept': 'application/vnd.github.v3+json' } }, r => {
                    let data = '';
                    r.on('data', d => data += d);
                    r.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { resolve({}); } });
                }).on('error', reject);
            });

            let vercelStatus = { state: 'unknown' };
            try {
                const sha = gitInfo.sha ? await ghFetch(`https://api.github.com/repos/projeffmanager-design/historymap/commits/HEAD`) : null;
                const fullSha = sha?.sha;
                if (fullSha) {
                    const checks = await ghFetch(`https://api.github.com/repos/projeffmanager-design/historymap/commits/${fullSha}/check-runs`);
                    const vercelRun = (checks.check_runs || []).find(r => r.app?.slug === 'vercel' || r.name?.toLowerCase().includes('vercel'));
                    if (vercelRun) {
                        vercelStatus = {
                            state: vercelRun.conclusion || vercelRun.status,
                            name: vercelRun.name,
                            url: vercelRun.html_url,
                            completedAt: vercelRun.completed_at,
                            startedAt: vercelRun.started_at
                        };
                    } else {
                        // check-runs 없으면 commit statuses 조회
                        const statuses = await ghFetch(`https://api.github.com/repos/projeffmanager-design/historymap/statuses/${fullSha}`);
                        const vercelSt = (statuses || []).find(s => s.context?.toLowerCase().includes('vercel'));
                        if (vercelSt) {
                            vercelStatus = { state: vercelSt.state, description: vercelSt.description, url: vercelSt.target_url, updatedAt: vercelSt.updated_at };
                        }
                    }
                }
            } catch(e) { vercelStatus = { state: 'error', error: e.message }; }

            res.json({
                localBuild: {
                    inProgress: _tileRebuildInProgress,
                    dirty: _territoryDirty,
                    dirtyCount: _dirtyTerritoryIds.size,
                    // 관리 화면에서 "미반영"의 실제 대상과 직전 실패 원인을 확인할 수 있게 한다.
                    dirtyIds: [..._dirtyTerritoryIds].slice(0, 200),
                    lastBuild: _lastTerritoryTileBuild,
                    retryScheduled: !!_tileRebuildRetryTimer,
                    retryAttempt: _tileRebuildRetryAttempt
                },
                git: gitInfo,
                vercel: vercelStatus,
                timestamp: new Date().toISOString()
            });
        });

        // 🚩 [추가] 점수 재계산 API (관리자용)
        app.post('/api/admin/recalculate-scores', verifyToken, async (req, res) => {
            try {
                // 관리자 권한 확인
                const userId = req.user.userId;
                const user = await collections.users.findOne({ _id: toObjectId(userId) });
                if (!user || user.role !== 'admin') {
                    return res.status(403).json({ message: "관리자 권한이 필요합니다." });
                }

                console.log('🔄 점수 재계산 시작...');

                // 모든 사용자 조회
                const allUsers = await collections.users.find({}).toArray();
                let updatedCount = 0;

                for (const user of allUsers) {
                    // 실제 검토 횟수 계산 (승인된 기여물을 검토한 횟수)
                    const actualReviewedCount = await collections.contributions.countDocuments({
                        reviewerId: user._id,
                        status: 'approved'
                    });

                    // 실제 승인 횟수 계산
                    const actualApprovedCount = await collections.contributions.countDocuments({
                        approverId: user._id,
                        status: 'approved'
                    });

                    // 점수 계산
                    const correctReviewScore = actualReviewedCount * 5;
                    const correctApprovalScore = actualApprovedCount * 5;

                    // 점수 업데이트
                    await collections.users.updateOne(
                        { _id: user._id },
                        {
                            $set: {
                                reviewScore: correctReviewScore,
                                approvalScore: correctApprovalScore
                            }
                        }
                    );

                    if (user.reviewScore !== correctReviewScore || user.approvalScore !== correctApprovalScore) {
                        updatedCount++;
                    }
                }

                console.log(`🎯 점수 재계산 완료: ${updatedCount}명의 점수 수정됨`);
                res.json({
                    message: `점수 재계산 완료: ${updatedCount}명의 점수 수정됨`,
                    updatedUsers: updatedCount
                });

            } catch (error) {
                console.error('점수 재계산 오류:', error);
                res.status(500).json({ message: "점수 재계산 실패", error: error.message });
            }
        });

        // 🚩 [추가] 현재 로그인한 사용자 정보 조회 (DB 직급 포함)
        app.get('/api/user/me', verifyToken, async (req, res) => {
            try {
                const userId = req.user.userId;
                const user = await collections.users.findOne({ _id: toObjectId(userId) });
                
                if (!user) {
                    return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
                }
                
                // 비밀번호 제외하고 반환
                const { password, ...userWithoutPassword } = user;
                // 게스트 계정인 경우 직급 정보는 노출하지 않음
                userWithoutPassword.position = user.isGuest ? null : (getDesignatedPosition(user) || user.position);
                res.set('Cache-Control', 'private, no-store').json(userWithoutPassword);
            } catch (error) {
                res.status(500).json({ message: "사용자 정보 조회 실패", error: error.message });
            }
        });

    // 🚩 [수정] 지리 공간 인덱스 - 첫 실행시에만 필요, 이후에는 불필요
    // 인덱스는 MongoDB에 영구 저장되므로 매 서버 시작마다 체크할 필요 없음
    // 필요시 수동으로 scripts/check_and_fix_indexes.js 실행
    console.log('ℹ️ 인덱스는 이미 설정됨 (수동 관리: scripts/check_and_fix_indexes.js)');

    // ── 채팅 메시지 POST (로그인 필요) ───────────────────────────────
    app.post('/api/chat', verifyToken, async (req, res) => {
        try {
            // 게스트는 채팅 금지
            if (req.user && req.user.isGuest) {
                return res.status(403).json({ message: '게스트는 채팅을 보낼 수 없습니다.' });
            }
            const { message } = req.body;
            if (!message || !message.trim()) return res.status(400).json({ message: '메시지를 입력하세요.' });
            const text = message.trim().slice(0, 200);

            const user = await collections.users.findOne({ _id: toObjectId(req.user.userId) });
            const position = user?.position || req.user.position || '';
            const privateRecipientIds = [...text.matchAll(/\[\[historian:([^|\]]+)\|[^\]]+\]\]/g)]
                .map(match => String(match[1]).trim())
                .filter((id, index, all) => id && id !== String(req.user.userId) && all.indexOf(id) === index);

            await collections.activityLogs.insertOne({
                type: 'chat',
                actor: req.user.username,
                actorId: String(req.user.userId),
                actorPosition: position,
                targetName: null,
                extra: { text, private: privateRecipientIds.length > 0 },
                privateRecipientIds,
                createdAt: new Date()
            });
            await notifyHistorianMentions(collections, text, req.user.userId, req.user.username, 'chat', '사관 활동 소식');

            // 채팅은 최근 200개까지 FIFO 보존
            const CHAT_HISTORY_LIMIT = 200;
            const chatCount = await collections.activityLogs.countDocuments({ type: 'chat' });
            if (chatCount > CHAT_HISTORY_LIMIT) {
                const overChat = await collections.activityLogs
                    .find({ type: 'chat' })
                    .sort({ createdAt: 1 })
                    .limit(chatCount - CHAT_HISTORY_LIMIT)
                    .toArray();
                if (overChat.length > 0) {
                    await collections.activityLogs.deleteMany({ _id: { $in: overChat.map(d => d._id) } });
                }
            }

            res.json({ ok: true });
        } catch (error) {
            res.status(500).json({ message: '채팅 전송 실패', error: error.message });
        }
    });

    for (const dynasty of ['goryeo','baekje','silla']) {
        app.use('/api/royal-lineages/' + dynasty, require('./lib/royalLineage').createRoyalLineageRouter({ collection:collections.siteSettings, verifyAdmin, dynasty }));
    }
    app.use('/api/map-diagnostics',createMapDiagnosticsRouter({collections,verifyToken,runtime:{environment:process.env.VERCEL_ENV||process.env.NODE_ENV||'local',commit:String(process.env.VERCEL_GIT_COMMIT_SHA||'').slice(0,12)}}));

    // 지도 편집 이력은 원본 저장과 같은 MongoDB 트랜잭션에서 기록한다.
    const mapEditHistory = createMapEditHistory({collections,getMongoClient,validateGeometry(kind,after){
        if(kind==='territory'&&after.geometry&&_geometryHasSelfIntersection(after.geometry))throw Object.assign(new Error('자기교차가 있는 경계는 복원할 수 없습니다.'),{status:400});
    }});
    const historyAccess=(req,res,next)=>{
        if(req.user?.isGuest||!['admin','superuser','사관','정사관','수사관'].includes(req.user?.role))return res.status(403).json({message:'편집 권한이 필요합니다.'});next();
    };
    app.post('/api/castle/history-transfer', verifyToken, historyAccess, async (req, res) => {
        try {
            const { sourceId, targetId, phaseIndex, sourceRevision, targetRevision, allowOverlap } = req.body || {};
            const fromId = toObjectId(sourceId);
            const toId = toObjectId(targetId);
            if (!fromId || !toId || fromId.equals(toId) || !Number.isSafeInteger(phaseIndex) || phaseIndex < 0
                || ![sourceRevision,targetRevision].every(value => Number.isSafeInteger(value) && value >= 0)) {
                return res.status(400).json({ message:'출발 마커, 대상 마커, 저장된 역사 기록을 확인해 주세요.' });
            }
            const documents = await collections.castle.find({ _id:{ $in:[fromId,toId] }, deleted:{ $ne:true } }).toArray();
            const source = documents.find(doc => fromId.equals(doc._id));
            const target = documents.find(doc => toId.equals(doc._id));
            if (!source || !target) return res.status(404).json({ message:'마커를 찾을 수 없습니다.' });
            if (editRevision(source) !== sourceRevision || editRevision(target) !== targetRevision) {
                return res.status(409).json({ message:'마커가 변경되었습니다. 최신 마커를 다시 열어 주세요.', code:'EDIT_CONFLICT' });
            }
            if (target.is_label || target.is_military_flag) {
                return res.status(400).json({ message:'장소 역사 기록을 저장할 수 있는 마커를 선택해 주세요.' });
            }
            const history = Array.isArray(source.history) ? source.history : [];
            const destination = Array.isArray(target.history) ? target.history.slice() : [];
            if (!destination.length && (target.country_id || target.built_year != null || target.destroyed_year != null)) {
                destination.push({
                    name:target.name, country_id:target.country_id ?? null,
                    start_year:target.built_year ?? null, start_month:target.built_month ?? 1,
                    end_year:target.destroyed_year ?? null, end_month:target.destroyed_month ?? 12,
                    is_capital:!!target.is_capital, is_battle:!!target.is_battle, is_gateway:!!target.is_gateway,
                    place_type:target.place_type || (target.is_capital ? 'capital' : target.is_battle ? 'battle' : target.is_gateway ? 'gateway' : 'normal')
                });
            }
            const phase = history[phaseIndex];
            if (!phase) return res.status(404).json({ message:'옮길 역사 기록을 찾을 수 없습니다.' });
            if (phase._id && destination.some(entry => String(entry?._id) === String(phase._id))) {
                return res.status(409).json({ message:'같은 기록 ID가 대상 마커에 이미 있습니다.' });
            }
            const point = (entry, side, fallback) => {
                const value = entry?.[`${side}_year`];
                if (value == null || value === '' || !Number.isInteger(Number(value))) return fallback;
                return Number(value) * 12 + normalizeMonthValue(entry[`${side}_month`], side === 'start' ? 1 : 12) - 1;
            };
            const start = point(phase, 'start', -Infinity);
            const end = point(phase, 'end', Infinity);
            const overlap = destination.some(entry => entry && point(entry, 'start', -Infinity) <= end && point(entry, 'end', Infinity) >= start);
            if (overlap && allowOverlap !== true) {
                return res.status(409).json({ code:'HISTORY_PERIOD_OVERLAP', message:'대상 마커에 기간이 겹치는 기록이 있습니다.' });
            }
            const sourceHistory = history.filter((_, index) => index !== phaseIndex);
            const targetHistory = [...destination];
            const insertBefore = targetHistory.findIndex(entry => point(entry, 'start', -Infinity) > start);
            targetHistory.splice(insertBefore < 0 ? targetHistory.length : insertBefore, 0, phase);
            const update = (doc, nextHistory, expected) => ({
                kind:'marker', id:String(doc._id), expected,
                update:{$set:{
                    history:nextHistory, lastModifiedBy:req.user.username,
                    country_id:toObjectId(nextHistory[0]?.country_id) || nextHistory[0]?.country_id || null,
                    built_year:nextHistory[0]?.start_year ?? null,
                    built_month:nextHistory[0]?.start_month ?? null,
                    destroyed_year:nextHistory[0]?.end_year ?? null,
                    destroyed_month:nextHistory[0]?.end_month ?? null,
                    is_capital:nextHistory.some(entry => entry?.is_capital || ['capital','hwangseong'].includes(entry?.place_type))
                }}
            });
            const saved = await mapEditHistory.update([
                update(source, sourceHistory, sourceRevision),
                update(target, targetHistory, targetRevision)
            ], req.user, async (result, session) => {
                for (const { document } of result.documents) await syncCastleHistoricalRelations(document, session);
            });
            _castleCache = null;
            _castleCacheTime = 0;
            for (const { document } of saved.documents) patchCastleInStaticFile('upsert', document);
            return res.json({ castles:saved.documents.map(item => item.document), batchId:saved.batchId });
        } catch (error) {
            console.error('장소 역사 기록 이동 실패:', error.message);
            return res.status(error.status || 500).json({ message:error.status ? error.message : '장소 역사 기록을 이동하지 못했습니다.', code:error.code });
        }
    });
    app.get('/api/edit-history/:kind/:id',verifyToken,historyAccess,async(req,res)=>{
        try{res.json(await mapEditHistory.list(req.params.kind,req.params.id,req.query));}
        catch(error){res.status(error.status||500).json({message:error.message,code:error.code});}
    });
    app.get('/api/edit-history/:kind/:id/:revisionId',verifyToken,historyAccess,async(req,res)=>{
        try{res.json(await mapEditHistory.detail(req.params.kind,req.params.id,req.params.revisionId));}
        catch(error){res.status(error.status||500).json({message:error.message,code:error.code});}
    });
    app.post('/api/edit-history/:kind/:id/:revisionId/restore',verifyAdmin,async(req,res)=>{
        try{
            const result=await mapEditHistory.restore(req.params.kind,req.params.id,req.params.revisionId,req.body,req.user);
            let syncPending=false;const territoryIds=new Set();
            for(const item of result.documents){
                try{
                    if(item.kind==='marker'){_castleCache=null;_castleCacheTime=0;patchCastleInStaticFile('upsert',item.document);await syncCastleHistoricalRelations(item.document);}
                    if(item.kind==='territory'){territoriesCache=null;territoriesCacheTime=null;_dirtyTerritoryIds.add(item.id);territoryIds.add(item.id);_territoryDirty=true;}
                    if(item.kind==='natural'){naturalFeaturesCache=null;naturalFeaturesCacheTime=null;}
                }catch(error){syncPending=true;console.error('복원 후 파생 데이터 갱신 실패:',error.message);}
            }
            if(territoryIds.size)rebuildTerritoryTilesIncremental('수정 이력 복원',territoryIds).catch(error=>console.error('복원 타일 재빌드 실패:',error.message));
            res.json({...result,syncPending,message:syncPending?'원본 복원 완료 · 표시 데이터 갱신은 다시 시도합니다.':'이전 버전 복원 완료'});
        }catch(error){res.status(error.status||500).json({message:error.message,code:error.code});}
    });

    isAppSetup = true; // Mark setup as complete
}

// POST: 공개 사용자 회원가입 (setupRoutesAndCollections 밖으로 이동)
app.post('/api/auth/signup', async (req, res) => {
    try {
        await setupRoutesAndCollections(); // Ensure collections are available
        const { username, password, email } = req.body;
        if (!username || !password || !email) {
            return res.status(400).json({ message: "사용자 이름, 이메일, 비밀번호를 모두 입력해주세요." });
        }
        if (password.length < 4) {
            return res.status(400).json({ message: "비밀번호는 4자 이상이어야 합니다." });
        }

        // 🚩 [수정] 사용자 이름 및 이메일 중복 확인
        const existingUser = await collections.users.findOne({ username });
        if (existingUser) {
            return res.status(409).json({ message: "이미 존재하는 사용자 이름입니다." });
        }
        const normalizedEmail = normalizeUserEmail(email);
        const existingEmail = await collections.users.findOne(userEmailDuplicateQuery(normalizedEmail));
        if (existingEmail) {
            return res.status(409).json({ message: "이미 사용 중인 이메일입니다." });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        await collections.users.insertOne({
            username,
            email: normalizedEmail,
            email_normalized: normalizedEmail,
            password: hashedPassword,
            role: 'user', // 일반 사용자로 역할 고정
            createdAt: new Date(), // 🚩 [추가] 생성일 기록
            lastLogin: null
        });

        res.status(201).json({ message: "회원가입 성공" });
    } catch (error) {
        if (error?.code === 11000) {
            return res.status(409).json({ message: "이미 사용 중인 사용자 이름 또는 이메일입니다." });
        }
        res.status(500).json({ message: "서버 오류가 발생했습니다.", error: error.message });
    }
});

// 🚩 [추가] Admin: 사용자 스위치
app.post('/api/admin/switch-user/:userId', verifyAdmin, async (req, res) => {
    try {
        const { userId } = req.params;
        const targetUser = await collections.users.findOne({ _id: toObjectId(userId) });
        if (!targetUser) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });

        // 해당 사용자의 JWT 토큰 생성
        const token = jwt.sign(
            { userId: targetUser._id.toString(), username: targetUser.username, role: targetUser.role, position: targetUser.position || '백성' },
            jwtSecret,
            { expiresIn: '365d' }
        );

        res.json({ message: "사용자로 스위치되었습니다.", token });
    } catch (error) {
        res.status(500).json({ message: "스위치 실패", error: error.message });
    }
});

// 🚩 [추가] 사이트 설정 (초기 연도 등)
// GET /api/site-settings — 공개 (누구나 초기 연도를 읽을 수 있어야 함)
app.get('/api/site-settings', async (req, res) => {
    try {
        const settings = await collections.siteSettings?.findOne({ key: 'global' });
        res.json({ initialYear: settings?.initialYear ?? 391 });
    } catch (error) {
        res.status(500).json({ message: "설정 조회 실패", error: error.message });
    }
});

// GET /api/admin/site-settings
app.get('/api/admin/site-settings', verifyAdmin, async (req, res) => {
    try {
        const settings = await collections.siteSettings?.findOne({ key: 'global' });
        res.json({ initialYear: settings?.initialYear ?? 391 });
    } catch (error) {
        res.status(500).json({ message: "설정 조회 실패", error: error.message });
    }
});

// POST /api/admin/site-settings
app.post('/api/admin/site-settings', verifyAdmin, async (req, res) => {
    try {
        const { initialYear } = req.body;
        if (initialYear === undefined || isNaN(parseInt(initialYear))) {
            return res.status(400).json({ message: "initialYear가 유효하지 않습니다." });
        }
        const year = parseInt(initialYear);
        await collections.siteSettings?.updateOne(
            { key: 'global' },
            { $set: { key: 'global', initialYear: year, updatedAt: new Date() } },
            { upsert: true }
        );
        res.json({ message: "설정이 저장되었습니다.", initialYear: year });
    } catch (error) {
        res.status(500).json({ message: "설정 저장 실패", error: error.message });
    }
});

// 🚩 [추가] 레이어 기본 설정 관리
// 국가 상세의 무기·생산품·참고 사건은 국력 점수와 분리된 설명 자료다.
app.get('/api/power-region-options', async (req,res) => {
    try {
        const rows=await collections.territories.find({hidden:{$ne:true}}).project({_id:1,name:1,name_ko:1}).toArray();
        res.set('Cache-Control','private, max-age=300').json(rows.map(row=>({id:String(row._id),name:row.name_ko||row.name||String(row._id)})));
    } catch(error) { res.status(500).json({message:'영토 선택 목록 조회 실패'}); }
});
app.get('/api/power-profile-overrides', async (req,res) => {
    try {
        const rows=await collections.countries.s.db.collection('power_profile_overrides')
            .find({}, {projection:{_id:0,key:1,from:1,to:1,weapons:1,products:1,events:1}}).toArray();
        res.set('Cache-Control','no-store').json(rows);
    } catch(error) { res.status(500).json({message:'국가 상세 자료 조회 실패'}); }
});
app.put('/api/power-profile-overrides/:key', verifyAdmin, async (req,res) => {
    try {
        const key=String(req.params.key||'').trim();
        if(!key||key.length>80||/[<>]/.test(key))return res.status(400).json({message:'국가명을 확인하세요.'});
        const year=value=>value===null||value===undefined||value===''?null:Number.isInteger(Number(value))&&Number(value)>=-5000&&Number(value)<=2100?Number(value):NaN;
        const clean=(items,type)=>{
            if(!Array.isArray(items)||items.length>50)throw Error(`${type} 목록은 50건 이하 배열이어야 합니다.`);
            return items.map(item=>{
                if(!item||typeof item!=='object'||Array.isArray(item))throw Error('항목 형식을 확인하세요.');
                const name=String(item.name||'').trim(),icon=String(item.icon||'').trim(),status=String(item.status||'').trim(),branch=String(item.branch||'').trim(),source=String(item.source||'').trim();
                if(!name||name.length>100||icon.length>12||status.length>180||branch.length>50||source.length>500||source&&!/^https:\/\//i.test(source))throw Error('항목의 이름·아이콘·출처를 확인하세요.');
                const from=year(item.from),to=year(item.to);
                if(Number.isNaN(from)||Number.isNaN(to)||from!==null&&to!==null&&from>to||type==='events'&&(from===null||to===null))throw Error('항목의 시작·종료 연도를 확인하세요.');
                const cleanItem={name,...(icon?{icon}:{}),...(status?{status}:{}),...(branch?{branch}:{}),...(source?{source}:{}),...(from!==null?{from}:{}),...(to!==null?{to}:{})};
                if(type==='events'&&item.percent!==undefined&&item.percent!==null&&item.percent!==''){
                    const percent=Number(item.percent),effectFrom=year(item.effect_from??from),effectTo=year(item.effect_to??to);
                    const ids=item.territory_ids,basis=String(item.effect_basis||'').trim();
                    if(!Number.isFinite(percent)||percent<-100||percent>100||!Number.isInteger(percent*10)||!Array.isArray(ids)||ids.length>500||ids.some(id=>typeof id!=='string'||!toObjectId(id))||new Set(ids).size!==ids.length)throw Error('사건 인구 보정률 또는 대상 영토를 확인하세요.');
                    if(effectFrom===null||effectTo===null||Number.isNaN(effectFrom)||Number.isNaN(effectTo)||effectFrom>effectTo||!source||basis.length<5||basis.length>500)throw Error('인구 보정 기간·출처 URL·비율 산정 근거를 입력하세요.');
                    Object.assign(cleanItem,{percent,effect_from:effectFrom,effect_to:effectTo,effect_basis:basis,scope:ids.length?'territories':'country',territory_ids:ids});
                }
                return cleanItem;
            });
        };
        const profile={key,weapons:clean(req.body?.weapons,'weapons'),products:clean(req.body?.products,'products'),events:clean(req.body?.events,'events')};
        const proposedEffects=profile.events.filter(event=>Number.isFinite(event.percent));
        const overlapYears=(a,b)=>Math.max(a.effect_from??a.from,b.effect_from??b.from)<=Math.min(a.effect_to??a.to,b.effect_to??b.to);
        if(proposedEffects.some((event,index)=>proposedEffects.slice(index+1).some(other=>overlapYears(event,other)&&(!event.territory_ids.length||!other.territory_ids.length||event.territory_ids.some(id=>other.territory_ids.includes(id))))))return res.status(400).json({message:'같은 국가·기간에 사건 인구 효과가 겹칩니다. 기간이나 대상을 분리하세요.'});
        const effectIds=[...new Set(profile.events.flatMap(event=>event.territory_ids||[]))];
        if(effectIds.length){
            const found=await collections.territories.find({_id:{$in:effectIds.map(toObjectId)},hidden:{$ne:true}}).project({_id:1}).toArray();
            if(found.length!==effectIds.length)return res.status(400).json({message:'인구 보정 대상에 존재하지 않거나 숨겨진 영토가 있습니다.'});
            const existing=await collections.countries.s.db.collection('power_profile_overrides').find({key:{$ne:key},'events.territory_ids':{$in:effectIds}},{projection:{key:1,events:1}}).toArray();
            const proposed=profile.events.filter(event=>event.territory_ids?.length);
            const others=existing.flatMap(row=>(row.events||[]).filter(event=>event.territory_ids?.length));
            const overlaps=(a,b)=>Math.max(a.effect_from??a.from,b.effect_from??b.from)<=Math.min(a.effect_to??a.to,b.effect_to??b.to)&&a.territory_ids.some(id=>b.territory_ids.includes(id));
            if(proposed.some((event,index)=>proposed.slice(index+1).some(other=>overlaps(event,other))||others.some(other=>overlaps(event,other))))return res.status(400).json({message:'같은 영토·기간에 다른 사건 인구 효과가 이미 등록되어 있습니다. 기간이나 대상을 분리하세요.'});
        }
        const from=year(req.body?.from),to=year(req.body?.to);
        if(Number.isNaN(from)||Number.isNaN(to)||from!==null&&to!==null&&from>to)return res.status(400).json({message:'국가 적용 기간을 확인하세요.'});
        if(from!==null)profile.from=from;if(to!==null)profile.to=to;
        await collections.countries.s.db.collection('power_profile_overrides').updateOne({key},{$set:{...profile,updatedAt:new Date(),updatedBy:String(req.user?.userId||'')}},{upsert:true});
        res.json({profile});
    } catch(error) { res.status(400).json({message:error.message}); }
});

// 기본 레이어 설정
const defaultLayerSettings = {
    city: true,
    placeLabel: false,
    countryLabel: true,
    adminLabel: true,
    ethnicLabel: false,
    military: false,
    natural: true,
    relic: true,
    event: false,
    territoryPolygon: true,
    rivers: false,
    waterLevel: false,
    timeline: true,
    kingPanel: false,
    historyPanel: false,
    rankingPanel: false,
    activityFeed: true,
    captionPanel: false,
    eventSidebar: false,
    drawingPanel: false,
    heatmap: false,
    resourceBar: false,
    heroLayer: false,
    nationalPower: false,
    userContributions: true
};

// 레이어 설정 불러오기
app.get('/api/layer-settings', async (req, res) => {
    try {
        const settings = await collections.layerSettings.findOne({ type: 'default' });
        if (!settings) {
            // 설정이 없으면 기본값 반환
            return res.json({ settings: defaultLayerSettings });
        }
        res.json({ settings: { ...defaultLayerSettings, ...settings.settings } });
    } catch (error) {
        res.status(500).json({ message: "레이어 설정 불러오기 실패", error: error.message });
    }
});

// 레이어 설정 저장
app.put('/api/layer-settings', verifyAdmin, async (req, res) => {
    try {
        const { settings } = req.body;
        if (!settings || typeof settings !== 'object') {
            return res.status(400).json({ message: "올바른 설정 데이터가 필요합니다." });
        }

        // 설정 저장
        await collections.layerSettings.updateOne(
            { type: 'default' },
            { $set: { settings, updatedAt: new Date() } },
            { upsert: true }
        );

        res.json({ message: "레이어 설정이 저장되었습니다." });
    } catch (error) {
        res.status(500).json({ message: "레이어 설정 저장 실패", error: error.message });
    }
});

// 🚩 [추가] 기여물 검토
app.put('/api/contributions/:id/review', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { id } = req.params;
        const { status, comment } = req.body;
        const userId = req.user.userId;

        const contribution = await collections.contributions.findOne({ _id: toObjectId(id) });
        if (!contribution) return res.status(404).json({ message: "기여를 찾을 수 없습니다." });

        if (contribution.category === TRANSLATION_CATEGORY) {
            if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ message:'잘못된 검토 상태입니다.' });
            return handleTranslationTransition(req, res, status === 'approved' ? 'review' : 'review-reject');
        }

        // pending 상태에서만 검토 가능
        if (contribution.status !== 'pending') return res.status(400).json({ message: "이미 검토된 기여입니다." });

        // 🚩 검토자 권한 확인 - 시강학사(종4품) ~ 수찬관(정3품) 또는 admin/superuser
        const reviewerPositions = RANK_CONFIG.roles.reviewers;
        const user = await collections.users.findOne({ _id: toObjectId(userId) });
        
        const isAdminRole = user.role === 'admin' || user.role === 'superuser';
        const hasReviewerPosition = reviewerPositions.includes(user.position);
        
        if (!user || (!isAdminRole && !hasReviewerPosition)) {
            return res.status(403).json({ 
                message: `검토 권한이 없습니다. (시강학사(종4품) 이상 또는 관리자만 가능, 현재: ${user.position})` 
            });
        }

        // 🚩 [수정] 검토는 'reviewed' 상태로 변경 (승인이 아님)
        const updateData = {
            status: status === 'approved' ? 'reviewed' : 'rejected',  // approved → reviewed로 변경
            reviewerId: toObjectId(userId),
            reviewerUsername: user.username,  // 검토자 이름 저장
            reviewedAt: new Date(),
            reviewComment: comment || null
        };

        await collections.contributions.updateOne({ _id: toObjectId(id) }, { $set: updateData });

        // 🚩 [수정] 검토자 점수 부여
        await collections.users.updateOne(
            { _id: toObjectId(userId) },
            { $inc: { reviewScore: RANK_CONFIG.limits.reviewBonus } }
        );

        // 🚩 [추가] 검토 액티비티 로그
        const reviewVerb = status === 'approved' ? 'review' : 'review_reject';
        await logActivity(reviewVerb, user.username, user.position || '', contribution.name || '사관 기록', {
            comment: comment || null,
            category: contribution.category || null
        }, userId);

        res.json({ message: `기여가 ${status === 'approved' ? '검토 완료' : '검토 거부'}되었습니다.` });
    } catch (error) {
        res.status(500).json({ message: "검토 실패", error: error.message });
    }
});

// � [추가] 사료 의견 조회 API (누구나 읽기 가능)
app.get('/api/contributions/:id/comments', async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { id } = req.params;
        const contribution = await collections.contributions.findOne(
            { _id: toObjectId(id) },
            { projection: { comments: 1 } }
        );
        if (!contribution) return res.status(404).json({ message: '사료를 찾을 수 없습니다.' });
        res.json(contribution.comments || []);
    } catch (error) {
        res.status(500).json({ message: '의견 조회 실패', error: error.message });
    }
});

// 💬 [추가] 사료 의견 작성 API (로그인 필요)
app.post('/api/contributions/:id/comments', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { id } = req.params;
        const { text } = req.body;
        if (!text || !text.trim()) return res.status(400).json({ message: '의견 내용을 입력하세요.' });

        const comment = {
            _id: new (require('mongodb').ObjectId)(),
            author: req.user.username,
            text: text.trim(),
            createdAt: new Date()
        };

        const result = await collections.contributions.updateOne(
            { _id: toObjectId(id) },
            { $push: { comments: comment } }
        );

        if (result.matchedCount === 0) return res.status(404).json({ message: '사료를 찾을 수 없습니다.' });
        res.json(comment);
    } catch (error) {
        res.status(500).json({ message: '의견 작성 실패', error: error.message });
    }
});

// 💬 [추가] 사료 의견 삭제 API (본인 또는 관리자)
app.delete('/api/contributions/:id/comments/:commentId', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { id, commentId } = req.params;
        const { username, role } = req.user;
        const isAdmin = role === 'admin' || role === 'superuser';

        // 본인 댓글인지 확인 (관리자는 무조건 가능)
        if (!isAdmin) {
            const contribution = await collections.contributions.findOne(
                { _id: toObjectId(id), 'comments._id': new (require('mongodb').ObjectId)(commentId) },
                { projection: { 'comments.$': 1 } }
            );
            if (!contribution || !contribution.comments?.[0]) return res.status(404).json({ message: '의견을 찾을 수 없습니다.' });
            if (contribution.comments[0].author !== username) return res.status(403).json({ message: '삭제 권한이 없습니다.' });
        }

        await collections.contributions.updateOne(
            { _id: toObjectId(id) },
            { $pull: { comments: { _id: new (require('mongodb').ObjectId)(commentId) } } }
        );
        res.json({ message: '의견이 삭제되었습니다.' });
    } catch (error) {
        res.status(500).json({ message: '의견 삭제 실패', error: error.message });
    }
});

// �🚩 [추가] 최종 승인 API (동수국사 이상만 가능)
app.put('/api/contributions/:id/approve', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { id } = req.params;
        const { comment } = req.body;
        const userId = req.user.userId;

        const contribution = await collections.contributions.findOne({ _id: toObjectId(id) });
        if (!contribution) return res.status(404).json({ message: "기여를 찾을 수 없습니다." });

        if (contribution.category === TRANSLATION_CATEGORY) return handleTranslationTransition(req, res, 'approve');

        console.log('🔍 [Approve] 기여 상태:', contribution.status, '기여 ID:', id);

        // reviewed 상태에서만 승인 가능 (또는 pending 상태도 허용 - 고위직이 바로 승인 가능)
        if (contribution.status !== 'reviewed' && contribution.status !== 'pending') {
            console.log('⛔ [Approve] 상태 오류 - 현재 상태:', contribution.status);
            return res.status(400).json({ message: `승인할 수 없는 상태입니다. (현재 상태: ${contribution.status})` });
        }

        // 🚩 [수정] 승인자 권한 확인 (동수국사(종2품) 이상) - DB position과 실시간 계산 모두 확인
        const approverPositions = RANK_CONFIG.roles.approvers;
        const user = await collections.users.findOne({ _id: toObjectId(userId) });
        
        // 🚩 [추가] 실시간 직급 계산 (RANK_CONFIG 기반)
        if (!user) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });
        const userScore = (user.totalCount || 0) * RANK_CONFIG.scoreWeights.submitCount
                        + (user.approvedCount || 0) * RANK_CONFIG.scoreWeights.approvedCount
                        + (user.totalVotes || 0)
                        + (user.reviewScore || 0)
                        + (user.approvalScore || 0);
        
        // 사용자 순위 조회 (재상급 직급 판별용)
        const allUsers = await collections.users.find().toArray();
        const usersWithScores = allUsers.map(u => ({
            _id: u._id.toString(),
            score: (u.totalCount || 0) * RANK_CONFIG.scoreWeights.submitCount
                 + (u.approvedCount || 0) * RANK_CONFIG.scoreWeights.approvedCount
                 + (u.totalVotes || 0)
                 + (u.reviewScore || 0)
                 + (u.approvalScore || 0)
        })).sort((a, b) => b.score - a.score);
        const userRank = usersWithScores.findIndex(u => u._id === userId) + 1;
        
        const realtimePosition = getRealtimePosition(userScore, userRank);
        
        console.log('🔍 [Approve] 사용자:', user.username, 'DB직급:', user.position, '실시간직급:', realtimePosition, '점수:', userScore);
        
        // 🚩 [수정] DB에 저장된 직급 또는 실시간 계산된 직급 중 하나라도 승인 권한이 있으면 허용
        const isAdminRole = user.role === 'admin' || user.role === 'superuser';
        const hasApproverPosition = isAdminRole
            || approverPositions.includes(user.position)
            || approverPositions.includes(realtimePosition);
        
        if (!user || !hasApproverPosition) {
            return res.status(403).json({ 
                message: `승인 권한이 없습니다. (동수국사(종2품) 이상만 가능, DB직급: ${user.position}, 실시간직급: ${realtimePosition})` 
            });
        }

        let insertedHistory = null;
        if (contribution.category === 'historical_record') {
            const historyYear = Number.parseInt(contribution.year, 10);
            const eventName = String(contribution.name || '').trim();
            const content = String(contribution.content || '').trim();
            const legacyMonthMatch = `${eventName}\n${content}`.match(/(?:윤\s*)?(\d{1,2})\s*월/);
            const submittedMonth = Number.parseInt(contribution.month, 10);
            const inferredMonth = legacyMonthMatch ? Number.parseInt(legacyMonthMatch[1], 10) : 1;
            const historyMonth = Math.min(12, Math.max(1, submittedMonth || inferredMonth));
            if (!Number.isFinite(historyYear) || !eventName || !content) {
                return res.status(400).json({ message: '역사 패널 등록에 필요한 연도·제목·내용이 누락되었습니다.' });
            }

            const originContributionId = contribution._id.toString();
            insertedHistory = await collections.history.findOne({
                $or: [
                    { originContributionId },
                    { contribution_id: originContributionId },
                    { 'records.korean.contribution_id': originContributionId }
                ]
            });
            if (!insertedHistory) {
                const historyRecord = {
                    year: historyYear,
                    month: historyMonth,
                    event_name: eventName,
                    create_event: false,
                    comment: `사관 ${contribution.username || '알 수 없음'} 제출 · 최종 승인`,
                    records: {
                        korean: {
                            source: String(contribution.source || '사관 제출 기록').trim(),
                            content,
                            contributor: contribution.username || '',
                            contribution_id: originContributionId,
                            evidence: String(contribution.evidence || '').trim()
                        },
                        chinese: { source: '', content: '' },
                        foreign: { source: '', content: '' },
                        true_history: { content: '' }
                    },
                    originContributionId,
                    contribution_id: originContributionId,
                    contributor: contribution.username || '',
                    contributorId: contribution.userId || null,
                    approvedBy: user.username,
                    createdAt: new Date(),
                    updatedAt: new Date()
                };
                const historyResult = await collections.history.insertOne(historyRecord);
                insertedHistory = { ...historyRecord, _id: historyResult.insertedId };
                console.log(`✅ [History 생성] 승인된 사관 기록 "${eventName}"을 역사 패널에 등록 (ID: ${historyResult.insertedId})`);
            }
        }

        const updateData = {
            status: 'approved',
            approverId: toObjectId(userId),
            approverUsername: user.username,
            approvedAt: new Date(),
            approveComment: comment || null,
            ...(insertedHistory ? { generatedHistory: {
                _id: insertedHistory._id,
                year: insertedHistory.year,
                month: insertedHistory.month,
                event_name: insertedHistory.event_name
            } } : {})
        };

        await collections.contributions.updateOne({ _id: toObjectId(id) }, { $set: updateData });

        // 🚩 [추가] 승인자 점수 부여
        await collections.users.updateOne(
            { _id: toObjectId(userId) },
            { $inc: { approvalScore: RANK_CONFIG.limits.finalApprovalBonus } }
        );

        // 🚩 [추가] 검토자가 있으면 검토자에게도 추가 점수
        if (contribution.reviewerId) {
            await collections.users.updateOne(
                { _id: contribution.reviewerId },
                { $inc: { reviewScore: RANK_CONFIG.limits.reviewBonus } }  // 최종 승인 시 검토자 추가 보상
            );
        }

        // 🚩 [핵심] 승인된 기여를 Castle로 자동 변환
        let insertedCastle = null;
        let insertedHero = null;
        if (contribution.category !== 'historical_record' && contribution.lat && contribution.lng) {
            try {
                const isNatural = !!contribution.is_natural_feature;
                const isCapital = !isNatural && !!contribution.is_capital;
                // 시간 기반 자연지물(고분/묘 등)은 실제 연도 사용, 그 외 지형은 -5000 (항상 표시)
                const naturalTimeTypes = ['tomb', 'construction', 'hunting', 'buffalo', 'horse', 'camel', 'mongky'];
                const natType = contribution.natural_feature_type || 'other';
                const isTimeBased = isNatural && naturalTimeTypes.includes(natType);
                const startYear = isNatural
                    ? (isTimeBased ? (contribution.start_year != null ? contribution.start_year : -5000) : -5000)
                    : (contribution.start_year != null ? contribution.start_year : (contribution.year || -5000));
                const endYear = isNatural
                    ? (isTimeBased ? (contribution.end_year != null ? contribution.end_year : null) : null)
                    : (contribution.end_year != null ? contribution.end_year : null);
                let countryId = contribution.country_id || contribution.countryId || null;

                // 🚩 [추가] 새 국가 자동 생성 (new_country_name이 있고 country_id가 없을 때)
                if (!isNatural && !countryId && contribution.new_country_name) {
                    const newCountryName = contribution.new_country_name.trim();
                    // 이미 같은 이름의 국가가 있는지 확인
                    const existing = await collections.countries.findOne({ name: newCountryName });
                    if (existing) {
                        countryId = existing._id.toString();
                        console.log(`🔍 [국가 재사용] "${newCountryName}" 기존 국가 ID: ${countryId}`);
                    } else {
                        const newCountry = {
                            name: newCountryName,
                            color: '#aaaaaa',
                            start: startYear,
                            end: endYear,
                            is_main_dynasty: false,
                            auto_created: true,
                            createdFrom: contribution._id.toString()
                        };
                        const countryResult = await collections.countries.insertOne(newCountry);
                        countryId = countryResult.insertedId.toString();
                        console.log(`✅ [국가 자동 생성] "${newCountryName}" ID: ${countryId}`);
                    }
                }
                
                // history 배열 구성 (자연지물은 빈 배열)
                const history = [];
                if (!isNatural && countryId) {
                    history.push({
                        name: (contribution.name || '').trim(),
                        country_id: countryId,
                        start_year: startYear,
                        start_month: 1,
                        end_year: endYear,
                        end_month: endYear ? 12 : null,
                        is_capital: isCapital,
                        is_battle: false
                    });
                }
                
                const newCastle = {
                    name: (contribution.name || '').trim(),
                    lat: contribution.lat,
                    lng: contribution.lng,
                    photo: null,
                    desc: contribution.description || '',
                    is_capital: isCapital,
                    is_battle: false,
                    is_military_flag: false,
                    is_natural_feature: isNatural,
                    is_label: contribution.category === 'place_label' || false,
                    label_type: contribution.category === 'place_label' ? 'place' : null,
                    label_color: '#ffffff',
                    label_size: 'medium',
                    natural_feature_type: contribution.natural_feature_type || null,
                    built_year: startYear,
                    built_month: 1,
                    destroyed_year: endYear,
                    destroyed_month: endYear ? 12 : null,
                    custom_icon: null,
                    icon_width: null,
                    icon_height: null,
                    originContributionId: contribution._id.toString(),
                    history: history,
                    country_id: countryId ? toObjectId(countryId) : null,
                    createdBy: contribution.username || 'unknown',
                    path_data: []
                };

                // 🚩 [중복 방지] 이미 같은 contribution에서 생성된 castle이 있으면 스킵
                const existingCastleApprove = await collections.castle.findOne({
                    originContributionId: contribution._id.toString(),
                    $or: [{ deleted: { $exists: false } }, { deleted: false }]
                });
                if (existingCastleApprove) {
                    console.log(`⚠️ [/approve Castle 스킵] '${contribution.name}' 이미 castle 존재 (ID: ${existingCastleApprove._id})`);
                    insertedCastle = existingCastleApprove;
                } else {
                const insertResult = await collections.castle.insertOne(newCastle);
                insertedCastle = await collections.castle.findOne({ _id: insertResult.insertedId });
                logCRUD('CREATE', 'Castle (from approve)', newCastle.name, `(ID: ${insertResult.insertedId}, ContribID: ${contribution._id})`);
                console.log(`✅ [Castle 생성] 승인된 기여 "${contribution.name}"를 Castle로 변환 완료 (ID: ${insertResult.insertedId}, is_natural: ${isNatural})`);
                // 🔄 [자동화] 최종승인 castle 생성 → 메모리 캐시 즉시 패치
                if (insertedCastle) patchCastleInStaticFile('upsert', insertedCastle);
                
                // 기여자에게도 추가 보상 (승인 완료 시)
                if (contribution.userId) {
                    await collections.users.updateOne(
                        { _id: contribution.userId },
                        { $inc: { approvedCount: 1 } }
                    );
                }
                }
            } catch (castleError) {
                console.error('❌ [Castle 생성 실패]', castleError);
                // Castle 생성 실패해도 승인은 완료된 상태 유지
            }
        } else {
            console.log(`ℹ️ [Castle 변환 스킵] 사관 기록이거나 좌표 없음: category=${contribution.category}, lat=${contribution.lat}, lng=${contribution.lng}`);
        }

        if (contribution.category === 'hero_research' && contribution.heroResearch?.create_new_hero) {
            try {
                insertedHero = await createHeroFromResearchContribution(contribution);
                await collections.contributions.updateOne(
                    { _id: toObjectId(id) },
                    { $set: { generatedHero: insertedHero } }
                );
                console.log(`✅ [영웅 생성] 연구 기록 "${contribution.name}" 처리 완료:`, insertedHero);
            } catch (heroError) {
                console.error('❌ [영웅 생성 실패]', heroError);
                return res.status(500).json({ message: '승인은 완료되었지만 영웅 생성에 실패했습니다.', error: heroError.message });
            }
        }

        if (insertedHistory && contribution.userId) {
            await collections.users.updateOne(
                { _id: contribution.userId },
                { $inc: { approvedCount: 1 } }
            );
        }

        // 🚩 [추가] 동일 이름의 다른 pending/reviewed 중복 기여 자동 거부
        if (contribution.name) {
            const dupResult = await collections.contributions.updateMany(
                {
                    _id: { $ne: toObjectId(id) },
                    name: contribution.name,
                    status: { $in: ['pending', 'reviewed'] }
                },
                {
                    $set: {
                        status: 'rejected',
                        rejectComment: `"${contribution.name}" 이름의 다른 기여가 이미 승인되어 자동 거부됨`,
                        rejectedAt: new Date()
                    }
                }
            );
            if (dupResult.modifiedCount > 0) {
                console.log(`🗑️ [중복 자동 거부] "${contribution.name}" 동명 중복 기여 ${dupResult.modifiedCount}건 rejected 처리`);
            }
        }

        // 🚩 [추가] 최종 승인 액티비티 로그
        await logActivity('approve', user.username, user.position || '', contribution.name || '사관 기록', {
            category: contribution.category || null, isNew: true,
            castle_id: insertedCastle ? insertedCastle._id.toString() : undefined,
            hero_id: insertedHero?.hero_id,
            history_id: insertedHistory?._id?.toString?.()
        }, userId);

        const approvalMessage = insertedHistory
            ? "기여가 최종 승인되었고 역사 패널에 등록되었습니다."
            : insertedHero && !insertedHero.skipped
            ? "기여가 최종 승인되었고 신규 영웅이 생성되었습니다."
            : insertedHero?.skipped
                ? "기여가 최종 승인되었습니다. 같은 이름의 영웅이 있어 신규 생성은 건너뛰었습니다."
                : "기여가 최종 승인되었습니다.";
        res.json({ message: approvalMessage, castle: insertedCastle, hero: insertedHero, history: insertedHistory });
    } catch (error) {
        res.status(500).json({ message: "승인 실패", error: error.message });
    }
});

// 🚩 [추가] 최종 반려 API (동수국사 이상 또는 admin/superuser)
app.put('/api/contributions/:id/reject-final', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { id } = req.params;
        const { comment } = req.body;
        const userId = req.user.userId;

        const contribution = await collections.contributions.findOne({ _id: toObjectId(id) });
        if (!contribution) return res.status(404).json({ message: "기여를 찾을 수 없습니다." });
        if (contribution.category === TRANSLATION_CATEGORY) return handleTranslationTransition(req, res, 'reject');
        if (contribution.status === 'approved') {
            return res.status(400).json({ message: "이미 최종 승인된 기여는 반려할 수 없습니다." });
        }

        const user = await collections.users.findOne({ _id: toObjectId(userId) });
        if (!user) return res.status(404).json({ message: "사용자를 찾을 수 없습니다." });

        const isAdmin = user.role === 'admin' || user.role === 'superuser';
        const approverPositions = RANK_CONFIG.roles.approvers;
        const hasApproverPosition = approverPositions.includes(user.position);

        if (!isAdmin && !hasApproverPosition) {
            return res.status(403).json({
                message: `반려 권한이 없습니다. (동수국사(종2품) 이상 또는 관리자만 가능, 현재: ${user.position})`
            });
        }

        await collections.contributions.updateOne(
            { _id: toObjectId(id) },
            {
                $set: {
                    status: 'rejected',
                    approverId: toObjectId(userId),
                    approverUsername: user.username,
                    approvedAt: new Date(),
                    rejectComment: comment || null
                }
            }
        );

        await logActivity('review_reject', user.username, user.position || '', contribution.name || '사관 기록', {
            comment: comment || null,
            category: contribution.category || null,
            isFinal: true
        }, userId);

        res.json({ message: "기여가 최종 반려되었습니다." });
    } catch (error) {
        res.status(500).json({ message: "반려 실패", error: error.message });
    }
});

// ============================================================
// 💬 MARKER COMMENTS (마커 의견) API
// ============================================================

// 🚩 [추가] 액티비티 로그 조회 API (인증 불필요 — 피드 표시용)
app.get('/api/activity-logs', async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit) || 50, 100);
        const chatLimit = Math.min(parseInt(req.query.chatLimit) || limit, 100);
        const authUser = getOptionalAuthUser(req);
        const viewerId = String(authUser?.userId || authUser?.id || authUser?._id || '');
        const visibilityQuery = viewerId
            ? { $or: [
                { privateRecipientIds: { $exists: false } },
                { privateRecipientIds: { $size: 0 } },
                { actorId: viewerId },
                { privateRecipientIds: viewerId }
            ] }
            : { $or: [
                { privateRecipientIds: { $exists: false } },
                { privateRecipientIds: { $size: 0 } }
            ] };
        const [notices, chatLogs, regularLogs] = await Promise.all([
            collections.activityLogs
                .find({ type: 'notice' })
                .sort({ createdAt: -1 })
                .toArray(),
            collections.activityLogs
                .find({ type: 'chat', ...visibilityQuery })
                .sort({ createdAt: -1 })
                .limit(chatLimit)
                .toArray(),
            collections.activityLogs
                .find({ type: { $nin: ['notice', 'chat'] }, ...visibilityQuery })
                .sort({ createdAt: -1 })
                .limit(limit)
                .toArray()
        ]);
        const logs = [...notices, ...chatLogs, ...regularLogs].sort((a, b) => (
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        ));
        res.json(logs);
    } catch (error) {
        res.status(500).json({ message: '액티비티 로그 조회 실패', error: error.message });
    }
});

// 📢 [추가] 공지사항 등록 API (admin/superuser 전용)
app.post('/api/notice', verifyAdmin, async (req, res) => {
    try {
        const { message } = req.body;
        if (!message || !message.trim()) return res.status(400).json({ message: '공지 내용을 입력하세요.' });
        const text = message.trim().slice(0, 300);

        const noticeDoc = {
            type: 'notice',
            actor: req.user.username,
            actorPosition: req.user.position || 'admin',
            targetName: null,
            extra: { text },
            createdAt: new Date(),
            pinned: true   // 공지는 항상 상단 고정 표시용 플래그
        };
        await collections.activityLogs.insertOne(noticeDoc);
        await notifyHistorianMentions(collections, text, req.user.userId, req.user.username, 'notice', '사관청 공지');
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ message: '공지 등록 실패', error: error.message });
    }
});

// 📢 [추가] 공지사항 삭제 API (admin/superuser 전용)
app.delete('/api/notice/:id', verifyAdmin, async (req, res) => {
    try {
        const { ObjectId } = require('mongodb');
        const result = await collections.activityLogs.deleteOne({
            _id: new ObjectId(req.params.id),
            type: 'notice'
        });
        if (result.deletedCount === 0) return res.status(404).json({ message: '공지를 찾을 수 없습니다.' });
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ message: '공지 삭제 실패', error: error.message });
    }
});

// GET: 전체 마커 의견 개수 맵 조회 (인증 불필요 — 뱃지 표시용)
app.get('/api/marker-comments-counts', async (req, res) => {
    try {
        const counts = await collections.markerComments.aggregate([
            { $group: { _id: '$castle_id', count: { $sum: 1 } } }
        ]).toArray();
        // { castleId: count } 형태로 변환
        const result = {};
        counts.forEach(c => { result[c._id] = c.count; });
        res.json(result);
    } catch (error) {
        res.status(500).json({ message: '카운트 조회 실패', error: error.message });
    }
});

// GET: 특정 마커의 의견 목록 조회
app.get('/api/marker-comments/:castleId', async (req, res) => {
    try {
        const { castleId } = req.params;
        const comments = await collections.markerComments
            .find({ castle_id: castleId })
            .sort({ created_at: -1 })
            .toArray();
        res.json(comments);
    } catch (error) {
        res.status(500).json({ message: '의견 조회 실패', error: error.message });
    }
});

// POST: 의견 작성 (로그인 필요)
app.post('/api/marker-comments', verifyToken, async (req, res) => {
    try {
        const { castle_id, text } = req.body;
        if (!castle_id || !text || text.trim().length === 0) {
            return res.status(400).json({ message: '마커 ID와 의견 내용이 필요합니다.' });
        }
        // 게스트는 마커 의견 작성 불가
        if (req.user && req.user.isGuest) {
            return res.status(403).json({ message: '게스트는 의견을 작성할 수 없습니다.' });
        }
        if (text.trim().length > 500) {
            return res.status(400).json({ message: '의견은 500자 이내로 작성해주세요.' });
        }
        const comment = {
            castle_id,
            text: text.trim(),
            author: req.user.username,
            author_id: req.user.userId,
            created_at: new Date()
        };
        const result = await collections.markerComments.insertOne(comment);
        await notifyHistorianMentions(collections, comment.text, req.user.userId, req.user.username, 'marker-comment', castle_id);

        // 🚩 [추가] 의견 등록 액티비티 로그 (castle 이름 조회)
        try {
            const castleDoc = await collections.castle.findOne({ _id: toObjectId(castle_id) }, { projection: { name: 1 } });
            const castleName = castleDoc ? castleDoc.name : castle_id;
            await logActivity('comment', req.user.username, req.user.position || '', castleName, { castle_id: castle_id.toString() }, req.user.userId);
        } catch (_) {}

        // 💬 의견 점수 부여 (30자 이상 & 일 5회 한도 & 자기 사료 제외)
        let pointAwarded = false;
        try {
            const trimmedText = text.trim();
            const minLen  = RANK_CONFIG.limits.commentMinLength; // 30
            const dailyMax = RANK_CONFIG.limits.dailyComments;   // 5
            if (trimmedText.length >= minLen) {
                // 오늘 이미 몇 번 점수를 받았는지 확인
                const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
                const markerAuthorIds = [req.user.userId];
                const markerAuthorObjectId = toObjectId(req.user.userId);
                if (markerAuthorObjectId) markerAuthorIds.push(markerAuthorObjectId);
                const [todayMarkerComments, todayHistoryComments] = await Promise.all([
                    collections.markerComments.countDocuments({
                        author_id: { $in:markerAuthorIds },
                        created_at: { $gte: todayStart },
                        _id: { $ne: result.insertedId },  // 방금 insert 제외
                        scored: true
                    }),
                    collections.historyComments.countDocuments({
                        author_id: { $in:markerAuthorIds },
                        created_at: { $gte:todayStart },
                        scored:true
                    })
                ]);
                const todayComments = todayMarkerComments + todayHistoryComments;
                if (todayComments < dailyMax) {
                    // 자기 사료 여부 확인
                    const castleOwner = await collections.castle.findOne(
                        { _id: toObjectId(castle_id) },
                        { projection: { author_id: 1, author: 1 } }
                    );
                    const isSelfCastle = castleOwner && (
                        String(castleOwner.author_id) === String(req.user.userId) ||
                        castleOwner.author === req.user.username
                    );
                    if (!isSelfCastle) {
                        await collections.users.updateOne(
                            { _id: toObjectId(req.user.userId) },
                            { $inc: { commentScore: RANK_CONFIG.scoreWeights.commentCount } }
                        );
                        // 점수 부여 표시 (일일 한도 카운트용)
                        await collections.markerComments.updateOne(
                            { _id: result.insertedId },
                            { $set: { scored: true } }
                        );
                        pointAwarded = true;
                    }
                }
            }
        } catch (_) {}

        res.json({ ...comment, _id: result.insertedId, pointAwarded });
    } catch (error) {
        res.status(500).json({ message: '의견 작성 실패', error: error.message });
    }
});

// DELETE: 의견 삭제 (본인 또는 admin/superuser)
app.delete('/api/marker-comments/:commentId', verifyToken, async (req, res) => {
    try {
        const commentId = toObjectId(req.params.commentId);
        if (!commentId) return res.status(400).json({ message: '잘못된 의견 ID입니다.' });

        const comment = await collections.markerComments.findOne({ _id: commentId });
        if (!comment) return res.status(404).json({ message: '의견을 찾을 수 없습니다.' });

        const isOwner = comment.author_id === req.user.userId;
        const isAdmin = req.user.role === 'admin' || req.user.role === 'superuser';
        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: '삭제 권한이 없습니다.' });
        }
        await collections.markerComments.deleteOne({ _id: commentId });
        res.json({ message: '의견이 삭제되었습니다.' });
    } catch (error) {
        res.status(500).json({ message: '의견 삭제 실패', error: error.message });
    }
});

// ══════════════════════════════════════════════════════════════════════
// 🏛️ 사관 개인 페이지 — 프로필·연구 성과·전서구
// ══════════════════════════════════════════════════════════════════════

const historianAvatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 3 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (/^image\/(jpeg|png|webp)$/.test(file.mimetype)) cb(null, true);
        else cb(new Error('프로필 사진은 jpg, png, webp 형식만 가능합니다.'));
    }
}).single('avatar');

const historianUserQuery = (identifier) => {
    const value = normalizeRouteId(identifier).trim();
    const objectId = toObjectId(value);
    return objectId ? { $or: [{ _id: objectId }, { username: value }] } : { username: value };
};

app.get('/api/historians/directory', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const users = await collections.users.find(
            { isGuest: { $ne: true } },
            { projection: { username: 1, position: 1, designated_rank: 1, designated_position: 1, 'historianProfile.displayName': 1, 'historianProfile.avatarUrl': 1 } }
        ).sort({ username: 1 }).limit(300).toArray();
        res.json(users.map(user => ({
            _id: String(user._id),
            username: user.username,
            displayName: user.historianProfile?.displayName || user.username,
            position: getDesignatedPosition(user) || user.position || '',
            avatarUrl: user.historianProfile?.avatarUrl || ''
        })));
    } catch (error) {
        res.status(500).json({ message: '사관 명부 조회 실패', error: error.message });
    }
});

app.get('/api/historians/:identifier', async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const user = await collections.users.findOne(historianUserQuery(req.params.identifier), {
            projection: { password: 0, email: 0, resetToken: 0, resetExpires: 0 }
        });
        if (!user || user.isGuest) return res.status(404).json({ message: '사관을 찾을 수 없습니다.' });

        const ownerMatch = { $or: [{ userId: user._id }, { username: user.username }] };
        const contributions = await collections.contributions.find(ownerMatch, {
            projection: {
                name: 1, category: 1, status: 1, source: 1, year: 1, evidence: 1,
                description: 1, content: 1, lat: 1, lng: 1, start_year: 1, end_year: 1, createdAt: 1, reviewedAt: 1,
                votes: 1, heroResearch: 1
            }
        }).sort({ createdAt: -1 }).limit(250).toArray();

        const byStatus = { pending: 0, reviewed: 0, approved: 0, rejected: 0 };
        const byCategory = {};
        let totalVotes = 0;
        contributions.forEach(item => {
            const status = item.status || 'pending';
            byStatus[status] = (byStatus[status] || 0) + 1;
            const category = item.category || 'other';
            byCategory[category] = (byCategory[category] || 0) + 1;
            totalVotes += Number(item.votes || 0);
        });
        const approvedCount = byStatus.approved || 0;
        const score = contributions.length * RANK_CONFIG.scoreWeights.submitCount
            + approvedCount * RANK_CONFIG.scoreWeights.approvedCount
            + totalVotes
            + Number(user.reviewScore || 0)
            + Number(user.approvalScore || 0)
            + Number(user.attendancePoints || 0);

        const mapPoints = contributions
            .filter(item => item.lat != null && item.lng != null && Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng)))
            .map(item => ({
                _id: String(item._id), name: item.name || '이름 없는 기록',
                lat: Number(item.lat), lng: Number(item.lng), category: item.category || 'other',
                status: item.status || 'pending', year: item.year ?? item.start_year ?? null,
                sourceType: 'contribution'
            }));
        // 사료 제출과 별도로 생성한 지도 마커도 작성자의 연구 지도에 포함한다.
        const markerOwnerClauses = [
            { createdByUserId: String(user._id) },
            { createdByUserId: user._id },
            { createdBy: user.username }
        ];
        // 이전 관리자 마커는 계정 ID 없이 표시 이름만 저장한 경우가 있다.
        const legacyDisplayName = user.historianProfile?.displayName?.trim();
        if ((user.role === 'admin' || user.role === 'superuser') && legacyDisplayName && legacyDisplayName !== user.username) {
            markerOwnerClauses.push({ createdBy: legacyDisplayName });
        }
        const markerOwner = { $or: markerOwnerClauses };
        const [castles, naturalFeatures, resources] = await Promise.all([
            collections.castle.find(markerOwner, { projection: { name: 1, lat: 1, lng: 1, built_year: 1, built: 1, originContributionId: 1 } }).limit(2000).toArray(),
            collections.naturalFeatures.find(markerOwner, { projection: { name: 1, lat: 1, lng: 1, coordinates: 1, start_year: 1 } }).limit(1000).toArray(),
            collections.countries.s.db.collection('resources').find(markerOwner, { projection: { name: 1, resource_type: 1, lat: 1, lng: 1, start_year: 1 } }).limit(1000).toArray()
        ]);
        const addMarkerPoints = (items, sourceType, category) => {
            for (const item of items) {
                // 승인된 사료에서 생성된 마커는 같은 위치의 연구 기록과 중복 표시하지 않는다.
                if (item.originContributionId && mapPoints.some(point => point._id === String(item.originContributionId))) continue;
                const coordinates = Array.isArray(item.coordinates) ? item.coordinates : item.coordinates?.coordinates;
                const lat = item.lat ?? coordinates?.[1];
                const lng = item.lng ?? coordinates?.[0];
                if (lat == null || lng == null || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) continue;
                if (Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180) continue;
                mapPoints.push({
                    _id: `${sourceType}:${item._id}`, name: item.name || item.resource_type || '이름 없는 마커',
                    lat: Number(lat), lng: Number(lng), category, status: 'published',
                    year: item.built_year ?? item.built ?? item.start_year ?? null, sourceType
                });
            }
        };
        addMarkerPoints(castles, 'castle', 'castle');
        addMarkerPoints(naturalFeatures, 'natural', 'natural');
        addMarkerPoints(resources, 'resource', 'resource');
        const heroes = contributions
            .filter(item => item.category === 'hero_research')
            .map(item => ({
                _id: String(item._id),
                name: item.heroResearch?.name_ko || item.name || '이름 없는 인물',
                name_zh: item.heroResearch?.name_zh || '',
                hero_type: item.heroResearch?.hero_type || 'general',
                faction: item.heroResearch?.faction || '',
                title: item.heroResearch?.title || '',
                start_year: item.heroResearch?.start_year ?? item.year ?? null,
                end_year: item.heroResearch?.end_year ?? null,
                status: item.status || 'pending'
            }));

        res.json({
            user: {
                _id: String(user._id), username: user.username,
                displayName: user.historianProfile?.displayName || user.username,
                position: getDesignatedPosition(user) || user.position || '', joinedAt: user.createdAt || user.joinedAt || null,
                avatarUrl: user.historianProfile?.avatarUrl || '',
                bio: user.historianProfile?.bio || '',
                specialties: user.historianProfile?.specialties || [],
                focusRegions: user.historianProfile?.focusRegions || [],
                website: user.historianProfile?.website || ''
            },
            stats: { total: contributions.length, approved: approvedCount, byStatus, byCategory, totalVotes, score },
            contributions: contributions.map(item => ({ ...item, _id: String(item._id) })),
            mapPoints,
            heroes,
            honors: []
        });
    } catch (error) {
        res.status(500).json({ message: '사관 개인 페이지 조회 실패', error: error.message });
    }
});

app.put('/api/historians/me/profile', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        if (req.user.isGuest) return res.status(403).json({ message: '게스트는 프로필을 편집할 수 없습니다.' });
        const cleanList = value => (Array.isArray(value) ? value : String(value || '').split(','))
            .map(item => String(item).trim()).filter(Boolean).slice(0, 12);
        const displayName = String(req.body.displayName || '').trim().slice(0, 40);
        const bio = String(req.body.bio || '').trim().slice(0, 1000);
        const websiteValue = String(req.body.website || '').trim().slice(0, 300);
        const website = /^https?:\/\//i.test(websiteValue) ? websiteValue : '';
        const update = {
            'historianProfile.displayName': displayName || req.user.username,
            'historianProfile.bio': bio,
            'historianProfile.specialties': cleanList(req.body.specialties),
            'historianProfile.focusRegions': cleanList(req.body.focusRegions),
            'historianProfile.website': website,
            'historianProfile.updatedAt': new Date()
        };
        await collections.users.updateOne({ _id: toObjectId(req.user.userId) }, { $set: update });
        res.json({ ok: true, message: '프로필을 저장했습니다.' });
    } catch (error) {
        res.status(500).json({ message: '프로필 저장 실패', error: error.message });
    }
});

app.post('/api/historians/me/avatar', verifyToken, (req, res) => {
    historianAvatarUpload(req, res, async error => {
        if (error) return res.status(400).json({ message: error.message });
        try {
            await setupRoutesAndCollections();
            if (!req.file) return res.status(400).json({ message: '프로필 사진을 선택해주세요.' });
            const ext = req.file.mimetype.split('/')[1].replace('jpeg', 'jpg');
            const name = `historian-profiles/${req.user.userId}_${Date.now()}.${ext}`;
            const blob = await blobPut(name, req.file.buffer, {
                access: 'public', contentType: req.file.mimetype, token: process.env.BLOB_READ_WRITE_TOKEN
            });
            const user = await collections.users.findOne({ _id: toObjectId(req.user.userId) }, { projection: { 'historianProfile.avatarUrl': 1 } });
            await collections.users.updateOne(
                { _id: toObjectId(req.user.userId) },
                { $set: { 'historianProfile.avatarUrl': blob.url, 'historianProfile.updatedAt': new Date() } }
            );
            const oldUrl = user?.historianProfile?.avatarUrl;
            if (oldUrl && oldUrl !== blob.url) blobDel(oldUrl, { token: process.env.BLOB_READ_WRITE_TOKEN }).catch(() => {});
            res.json({ ok: true, avatarUrl: blob.url });
        } catch (uploadError) {
            res.status(500).json({ message: '프로필 사진 업로드 실패', error: uploadError.message });
        }
    });
});

app.get('/api/historian-messages', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const myId = String(req.user.userId);
        const box = ['outbox', 'mentions'].includes(req.query.box) ? req.query.box : 'inbox';
        const query = box === 'outbox'
            ? { senderId: myId, type: { $ne: 'mention' } }
            : box === 'mentions'
                ? { recipientId: myId, type: 'mention' }
                : { recipientId: myId, type: { $ne: 'mention' } };
        if (req.query.unread === '1' && box === 'inbox') query.readAt = null;
        const limit = Math.min(80, Math.max(1, Number.parseInt(req.query.limit, 10) || 80));
        const messages = await collections.historianMessages.find(query).sort({ createdAt: -1 }).limit(limit).toArray();
        res.json(messages.map(message => ({ ...message, _id: String(message._id) })));
    } catch (error) {
        res.status(500).json({ message: '전서구 조회 실패', error: error.message });
    }
});

app.get('/api/historian-notifications/unread-count', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const [mail, mentions] = await Promise.all([
            collections.historianMessages.countDocuments({ recipientId: String(req.user.userId), readAt: null, type: { $ne: 'mention' } }),
            collections.historianMessages.countDocuments({ recipientId: String(req.user.userId), readAt: null, type: 'mention' })
        ]);
        res.json({ unread: mail + mentions, mail, mentions });
    } catch (error) {
        res.status(500).json({ message: '알림 조회 실패', error: error.message });
    }
});

app.post('/api/historian-messages/broadcast', verifyAdmin, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const body = String(req.body.body || '').trim();
        if (!body || body.length > 1000) return res.status(400).json({ message: '전서구 내용을 1~1000자로 입력해주세요.' });
        const senderId = String(req.user.userId);
        const recipients = await collections.users.find(
            { _id: { $ne: toObjectId(senderId) }, isGuest: { $ne: true }, isActive: { $ne: false } },
            { projection: { _id: 1, username: 1 } }
        ).toArray();
        if (!recipients.length) return res.json({ ok: true, sent: 0 });
        const createdAt = new Date();
        const broadcastId = new ObjectId().toString();
        await collections.historianMessages.insertMany(recipients.map(recipient => ({
            senderId, senderName: req.user.username,
            recipientId: String(recipient._id), recipientName: recipient.username,
            body, broadcastId, createdAt, readAt: null
        })), { ordered: false });
        res.status(201).json({ ok: true, sent: recipients.length, broadcastId });
    } catch (error) {
        res.status(500).json({ message: '전체 전서구 발송 실패', error: error.message });
    }
});

app.post('/api/historian-messages', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        if (req.user.isGuest) return res.status(403).json({ message: '게스트는 전서구를 보낼 수 없습니다.' });
        const recipientId = String(req.body.recipientId || '').trim();
        const body = String(req.body.body || '').trim().slice(0, 1000);
        const recipientObjectId = toObjectId(recipientId);
        if (!recipientObjectId || !body) return res.status(400).json({ message: '받는 사관과 내용을 입력해주세요.' });
        if (recipientId === String(req.user.userId)) return res.status(400).json({ message: '자신에게는 전서구를 보낼 수 없습니다.' });
        const recipient = await collections.users.findOne({ _id: recipientObjectId, isGuest: { $ne: true } }, { projection: { username: 1 } });
        if (!recipient) return res.status(404).json({ message: '받는 사관을 찾을 수 없습니다.' });
        const message = {
            senderId: String(req.user.userId), senderName: req.user.username,
            recipientId, recipientName: recipient.username, body,
            createdAt: new Date(), readAt: null
        };
        const result = await collections.historianMessages.insertOne(message);
        res.status(201).json({ ...message, _id: String(result.insertedId) });
    } catch (error) {
        res.status(500).json({ message: '전서구 발송 실패', error: error.message });
    }
});

app.put('/api/historian-messages/:id/read', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const id = toObjectId(req.params.id);
        if (!id) return res.status(400).json({ message: '잘못된 전서구 ID입니다.' });
        const result = await collections.historianMessages.updateOne(
            { _id: id, recipientId: String(req.user.userId) }, { $set: { readAt: new Date() } }
        );
        if (!result.matchedCount) return res.status(404).json({ message: '전서구를 찾을 수 없습니다.' });
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ message: '전서구 상태 변경 실패', error: error.message });
    }
});

// For local development, listen on a port.

// ══════════════════════════════════════════════════════════════════════
// 📜 사관 보감 시스템 — 퀴즈 & 카드 수집 API
// ══════════════════════════════════════════════════════════════════════

// GET /api/quiz/by-marker/:markerId — 마커 ID로 퀴즈 조회 (로그인 불필요)
app.get('/api/quiz/by-marker/:markerId', async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const quiz = await collections.quizzes.findOne({ markerId: req.params.markerId, active: true });
        if (!quiz) return res.status(404).json({ message: '퀴즈 없음' });
        // 정답 번호는 클라이언트에 노출하지 않음
        const { correctOption, ...safe } = quiz;
        res.json(safe);
    } catch (e) { res.status(500).json({ message: e.message }); }
});

// GET /api/quiz/:quizId — 퀴즈 단건 조회
app.get('/api/quiz/:quizId', async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { ObjectId } = require('mongodb');
        const quiz = await collections.quizzes.findOne({ _id: new ObjectId(req.params.quizId) });
        if (!quiz) return res.status(404).json({ message: '퀴즈 없음' });
        const { correctOption, ...safe } = quiz;
        res.json(safe);
    } catch (e) { res.status(500).json({ message: e.message }); }
});

// POST /api/quiz/submit — 퀴즈 정답 제출 (로그인 필요)
app.post('/api/quiz/submit', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { ObjectId } = require('mongodb');
        const { quizId, selectedOption } = req.body;
        if (!quizId || selectedOption == null) return res.status(400).json({ message: '필수값 누락' });

        const quiz = await collections.quizzes.findOne({ _id: new ObjectId(quizId) });
        if (!quiz) return res.status(404).json({ message: '퀴즈 없음' });

        const userId = req.user.id || req.user._id;
        const user = await collections.users.findOne({ _id: new ObjectId(userId) });
        if (!user) return res.status(404).json({ message: '사용자 없음' });

        // 이미 통과했는지 확인
        const already = (user.completedQuizzes || []).some(q => q.quizId === quizId);
        if (already) {
            // 이미 수집 → 카드 정보만 반환
            const card = await collections.cards.findOne({ cardId: quiz.rewardCardId });
            return res.json({ result: 'already', card, commentary: quiz.commentary });
        }

        const correct = (selectedOption === quiz.correctOption);
        if (!correct) {
            return res.json({ result: 'wrong', hint: quiz.hint || null });
        }

        // 정답 처리 — completedQuizzes, collectedCards 업데이트
        const card = await collections.cards.findOne({ cardId: quiz.rewardCardId });
        const now = new Date();
        await collections.users.updateOne(
            { _id: new ObjectId(userId) },
            {
                $addToSet: {
                    completedQuizzes: { quizId, solvedAt: now },
                    collectedCards:   { cardId: quiz.rewardCardId, unlockedAt: now }
                }
            }
        );

        res.json({ result: 'correct', card, commentary: quiz.commentary });
    } catch (e) { res.status(500).json({ message: e.message }); }
});

// GET /api/cards/my — 내 카드 목록 조회 (로그인 필요)
app.get('/api/cards/my', verifyToken, async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const { ObjectId } = require('mongodb');
        const userId = req.user.id || req.user._id;
        const user = await collections.users.findOne({ _id: new ObjectId(userId) });
        if (!user) return res.status(404).json({ message: '사용자 없음' });

        const cardIds = (user.collectedCards || []).map(c => c.cardId);
        const cards = cardIds.length ? await collections.cards.find({ cardId: { $in: cardIds } }).toArray() : [];

        // unlockedAt 날짜 병합
        const result = cards.map(card => {
            const meta = (user.collectedCards || []).find(c => c.cardId === card.cardId);
            return { ...card, unlockedAt: meta?.unlockedAt };
        });
        res.json(result);
    } catch (e) { res.status(500).json({ message: e.message }); }
});

// GET /api/cards/all — 전체 카드 도감 목록 (공개)
app.get('/api/cards/all', async (req, res) => {
    try {
        await setupRoutesAndCollections();
        const cards = await collections.cards.find({}, { projection: { cardId:1, name:1, type:1, imageUrl:1, tags:1 } }).toArray();
        res.json(cards);
    } catch (e) { res.status(500).json({ message: e.message }); }
});

// ── BGM 목록 API ──────────────────────────────────────────────────────
app.get('/api/bgm-list', (req, res) => {
    const dir = path.join(__dirname, 'public', 'bgm');
    try {
        const files = fs.readdirSync(dir)
            .filter(f => f.toLowerCase().endsWith('.mp3'))
            .sort();
        const tracks = files.map(f => '/public/bgm/' + encodeURIComponent(f));
        const names  = files.map(f => f.replace(/\.mp3$/i, ''));
        res.set('Cache-Control', 'no-store');
        res.json({ tracks, names });
    } catch (err) {
        console.error('BGM list error:', err);
        res.status(500).json({ tracks: [], names: [] });
    }
});

// ── 3D GLB 모델 목록 API ──────────────────────────────────────────────
app.get('/api/glb-list', (req, res) => {
    const dir = path.join(__dirname, 'public', '3d');
    res.set('Cache-Control', 'no-store');
    // 1) fs로 직접 읽기 (로컬 dev)
    try {
        const files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.glb')).sort();
        if (files.length) {
            return res.json(files.map(f => ({
                key:   f.replace(/\.glb$/i, '').replace(/\s+/g, '_'),
                label: f.replace(/\.glb$/i, '').replace(/[_+]/g, ' '),
                path:  '/public/3d/' + encodeURIComponent(f),
            })));
        }
    } catch (e) { /* Vercel 등 fs 불가 → 매니페스트로 폴백 */ }
    // 2) 빌드 타임 매니페스트 폴백 (Vercel production)
    try {
        const mf = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8');
        return res.json(JSON.parse(mf));
    } catch (e) {
        console.error('GLB list error:', e);
        return res.status(500).json([]);
    }
});

if (require.main === module) {
    setupRoutesAndCollections().then(() => {
        app.listen(port, () => {
            console.log(`Server listening on http://localhost:${port}`);

            // 🚀 [v4.0] preloadCastleFromDB()가 이미 서버 시작 시 비동기 프리로드를 수행하므로 워밍업 자가 호출 불필요
            console.log('🔥 [워밍업] castle DB 프리로드가 백그라운드에서 실행 중...');
        });
    }).catch(err => {
        console.error("MongoDB 연결 또는 서버 시작 중 치명적인 오류 발생:", err);
    });
}

// Vercel 배포를 위해 Express 앱 인스턴스를 내보냅니다.
module.exports = async (req, res) => {
    await setupRoutesAndCollections(); // Ensure app is fully configured
    // Vercel rewrite가 실행 경로를 /server.js로 바꾸므로 원래 API/페이지 경로를 복원한다.
    const rewrittenUrl = new URL(req.url, 'http://localhost');
    const apiPath = rewrittenUrl.searchParams.get('__api_path');
    const pagePath = rewrittenUrl.searchParams.get('__page_path');
    if (apiPath !== null || pagePath !== null) {
        rewrittenUrl.searchParams.delete('__api_path');
        rewrittenUrl.searchParams.delete('__page_path');
        const restoredPath = apiPath !== null ? `/api/${apiPath}` : `/${pagePath || ''}`;
        const remainingQuery = rewrittenUrl.searchParams.toString();
        req.url = restoredPath + (remainingQuery ? `?${remainingQuery}` : '');
    }
    return app(req, res); // Let Express handle the request
};
