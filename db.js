// /Users/jeffhwang/Documents/KoreaHistory/db.js
require('dotenv').config();
const { MongoClient } = require('mongodb');

const mongoUri = process.env.MONGO_URI;
if (!mongoUri) {
    throw new Error("MONGO_URI 환경 변수가 설정되지 않았습니다. .env 파일을 확인해주세요.");
}

const clientOptions = {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 120000,
    heartbeatFrequencyMS: 10000,
    retryWrites: true,
    maxPoolSize: 10,
    minPoolSize: 0,                    // 서버리스 콜드 스타트 때 연결 2개를 미리 만들지 않는다.
    maxIdleTimeMS: 60000
};
let client = new MongoClient(mongoUri, clientOptions);
let db;
let connectingPromise = null;
const collections = {};

async function connectToDatabase(exitOnFailure = true) {
    if (db) {
        return { db, collections };
    }
    if (connectingPromise) return connectingPromise;

    connectingPromise = (async () => {
    const maxAttempts = 3;
    const baseDelay = 500; // ms
    let attempt = 0;
    while (attempt < maxAttempts) {
        attempt++;
        try {
            await client.connect();
            console.log("MongoDB에 성공적으로 연결되었습니다!");
            db = client.db("realhistory");

            // 컬렉션 초기화
            collections.castle = db.collection("castle");
            collections.castles = db.collection("castle"); // 🚩 [추가] 별칭 (복수형)
            collections.countries = db.collection("countries");
            collections.history = db.collection("history");
            collections.kings = db.collection("kings");
            collections.users = db.collection("users");
            collections.general = db.collection("general");
            collections.events = db.collection("events");
            collections.drawings = db.collection("drawings");
            collections.territories = db.collection("territories"); // 🚩 [추가] 영토 폴리곤 컬렉션
            collections.territory_tiles = db.collection("territory_tiles"); // 🚩 [추가] 영토 타일 컬렉션 (Topojson 압축)
            collections.territoryCache = db.collection("territory_cache"); // 🚩 [추가] 영토 캐시 컬렉션
            collections.naturalFeatures = db.collection("natural_features"); // 🚩 [추가] 자연 지형지물 컬렉션 (강, 산맥 등)
            collections.contributions = db.collection("contributions"); // 🚩 [추가] 기여 컬렉션 초기화
            collections.historianMissionStates = db.collection("historian_mission_states");
            collections.loginLogs = db.collection("login_logs"); // 🚩 [추가] 로그인 로그 컬렉션 초기화
            collections.pageViews = db.collection("page_views"); // 🚩 [추가] 페이지 뷰 통계 컬렉션 초기화
            collections.layerSettings = db.collection("layer_settings"); // 🚩 [추가] 레이어 설정 컬렉션 초기화
            collections.markerComments = db.collection("marker_comments"); // 🚩 [추가] 마커 의견(코멘트) 컬렉션
            collections.activityLogs = db.collection("activity_logs"); // 🚩 [추가] 액티비티 로그 컬렉션
            collections.sourceRecords = db.collection("source_records"); // 🚩 [추가] 사료 원전 기록 컬렉션
            collections.voice = db.collection("voice"); // 🚩 [추가] 마커 음성 컬렉션
            collections.siteSettings = db.collection("site_settings"); // 🚩 [추가] 사이트 전역 설정 컬렉션
            collections.quizzes = db.collection("quizzes"); // 🚩 [추가] 사관 역사 퀴즈 컬렉션
            collections.cards = db.collection("cards");     // 🚩 [추가] 사관 보감(카드 도감) 컬렉션
            collections.adMarkers = db.collection("ad_markers"); // 📢 [추가] 관리자 생성 지도 광고 마커 컬렉션
            collections.heroPositions = db.collection("hero_positions"); // 🦸 [추가] 영웅 연도별 위치 컬렉션
            collections.heroComments = db.collection("hero_comments");   // 🦸 [추가] 영웅 사관 댓글 컬렉션
            collections.historyComments = db.collection("history_comments"); // 📜 역사기록 패널 기사 댓글
            collections.historicalRelations = db.collection("historical_relations"); // 인물·장소·국가·사료 관계 그래프
            collections.historianMessages = db.collection("historian_messages"); // 🕊️ 사관 간 전서구

            // 인덱스는 영구 자산이므로 서버 시작 경로에서 확인하지 않는다.
            // 변경이 필요할 때 scripts/check_and_fix_indexes.js를 배포 단계에서 실행한다.

            return { db, collections };
        } catch (err) {
            console.error(`MongoDB 연결 실패 (시도 ${attempt}/${maxAttempts}):`, err && err.message ? err.message : err);
            if (attempt < maxAttempts) {
                const delay = baseDelay * Math.pow(2, attempt - 1);
                console.log(`재시도: ${delay}ms 후 재연결 시도합니다...`);
                await new Promise(res => setTimeout(res, delay));
                continue;
            }
            if (exitOnFailure) {
                console.error("MongoDB 연결에 여러 번 실패했습니다. 프로세스를 종료합니다.");
                process.exit(1);
            }
            console.error("MongoDB 재연결에 여러 번 실패했습니다. 호출자에게 오류를 반환합니다.");
            throw err;
        }
    }
    })();

    try {
        return await connectingPromise;
    } finally {
        connectingPromise = null;
    }
}

// 연결이 끊어졌을 때 강제 재연결 (타임아웃 후 재빌드 재시도용)
async function reconnectDatabase() {
    try {
        db = null; // 기존 연결 상태 초기화
        connectingPromise = null;
        await client.close(true).catch(() => {}); // 기존 소켓 강제 종료
    } catch (e) { /* 무시 */ }
    client = new MongoClient(mongoUri, clientOptions); // 타임아웃 상태가 남지 않도록 새 연결 풀 생성
    return connectToDatabase(false);
}

module.exports = { connectToDatabase, reconnectDatabase, collections, getMongoClient: () => client };
