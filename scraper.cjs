const admin = require("firebase-admin");
const axios = require('axios');
const Parser = require('rss-parser');
const { extract, usable } = require('./content-extractor.cjs');
const { enrich, patchFields } = require('./enrichment.cjs');
const { createTranslator } = require('./translation.cjs');
const {planIntake,record,changed,due}=require('./intake.cjs');
const metrics={reads:0,queries:0,articleWrites:0,deletes:0,emptyFeeds:[]};
async function read(query) {
    const snap=await query.get();
    metrics.reads+=Math.max(1,snap.size);
    metrics.queries++;
    return snap.docs;
}

const APP_ID = 'euromix-pro-v4-wp';
const MAX_AGE_HOURS = 48;
const KEEP_WORK_DAYS = 30;          // כתבות בתהליך - 30 יום
const KEEP_NEW_HOURS = 48;          // כתבות new - 48 שעות
const MAX_HYDRATE_PER_RUN = 40;     // מגבלת hydration לריצה (למנוע ריצה ארוכה מדי)
const HYDRATE_DELAY_MS = 500;       // delay בין כתבות ל-rate limiting

// הגדרות WordPress API (ייקרא מתוך Environment Variables של GitHub Actions במידה וקיים)
const WP_API_ROOT = process.env.WP_API_ROOT || "https://www.euromix.co.il/wp-json";
const EUROMIX_IMPORT_SECRET = process.env.EUROMIX_IMPORT_SECRET;
if (!EUROMIX_IMPORT_SECRET) console.warn('Missing EUROMIX_IMPORT_SECRET, WordPress writes disabled');

// Cleanup thresholds mirrored from Firestore, applied to WordPress source-items table
const WP_KEEP_NEW_HOURS = KEEP_NEW_HOURS; // status 'new' -> delete after 48h
const WP_KEEP_WORK_DAYS = KEEP_WORK_DAYS; // any other status -> delete after 30 days

// דומיינים שידועים כחוסמים / לא נותנים og:tags דרך fetch פשוט - לדלג עליהם מראש
const BLOCKED_HOSTS = ['facebook.com', 'instagram.com', 'twitter.com', 'x.com'];

const GOOGLE_ALERT_FEEDS = [
    "https://www.google.com/alerts/feeds/15835567105207766825/5913675776665511822",
    "https://corsproxy.io/?https://www.reddit.com/r/eurovision/new.rss",
    "https://www.google.com/alerts/feeds/15835567105207766825/14323053635267839718",
    "https://www.google.com/alerts/feeds/15835567105207766825/3774609703160026695",
    "https://www.google.com/alerts/feeds/15835567105207766825/7909243822372747901",
    "https://www.google.com/alerts/feeds/15835567105207766825/3212966415973058238",
    "https://www.google.com/alerts/feeds/15835567105207766825/9865084348395279824",
    "https://www.google.com/alerts/feeds/15835567105207766825/2294528357901013805",
    "https://www.google.com/alerts/feeds/15835567105207766825/16530782648428681816",
    "https://www.google.com/alerts/feeds/15835567105207766825/2839844874789685639",
    "https://www.google.com/alerts/feeds/15835567105207766825/590056587497403967",
    "https://www.google.com/alerts/feeds/15835567105207766825/8289137387248956728",
    "https://www.google.com/alerts/feeds/15835567105207766825/7887756076627969525",
    "https://www.google.com/alerts/feeds/15835567105207766825/650055242359765947",
    "https://www.google.com/alerts/feeds/15835567105207766825/18150856224220615637",
    "https://www.google.com/alerts/feeds/15835567105207766825/590056587497404513",
    "https://www.google.com/alerts/feeds/15835567105207766825/5439785953820081518",
    "https://www.google.com/alerts/feeds/15835567105207766825/14323053635267838170",
    "https://www.google.com/alerts/feeds/15835567105207766825/16462799108050230353",
    "https://www.google.com/alerts/feeds/15835567105207766825/5229535975056204060",
    "https://www.google.com/alerts/feeds/15835567105207766825/18149203235573798037",
    "https://www.google.com/alerts/feeds/15835567105207766825/1734480943282004171",
    "https://www.google.com/alerts/feeds/15835567105207766825/7686022273118167199",
    "https://www.google.com/alerts/feeds/15835567105207766825/2511188842940626316",
    "https://www.google.com/alerts/feeds/15835567105207766825/6708471790519134431",
    "https://www.google.com/alerts/feeds/15835567105207766825/6073672349489065697",
    "https://www.google.com/alerts/feeds/15835567105207766825/15780802084620737192",
    "https://www.google.com/alerts/feeds/15835567105207766825/6665331610851128851",
    "https://www.google.com/alerts/feeds/15835567105207766825/16734694345916095083",
    "https://www.google.com/alerts/feeds/15835567105207766825/5768382838368422062",
    "https://www.google.com/alerts/feeds/15835567105207766825/15462106606358024819",
    "https://www.google.com/alerts/feeds/15835567105207766825/4939101851014900767",
    "https://www.google.com/alerts/feeds/15835567105207766825/10258311237790315460",
    "https://www.google.com/alerts/feeds/15835567105207766825/13469247121030984786",
    "https://www.google.com/alerts/feeds/15835567105207766825/7471694817148723592",
    "https://www.google.com/alerts/feeds/15835567105207766825/5521115869083766938",
    "https://www.google.com/alerts/feeds/15835567105207766825/600578587183424385",
    "https://www.google.com/alerts/feeds/15835567105207766825/6489150213567016703",
    "https://www.google.com/alerts/feeds/15835567105207766825/1180767461695683410",
    "https://www.google.com/alerts/feeds/15835567105207766825/15615812334629122465",
    "https://www.google.com/alerts/feeds/15835567105207766825/8117892362414115022",
    "https://www.google.com/alerts/feeds/15835567105207766825/17418799624831186251",
    "https://www.google.com/alerts/feeds/15835567105207766825/5615330509302177194",
    "https://www.google.com/alerts/feeds/15835567105207766825/9276029416140084921",
    "https://www.google.com/alerts/feeds/15835567105207766825/8937318266706503768",
    "https://www.google.com/alerts/feeds/15835567105207766825/836375354746867643",
    "https://www.google.com/alerts/feeds/15835567105207766825/4702931870982455282",
    "https://www.google.com/alerts/feeds/15835567105207766825/7841272026805120970",
    "https://www.google.com/alerts/feeds/15835567105207766825/5270168749846509977",
    "https://www.google.com/alerts/feeds/15835567105207766825/15423983244498170540",
    "https://www.google.com/alerts/feeds/15835567105207766825/14086237475371258259",
    "https://www.google.com/alerts/feeds/15835567105207766825/13669486295274188151",
    "https://www.google.com/alerts/feeds/15835567105207766825/13164718255631459023",
    "https://www.google.com/alerts/feeds/15835567105207766825/12504643566802910413",
    "https://www.google.com/alerts/feeds/15835567105207766825/11425745387878122567",
    "https://www.google.com/alerts/feeds/15835567105207766825/7969999045049038384",
    "https://www.google.com/alerts/feeds/15835567105207766825/17262529628428332060",
    "https://www.google.com/alerts/feeds/15835567105207766825/14407299024310346891",
    "https://www.google.com/alerts/feeds/15835567105207766825/15099035478425700531",
    "https://www.google.com/alerts/feeds/15835567105207766825/5473716720584096141",
    "https://www.google.com/alerts/feeds/15835567105207766825/1913102588284681727",
    "https://www.google.com/alerts/feeds/15835567105207766825/2150643630344992794",
    "https://www.google.com/alerts/feeds/15835567105207766825/5024685657597218016",
    "https://www.google.com/alerts/feeds/15835567105207766825/4854044355477788333",
    "https://www.google.com/alerts/feeds/15835567105207766825/15551386491322919916",
    "https://www.google.com/alerts/feeds/15835567105207766825/5825472544868778374",
    "https://www.google.com/alerts/feeds/15835567105207766825/17366842103016854853",
    "https://www.google.com/alerts/feeds/15835567105207766825/14327067969509063538",
    "https://www.google.com/alerts/feeds/15835567105207766825/13215923477997557724",
    "https://www.google.com/alerts/feeds/15835567105207766825/12663402077177438741",
    "https://www.google.com/alerts/feeds/15835567105207766825/4826808762736646782",
    "https://www.google.com/alerts/feeds/15835567105207766825/4826808762736644521",
    "https://www.google.com/alerts/feeds/15835567105207766825/7385955869198543219",
    "https://www.google.com/alerts/feeds/15835567105207766825/8866379031215318377",
    "https://www.google.com/alerts/feeds/15835567105207766825/15309312881762578228",
    "https://www.google.com/alerts/feeds/15835567105207766825/7628706936256400347",
    "https://www.google.com/alerts/feeds/15835567105207766825/960640283877058796",
    "https://www.google.com/alerts/feeds/15835567105207766825/7909243822372746376",
    "https://www.google.com/alerts/feeds/15835567105207766825/17112238031615030532",
    "https://www.google.com/alerts/feeds/15835567105207766825/15568534955257898837",
    "https://www.google.com/alerts/feeds/15835567105207766825/8021792460522158297",
    "https://www.google.com/alerts/feeds/15835567105207766825/16054439845077286272",
    "https://www.google.com/alerts/feeds/15835567105207766825/8021792460522158387",
    "https://www.google.com/alerts/feeds/15835567105207766825/12981302875322281890",
    "https://www.google.com/alerts/feeds/15835567105207766825/10474700008340530024",
    "https://www.google.com/alerts/feeds/15835567105207766825/16401508015335764264",
    "https://www.google.com/alerts/feeds/15835567105207766825/10446842549172419926",
    "https://www.google.com/alerts/feeds/15835567105207766825/3752359685739993463",
    "https://www.google.com/alerts/feeds/15835567105207766825/826679917683776817",
    "https://www.google.com/alerts/feeds/15835567105207766825/138718906201805591",
    "https://www.google.com/alerts/feeds/15835567105207766825/4171072731871609982"
];

function initFirebase() {
    const serviceAccountRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!serviceAccountRaw) {
        console.error("❌ FIREBASE_SERVICE_ACCOUNT missing.");
        process.exit(1);
    }
    try {
        const serviceAccount = JSON.parse(serviceAccountRaw);
        if (!admin.apps.length) {
            admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
        }
        return admin.firestore();
    } catch (error) {
        console.error("Invalid Firebase credentials");
        process.exit(1);
    }
}

const db = initFirebase();

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ==========================================
// Hydration helpers: תרגום + תקציר + תמונה
// ==========================================

// A 429 means the unofficial Google endpoint is rate-limiting this run. Keep
// the breaker in memory to stop Google requests; source-only partials may persist.
const translator = createTranslator({ axios, root: WP_API_ROOT, sleep });
function isBlockedHost(url) {
    try {
        const host = new URL(url).hostname.replace(/^www\./, '');
        return BLOCKED_HOSTS.some(b => host.includes(b));
    } catch (e) {
        return false;
    }
}

function makeAbsoluteUrl(maybeRelative, baseUrl) {
    if (!maybeRelative) return '';
    try {
        return new URL(maybeRelative, baseUrl).href;
    } catch (e) {
        return '';
    }
}

async function fetchPageMeta(url) {
    if (isBlockedHost(url)) {
        return { img: '', description: '', title: '', paragraphs: '', ok: false };
    }
    try {
        const res = await axios.get(url, {
            timeout: 15000,
            maxContentLength: 3 * 1024 * 1024,
            maxRedirects: 5,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9',
                'Referer': 'https://www.google.com/'
            },
            validateStatus: (status) => status >= 200 && status < 300
        });
        const html = String(res.data || '');

        return extract(html, url);
    } catch (e) {
        if (e.response?.status === 403) {
            console.warn(`⚠️ fetchPageMeta 403 (blocked by WAF) for ${url}`);
        } else {
            console.warn(`⚠️ fetchPageMeta failed for ${url}: ${e.message}`);
        }
        return { img: '', description: '', title: '', ok: false };
    }
}
function sourceLanguage(text) {
    const value = String(text || '');
    if (!value) return '';
    if (/[\u0590-\u05FF]/.test(value)) return 'he';
    // Latin script does not identify English. Let Google auto-detect all
    // non-Hebrew source languages rather than saving untranslated source text.
    return '';
}

async function hydrateArticle(article) {
    return enrich(article, { fetchMeta: fetchPageMeta, translate: translator.translate, circuitOpen: translator.circuitOpen });
}
async function hydrateArticlesBatch(articles) {
    const toHydrate = articles.slice(0, MAX_HYDRATE_PER_RUN);

    const hydrated = [];
    for (let i = 0; i < toHydrate.length; i++) {
        const article = toHydrate[i];
        console.log(`   🌐 [${i + 1}/${toHydrate.length}] Hydrating: ${article.link.substring(0, 70)}...`);
        try {
            const h = await hydrateArticle(article);
            hydrated.push(h);
        } catch (e) {
            console.warn(`   ⚠️ Hydration failed for ${article.link}: ${e.message}`);
        }
        await sleep(HYDRATE_DELAY_MS);
    }

    if (translator.circuitOpen()) console.warn('⚠️ Translation routes paused; source extraction continued. Incomplete articles are marked partial.');
    // Source failures and over-limit candidates deliberately return no record. They have
    // no persistence side effect and will be rediscovered in a later run.
    return hydrated;
}

async function run() {
    console.log("🚀 Starting scraper with Google Alerts RSS feeds...");
    console.log(`📡 Processing ${GOOGLE_ALERT_FEEDS.length} RSS feeds...`);
    console.log(`⏰ Importing articles from last ${MAX_AGE_HOURS} hours`);

    try {

        const parser = new Parser({
            headers: {
                'User-Agent': 'NodeJS:euromix-scraper:v1.0 (by /u/Fluffy_Care7919)',
                'Accept': 'application/rss+xml, application/xml, text/xml'
            },
            timeout: 30000
        });

        let allArticles = [];
        let successCount = 0;
        let failCount = 0;

        for (const feedUrl of GOOGLE_ALERT_FEEDS) {
            try {
                console.log(`🔗 Fetching feed ${successCount + failCount + 1}/${GOOGLE_ALERT_FEEDS.length}...`);
                const feed = await parser.parseURL(feedUrl);

                if (feed.items && feed.items.length > 0) {
                    const articles = feed.items.map(item => {
                        let actualLink = item.link || '';
                        let source = "Unknown";

                        try {
                            // חילוץ Google redirect URL
                            if (actualLink.includes('google.com/url')) {
                                const urlObj = new URL(actualLink);
                                const realUrl = urlObj.searchParams.get('url');
                                if (realUrl) {
                                    actualLink = decodeURIComponent(realUrl);
                                }
                            }

                            // ניקוי פרמטרים מיותרים מהקישור
                            try {
                                const cleanUrl = new URL(actualLink);
                                actualLink = cleanUrl.origin + cleanUrl.pathname;
                            } catch (e) {}

                            // חילוץ מקור נקי
                            try {
                                const sourceUrl = new URL(actualLink);
                                source = sourceUrl.hostname.replace(/^(www\.)?/, '');
                            } catch (e) {}

                        } catch (e) {
                            console.error(`⚠️ URL parsing error for "${item.link?.substring(0, 100)}...": ${e.message}`);
                        }

                        const rawTitle = item.title || '';
                        const cleanTitle = typeof rawTitle === 'string'
                            ? rawTitle.replace(/<[^>]*>/g, '').trim()
                            : String(rawTitle).trim();

                        const rawSnippet = item.contentSnippet || item.title || '';
                        const cleanSnippet = typeof rawSnippet === 'string'
                            ? rawSnippet.replace(/<[^>]*>/g, '').substring(0, 200).trim()
                            : String(rawSnippet).substring(0, 200).trim();

                        return {
                            title: cleanTitle,
                            link: actualLink,
                            source: source,
                            img: item.enclosure?.url || null,
                            pubDate: item.pubDate ? new Date(item.pubDate).toISOString() : new Date().toISOString(),
                            snippet: cleanSnippet
                        };
                    });

                    allArticles.push(...articles);
                    successCount++;
                } else {
                    metrics.emptyFeeds.push(successCount + failCount + 1);
                    successCount++;
                }
            } catch (error) {
                failCount++;
                console.warn('Feed failed',successCount+failCount,new URL(feedUrl).host,error.code||String(error.message).match(/[45][0-9]{2}/)?.[0]||'parse');
            }
        }

        const uniqueArticles = Array.from(new Map(allArticles.map(item => [item.link, item])).values());
        console.log(`🔎 נמצאו ${uniqueArticles.length} כתבות חיצוניות ייחודיות.`);

        // סינון לפי שעות הייבוא המוגדרות (קבוע MAX_AGE_HOURS)
        const now = new Date();
        const cutoffTime = new Date(now.getTime() - (MAX_AGE_HOURS * 60 * 60 * 1000));
        const recentArticles = uniqueArticles.filter(article => new Date(article.pubDate) >= cutoffTime);
        console.log(`🔎 סינון: ${recentArticles.length} כתבות ב- ${MAX_AGE_HOURS} השעות האחרונות.`);
        Object.assign(metrics,{failedFeeds:failCount,feeds:failCount+successCount,unique:uniqueArticles.length,recent:recentArticles.length});
        if (!successCount) throw new Error('All feeds failed');
        const wpItems = new Map();
        try {
            const res = await axios.get(WP_API_ROOT+'/euromix/v1/get-source-items',{timeout:15000});
            if (!Array.isArray(res.data)) throw new Error();
            for (const item of res.data) if (item.link) wpItems.set(item.link,item);
        } catch {
            console.warn('WordPress unavailable, checking Firestore directly');
            metrics.wpUnavailable = true;
        }
        const data = db.collection('artifacts').doc(APP_ID).collection('public').doc('data');
        const articlesCollection = data.collection('articles');
        const settings = data.collection('settings').doc('status');
        const state = (await settings.get()).data()?.intakeV1 || {};
        metrics.reads++;
        const plan = await planIntake({collection:articlesCollection,wp:wpItems,state,articles:recentArticles,
            docId:admin.firestore.FieldPath.documentId(),read,now:now.getTime(),limit:MAX_HYDRATE_PER_RUN});
        const {incoming,retries:retryArticles,refs:partialRefs,checked,unverified,deferred}=plan;
        Object.assign(metrics,{wpDuplicates:recentArticles.filter(a=>wpItems.has(a.link)).length,
            checked,unverified,deferred,newAttempts:incoming.length,retries:retryArticles.length});
        const allNewUnique = [...incoming,...retryArticles];

        let hydratedMap = new Map();
        if (allNewUnique.length > 0) {
            console.log(`🌐 Starting hydration (translate + snippet + image) for ${allNewUnique.length} candidates...`);
            const hydrated = [...await hydrateArticlesBatch(incoming), ...await hydrateArticlesBatch(retryArticles)];
            hydrated.forEach(h => hydratedMap.set(h.link, h));
            console.log(`✅ Hydration finished for this run.`);
        } else {
            console.log("👌 No new unique articles to hydrate.");
        }
        record(plan.next,allNewUnique,hydratedMap,Date.now());
        metrics.failed=allNewUnique.length-hydratedMap.size;
        metrics.complete=[...hydratedMap.values()].filter(a=>a.translationComplete).length;
        metrics.partial=hydratedMap.size-metrics.complete;
        const completedWordPressArticles=[];
        const batch=db.batch();
        let inserts=0;
        for (const finalArticle of hydratedMap.values()) {
                const existing=partialRefs.get(finalArticle.link);
                if (existing) {
                    const delta=changed(existing.data(),patchFields(finalArticle));
                    if (!Object.keys(delta).length) continue;
                    try {
                        await existing.ref.update({...delta,enrichmentAttemptAt:Date.now()},{lastUpdateTime:existing.updateTime});
                    } catch(err) {
                        if (![5,9].includes(err.code)) throw err;
                        console.warn('Concurrent edit, skipping retry');
                        continue;
                    }
                    metrics.articleWrites++;
                    completedWordPressArticles.push({...existing.data(),...delta});
                    continue;
                }
                inserts++;
                completedWordPressArticles.push(finalArticle);

                const docRef = articlesCollection.doc();
                batch.set(docRef, {
                    ...finalArticle,
                    enrichmentAttemptAt: Date.now(),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    status: 'new',
                    flagged: false,
                    publishedSite: false,
                    publishedSocialHe: false,
                    publishedSocialEn: false,
                    translationComplete: finalArticle.translationComplete,
                    autoTranslated: finalArticle.autoTranslated,
                    assignedTo: null,
                    isCustom: false,
                    hasCountedWriting: false,
                    isDeleted: false
                });
        }
        if (inserts) await batch.commit();
        metrics.articleWrites+=inserts;
        metrics.inserted=inserts;

        // ==========================================
        // שמירה ל-WordPress Custom DB Table
        // ==========================================
        if (EUROMIX_IMPORT_SECRET && completedWordPressArticles.length > 0) {
            let wpSavedCount = 0;
            for (const finalArticle of completedWordPressArticles) {
                try {
                    const existingWP = wpItems.get(finalArticle.link);
                    if (existingWP) {
                        if (existingWP.translationComplete || existingWP.status !== 'new' || existingWP.isDeleted) continue;
                        // Only explicitly tracked Firestore partials can reach this path.
                        // Preserve all editorial fields in the mirror.
                        const updates = patchFields(finalArticle);
                        const res = await axios.post(`${WP_API_ROOT}/euromix/v1/update-source-item`, {
                            ...updates, id: existingWP.id,
                            autoRefreshMeta: { ...(existingWP.autoRefreshMeta || {}), enrichmentState: finalArticle.enrichmentState, originLang: finalArticle.originLang }
                        }, { headers: { 'x-euromix-secret': EUROMIX_IMPORT_SECRET }, timeout: 15000 });
                        if (res.data?.ok) wpSavedCount++;
                        continue;
                    }
                    const res = await axios.post(`${WP_API_ROOT}/euromix/v1/import-source-item`, {
                        ...finalArticle,
                        status: 'new',
                        flagged: false,
                        publishedSite: false,
                        publishedSocialHe: false,
                        publishedSocialEn: false,
                        translationComplete: finalArticle.translationComplete,
                        autoTranslated: finalArticle.autoTranslated,
                        autoRefreshMeta: { enrichmentState: finalArticle.enrichmentState, originLang: finalArticle.originLang },
                        assignedTo: null,
                        isCustom: false,
                        hasCountedWriting: false,
                        isDeleted: false
                    }, {
                        headers: {
                            'Content-Type': 'application/json',
                            'x-euromix-secret': EUROMIX_IMPORT_SECRET
                        }
                    });
                    if (res.status === 200 && res.data.ok) {
                        // The legacy importer stores base fields only. Complete the
                        // mirror via its supported update endpoint using the returned ID.
                        if (res.data.id) await axios.post(`${WP_API_ROOT}/euromix/v1/update-source-item`, {
                            ...patchFields(finalArticle), id: res.data.id
                        }, { headers: { 'x-euromix-secret': EUROMIX_IMPORT_SECRET }, timeout: 15000 });
                        wpSavedCount++;
                    }
                } catch (err) {
                    console.error(`⚠️ Error saving article to WordPress (${finalArticle.link}): ${err.message}`);
                }
            }
            metrics.wpSaved = wpSavedCount;
            console.log(`💾 Saved ${wpSavedCount} hydrated articles directly to WordPress Table.`);

            // עדכון מועד הסריקה האחרון בוורדפרס
            try {
                await axios.post(`${WP_API_ROOT}/euromix/v1/update-status`, {
                    lastScrape: new Date().toISOString()
                });
            } catch (e) {}
        } else {
            console.log("No WordPress writes.");
        }

        plan.next.cleanedAt=state.cleanedAt||0;
        if (due(state.cleanedAt,Date.now())) {
            if (await cleanupSmart()) plan.next.cleanedAt=Date.now();
            if (EUROMIX_IMPORT_SECRET) await cleanupWordPress();
        }
        await settings.set({lastScrape:admin.firestore.Timestamp.now(),intakeV1:plan.next},
            {mergeFields:['lastScrape','intakeV1']});
        metrics.statusWrites=1;
        console.log('Run summary',JSON.stringify(metrics));

        console.log("🎉 Scraper finished successfully!");

    } catch (e) {
        console.error("❌ Error in run:", e.message);
        console.log("Failed run summary", JSON.stringify(metrics));
        process.exit(1);
    }
}

async function cleanupSmart() {
    console.log("🧹 Smart cleanup running...");
    try {
        const articlesCollection = db.collection('artifacts').doc(APP_ID).collection('public').doc('data').collection('articles');

        for (const isNew of [true,false]) {
            const field=isNew?'pubDate':'createdAt';
            const cutoff=Date.now()-(isNew?KEEP_NEW_HOURS:KEEP_WORK_DAYS*24)*3600000;
            let last;
            const base=articlesCollection.where('status',isNew?'==':'!=','new').select(field,'status').limit(400);
            do {
                const docs=await read(last?base.startAfter(last):base);
                const batch=db.batch();
                let count=0;
                for (const doc of docs) {
                    const value=doc.data()[field];
                    const time=value?.toMillis?.() ?? Date.parse(value);
                    if (Number.isFinite(time) && time<cutoff) {
                        batch.delete(doc.ref,{lastUpdateTime:doc.updateTime});
                        count++;
                    }
                }
                if (count) {await batch.commit(); metrics.deletes+=count;}
                last=docs.length===400?docs.at(-1):null;
            } while(last);
        }
        return true;
    } catch(error) {
        console.warn('Cleanup failed',error.code);
        return false;
    }
}

async function cleanupWordPress() {
    console.log("🧹 WordPress cleanup running...");
    try {
        const res = await axios.post(`${WP_API_ROOT}/euromix/v1/cleanup-source-items`, {
            keepNewHours: WP_KEEP_NEW_HOURS,
            keepWorkDays: WP_KEEP_WORK_DAYS
        }, {
            headers: {
                'Content-Type': 'application/json',
                'x-euromix-secret': EUROMIX_IMPORT_SECRET
            }
        });
        if (res.status === 200 && res.data) {
            console.log(`🗑️ WordPress cleanup: deleted ${res.data.deletedNew || 0} 'new' items, ${res.data.deletedWork || 0} in-process items.`);
        }
    } catch (e) {
        console.warn("⚠️ WordPress cleanup failed (endpoint may be missing):", e.message);
    }
}

run();
