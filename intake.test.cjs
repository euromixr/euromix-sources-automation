const test=require('node:test');
const assert=require('node:assert/strict');
const {planIntake,record,changed,due}=require('./intake.cjs');
const now=Date.now(), hour=3600000;
const items=n=>Array.from({length:n},(_,i)=>({link:'https://example.org/'+i,pubDate:new Date(now-i*1000).toISOString()}));
const partials=items(30).map((a,i)=>({id:String(i+1),data:()=>({...a,status:'new',enrichmentState:'partial'})}));
function simulate(articles,wp=new Set(),state={},existing=[],page=[]){
    let field,links,cursor=0;
    const collection={
        where(k,op,v){field=k;links=v;return this;},select(){return this;},orderBy(){return this;},
        limit(n){assert.equal(n,20);return this;},startAfter(id){cursor=Number(id);return this;}
    };
    async function read(){
        if(field==='link') {
            assert.ok(links.length<=10);
            return existing.filter(a=>links.includes(a.link)).map(a=>({data:()=>a}));
        }
        return page.slice(cursor,cursor+20);
    }
    return planIntake({collection,articles,wp,state,read,now,limit:40});
}
test('newest first, 40 new plus 5 separate retries and rotating cursor',async()=>{
    const list=items(95).slice(30).reverse();
    const a=await simulate(list,new Set(),{},[],partials);
    assert.equal(a.incoming.length,40);
    assert.equal(a.incoming[0].link,list.at(-1).link);
    assert.equal(a.unverified,25);
    assert.equal(a.retries.length,5);
    const b=await simulate([],new Set(),a.next,[],partials);
    assert.equal(b.retries[0].link,partials[5].data().link);
});
test('WordPress first, bounded lookup during outage, resume on cached positives',async()=>{
    const list=items(250);
    assert.equal((await simulate(list,new Set(list.map(a=>a.link)))).checked,0);
    const a=await simulate(list,new Set(),{},list);
    assert.equal(a.checked,200);
    assert.equal(a.incoming.length,0);
    const b=await simulate(list,new Set(),a.next,list);
    assert.equal(b.checked,50);
    assert.equal(b.incoming.length,0);
});
test('failed results cool down, without storing URLs or suppressing unrelated items',async()=>{
    const list=items(2);
    const a=await simulate(list);
    record(a.next,[list[0]],new Map(),now);
    assert.ok(!JSON.stringify(a.next).includes('example.org'));
    assert.deepEqual((await simulate(list,new Set(),a.next)).incoming,[list[1]]);
});
test('unchanged partial, missing translation and cleanup windows',()=>{
    assert.deepEqual(changed({title:'a',titleHe:'ב'},{title:'a',titleHe:''}),{});
    assert.deepEqual(changed({title:'a'},{title:'a',titleHe:'ב'}),{titleHe:'ב'});
    assert.equal(due(now-hour,now),false);
    assert.equal(due(now-12*hour,now),true);
    assert.equal(due(undefined,now),true);
});
test('offline scraper: 91 feeds, duplicate, expired, partial retry and protected cleanup', async()=>{
    const vm=require('node:vm');
    const code=require('node:fs').readFileSync(require.resolve('./scraper.cjs'),'utf8');
    let feeds=0, status, summary, writes=0, deleted=0, attempts=0;
    const list=items(4).map(a=>({...a,title:'example title'}));
    list[3].pubDate=new Date(now-50*hour).toISOString();
    const old={id:'p',data:()=>({...list[0],enrichmentState:'partial',status:'new'})};
    const db={
        collection(){return this;},doc(){return this;},
        async get(){return {data:()=>({})};},
        async set(x){status=x;},
        where(field,op,value){
            const docs=field==='link'?[old]:field==='enrichmentState'?[old]:
                op==='=='?[{data:()=>list[3],updateTime:42}]:[];
            return {select(){return this;},orderBy(){return this;},limit(){return this;},
                async get(){return {docs,size:docs.length};}};
        },
        batch(){return {set(ref,a){assert.equal(a.link,list[2].link);writes++;},
            delete(ref,pre){assert.equal(pre.lastUpdateTime,42);deleted++;},async commit(){}};}
    };
    const firestore=Object.assign(()=>db,{FieldPath:{documentId:()=>1},FieldValue:{serverTimestamp:()=>1},Timestamp:{now:()=>1}});
    const mocks={'firebase-admin':{apps:[1],firestore},
        'rss-parser':class {async parseURL(){feeds++;return {items:list};}},
        axios:{get:async()=>({data:[list[1]]}),post:async()=>({status:200,data:{ok:true}})},
        './enrichment.cjs':{enrich:async a=>{attempts++;return a;},patchFields:a=>a}
    };
    await vm.runInNewContext(code,{require:n=>mocks[n]||require(n),URL,setTimeout:fn=>fn(),
        process:{env:{FIREBASE_SERVICE_ACCOUNT:'{}',EUROMIX_IMPORT_SECRET:'mock'},exit(){throw Error('unexpected exit');}},
        console:{log:(k,v)=>{if(k==='Run summary') summary=JSON.parse(v);},warn(){},error:console.error}});
    assert.equal(feeds,91);
    assert.equal(writes,1);
    assert.equal(attempts,2);
    assert.equal(deleted,1);
    assert.ok(status.intakeV1.cleanedAt);
    assert.equal(summary.reads,5);
    assert.equal(summary.articleWrites,1);
    assert.equal(summary.statusWrites,1);
});
