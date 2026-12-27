// Import the user's read-only Sheets export. Never writes back to Google Sheets.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const spreadsheet='https://docs.google.com/spreadsheets/d/1x7VwStnY1xjlr4-MfWfhsqJVdWJ5zNCDJkwELTsB494/edit';
const definitions={
 baekje:{title:'백제 왕실 가계도',sheet:'백제사',gid:1254906201,count:31,defaultYear:346,
  ticks:[-18,100,200,300,400,500,600,660],eras:[[1,12,'건국과 초기 왕권'],[13,21,'왕권 확대와 한성 말기'],[22,25,'문주~무령왕'],[26,31,'성왕~의자왕']]},
 silla:{title:'신라 왕실 가계도',sheet:'신라사',gid:1276308365,count:56,defaultYear:654,
  ticks:[-57,100,300,500,654,780,935],eras:[[1,16,'박·석·김 초기 왕계'],[17,22,'마립간과 사로국 말기'],[23,28,'왕권 강화'],[29,36,'무열왕계'],[37,48,'하대 왕위 경쟁'],[49,56,'신라 말기와 왕조 교체']]}
};
function parseYear(value){
 const text=String(value??'').trim();
 const match=text.match(/^(?:기원전\s*|B\.?C\.?\s*)?(-?\d+)(?:년)?$/i);
 if(!match)throw Error('해석할 수 없는 연도: '+text);
 const n=Number(match[1]);return /기원전|B\.?C\.?/i.test(text)?-Math.abs(n):n;
}
const fmt=y=>y<0?'B.C. '+Math.abs(y):String(y);
const clean=value=>String(value??'').trim();
function convert(source,dynasty){
 const def=definitions[dynasty];if(!def)throw Error('지원하지 않는 왕조');
 const rows=source.values||source;const expected=['No','왕호','시호·이칭','휘','재위시작','재위종료','재위기간','업적','사건','부','모','배우자','실세','실세파','주변 국가','왕위 계승 관계','출처'];
 if(JSON.stringify(rows[0])!==JSON.stringify(expected))throw Error('시트 열 구조를 확인하세요.');
 const rulers=rows.slice(1).filter(row=>/^\d+$/.test(clean(row[0]))).map((row,index)=>{
  const values=Array.from({length:17},(_,i)=>clean(row[i]));
  const [number,title,posthumous,given,startRaw,endRaw,duration,achievement,event,father,mother,spouses,power,context,neighbors,blood,sourceText]=values;
  const id=Number(number),start=parseYear(startRaw),end=parseYear(endRaw);
  if(id!==index+1||start>end)throw Error('대수 또는 재위 연도를 확인하세요: '+title);
  const hanja=title.match(/[（(]([^）)]+)[）)]/)?.[1]||'';
  const name=title.replace(/\s*[（(][^）)]+[）)]/g,'').trim();
  const first=achievement.split('\n')[0];
  const keyword=first.match(/【([^】]+)】/)?.[1]||name;
  const quip=first.replace(/【[^】]+】\s*/,'').replace(/^"|"$/g,'').trim();
  const summary=achievement.split('\n').slice(1).join('\n').trim()||achievement||'시트에 기록 없음';
  const events=event?event.split(/[·\n]/).map(clean).filter(Boolean).map(text=>{
   const date=text.match(/기원전\s*\d+(?:년)?|\d+(?:~\d+)?년/);
   return [date?date[0]:fmt(start)+'–'+fmt(end),text];
  }):[];
  const epoch=def.eras.findIndex(([first,last])=>id>=first&&id<=last);
  return {id,epoch,name,hanja,given,start,end,range:fmt(start)+'–'+fmt(end),parent:null,bridge:[],
   father:father||'기록 미상',mother:mother||'기록 미상',spouses:!spouses||/^(기록 미상|미상|—)$/.test(spouses)?[]:spouses.split(/\n/).map(clean).filter(Boolean),
   posthumous:posthumous==='—'?'':posthumous,keyword,quip,summary,achievement,event,events,power,context,neighbors,blood,
   disputed:/이견|논쟁|이설|두 계보|사료 차이|사료마다 차이|기록이 함께|왕계.*다름/.test(father+' '+blood),
   reignNote:duration?'시트 재위기간: '+duration+'년. '+blood:blood,
   reference:spreadsheet+'?gid='+def.gid+'#gid='+def.gid+'&range=A'+(index+2)+':Q'+(index+2),
   source:{sheet:def.sheet,gid:def.gid,row:index+2,reference:sourceText,values}}
 });
 if(rulers.length!==def.count)throw Error(def.sheet+' 왕 수가 예상과 다릅니다.');
 // Link only fathers explicitly named in the sheet; alternate accounts remain dashed.
 for(const king of rulers){
  const candidates=rulers.filter(older=>older.id<king.id&&king.father.startsWith(older.name));
  const shortCandidates=candidates.length?candidates:rulers.filter(older=>older.id<king.id&&king.father.split(/[ (（/]/)[0]===older.name.split(' ')[0]);
  if(shortCandidates.length===1)king.parent=shortCandidates[0].id;
 }
 // Non-reigning intermediate generations explicitly described in the supplied rows.
 const bridges=dynasty==='baekje'?{}:{
  9:[4,['석구추']],10:[9,['이매']],11:[9,['골정']],12:[9,['골정']],
  15:[11,['걸숙']],16:[10,['석우로']],22:[17,['중간 계대 미상','습보 갈문왕']],
  24:[22,['김입종 갈문왕']],26:[24,['김동륜 태자']],28:[24,['김동륜 태자','국반 갈문왕']],
  29:[25,['김용춘']],39:[38,['김인겸']],41:[38,['김인겸']],42:[38,['김인겸']],
  43:[38,['중간 계대 미상','김헌정']],44:[38,['중간 계대 미상','김충공']],
  48:[43,['김계명']],56:[46,['중간 계대 미상','김효종']]
 };
 for(const [id,[parent,bridge]] of Object.entries(bridges)){const king=rulers[Number(id)-1];king.parent=parent;king.bridge=bridge;}
 // The first account names a king; preserve the alternatives rather than silently choosing certainty.
 if(dynasty==='baekje'){
  for(const [id,parent] of [[8,4],[11,6],[20,19],[22,21],[25,24],[28,26],[30,29]]){rulers[id-1].parent=parent;rulers[id-1].disputed=true;}
  rulers[28].disputed=false; // Its note disputes the following Mu-wang link, not Beop-wang's father.
 }
 const epochs=def.eras.map(([first,last,label],index)=>{
  const members=rulers.filter(k=>k.epoch===index);
  return {label,title:label,start:members[0].start,end:members.at(-1).end,last,
   power:[...new Set(members.map(k=>k.power).filter(Boolean))].slice(0,3).join(' / '),
   transition:members[0].name+'부터 '+members.at(-1).name+'까지의 왕위 계승과 가계. 세부 내용은 각 왕의 시트 기록을 참조합니다.',
   events:members.flatMap(k=>k.events.map(event=>[event[0],k.name+' · '+event[1]])).slice(0,12)};
 });
 return {dynasty,meta:{title:def.title,start:rulers[0].start,end:rulers.at(-1).end,defaultYear:def.defaultYear,ticks:def.ticks,
  sourceTitle:def.sheet+' 정리 시트',sourceUrl:spreadsheet+'?gid='+def.gid+'#gid='+def.gid,
  sourceNote:'사용자가 제공한 '+def.sheet+' 시트의 왕호·재위·가족관계·업적을 옮겼습니다. 설화·이설·계보 미상 표기는 원문대로 보존합니다.',
  importedAt:source.modified_time||null,sheetRange:source.range||null},rulers,epochs};
}
if(require.main===module){
 const [dynasty,input]=process.argv.slice(2);if(!definitions[dynasty]||!input)throw Error('사용법: node scripts/import-royal-lineage-sheets.js baekje|silla <export.json>');
 const data=convert(JSON.parse(fs.readFileSync(input,'utf8')),dynasty);
 fs.writeFileSync(path.join(__dirname,'../public/data/'+dynasty+'-royal-lineage.json'),JSON.stringify(data,null,2)+'\n');
 console.log(dynasty+': '+data.rulers.length+' rulers, '+data.epochs.length+' eras imported');
}
module.exports={convert,parseYear,definitions};
