"""Bounded, page-local evidence windows with reproducible character ranges."""
import re
from bisect import bisect_right
from math import log, sqrt
from literature_pdf import query_tokens

SEPARATOR = '\n[…]\n'
SENTENCE = re.compile(r'(?<=[.!?])\s+(?=[A-Z])|[。！？]\s*|\n\s*\n')
QUANTITY = re.compile(r'(?<!\w)[+−-]?\d+(?:[.,]\d+)?\s*[%‰]|(?<!\w)[+−-]?\d+[.,]\d+|\d\s*[×±]')
ROW_NUMBER = re.compile(r'(?:^|\s)[+−-]?\d[\d.,%]*\s*(?=\s|$)')


def _tokens(value):
    return set(query_tokens(value)) | set(re.findall(r'[^\W_]+', value.casefold()))


def _table_excerpt(text, table, terms, budget):
    """Return a complete short table or two exact ranges: header and matched row."""
    start, end = table
    value = text[start:end]
    lines = list(re.finditer(r'[^\n]+[\n]?',value))
    # Never infer a header for an OCR table or one with no recognizable row.
    first = next((i for i,m in enumerate(lines[1:],1)
                  if len(ROW_NUMBER.findall(m.group())) >= 2),None)
    if first is None or not 2 <= first <= 7:
        return ([(start,end)],set()) if len(value)<=budget else (None,set())
    header = (start,start+lines[first].start())
    terms = terms - _tokens(text[header[0]:header[1]])
    matches = [(terms & _tokens(m.group()),m) for m in lines[first:]
               if len(ROW_NUMBER.findall(m.group())) >= 2 and re.search(r'[^\W\d_]',m.group())]
    if not matches:
        return ([(start,end)],set()) if len(value)<=budget else (None,set())
    # Rank specific row labels above repeated words shared by many rows.
    freq={term:sum(term in found for found,_ in matches) for term in terms}
    found, row = max(matches,key=lambda hit:sum(1/freq[t] for t in hit[0]))
    if len(value)<=budget:
        return [(start,end)],found
    if not found or header[1]-header[0]+row.end()-row.start()+len(SEPARATOR)>budget:
        return None,set()
    return [header,(start+row.start(),start+row.end())],found


def select_evidence(text, blocks, queries, budget=1800, anchor=None):
    # No generated synonyms, inferred numbers, cross-page joins or references.
    terms = set().union(*(query_tokens(query) for query in queries))
    candidates, tables, eligible = [], [], []
    for block in blocks:
        if block.get('sectionRole') == 'references':
            continue
        start, end = block['startOffset'], block['endOffset']
        if not 0 <= start < end <= len(text):
            continue
        eligible.append((start,end))
        value = text[start:end]
        if block.get('blockType') == 'table':
            tables.append((start,end))
            if len(value) <= budget:
                candidates.append((start, end))
            # A long table requires its header and row; never rank a row alone.
            continue
        # Windows end on source line/sentence boundaries and overlap, so the
        # sentence following a keyword can contain its numerical conclusion.
        boundaries = [0, *[m.end() for m in SENTENCE.finditer(value)], len(value)]
        for left in sorted(set(boundaries[:-1])):
            edge = boundaries[bisect_right(boundaries,left+1000)-1]
            right = edge if edge > left else min(len(value),left+1000)
            if right-left < 80 and right < len(value):
                continue
            candidates.append((start+left, start+right))
        for left,right in zip(boundaries,boundaries[1:]):
            if 25 <= right-left <= 550:
                candidates.append((start+left,start+right))
        if len(value) > 1000:
            # Long continuous PDF paragraphs have few sentence boundaries.
            for left in range(0,len(value),650):
                right = min(len(value),left+1000)
                if right<len(value):
                    boundary=value.rfind('\n',left+500,right)
                    if boundary>left:right=boundary
                candidates.append((start+left,start+right))
    if not candidates and not tables:
        return None
    def result(spans):
        spans.sort()
        return {'excerpt':SEPARATOR.join(text[a:b] for a,b in spans),'evidenceRanges':[list(x) for x in spans]}

    chosen, used, seen = [], 0, set()
    if anchor:
        a,b = anchor
        containing = next((table for table in tables if table[0]<=a<b<=table[1]),None)
        if containing:
            rows,_ = _table_excerpt(text, containing, terms, budget)
            if rows:
                return result(rows)
            return None  # The caller retains the hit and prompts full-page verification.
        # A short prose/caption anchor may mention a table without containing
        # its requested row. Use the verified header/row only when the original
        # query explicitly targets a table and the row adds a matching term.
        if re.search(r'\btable\b|表\s*\d',' '.join(queries),re.I):
            anchor_terms=_tokens(text[a:b])
            alternatives=[_table_excerpt(text,table,terms,budget) for table in tables]
            rows,covered=max(alternatives,key=lambda hit:len(hit[1]-anchor_terms),default=(None,set()))
            if rows and covered-anchor_terms:
                return result(rows)
        if b-a <= budget and any(x<=a<y for x,y in eligible):
            # Keep exact hit, plus preceding sentence context if it fits. Limit
            # extension to the same extraction block and keep room for a second fact.
            start,stop = next((x,y) for x,y in eligible if x<=a<y)
            if a>start and text[start:a].strip():
                left=max(start,a-min(420,max(0,budget-(b-a)-60)))
                boundaries=[start,*[m.end()+start for m in SENTENCE.finditer(text[start:a])]]
                a=next((p for p in boundaries if p>=left),a)
            # Lexical chunks can end in the middle of a numeric sentence.
            tail=min(stop,b+min(180,budget-(b-a)))
            if tail>b and not re.search(r'[.!?。！？]\s*$',text[a:b]):
                boundary=SENTENCE.search(text,b,tail)
                b=boundary.end() if boundary else tail
            chosen=[(a,b)]
            used=b-a
            seen=_tokens(text[a:b]) & terms
    vocab = [_tokens(text[a:b]) for a,b in candidates]
    weights = {term:log(2+len(vocab)/(1+sum(term in words for words in vocab))) for term in terms}
    while len(chosen)<2:
        ranked=[]
        for i,((a,b),words) in enumerate(zip(candidates,vocab)):
            if any(a<y and b>x for x,y in chosen) or b-a+used+(len(SEPARATOR) if chosen else 0)>budget:
                continue
            overlap=terms & words
            if not overlap:
                continue
            score=sum(weights[t]*(.4 if t in seen else 1) for t in overlap)/sqrt(max(b-a,200))
            if QUANTITY.search(text[a:b]):
                score*=1.2
            ranked.append((score,i))
        if not ranked:
            break
        _,i=max(ranked,key=lambda x:(x[0],-x[1]))
        a,b=candidates[i]
        chosen.append((a,b));used+=b-a+(len(SEPARATOR) if len(chosen)>1 else 0);seen |= vocab[i]&terms
    if not chosen:
        return None
    return result(chosen)
