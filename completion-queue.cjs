function selectRetries(docs, limit = 20) {
    return docs.filter(doc => {
        const a = doc.data();
        return a.enrichmentState === 'partial' && !a.translationComplete && a.status === 'new' && !a.isDeleted;
    }).sort((a, b) => (a.data().enrichmentAttemptAt || 0) - (b.data().enrichmentAttemptAt || 0) || a.id.localeCompare(b.id)).slice(0, limit);
}
module.exports = { selectRetries };
