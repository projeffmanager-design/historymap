'use strict';

const { ObjectId } = require('mongodb');
const { createHash } = require('node:crypto');

const PLACE_LINK_CATEGORY = 'history_place_link';
const MISSION_LINK_SOURCE = 'historian_place_link';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

const existingCityFlags = {
    is_natural_feature:{ $ne:true }, is_label:{ $ne:true }, is_military_flag:{ $ne:true }, is_battle:{ $ne:true }
};

async function loadExistingCity(collections, id, session) {
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) fail(400, '연결할 성·도시를 검색해서 선택해 주세요.');
    const place = await collections.castle.findOne({
        _id:new ObjectId(id), ...existingCityFlags,
        $or:[{ deleted:{ $exists:false } }, { deleted:false }]
    }, { projection:{ name:1, lat:1, lng:1, location:1 }, session });
    const [lng, lat] = Array.isArray(place?.location?.coordinates) ? place.location.coordinates : [];
    if (!place || !((Number.isFinite(place.lat) && Number.isFinite(place.lng))
        || (Number.isFinite(lat) && Number.isFinite(lng)))) {
        fail(409, '선택한 성·도시 마커를 찾을 수 없습니다. 다른 마커를 선택해 주세요.');
    }
    return { id:String(place._id), label:place.name || '성·도시' };
}

async function publishHistorianPlaceLink(collections, contribution, session) {
    const kind = contribution.targetType;
    const id = contribution.targetId;
    if (!['source', 'history'].includes(kind) || typeof id !== 'string' || !ObjectId.isValid(id)) {
        fail(400, '연결할 기사 정보가 올바르지 않습니다.');
    }
    const articles = kind === 'source' ? collections.sourceRecords : collections.history;
    const article = await articles.findOne({ _id:new ObjectId(id) }, {
        projection:{ title:1, event_name:1, year:1, month:1 }, session
    });
    if (!article) fail(409, '원래 기사를 찾을 수 없어 연결을 승인할 수 없습니다.');
    const place = await loadExistingCity(collections, contribution.existingPlace?.id, session);

    const subject = { type:kind === 'source' ? 'source_record' : 'history_record',
        id, label:article.title || article.event_name || '사료' };
    const object = { type:'place', ...place };
    const relationKey = subject.type + ':' + id + '|mentions|place:' + place.id + '|' + MISSION_LINK_SOURCE;
    const related = await collections.historicalRelations.findOne({ $or:[
        { 'subject.type':subject.type, 'subject.id':id, 'object.type':'place', 'object.id':place.id },
        { 'object.type':subject.type, 'object.id':id, 'subject.type':'place', 'subject.id':place.id }
    ] }, { projection:{ _id:1 }, session });
    if (related) fail(409, '이 기사에는 이미 해당 성·도시가 연결되어 있습니다.');

    const now = new Date();
    const relationId = new ObjectId(createHash('sha256').update(relationKey).digest('hex').slice(0, 24));
    try {
        await collections.historicalRelations.insertOne({
            _id:relationId, relation_key:relationKey, subject, object, predicate:'mentions',
            source:MISSION_LINK_SOURCE, context:{ contribution_id:String(contribution._id) },
            period:{ year:article.year ?? null, month:article.month || 1 }, createdAt:now, updatedAt:now
        }, { session });
    } catch (error) {
        if (error.code === 11000) fail(409, '이 기사에는 이미 해당 성·도시가 연결되어 있습니다.');
        throw error;
    }
}

async function removeHistorianPlaceLink(collections, contribution, session) {
    await collections.historicalRelations.deleteOne({
        source:MISSION_LINK_SOURCE, 'context.contribution_id':String(contribution._id)
    }, { session });
}

module.exports = { PLACE_LINK_CATEGORY, existingCityFlags, loadExistingCity, publishHistorianPlaceLink, removeHistorianPlaceLink };
