const cheerio = require('cheerio');
const clean = value => String(value || '').replace(/\s+/gu, ' ').trim();
const tokens = text => new Set(clean(text).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []);

function usable(text, min = 60) {
    const value = clean(text);
    return value.length >= min && (value.match(/\p{L}/gu) || []).length / value.length > 0.45
        && !/[{}]|=>|(?:localStorage|document\.|function\s*\(|font-size|margin-bottom|use strict)/i.test(value)
        && !/^(?:accept all|manage cookies|subscribe to|sign up|all rights reserved|enable javascript)/i.test(value);
}

// Extractive summarization: rank source sentences, then retain original order.
// Never invent or paraphrase facts; there is no external summarization service.
function summarize(paragraphs, title, limit = 600) {
    const sentences = [...new Set(paragraphs.flatMap(p =>
        clean(p).split(/(?<=[.!?。！？])\s+/u)).filter(s => usable(s, 40)))];
    const titleWords = tokens(title);
    const ranked = sentences.map((text, index) => ({ text, index,
        score: (index === 0 ? 4 : 1 / (index + 1))
            + [...tokens(text)].filter(w => titleWords.has(w)).length * 2
            + (/eurovision|אירוויזיון|евровид|eurovisión|eurovisão/iu.test(text) ? 3 : 0)
    })).sort((a, b) => b.score - a.score || a.index - b.index);
    const selected = [];
    let length = 0;
    for (const item of ranked) {
        if (length + item.text.length + (selected.length ? 1 : 0) > limit) continue;
        const words = tokens(item.text);
        if (selected.some(s => {
            const other = tokens(s.text);
            return [...words].filter(w => other.has(w)).length / Math.max(1, Math.min(words.size, other.size)) > 0.85;
        })) continue;
        selected.push(item);
        length += item.text.length + (selected.length > 1 ? 1 : 0);
    }
    return selected.sort((a, b) => a.index - b.index).map(s => s.text).join(' ');
}

function extract(html, url) {
    const $ = cheerio.load(html);
    const meta = key => clean($('meta').filter((_, el) =>
        $(el).attr('property') === key || $(el).attr('name') === key).first().attr('content'));
    const title = meta('og:title') || clean($('h1').first().text()) || clean($('title').text());
    let img = meta('og:image') || meta('twitter:image');
    const description = meta('og:description') || meta('description');
    // Drop entire non-content subtrees, not just their HTML tags.
    $('script,style,noscript,template,svg,nav,header,footer,aside,form,button,[hidden],[aria-hidden="true"]').remove();
    $('[class],[id]').each((_, el) => {
        const label = `${$(el).attr('class') || ''} ${$(el).attr('id') || ''}`;
        if (/(?:^|[\s_-])(?:cookie|advertisement|related|sidebar|newsletter|social|comments)(?:$|[\s_-])/i.test(label)) $(el).remove();
    });
    let paragraphs = [];
    // Choose one content container, never concatenate unrelated articles.
    for (const selector of ['[itemprop="articleBody"],.articleBody,.article-body,.entry-content', 'article', 'main']) {
        const candidates = $(selector).toArray().map(el => ({ el,
            p: [...new Set($(el).find('p').toArray().map(p => clean($(p).text())).filter(p => usable(p)))]
        })).filter(c => c.p.length);
        candidates.sort((a, b) => {
            const score = c => [...tokens(c.p.join(' '))].filter(w => tokens(title).has(w)).length * 100
                + Math.min(c.p.join(' ').length, 5000);
            return score(b) - score(a);
        });
        if (candidates.length) {
            paragraphs = candidates[0].p;
            img ||= $(candidates[0].el).find('img').first().attr('src');
            break;
        }
    }
    // A page description is a fallback, not permission to scrape the whole UI.
    if (!paragraphs.length && usable(description, 100)) paragraphs = [description];
    let image = '';
    try { const u = new URL(img, url); if (/^https?:$/.test(u.protocol) && img) image = u.href; } catch {}
    const summary = summarize(paragraphs, title);
    return { title, description: summary, img: image,
        ok: usable(title, 8) && usable(summary) && !!image };
}

module.exports = { extract, summarize, usable };
