const { test } = require('node:test');
const assert = require('node:assert/strict');
const { enrich, patchFields } = require('./enrichment.cjs');
const fs = require('node:fs');
const vm = require('node:vm');
test('WordPress failure handler logs original error without throwing', () => {
    const code = fs.readFileSync(require.resolve('./scraper.cjs'), 'utf8');
    const statement = code.split('\n').find(line => line.includes('Error saving article to WordPress'));
    const messages = [];
    vm.runInNewContext(statement, { finalArticle: { link: 'https://example.com/story' },
        err: new Error('Request failed with status code 403'), console: { error: s => messages.push(s) } });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /403/);
    assert.match(messages[0], /example.com\/story/);
});
const article = { title: 'Festival news today', link: 'https://example.com/story', img: 'https://example.com/img.jpg' };
const he = 'זוהי כתבה על מופע מוזיקה חדש שבו ישתתפו זמרים רבים ויציגו שירים חדשים בפני הקהל.';
const en = 'This news story describes a new music concert featuring performers and their latest songs for the audience.';
const deps = meta => ({ fetchMeta: async () => meta, translate: async (text, lang) => ({ text: lang === 'he' ? he : en, lang: 'ru' }), circuitOpen: () => false });
test('RSS title and image survive missing source page without fabricated summary', async () => {
    const r = await enrich(article, deps({ ok: false }));
    assert.equal(r.enrichmentState, 'partial'); assert.equal(r.translationComplete, false);
    assert.equal(r.summaryHe, ''); assert.equal(r.originLang, 'ru');
});
test('partial becomes complete with usable source summary', async () => {
    const r = await enrich({ ...article, enrichmentState: 'partial' }, deps({ title: article.title, img: article.img, description: en }));
    assert.equal(r.enrichmentState, 'complete'); assert.equal(r.translationComplete, true);
});
test('429 permits partial results and stops Google requests for subsequent articles', async () => {
    let open = false;
    let calls = 0;
    let fetches = 0;
    const services = { ...deps({}), fetchMeta: async () => { fetches++; return { description: en }; }, translate: async () => { calls++; open = true; return { text: '' }; }, circuitOpen: () => open };
    const first = await enrich(article, services);
    const next = await enrich({ ...article, link: 'https://example.com/next' }, services);
    assert.equal(calls, 1); assert.equal(fetches, 2);
    for (const result of [first, next]) {
        assert.equal(result.enrichmentState, 'partial'); assert.equal(result.translationComplete, false);
        assert.equal(result.img, article.img); assert.equal(result.sourceSummary, en);
    }
});
test('open circuit preserves prior translations and a later run can complete them', async () => {
    const partial = { ...article, titleHe: he, originLang: 'ru', enrichmentState: 'partial' };
    const result = await enrich(partial, { ...deps({ description: en }), circuitOpen: () => true,
        translate: async () => { throw new Error('must not call Google'); } });
    assert.equal(result.titleHe, he); assert.equal(result.originLang, 'ru');
    assert.equal(result.translationComplete, false);
    const completed = await enrich(result, deps({ description: en }));
    assert.equal(completed.translationComplete, true);
});
test('no image still rejects article', async () => {
    await assert.rejects(enrich({ ...article, img: '' }, deps({})), /title and image/);
});
test('retry patch excludes editorial state and creation timestamp', () => {
    const r = patchFields({ ...article, status: 'writing', assignedTo: 'editor', createdAt: 123, flagged: true });
    assert.equal(r.status, undefined); assert.equal(r.assignedTo, undefined); assert.equal(r.createdAt, undefined);
});
test('actual batch loop continues after 429 and enforces 40-candidate cap', async () => {
    const code = fs.readFileSync(require.resolve('./scraper.cjs'), 'utf8');
    const batchCode = code.slice(code.indexOf('async function hydrateArticlesBatch('), code.indexOf('async function run()'));
    let calls = 0;
    const context = vm.createContext({ MAX_HYDRATE_PER_RUN: 40, HYDRATE_DELAY_MS: 0,
        translator: { circuitOpen: () => true }, console: { log() {}, warn() {} }, sleep: async () => {},
        hydrateArticle: async a => { calls++; return { ...a, enrichmentState: 'partial' }; } });
    vm.runInContext(batchCode, context);
    const results = await context.hydrateArticlesBatch(Array.from({ length: 45 }, (_, i) => ({ ...article, link: article.link + i })));
    assert.equal(calls, 40); assert.equal(results.length, 40);
});
