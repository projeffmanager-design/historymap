'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const source = fs.readFileSync(require.resolve('../public/assets/generated/map-scripts.2b9385b0203b.js'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const image = 'data:image/png;base64,aGVsbG8=';
function fixture(options = {}) {
    const fields = {};
    const field = id => fields[id] ||= { value:'', innerHTML:'', style:{}, dataset:{}, textContent:'', querySelector:() => null };
    Object.assign(field('castleName'), {value:'대마도'});
    field('castleLat').value = '34'; field('castleLng').value = '129';
    field('castleDescEditor').innerHTML = options.html || '';
    field('castleDesc').value = options.html || '';
    const messages = [];
    const requests = [], alerts = [], button = {dataset:{}, textContent:'저장'}, form = {dataset:{}, querySelector:() => button, addEventListener(_name, fn) { this.submit = fn; }};
    let saved = null, closed = false;
    const context = vm.createContext({
        document: { getElementById:field, querySelectorAll:selector => selector.includes('button[type=') ? [button] : [], createElement(tag) {
            assert.equal(tag,'template'); let root;
            return { set innerHTML(html) { root = new DOMParser().parseFromString(`<body>${html.replace(/<img([^>]*?)(?<!\/)\s*>/gi,'<img$1/>')}</body>`,'text/xml').documentElement; },
                get innerHTML() { return [...Array(root.childNodes.length)].map((_,i) => new XMLSerializer().serializeToString(root.childNodes[i])).join(''); },
                content: {querySelectorAll:() => Array.from(root.getElementsByTagName('img')).filter(e=>e.hasAttribute('src')).map(e=>{Object.defineProperty(e,'outerHTML',{get:()=>new XMLSerializer().serializeToString(e),configurable:true});return e;})} };
        } },
        castles:options.castles || [], showToast:message=>messages.push(message), sanitizeHeroDescriptionHtml:value=>value,
        API_BASE_URL:'/api', token:'test-token', addCastleForm:form, editingCastleKey:'marker', cloningCastleOriginalName:null,
        markerTypeSelector:{querySelector:() => ({dataset:{type:'label'}})}, currentUser:{username:'관리자'}, contributions:[], editMarker:null,
        console:{log(){},warn(){},error(){}}, alert:message=>alerts.push(message),
        toRawImageUrl:value=>value, handleApiError:()=>false, closeEditPanel:()=>{closed=true;}, updateCastleInMemory:async(_id,data)=>{saved=data;},
        getCurrentYearMonth:()=>({year:1666,month:1}), updateMap(){}, renderEntityTokensInRichHtml:value=>value,
        window:{_currentDetailCastleId:'marker'},
        fetch:async(url, init)=>{
            if (options.beforeRequest) await options.beforeRequest(url);
            const body=JSON.parse(init.body); requests.push({url,body,init});
            if(url.endsWith('/admin/upload-image')) return {ok:!options.failUpload, json:async()=>options.failUpload?{message:'이미지 저장소 연결 실패'}:{url:options.badUrl?'javascript:bad':`https://example.test/image-${requests.length}.png`}};
            return {ok:true,text:async()=>JSON.stringify({castle:{_id:'marker',...body}})};
        }
    });
    vm.runInContext(section('    async function prepareMarkerDescriptionImages(', '    // 에디터 초기화'),context);
    vm.runInContext(section("    addCastleForm.addEventListener('submit'", '    // 성 휴지통으로 이동'),context);
    return {context,requests,alerts,messages,fields,button,form,get saved(){return saved;},get closed(){return closed;},
        submit:()=>form.submit({preventDefault(){}})};
}

test('marker save uploads pasted image once, keeps external images and refreshes open details', async()=>{
    const html=`<b>1666년 지도</b><img src="https://example.test/existing.png"/><img src="${image}"/><img src="${image}"/>`;
    const f=fixture({html}); await f.submit();
    assert.deepEqual(f.alerts,[]); assert.equal(f.requests.length,2);
    assert.equal(f.requests[0].url,'/api/admin/upload-image'); assert.equal(f.requests[0].body.contentBase64,'aGVsbG8=');
    assert.equal(f.requests[0].init.headers.Authorization,'Bearer test-token');
    const saved=f.requests[1].body.desc;
    assert.doesNotMatch(saved,/data:image/); assert.match(saved,/existing.png/);
    assert.equal((saved.match(/image-1.png/g)||[]).length,2); assert.match(saved,/<b>1666년 지도<\/b>/);
    assert.equal(f.fields['odp-desc'].innerHTML,saved); assert.equal(f.saved.desc,saved); assert.equal(f.closed,true);
    assert.equal(f.button.disabled,false); assert.equal(f.form.dataset.submitting,'false');
});
test('upload failure cancels marker save and preserves editable image and text for retry',async()=>{
    const html=`<p>기존 설명</p><img src="${image}"/>`, f=fixture({html,failUpload:true}); await f.submit();
    assert.equal(f.requests.length,1); assert.equal(f.saved,null); assert.equal(f.closed,false);
    assert.equal(f.fields.castleDescEditor.innerHTML,html); assert.match(f.alerts[0],/이미지 저장소 연결 실패/);
    assert.equal(f.button.disabled,false); assert.equal(f.form.dataset.submitting,'false');
});
test('long descriptions without inline images are saved intact without uploading or clipping HTML',async()=>{
    const html=`<p>${'사료 내용 '.repeat(5000)}</p><img src="https://example.test/end.png"/>`,f=fixture({html});await f.submit();
    assert.equal(f.requests.length,1); assert.equal(f.saved.desc,html); assert.deepEqual(f.alerts,[]);
});
test('unsupported image or invalid upload URL never saves a silently stripped description',async()=>{
    for(const options of [{html:'<img src="data:image/svg+xml;base64,aGVsbG8="/>'},{html:`<img src="${image}"/>`,badUrl:true}]){
        const f=fixture(options);await f.submit();assert.equal(f.saved,null);assert.equal(f.closed,false);assert.equal(f.alerts.length,1);
    }
});
test('removing description clears a currently open detail panel',async()=>{
    const f=fixture();f.fields['odp-desc']={innerHTML:'old image',style:{}};await f.submit();
    assert.equal(f.fields['odp-desc'].innerHTML,''); assert.equal(f.fields['odp-desc'].style.display,'none');
});

test('external header save button shows upload progress, blocks duplicate submit and restores after completion',async()=>{
    let release;const gate=new Promise(resolve=>{release=resolve;});
    const f=fixture({html:`<img src="${image}"/>`,beforeRequest:()=>gate});
    const first=f.submit();assert.equal(f.button.disabled,true);assert.equal(f.button.textContent,'이미지 업로드 중…');
    await f.submit();assert.equal(f.requests.length,0);release();await first;
    assert.equal(f.requests.length,2);assert.equal(f.button.disabled,false);assert.equal(f.button.textContent,'저장');
    assert.deepEqual(f.messages,['✅ 마커가 저장되었습니다.']);
});
test('cached marker callbacks resolve the newest saved description by stable ID without mixing same names',()=>{
    const updated={_id:'marker',name:'대마도',desc:'<img src="https://example.test/saved.png"/>'};
    const f=fixture({castles:[{_id:'other',name:'대마도',desc:'다른 마커'},updated]});
    const stale={_id:'marker',name:'대마도',desc:'오래된 내용'};
    assert.equal(f.context.resolveMarkerDetailRecord(stale),updated);
    const missing={_id:'missing',name:'대마도'};assert.equal(f.context.resolveMarkerDetailRecord(missing),missing);
});
test('popup puts saved images before long text with lazy loading and keeps external links',()=>{
    const f=fixture(),html='<p>긴 설명 <a href="https://example.test/source">출처</a></p><img src="https://example.test/map.png"/>';
    const popup=f.context.renderMarkerPopupDescription(html);
    assert.ok(popup.indexOf('<img')<popup.indexOf('긴 설명'));
    assert.match(popup,/loading="lazy"/);assert.match(popup,/max-height:180px/);assert.match(popup,/map.png/);assert.match(popup,/href="https:\/\/example.test\/source"/);
});
