"""Local sparse character features complement exact-token PDF retrieval."""
from collections import Counter
from heapq import nlargest
from math import fsum, log, sqrt
import re
from literature_pdf import normalized_text

def identifier_pattern(query):
    """A standalone sample ID, DOI or numeric label needs an exact match."""
    value = normalized_text(query)
    if not re.fullmatch(r'[A-Za-z0-9]+(?:[-./:_][A-Za-z0-9]+)*', value):
        return None
    if not re.search(r'[0-9]', value) and not (value.isupper() and len(value) >= 8):
        return None
    return re.compile(r'(?<!\w)(?<!\w[-./:])' + re.escape(value.casefold()) + r'(?!\w|[-./:]\w)')


def fuse_rankings(lexical, sparse, page_by_chunk, distinct_pages, limit, semantic=()):
    """Choose evidence passages before spending the model's page budget."""
    # Lexical matches carry more weight. A flatter rank curve rewards weak
    # agreement too strongly and can push an exact top match out of the budget.
    def fuse(first, second, third):
        score = {key: 1 / (8 + rank) for rank, key in enumerate(first, 1)}
        for rank, key in enumerate(second, 1):
            score[key] = score.get(key, 0) + .55 / (8 + rank)
        # A broad sentence neighbour complements exact terms and character
        # evidence. Identifiers and scientific units must retain their weight.
        sentence_weight = .25 if first and second else .75
        for rank, key in enumerate(third, 1):
            score[key] = score.get(key, 0) + sentence_weight / (8 + rank)
        return score

    chunks = fuse(lexical, sparse, semantic)
    ranked = sorted(chunks, key=chunks.get, reverse=True)
    if not distinct_pages:
        return [(key, chunks[key]) for key in ranked[:limit]]
    first_page = dict.fromkeys(page_by_chunk[key] for key in lexical)
    second_page = dict.fromkeys(page_by_chunk[key] for key in sparse)
    third_page = dict.fromkeys(page_by_chunk[key] for key in semantic)
    page_scores = fuse(first_page, second_page, third_page)
    representative = {}
    for key in ranked:
        representative.setdefault(page_by_chunk[key], key)
    by_relevance = sorted(page_scores, key=page_scores.get, reverse=True)
    pages, deferred = [], []
    per_document = Counter()
    page_quota = max(1, (limit + 1) // 2)
    for page in by_relevance:
        document, _ = page
        if per_document[document] >= page_quota:
            deferred.append(page)
            continue
        pages.append(page)
        per_document[document] += 1
        if len(pages) == limit:
            break
    # Reserve evidence slots for competing sources and fill unused slots when
    # there is only one relevant PDF or the tool is scoped to one paper.
    pages.extend(deferred[:limit - len(pages)])
    return [(representative[page], page_scores[page]) for page in pages]


def features(text):
    tokens = re.findall(r'[a-z0-9]+|[\u3400-\u9fff]+',normalized_text(text).casefold())
    found = set()
    for token in tokens:
        if token[0].isascii():
            if len(token) < 3:
                continue
            found.add('w:'+token)
            if len(token) >= 5:
                found.update('g:'+token[i:i+3] for i in range(len(token)-2))
        elif len(token) >= 2:
            found.update('c:'+token[i:i+2] for i in range(len(token)-1))
    return found


def indexed_features(text):
    # One unicode61 token per distinct feature. Exact words, Latin trigrams
    # and CJK bigrams occupy different namespaces.
    return (term.replace(':', '', 1) for term in sorted(features(text)))


def rank_sparse(queries, passages, limit):
    """Two bounded-memory passes, including over older chunks awaiting backfill."""
    terms = [f for query in queries if (f := features(query))]
    union = set().union(*terms)
    if not union:
        return []
    scan = passages if callable(passages) else lambda: iter(passages)
    document_frequency = Counter()
    count = 0
    for _, text in scan():
        count += 1
        document_frequency.update(features(text) & union)
    weights = {term:log(1 + (count+1)/(df+1)) for term,df in document_frequency.items()}

    def scored():
        for key, text in scan():
            body = features(text)
            shared = body & union
            if not shared:
                continue
            score = 0
            for query in terms:
                common = shared & query
                if len(common)<2 and not any(t.startswith('w:') for t in common):
                    continue
                density = len(common)/len(query)
                if density >= .2:
                    strength = fsum(weights[t] for t in common)/sqrt(len(query)*len(body))
                    score = max(score,density*strength)
            if score:
                yield key,score
    return nlargest(limit, scored(), key=lambda hit:hit[1])
