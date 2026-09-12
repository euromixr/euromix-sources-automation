const { usable } = require('./content-extractor.cjs');
const FIELDS = ['title','img','snippet','sourceSummary','titleHe','titleEn','snippetHe','snippetEn','summaryHe','summaryEn','originLang','translationComplete','autoTranslated','enrichmentState'];
const patchFields = article => Object.fromEntries(FIELDS.filter(k => article[k] !== undefined).map(k => [k, article[k]]));
const httpImage = value => { try { return /^https?:$/.test(new URL(value).protocol); } catch { return false; } };

async function enrich(article, { fetchMeta, translate, circuitOpen }) {
    // Completion can translate an already clean source without fetching again.
    const meta = usable(article.sourceSummary) && usable(article.title, 3) && httpImage(article.img)
        ? { title: article.title, img: article.img, description: article.sourceSummary }
        : await fetchMeta(article.link);
    const title = usable(meta.title, 3) ? meta.title : article.title;
    const img = httpImage(meta.img) ? meta.img : article.img;
    if (!usable(title, 3) || !httpImage(img)) throw new Error('No usable source title and image');
    const sourceSummary = usable(meta.description) ? meta.description : (usable(article.sourceSummary) ? article.sourceSummary : '');
    let originLang = article.originLang || '';
    async function tx(text, lang, previous) {
        if (!text) return '';
        if (previous && usable(previous, 3) && (lang === 'he' ? /[\u0590-\u05ff]/.test(previous) : /[A-Za-z]/.test(previous))) return previous;
        if (circuitOpen()) return '';
        const result = await translate(text, lang);
        if (result.lang) originLang = result.lang === 'iw' ? 'he' : result.lang;
        return result.text || '';
    }
    const sameTitle = title === article.title;
    const sameSummary = sourceSummary === article.sourceSummary;
    const titleHe = await tx(title, 'he', sameTitle && article.titleHe);
    const titleEn = await tx(title, 'en', sameTitle && article.titleEn);
    const summaryHe = await tx(sourceSummary, 'he', sameSummary && article.summaryHe);
    const summaryEn = await tx(sourceSummary, 'en', sameSummary && article.summaryEn);
    // An open circuit defers translations only. Source extraction and valid
    // previously obtained translations remain available for partial persistence.
    const validHe = (s, min) => usable(s, min) && /[\u0590-\u05ff]/.test(s);
    const validEn = (s, min) => usable(s, min) && /[A-Za-z]/.test(s);
    const complete = validHe(titleHe, 3) && validEn(titleEn, 3) && validHe(summaryHe, 40) && validEn(summaryEn, 40);
    return { ...article, title, img, sourceSummary, snippet: sourceSummary,
        titleHe: validHe(titleHe, 3) ? titleHe : '', titleEn: validEn(titleEn, 3) ? titleEn : '',
        summaryHe: validHe(summaryHe, 40) ? summaryHe : '', summaryEn: validEn(summaryEn, 40) ? summaryEn : '',
        snippetHe: validHe(summaryHe, 40) ? summaryHe : '', snippetEn: validEn(summaryEn, 40) ? summaryEn : '',
        originLang: originLang || 'unknown', translationComplete: complete, autoTranslated: complete,
        enrichmentState: complete ? 'complete' : 'partial' };
}
module.exports = { enrich, patchFields };
