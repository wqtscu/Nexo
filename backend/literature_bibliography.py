"""Bibliographic fields grounded in a PDF's metadata and printed front matter."""

import re
import unicodedata

from literature_attachment import DOI, bibliographic_text, doi_key, text_key


PUBLICATION = re.compile(
    r'^(?:Cite [Tt]his:[ \t]*)?(?P<journal>[A-Z][\w .&’\'/-]{2,120}?)'
    r'(?:\s*\((?P<springer_year>19\d\d|20\d\d)\)\s*|[ ,]+(?P<year>19\d\d|20\d\d)\s*[,;]\s*)'
    r'(?P<volume>\d{1,5})(?:\s*\((?P<issue>[\w–-]{1,16})\))?'
    r'\s*[:,]\s*(?P<pages>[A-Z]?\d+(?:\s*[–—-]\s*[A-Z]?\d+)?)\b'
)
NATURE = re.compile(
    r'^(?P<journal>[A-Z][\w .&’\'/-]{2,120}?)\s*[|│]\s*Volume\s+(?P<volume>\d{1,5})'
    r'\s*[|│]\s*(?:[A-Z][a-z]+\s+)?(?P<year>19\d\d|20\d\d)\s*[|│]\s*'
    r'(?P<pages>[A-Z]?\d+(?:\s*[–—-]\s*[A-Z]?\d+)?)\b'
)
NATURE_ARTICLE = re.compile(
    r'^(?P<journal>Nature [\w ]+)\s*[|│]\s*\((?P<year>19\d\d|20\d\d)\)'
    r'\s*(?P<volume>\d{1,5})\s*:\s*(?P<article>\d+)\b',re.I
)
VOLUME_FIRST = re.compile(
    r'^(?P<journal>[A-Z][\w .&’\'/-]{2,120}?),\s*(?P<volume>\d{1,5})'
    r'(?:\((?P<issue>\d{1,5})\))?\s*,\s*(?P<pages>[A-Z]?\d+\s*[–—-]\s*[A-Z]?\d+)'
    r'\s*,\s*(?P<year>19\d\d|20\d\d)\b'
)
PLOS_FOOTER = re.compile(r'^(PLOS [\w ]+)\s*\|\s*https?://doi\.org/(10\.1371/[\w.-]+)\s+.*?(19\d\d|20\d\d)\b',re.I)
PLOS_VOLUME = re.compile(r'\bPLOS\s*[A-Z][A-Za-z ]{2,45}\s*(\d{1,4})\((\d{1,4})\)\s*:\s*(e\d{5,})\b',re.I)
JOSS_FOOTER = re.compile(r'\b(Journal of Open Source Software),\s*(\d{1,4})\((\d{1,4})\),\s*(\d{3,})\.',re.I)
PRINTED_DOI = re.compile(r'(?:\bDOI\s*:\s*|https?://(?:dx\.)?doi\.org/|^\s*)(' + DOI.pattern + ')', re.I)
FRONT_STOP = re.compile(r'^\s*(?:(?:\d+|[IVX]+)[. ]+)?(?:introduction|references|bibliography|materials and methods)\s*$', re.I)
FILE_TITLE = re.compile(r'[A-Za-z0-9_.-]+\s+\d+\.\.\d+|[^\s]+\.(?:pdf|indd|docx?)',re.I)


def file_title(value):
    return bool(FILE_TITLE.fullmatch(value))


def _first_language(value):
    return value.get('x-default') or value.get('en') or next(iter(value.values()), '') if value else ''


def _authors(values):
    result = []
    for value in values:
        for name in re.split(r'\s*(?:;|[·•|]|\band\b|\s&\s)\s*', value):
            name = re.sub(r'(?<=[\w.])[\d¹²³⁰⁴-⁹,*†‡]+(?=\s|$)', '', bibliographic_text(name)).strip(' ,')
            if 2 <= len(name) <= 300 and re.search(r'[^\W\d_]', name):
                parts = re.split(r',\s*', name)
                if len(parts) > 2 or (len(parts)==2 and all(len(part.split())>=2 for part in parts)):
                    result.extend(part for part in parts if part)
                else:
                    result.append(name)
    return list(dict.fromkeys(result))[:100]


def _printed_byline(lines, title):
    full = text_key(title)
    if len(full) < 18:
        return []
    after_title = False
    part = ''
    byline = []
    for line in lines[:38]:
        text = line.strip()
        key = text_key(text)
        if not after_title:
            if key:
                if full.startswith(part+key):
                    part += key
                elif full.startswith(key):
                    part = key
                after_title = full == part or (len(key)>18 and full.endswith(key))
            continue
        if not text:
            continue
        if re.search(r'\b(?:abstract|received|accepted|published|university|institute|department|journal)\b|@|://|:',text,re.I):
            break
        byline.append(text)
        if len(byline)>=9 or (not text.endswith(',') and not re.search(r'\b(?:and|&|[A-Z][^\W\d_]+)$',text)):
            break
    text=' '.join(byline)
    cleaned=re.sub(r'(?<=[a-z])ID\b','',text)
    cleaned=unicodedata.normalize('NFC',re.sub(r'(?<=[a-z])´(?=[a-z])','\u0301',cleaned))
    cleaned=re.sub(r'[ \t]*[0-9¹²³⁰⁴-⁹]+(?:,\d+)*[*†‡]?(?=[ ,]|$)','',cleaned)
    names=_authors([cleaned])
    word = r"(?:[A-Z]\.|[A-Z][^\W\d_]+(?:[-’'][^\W\d_]+)*)"
    if names and all(re.fullmatch(rf'{word}(?:\s+{word}){{1,5}}',name) for name in names) and (
            len(names)>1 or re.search(r'[,*†‡¹²³⁰⁴-⁹]|\b[A-Z]\.',text)):
        return names
    return []


def pdf_bibliography(reader, info, title, front):
    fields = {}
    def put(key, value, limit=500):
        text = bibliographic_text(value)[:limit]
        if text:
            fields.setdefault(key, text)

    def publication_year(value):
        year = re.match(r'\s*(19\d\d|20\d\d)(?!\d)', str(value or ''))
        if year:
            fields.setdefault('year', int(year[1]))

    def add_doi(value):
        if key := doi_key(value):
            fields.setdefault('doi', key)

    try:
        xmp = reader.xmp_metadata
        if xmp:
            xmp_title = _first_language(xmp.dc_title)
            if not file_title(xmp_title):
                put('title', xmp_title, 1000)
            names = _authors(xmp.dc_creator or [])
            if names:
                fields['authors'] = names
            put('publisher', (xmp.dc_publisher or [''])[0])
            add_doi(xmp.dc_identifier)

            def prism(name):
                for version in ('3.0', '2.1', '2.0', '1.3', '1.2'):
                    ns = f'http://prismstandard.org/namespaces/basic/{version}/'
                    for node in xmp.get_element('', ns, name):
                        text = node.nodeValue or ''.join(child.nodeValue or '' for child in node.childNodes)
                        if text.strip():
                            return text.strip()
                return ''

            for key, name in [('journal', 'publicationName'), ('volume', 'volume'), ('issue', 'number'),
                              ('articleNumber', 'articleNumber'), ('issn', 'issn')]:
                put(key, prism(name))
            first, last = prism('startingPage'), prism('endingPage')
            put('pages', '–'.join(dict.fromkeys(page for page in (first, last) if page)))
            add_doi(prism('doi'))
            publication_year(prism('publicationDate') or prism('coverDate'))
    except Exception:
        # Malformed or nonstandard optional XMP must not prevent indexing.
        pass

    if not file_title(title):
        put('title', title, 1000)
    author = info.get('/Author')
    names = _authors([author]) if isinstance(author,str) else []
    if names and all(not re.fullmatch(r'(?:unknown|anonymous|user|admin|adobe|microsoft word|\w+\.indd)', name, re.I) for name in names):
        fields.setdefault('authors', names)
    for key, names in {'journal':('/Journal', '/PublicationName', '/prism:publicationName'),
                       'volume':('/Volume', '/prism:volume'), 'issue':('/Issue', '/prism:number'),
                       'pages':('/Pages', '/prism:pageRange'), 'articleNumber':('/ArticleNumber',),
                       'publisher':('/Publisher',), 'issn':('/ISSN', '/prism:issn')}.items():
        put(key, next((info.get(name) for name in names if isinstance(info.get(name), str)), ''))
    publication_year(info.get('/PublicationDate') or info.get('/Year'))
    for key in ('/DOI', '/doi', '/prism:doi'):
        add_doi(info.get(key))

    lines = front[:24000].splitlines()
    header = []
    for line in lines[:45]:
        if FRONT_STOP.fullmatch(line):
            break
        header.append(line)
    if 'doi' not in fields:
        candidates = {doi_key(match[1].rstrip('.,;')) for line in header
                      for match in PRINTED_DOI.finditer(line)
                      if match.start() <= 110 and not re.match(r'^\s*\[?\d+[.\]]\s', line)}
        if len(candidates) == 1:
            add_doi(candidates.pop())

    for line in [*header, *lines[-7:]]:
        if printed:=NATURE_ARTICLE.match(line.strip()):
            put('journal',printed['journal'])
            put('volume',printed['volume'])
            put('articleNumber',printed['article'])
            publication_year(printed['year'])
            break
        match = NATURE.match(line.strip()) or PUBLICATION.match(line.strip()) or VOLUME_FIRST.match(line.strip())
        if not match:
            continue
        parts = match.groupdict()
        put('journal', parts['journal'])
        put('volume', parts['volume'])
        put('issue', parts.get('issue'))
        publication_year(parts['year'] or parts.get('springer_year'))
        pages = re.sub(r'\s+', '', parts['pages'])
        put('articleNumber' if re.fullmatch(r'[A-Z]?\d{5,}', pages) else 'pages', pages)
        break
    for line in lines[:62]:
        if footer:=PLOS_FOOTER.match(line.strip()):
            put('journal',footer[1])
            add_doi(footer[2])
            publication_year(footer[3])
            if printed:=PLOS_VOLUME.search(' '.join(lines[:85])):
                put('volume',printed[1]);put('issue',printed[2]);put('articleNumber',printed[3])
            break
    if fields.get('doi','').startswith('10.21105/joss.'):
        footer = ' '.join(lines[-9:])
        if printed:=JOSS_FOOTER.search(footer):
            put('journal',printed[1]);put('volume',printed[2]);put('issue',printed[3]);put('articleNumber',printed[4])
        if published:=re.search(r'\bPublished:\s+\d{1,2}\s+\w+\s+(19\d\d|20\d\d)\b',' '.join(header)):
            publication_year(published[1])
    if 'authors' not in fields:
        names = _printed_byline(header, fields.get('title', ''))
        if names:
            fields['authors'] = names
    return fields
