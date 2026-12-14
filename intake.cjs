const {createHash}=require('node:crypto');
const {selectRetries}=require('./completion-queue.cjs');
const hour=3600000;
const key=link=>createHash('sha256').update(link).digest('hex').slice(0,32);
const due=(last,now)=>!(last>now-12*hour && last<=now);
async function planIntake({collection,docId,read,articles,wp,state,now,limit}) {
    const cooldown=Object.fromEntries(Object.entries(state.cooldown||{})
        .filter(([,until])=>until>now && until<=now+4*hour));
    // Positive matches only. Avoid rereading the same window when WP is down.
    const known=Object.fromEntries(Object.entries(state.known||{})
        .filter(([,until])=>until>now && until<=now+12*hour));
    const candidates=articles.filter(a=>a.link && !wp.has(a.link) && !known[key(a.link)] && !cooldown[key(a.link)])
        .sort((a,b)=>Date.parse(b.pubDate)-Date.parse(a.pubDate));
    const pending=[];
    let checked=0;
    // Even on a WordPress outage, cap duplicate checks and never assume unseen links are new.
    for(let i=0;i<candidates.length && i<200 && pending.length<limit;i+=10){
        const group=candidates.slice(i,i+10);
        const docs=await read(collection.where('link','in',group.map(a=>a.link)).select('link'));
        const seen=new Set(docs.map(d=>d.data().link));
        for(const link of seen) known[key(link)]=now+12*hour;
        pending.push(...group.filter(a=>!seen.has(a.link)));
        checked+=group.length;
    }
    // Rotate partials without updating individual articles to record failed attempts.
    let q=collection.where('enrichmentState','==','partial').orderBy(docId).limit(20);
    if(state.cursor && /^[^/]{1,1500}$/.test(state.cursor)) q=q.startAfter(state.cursor);
    const page=await read(q);
    let cursor='';
    const refs=new Map();
    for(const d of page){
        cursor=d.id;
        const a=d.data();
        if(selectRetries([d],1).length && a.link && !cooldown[key(a.link)] &&
            Date.parse(a.pubDate)>now-48*hour) refs.set(a.link,d);
        if(refs.size===5) break;
    }
    if(page.length<20 && cursor===page.at(-1)?.id) cursor='';
    return {incoming:pending.slice(0,limit).filter(a=>!refs.has(a.link)),
        retries:[...refs.values()].map(d=>d.data()),refs,next:{cursor,cooldown,known:Object.fromEntries(Object.entries(known).slice(-800))},
        checked,unverified:candidates.length-checked,deferred:Math.max(0,pending.length-limit)};
}
function record(next,attempts,results,now){
    for(const a of attempts) if(!results.get(a.link)?.translationComplete) next.cooldown[key(a.link)]=now+4*hour;
    next.cooldown=Object.fromEntries(Object.entries(next.cooldown).slice(-500));
}
function changed(before,after){
    return Object.fromEntries(Object.entries(after).filter(([k,v])=>v!==before[k] &&
        !(v==='' && before[k]) && !(before[k]===undefined && (v===''||v===false))));
}
module.exports={planIntake,record,changed,due};
