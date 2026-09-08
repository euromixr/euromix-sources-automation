const { test } = require('node:test');
const assert = require('node:assert/strict');
const { enrich, patchFields } = require('./enrichment.cjs');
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
test('429 prevents persistence result even when source title and image exist', async () => {
    let open = false;
    await assert.rejects(enrich(article, { ...deps({}), translate: async () => { open = true; return { text: '' }; }, circuitOpen: () => open }), /circuit/);
});
test('no image still rejects article', async () => {
    await assert.rejects(enrich({ ...article, img: '' }, deps({})), /title and image/);
});
test('retry patch excludes editorial state and creation timestamp', () => {
    const r = patchFields({ ...article, status: 'writing', assignedTo: 'editor', createdAt: 123, flagged: true });
    assert.equal(r.status, undefined); assert.equal(r.assignedTo, undefined); assert.equal(r.createdAt, undefined);
});
