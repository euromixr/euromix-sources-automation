const { usable } = require('./content-extractor.cjs');
const normalize = lang => lang === 'iw' ? 'he' : String(lang || '').toLowerCase();
function valid(text, target) {
    return usable(text, 3) && (target === 'he' ? /[\u0590-\u05ff]/.test(text) : /[A-Za-z]/.test(text) && !/[\u0590-\u05ff\u0400-\u04ff]/.test(text));
}
function createTranslator({ axios, root, sleep, log = console.warn }) {
    const blocked = { wp: false, google: false };
    async function translate(text, target) {
        if (!text) return { text: '', lang: '' };
        for (const route of ['wp', 'google']) {
            if (blocked[route]) continue;
            for (let attempt = 0; attempt < 2; attempt++) {
                await sleep(attempt ? 2000 : 700);
                try {
                    const res = await axios.get(route === 'wp' ? `${root.replace(/\/$/, '')}/euromix/v1/translate` : 'https://translate.googleapis.com/translate_a/single', {
                        params: route === 'wp' ? { text, tl: target, sl: 'auto' } : { client: 'gtx', sl: 'auto', tl: target, dt: 't', q: text }, timeout: 20000
                    });
                    const raw = res.data;
                    const result = Array.isArray(raw) ? { text: raw[0]?.map(p => p?.[0] || '').join(''), lang: raw[2] } : {
                        text: raw?.text || raw?.translated || '', lang: raw?.lang || raw?.sourceLang || raw?.detectedSourceLanguage
                    };
                    result.text = String(result.text || '').trim(); result.lang = normalize(result.lang);
                    const copied = result.text.toLowerCase() === text.trim().toLowerCase();
                    if (valid(result.text, target) && (!copied || result.lang === target)) return result;
                    log(`Translation route ${route}: invalid translation response (attempt ${attempt + 1}/2).`);
                } catch (error) {
                    const status = error.response?.status;
                    const upstream429 = /\b429\b/.test(String(error.response?.data?.error || ''));
                    if (status === 429 || upstream429 || [401, 403, 404].includes(status)) {
                        blocked[route] = true;
                        log(`Translation route ${route} paused for this run (status ${upstream429 ? 429 : status}).`);
                        break;
                    }
                    // Network/5xx: one delayed retry, then try the next route.
                    log(`Translation route ${route}: ${status || 'network/timeout'} (attempt ${attempt + 1}/2).`);
                }
            }
            // A failed route must not spend another two timeouts on every field.
            if (!blocked[route]) {
                blocked[route] = true;
                log(`Translation route ${route} paused after two unsuccessful attempts.`);
            }
        }
        return { text: '', lang: '' };
    }
    return { translate, circuitOpen: () => blocked.wp && blocked.google };
}
module.exports = { createTranslator, valid };
