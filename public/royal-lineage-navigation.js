/* Royal lineage navigation: historical names, explicit succession, and manual dynasty selection. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.RoyalLineageNavigation=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const idOf=value=>String(value?.$oid||value||'');
  const yearOf=value=>value==null||value===''||!Number.isFinite(Number(value))?null:Number(value);
  const monthOf=(value,fallback=1)=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=12?Number(value):fallback;
  const succession=new Set(['continuation','restoration','usurpation','merge','migration']);
  function rows(country){return(Array.isArray(country?.history)?country.history:[])
    .map((phase,index)=>({phase,index,year:yearOf(phase.start_year??phase.start),month:monthOf(phase.start_month)}))
    .filter(row=>row.year!==null).sort((a,b)=>a.year-b.year||a.month-b.month||a.index-b.index);}
  const startOf=row=>row.year*12+row.month-1;
  function endOf(row){const year=yearOf(row.phase.end_year??row.phase.end);return year===null?Infinity:year*12+monthOf(row.phase.end_month,12)-1;}
  function makeTarget(country,row,kind='phase',point=null){
    return row?{countryId:idOf(country?._id||country?.id),phase:row.phase,year:point?.year??row.year,month:point?.month??row.month,name:row.phase.name||row.phase.name_zh||'국호 미상',...(kind==='dynasty'?{kind}:{} )}:null;
  }
  function rowAt(country,year,month=1,phaseId=''){
    const list=rows(country);
    if(phaseId){const exact=list.find(row=>idOf(row.phase._id)===idOf(phaseId));if(exact)return exact;}
    const point=year*12+month-1;
    const active=list.filter(row=>startOf(row)<=point&&endOf(row)>=point).at(-1);
    if(active)return active;
    if(list.length)return list.find(row=>startOf(row)>point)||list.at(-1);
    const start=yearOf(country?.start_year??country?.start);
    return start===null?null:{phase:country,year:start,month:monthOf(country.start_month)};
  }
  function getTargets(current,country,time={},countries=[]){
    const list=rows(country),active=current?.active_country_phase;
    const year=yearOf(time.year),month=monthOf(time.month);
    let index=-1;
    if(active){
      if(active._id)index=list.findIndex(row=>idOf(row.phase._id)===idOf(active._id));
      if(index<0)index=list.findIndex(row=>row.phase.name===active.name&&row.year===yearOf(active.start_year??active.start)&&row.month===monthOf(active.start_month));
    }
    if(index<0&&year!==null){const point=year*12+month-1;list.forEach((row,i)=>{if(point>=startOf(row)&&point<=endOf(row))index=i;});}
    let previous=null,next=null;
    if(index>=0){previous=makeTarget(country,list[index-1]);next=makeTarget(country,list[index+1]);}
    else if(list.length&&year!==null){
      const point=year*12+month-1;
      previous=makeTarget(country,list.filter(row=>endOf(row)<point).sort((a,b)=>endOf(a)-endOf(b)).at(-1));
      next=makeTarget(country,list.find(row=>startOf(row)>point));
      // A time gap is not another country; keep its adjacent records available.
      return {previous,next};
    }
    const countryId=idOf(country?._id||country?.id);
    const before=[],after=[];
    const anchor=list[index]?.phase||country||{};
    const anchorYear=yearOf(anchor.start_year??anchor.start)??year;
    if(anchorYear!==null){
      for(const relation of(Array.isArray(country?.predecessor_relations)?country.predecessor_relations:[])){
        if(!succession.has(relation.relation_type))continue;
        if(index>=0){
          const relationYear=yearOf(relation.year);
          if(relationYear===null?index!==0:(relationYear*12+monthOf(relation.month)-1<startOf(list[index])||relationYear*12+monthOf(relation.month)-1>endOf(list[index])))continue;
        }
        const parent=countries.find(item=>idOf(item._id||item.id)===idOf(relation.predecessor_country_id));
        if(!parent||idOf(parent._id||parent.id)===countryId)continue;
        const row=rowAt(parent,yearOf(relation.year)??anchorYear,monthOf(relation.month),relation.predecessor_phase_id);
        const target=makeTarget(parent,row,'dynasty');if(target)before.push(target);
      }
      for(const child of countries){
        if(idOf(child._id||child.id)===countryId)continue;
        for(const relation of(Array.isArray(child.predecessor_relations)?child.predecessor_relations:[])){
          if(!succession.has(relation.relation_type)||idOf(relation.predecessor_country_id)!==countryId)continue;
          if(relation.predecessor_phase_id&&(!active||idOf(relation.predecessor_phase_id)!==idOf(active._id)))continue;
          const childStart=yearOf(child.start_year??child.start);
          const row=rowAt(child,yearOf(relation.year)??childStart??anchorYear,monthOf(relation.month));
          const target=makeTarget(child,row,'dynasty');if(target)after.push(target);
        }
      }
    }
    function unique(items){return items.filter((item,i)=>items.findIndex(other=>other.countryId===item.countryId&&idOf(other.phase?._id)===idOf(item.phase?._id))===i).sort((a,b)=>a.year-b.year||a.month-b.month||a.name.localeCompare(b.name));}
    const previousChoices=previous?[previous]:unique(before),nextChoices=next?[next]:unique(after);
    return{previous:previousChoices[0]||null,next:nextChoices[0]||null,
      ...(previousChoices.length>1?{previousChoices}:{}),...(nextChoices.length>1?{nextChoices}:{})};
  }
  function getDestinations(countries,kings={}){
    const destinations=[];
    for(const country of countries){
      const records=kings[idOf(country._id||country.id)]||[];if(!records.length)continue;
      const list=rows(country);if(!list.length){const row=rowAt(country,yearOf(country.start_year??country.start)??0);if(row)destinations.push(makeTarget(country,row,'dynasty'));continue;}
      for(const row of list){if(records.some(king=>{const sy=yearOf(king.start??king.start_year),ey=yearOf(king.end??king.end_year);return sy!==null&&sy*12<=endOf(row)&&(ey===null||ey*12+11>=startOf(row));}))destinations.push(makeTarget(country,row,'dynasty'));}
    }
    return destinations.sort((a,b)=>a.year-b.year||a.month-b.month||a.name.localeCompare(b.name));
  }
  function render(host,current,country,options={}){
    if(!host)return;host.replaceChildren();
    const targets=getTargets(current,country,options.time,options.countries||[]),destinations=options.destinations||[];
    host.hidden=!targets.previous&&!targets.next&&!destinations.length;if(host.hidden)return;
    const doc=host.ownerDocument,nav=doc.createElement('nav');nav.className='royal-phase-navigation';nav.setAttribute('aria-label','왕계보 이전·다음 국호와 왕조');
    for(const direction of ['previous','next']){
      const choices=targets[direction+'Choices']||[targets[direction]].filter(Boolean);
      for(const target of choices){
        const label=(direction==='previous'?'이전 ':'다음 ')+(target.kind==='dynasty'?'왕조':'국호');
        const button=doc.createElement('button');button.type='button';button.className='royal-phase-link royal-phase-'+direction;button.dataset.direction=direction;
        button.setAttribute('aria-label',label+' '+target.name+' 왕계보 보기');
        button.title=label+' · '+target.name+' · '+(target.year<0?'B.C. '+-target.year:'A.D. '+target.year)+'년 '+target.month+'월';
        const small=doc.createElement('span');small.textContent=label;const name=doc.createElement('strong');name.textContent=direction==='previous'?'← '+target.name:target.name+' →';
        button.append(small,name);button.addEventListener('click',()=>options.onSelect?.(target));nav.append(button);
      }
    }
    if(destinations.length){
      const label=doc.createElement('label');label.className='royal-phase-picker';
      const caption=doc.createElement('span');caption.textContent='다른 왕조 계보';
      const select=doc.createElement('select');select.setAttribute('aria-label','다른 왕조 계보 선택');
      const placeholder=doc.createElement('option');placeholder.value='';placeholder.textContent='왕조·국호 선택…';select.append(placeholder);
      destinations.forEach((target,index)=>{const option=doc.createElement('option');option.value=String(index);option.textContent=target.name+' · '+(target.year<0?'B.C. '+-target.year:target.year);select.append(option);});
      select.addEventListener('change',()=>{if(select.value==='')return;const target=destinations[Number(select.value)];if(target)options.onSelect?.(target);});label.append(caption,select);nav.append(label);
    }
    host.append(nav);
  }
  return{getTargets,getDestinations,render};
});
