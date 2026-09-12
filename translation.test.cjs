const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTranslator } = require('./translation.cjs');
const { selectRetries } = require('./completion-queue.cjs');
const { enrich } = require('./enrichment.cjs');
const he = 'הזמרת תופיע בפסטיבל המוזיקה עם שירים חדשים בפני הקהל הרחב בעיר בסוף השבוע.';
const en = 'The singer will perform new songs at the music festival for audiences visiting the city this weekend.';
test('persistent 502 stops after two attempts per route across all articles', async () => {
    let calls = 0;
    const t = createTranslator({ axios: { get: async () => { calls++; throw error(502); } }, root: 'https://example.com', sleep: async () => {}, log() {} });
    await t.translate(en, 'he'); await t.translate(en, 'he');
    assert.equal(calls, 4); assert.equal(t.circuitOpen(), true);
});
const error = (status, msg = '') => Object.assign(new Error('request failed'), { response: { status, data: { error: msg } } });
test('WordPress success does not call direct Google', async () => {
    const calls = [];
    const t = createTranslator({ axios: { get: async url => { calls.push(url); return { data: { text: he, lang: 'fr' } }; } }, root: 'https://example.com/wp-json', sleep: async () => {} });
    assert.equal((await t.translate(en, 'he')).lang, 'fr');
    assert.equal(calls.length, 1); assert.match(calls[0], /euromix\/v1\/translate/);
});
test('wrapped upstream 429 opens WP circuit and Google works independently', async () => {
    let wp = 0, google = 0;
    const t = createTranslator({ axios: { get: async url => {
        if (url.includes('wp-json')) { wp++; throw error(502, 'Upstream status 429'); }
        google++; return { data: [[[he]], null, 'fr'] };
    } }, root: 'https://example.com/wp-json', sleep: async () => {}, log() {} });
    await t.translate(en, 'he'); await t.translate(en, 'he');
    assert.equal(wp, 1); assert.equal(google, 2);
});
test('both rate-limited routes stop further requests', async () => {
    let calls = 0;
    const t = createTranslator({ axios: { get: async () => { calls++; throw error(429); } }, root: 'https://example.com', sleep: async () => {}, log() {} });
    await t.translate(en, 'he'); await t.translate(en, 'he');
    assert.equal(calls, 2); assert.equal(t.circuitOpen(), true);
});
test('queue filters before limiting and includes articles older than 24 hours', () => {
    const doc = (id, extra = {}) => ({ id, data: () => ({ enrichmentState: 'partial', status: 'new', pubDate: '2020-01-01', ...extra }) });
    const docs = [doc('deleted', { isDeleted: true }), doc('working', { status: 'writing' }), doc('recent-attempt', { enrichmentAttemptAt: 100 }), doc('waiting')];
    assert.equal(selectRetries(docs, 1)[0].id, 'waiting');
});
test('completion reuses clean source and existing translations', async () => {
    const calls = [];
    const result = await enrich({ title: 'Music festival', img: 'https://example.com/image', sourceSummary: en, titleHe: he, titleEn: 'Music festival', summaryHe: he, originLang: 'en' }, {
        fetchMeta: async () => { throw new Error('must not fetch'); }, circuitOpen: () => false,
        translate: async (text, lang) => { calls.push(lang); return { text: en, lang: 'en' }; }
    });
    assert.deepEqual(calls, ['en']); assert.equal(result.translationComplete, true);
});
