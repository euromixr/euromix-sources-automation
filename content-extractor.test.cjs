const assert = require('node:assert/strict');
const { test } = require('node:test');
const { extract, summarize } = require('./content-extractor.cjs');
const lead = 'The festival returns to Nicosia with live music, local artists and creative activities for visitors of all ages.';
const shell = body => `<title>Nicosia music festival</title><meta content="/cover.jpg" property="og:image">${body}`;
test('extracts article prose without picture, CSS, script or navigation contamination', () => {
    const result = extract(shell(`<nav><p>${'Navigation '.repeat(20)}</p></nav><picture><style>.articleBody {font-size:18px}</style></picture><article><p>${lead}<script>localStorage.getItem('x')</script></p></article>`), 'https://example.com/news');
    assert.equal(result.description, lead);
    assert.equal(result.img, 'https://example.com/cover.jpg');
    assert.equal(result.ok, true);
});
test('rejects a video shell without substantive description', () => {
    assert.equal(extract(shell('<main><video></video><p>Watch now</p></main>'), 'https://example.com').ok, false);
});
test('rejects code even when wrapped in an actual paragraph', () => {
    assert.equal(extract(shell(`<article><p>${'document.createElement(); '.repeat(15)}</p></article>`), 'https://example.com').ok, false);
});
test('ranks late relevant sentences and preserves source wording and order', () => {
    const late = 'The Eurovision performer will join the Nicosia music festival and present a new concert for the audience.';
    const summary = summarize([lead, 'Other activities will also be available throughout the weekend for all visitors attending the event.', late], 'Nicosia music festival', 220);
    assert.ok(summary.includes(late));
    assert.ok(summary.length <= 220);
    assert.ok(!summary.includes('Other activities'));
});
