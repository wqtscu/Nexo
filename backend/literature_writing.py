"""Local writing excerpts pinned to a verified PDF revision and physical page."""

import json
import re

from literature_analytics import AFTER_REFERENCES, author_key, bibliography_pages, numbered_entries, printed_dois


NUMBER = r'\d{1,4}[a-z]?'
NUMBER_GROUP = rf'{NUMBER}(?:\s*[,;–—−-]\s*{NUMBER})*'
BRACKETS = re.compile(rf'\[\s*({NUMBER_GROUP})\s*\]')
SUPERSCRIPTS = re.compile(r'[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:[,–-][⁰¹²³⁴⁵⁶⁷⁸⁹]+)*')
SUPERSCRIPT_DIGITS = str.maketrans('⁰¹²³⁴⁵⁶⁷⁸⁹', '0123456789')
YEAR = r'(?:18|19|20)\d{2}[a-z]?'
AUTHOR_YEAR = re.compile(rf"\b([A-Z][^\W\d_’'-]*(?:[’'-][^\W\d_]+)*)(?:\s+et\s+al\.?|\s+(?:and|&)\s+[A-Z][^\W\d_]*)?\s*(?:,\s*|\(\s*)({YEAR})\b")
UNNUMBERED = re.compile(rf"(?m)^[ \t]*(?=[A-Z][^\W\d_’'-]*(?:[’'-][^\W\d_]+)*,\s+[^\n]{{1,100}}?\b{YEAR}\b)")


def prepare(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='writing_excerpts'").fetchone():
        db.executescript('''
            CREATE TABLE IF NOT EXISTS writing_excerpts(
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS writing_excerpts_project ON writing_excerpts(project_id,created_at,id);
        ''')


def number_keys(group):
    for item in re.split(r'\s*[,;]\s*', group):
        span = re.fullmatch(r'(\d{1,4})\s*[–—−-]\s*(\d{1,4})', item)
        if span and 0 < int(span[2]) - int(span[1]) <= 30:
            yield from (str(value) for value in range(int(span[1]), int(span[2]) + 1))
        else:
            yield item.strip()


def cited_references(store, document, revision, quote, raised):
    groups = BRACKETS.findall(quote)
    groups.extend(m.translate(SUPERSCRIPT_DIGITS) for m in SUPERSCRIPTS.findall(quote)
                  if len(m) <= 20)
    groups.extend(value for value in raised if isinstance(value, str) and len(value) <= 30
                  and re.fullmatch(NUMBER_GROUP, value))
    numbers = list(dict.fromkeys(n for group in groups for n in number_keys(group)))[:40]
    names = list(dict.fromkeys(AUTHOR_YEAR.findall(quote)))[:20]
    if not numbers and not names:
        return []

    entries = []
    for page, raw in bibliography_pages(store, {'active_revision':revision, 'parser':document['parser']}):
        text = AFTER_REFERENCES.split(raw, maxsplit=1)[0]
        entries.extend((label, page, entry) for label, entry in numbered_entries(text))
        if names:
            boundaries = [m.start() for m in UNNUMBERED.finditer(text)] + [len(text)]
            entries.extend(('', page, text[a:b].strip()[:2000]) for a, b in zip(boundaries,boundaries[1:]))

    def reference(marker, candidates, grouped=False):
        candidates = list(dict.fromkeys(candidates))
        if not candidates or len(candidates) > 1 and not grouped:
            return [{'marker':marker,'status':'unresolved'}]
        output = []
        for label, page, entry in candidates:
            dois = list(dict.fromkeys(printed_dois(entry, document.get('doi'))))
            output.append({'marker':marker,'status':'matched','label':label,'page':page,
                           'entry':' '.join(entry.split()),'doi':dois[0] if len(dois)==1 else None})
        return output

    references = []
    for key in numbers:
        direct = [item for item in entries if item[0] == key]
        subitems = [item for item in entries if re.fullmatch(re.escape(key)+r'[a-z]',item[0])]
        references.extend(reference(f'[{key}]', direct or subitems, grouped=bool(subitems and not direct)))
    for author, year in names:
        key = author_key(author)
        matches = [item for item in entries if key and author_key(item[2]) == key
                   and re.search(rf'\b{re.escape(year)}\b',item[2])]
        references.extend(reference(f'{author}, {year}', matches))
    return references[:60]


def list_excerpts(db, args):
    query = str(args.get('query') or '').strip()[:240].lower()
    offset, limit = max(0,int(args.get('offset',0))), min(30,max(1,int(args.get('limit',20))))
    scope, params = '', []
    if args.get('projectId') is not None:
        scope, params = ' AND project_id=?', [args['projectId']]
    if args.get('kind') in ('excerpt','method'):
        scope += " AND COALESCE(json_extract(payload,'$.kind'),'excerpt')=?"
        params.append(args['kind'])
    rows = db.execute('''SELECT payload FROM writing_excerpts WHERE instr(lower(payload),?)>0'''+scope+
                      ' ORDER BY created_at DESC,id LIMIT ? OFFSET ?', (query,*params,limit+1,offset)).fetchall()
    items = []
    for row in rows[:limit]:
        excerpt = json.loads(row['payload'])
        items.append({**{key:excerpt[key] for key in ('id','projectId','documentId','indexRevision','page','title','createdAt')},
                      'kind':excerpt.get('kind','excerpt'),
                      'materialTitle':excerpt.get('method',{}).get('title') or excerpt['title'],
                      'preview':' '.join((excerpt.get('method',{}).get('summary') or excerpt['excerpt']).split())[:250],
                      'referenceCount':len(excerpt['references'])})
    return {'items':items,'nextOffset':offset+limit if len(rows)>limit else None}
