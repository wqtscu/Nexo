"""Local PDF text extraction only. No OCR, network or scientific-image conversion."""
from __future__ import annotations
import re
import unicodedata
from pathlib import Path

PARSER = 'pypdf/6.21.4'
MAX_PDF_BYTES = 128 * 1024 * 1024
MAX_PAGES = 5000
MAX_PAGE_STREAM_BYTES = 20 * 1024 * 1024
MAX_TEXT_CHARS = 20_000_000


def normalized_text(text):
    return unicodedata.normalize('NFKC', str(text or '')).replace('\x00', '').strip()


def search_tokens(text):
    """Latin words plus CJK unigrams/bigrams, so two-character queries work."""
    text = normalized_text(text).casefold()
    tokens = re.findall(r'[^\W_]+', text, re.UNICODE)
    result = []
    for token in tokens:
        if re.search(r'[\u3400-\u9fff]', token):
            for part in re.findall(r'[\u3400-\u9fff]+|[^\u3400-\u9fff]+', token):
                if re.search(r'[\u3400-\u9fff]', part):
                    result.extend(part)
                    result.extend(part[i:i + 2] for i in range(len(part) - 1))
                else:
                    result.append(part)
        else:
            result.append(token)
    return ' '.join(result)


def query_tokens(text):
    # Longer CJK sequences use bigrams, avoiding unigram matches for unrelated text.
    text = normalized_text(text).casefold()
    result = []
    for part in re.findall(r'[\u3400-\u9fff]+|[^\W_\u3400-\u9fff]+', text, re.UNICODE):
        if re.search(r'[\u3400-\u9fff]', part) and len(part) > 1:
            result.extend(part[i:i + 2] for i in range(len(part) - 1))
        else:
            result.append(part)
    return list(dict.fromkeys(result))[:32]


def chunks(text, size=1400, overlap=180):
    """Page-local offsets; a citation never silently spans physical PDF pages."""
    start, ordinal = 0, 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            boundary = max(text.rfind('\n', start + size // 2, end), text.rfind(' ', start + size // 2, end))
            if boundary > start:
                end = boundary
        yield ordinal, start, end, text[start:end]
        if end == len(text):
            break
        start, ordinal = max(start + 1, end - overlap), ordinal + 1


# The extraction algorithm is independently versioned from the upstream parser.
PARSER = 'pypdf/6.21.4+sections-6'
ROLE_PATTERNS = {
    'abstract': r'abstract|摘要',
    'main': r'main|main text|正文',
    'introduction': r'introduction|background|引言|绪论|背景',
    'methods': r'methods?|materials?\s*(?:and|&)\s*methods?|experimental(?:\s+(?:section|procedures?|methods?))?|experimental|方法|实验方法|材料与方法',
    'results': r'results?(?:\s*(?:and|&)\s*discussion)?|结果(?:与讨论)?',
    'discussion': r'discussion|讨论',
    'conclusion': r'conclusions?|concluding\s+remarks|结论|总结',
    'references': r'references?(?:\s+and\s+notes)?|bibliography|works cited|literature cited|参考文献',
}
REFERENCE_ENTRY = re.compile(r'^\s*(?:[\[［【](\d{1,4})[\]］】]|(\d{1,4})[.)])\s+\S')
PUBLICATION_DETAIL = re.compile(r'(?:\b10\.\d{4,9}/|\b(?:18|19|20)\d{2}\b)', re.I)
PUBLICATION_FORMAT = re.compile(r'(?:\b[A-Z]\.\s*[A-Z]|\b\d{1,5}\s*[-–]\s*\d{1,5}\b|\b\d+\s*\(\d+\)\s*[:;,]|\b10\.\d{4,9}/|\b(?:publisher|university press|standardization)\b)', re.I)
POST_REFERENCES = re.compile(r'(?:appendix(?:\s+[a-z0-9]+)?(?:\s*[:.：].*)?|appendices|(?:supporting|supplement(?:ary|al))\s+(?:information|materials?|text)(?:\s+for)?|附录(?:\s*[A-Z0-9]+)?|补充材料)', re.I)
SUPPLEMENT_FOR_TITLE = re.compile(r'(?i:(?:supporting|supplement(?:ary|al))\s+(?:information|materials?|text)\s+for)\s+["“]?[A-Z0-9][^.!?]{2,180}')
CONTENTS_HEADING = re.compile(r'(?:table of contents|contents|(?:this|the) (?:pdf )?file (?:includes|contains)(?: the following)?|目录)\s*[:：]?', re.I)
CONTENTS_ITEM = re.compile(r'(?:(?:supplementary|supplemental|supporting) (?:text|materials?|information)|(?:fig(?:ure)?s?\.?|tables?|movies?|videos?|datasets?)\s+[Ss]?\d[\w\s,–—.\-]*)', re.I)
TABLE_CAPTION = re.compile(r'^\s*(?:Table\s+(?:S?\d+|[IVX]+)|表\s*\d+)\s*[.:：]', re.I)
NUMBER_CELL = re.compile(r'^[+−–-]?(?:\d|\.\d)')


def table_passages(layout):
    """Keep caption, headers and rows together when the layout exposes columns.

    This is a transcription of page text. Missing cells, glyphs and units
    still need visual checking against the PDF.
    """
    lines = [line.rstrip() for line in layout.splitlines()]
    starts = [i for i,line in enumerate(lines) if TABLE_CAPTION.match(line)]
    for start, stop in zip(starts, starts[1:]+[len(lines)]):
        rows = []
        numeric_seen = False
        for line in lines[start+1:min(stop,start+100)]:
            # Keep indentation and empty columns; separators would collapse
            # missing cells and imply a row/column mapping we did not verify.
            if not line.strip():
                continue
            if re.match(r'^(?:doi:|Fig(?:ure)?\.|References\b)',line.strip(),re.I):
                break
            cells = re.split(r' {3,}',line.strip())
            numeric = sum(bool(NUMBER_CELL.match(cell)) for cell in cells)
            # Stop at prose or footnotes after the table. Permit split headers
            # and one-cell totals, but only within a run of numeric rows.
            if numeric_seen and ((len(line)>155 and numeric<2) or (len(cells)==1 and len(line)>60)):
                break
            rows.append((line,numeric))
            numeric_seen = numeric_seen or numeric>=2
        numeric_rows = [i for i,(_,n) in enumerate(rows) if n >= 2]
        if len(numeric_rows)<2 or numeric_rows[0]>7:
            continue
        caption = lines[start].strip()
        body = [line for line,_ in rows[:numeric_rows[-1]+1]]
        yield caption, '\n'.join([caption,*body])


def heading_role(title):
    value = re.sub(r'^\s*[■▪●◆]?\s*(?:(?:\d+(?:\.\d+)*|[IVX]+)(?:\s*[.)])?\s+)?', '', title).strip(' :：')
    for role, pattern in ROLE_PATTERNS.items():
        if re.fullmatch(pattern, value, re.I):
            return role
    return 'other'


def heading_title(line):
    """Conservative: real printed labels, numbered headings and short bold labels.
    Never synthesize an Abstract/Main heading from position or scientific content.
    """
    text = line['text'].strip()
    clean = re.sub(r'^[■▪●◆]\s*', '', text)
    short = clean.split(':', 1)[0].split('：', 1)[0]
    if line.get('currentRole')=='references':
        # Some publishers place the printed Methods section after the article's references.
        role = heading_role(clean)
        return clean if role in ('references', 'methods') or supplement_heading(clean) else None
    if supplement_heading(clean):
        return clean
    explicit_other=r'summary|supporting information|supplementary (?:information|materials?)|acknowledg(?:e)?ments?|author contributions?|data availability|code availability|competing interests?|conflicts? of interest'
    if len(short) < 100 and (heading_role(short) != 'other' or re.fullmatch(explicit_other,short,re.I)):
        return short
    numbered=re.match(r'^\d+(?:\.\d+)*[.)]?\s+([A-Z\u3400-\u9fff].*)$',clean)
    if numbered and 4 <= len(numbered.group(1)) and len(clean) <= 150 and not re.search(r'[.!?;。；]$',clean) and not re.match(r'^(?:mAh|mA|Ah|nm|cm|mm|kg|Hz)\b',numbered.group(1)):
        return clean
    if (line.get('allowGeneric',True) and line.get('bold') and line.get('currentRole')=='methods'
            and re.fullmatch(r'(?:materials? (?:characteri[sz]ation|and electrochemical tests?)|electrochemical (?:measurements?|tests?)|sample preparation|statistical analysis)',clean,re.I)):
        return clean
    return None


def supplement_heading(text):
    return POST_REFERENCES.fullmatch(text) or SUPPLEMENT_FOR_TITLE.fullmatch(text)


def contents_item_offsets(text):
    """Ignore printed section names that occur as entries in a contents list."""
    if not re.search(r'\bcontents\b|\bfile\s+(?:includes|contains)\b|目录',text,re.I):
        return set()
    listed, in_contents, items, offset = set(), False, 0, 0
    lines=text.splitlines(keepends=True)
    for number,line in enumerate(lines):
        label = line.strip()
        if CONTENTS_HEADING.fullmatch(label):
            in_contents, items = True, 0
        elif label and in_contents:
            if items and heading_role(label)=='references':
                next_line = next((s.strip() for s in lines[number+1:] if s.strip()),'')
                if not REFERENCE_ENTRY.match(next_line):
                    listed.add(offset)
            elif CONTENTS_ITEM.fullmatch(label):
                items += 1
                listed.add(offset)
            else:
                in_contents = False
        offset += len(line)
    return listed


def bibliography_start(text, listed=None):
    """Find a printed heading or a run of numbered bibliographic entries."""
    offset = 0
    entries = []
    listed = contents_item_offsets(text) if listed is None else listed
    for line in text.splitlines(keepends=True):
        if offset not in listed and heading_role(line.strip()) == 'references':
            return offset
        marker = REFERENCE_ENTRY.match(line)
        if marker:
            entries.append((offset, int(marker[1] or marker[2])))
        offset += len(line)
    for (a, first), (b, second), (c, third) in zip(entries, entries[1:], entries[2:]):
        if (second, third) != (first + 1, first + 2) or max(b-a, c-b) > 1200:
            continue
        first_two = (text[a:b], text[b:c])
        if all(PUBLICATION_DETAIL.search(part) and PUBLICATION_FORMAT.search(part) for part in first_two):
            return a
    return None


def supplement_spans(text, carried):
    """Identify printed supplements in older revisions without changing their page text."""
    if not carried and not re.search(r'appendi|supplement|supporting|附录|补充',text,re.I):
        return [], None
    intervals = []
    listed = contents_item_offsets(text)
    first_reference = bibliography_start(text,listed)
    offset = start = 0
    for line in text.splitlines(keepends=True):
        title = line.strip()
        if offset not in listed and supplement_heading(title):
            next_title = title
        elif offset == first_reference or (offset not in listed and heading_role(title)=='references'):
            next_title = None
        else:
            offset += len(line)
            continue
        if carried and start < offset:
            intervals.append((start,offset,carried))
        carried, start = next_title, offset
        offset += len(line)
    if carried and start < len(text):
        intervals.append((start,len(text),carried))
    return intervals, carried


def bibliography_span(text, continuing=False):
    """Reference offsets for older index revisions, with appendix detection."""
    start = 0 if continuing else bibliography_start(text)
    if start is None:
        return None
    end = start
    for line in text[start:].splitlines(keepends=True):
        if supplement_heading(line.strip()) or heading_role(line.strip())=='methods':
            return (start, end) if start < end else None
        end += len(line)
    return start, end


def _page_geometry(page):
    import math
    spans = []
    def visitor(text, cm, tm, font, size):
        if not text:
            return
        a, b = tm[0] * cm[0] + tm[1] * cm[2], tm[0] * cm[1] + tm[1] * cm[3]
        c, d = tm[2] * cm[0] + tm[3] * cm[2], tm[2] * cm[1] + tm[3] * cm[3]
        spans.append({'text': text, 'x': tm[4]*cm[0]+tm[5]*cm[2]+cm[4], 'y': tm[4]*cm[1]+tm[5]*cm[3]+cm[5],
                      'size': abs(size) * math.hypot(c,d), 'rotated': abs(b) > abs(a) * .5,
                      'bold': bool(re.search(r'Bold|Semibold|Heavy|\.B$', str((font or {}).get('/BaseFont','')), re.I))})
    raw = page.extract_text(visitor_text=visitor) or ''
    cursor = 0
    for span in spans:
        span['start'], span['end'] = cursor, cursor + len(span['text']); cursor = span['end']
    mapped = ''.join(s['text'] for s in spans) == raw
    lines, offset, index = [], 0, 0
    for text in raw.splitlines(keepends=True):
        end = offset + len(text)
        while index < len(spans) and spans[index]['end'] <= offset:
            index += 1
        overlap = []
        for s in spans[index:]:
            if s['start'] >= end: break
            if s['end'] > offset and s['text'].strip(): overlap.append(s)
        dominant = max(overlap, key=lambda s:min(s['end'],end)-max(s['start'],offset), default={})
        item = {'text': text.rstrip('\r\n'), 'rawStart':offset,'rawEnd':end,'x':dominant.get('x'), 'y':dominant.get('y'),
                'size':dominant.get('size',10), 'bold':dominant.get('bold',False),'rotated':dominant.get('rotated',False),
                'mixed': mapped and overlap and max(s['x'] for s in overlap)-min(s['x'] for s in overlap)>float(page.mediabox.width)*.42}
        if not mapped:item.update(x=None,y=None,bold=False,rotated=False,mixed=False)
        lines.append(item);offset=end
    return raw, lines, spans, mapped


def _margin_key(text):
    return re.sub(r'\d+', '#', re.sub(r'\s+', ' ', text.strip())).casefold()


def reading_headings(lines):
    """Locate printed subheadings followed by running text in the same column."""
    headings = []
    visible = [line for line in lines if line['text'].strip()]
    for line, following in zip(visible, visible[1:]):
        label = ' '.join(line['text'].split())
        if (not line['bold'] or line['rotated'] or following['bold'] or following['rotated']
                or line['y'] is None or following['y'] is None or not 2 <= len(label) <= 110
                or not re.search(r'[^\W\d_]{2}', label) or re.search(r'[.!?;,。！？；，]$', label)
                or re.match(r'(?:fig(?:ure)?\.?|table|scheme|图|表)\s*[\dS]', label, re.I)):
            continue
        size = max(line['size'], following['size'], 1)
        words = re.findall(r'[^\W\d_]{2,}', following['text'])
        if (len(words) >= 4 and 0 < line['y'] - following['y'] <= size * 3
                and abs(line['x'] - following['x']) <= size * 4):
            headings.append(label)
    return headings


def legacy_reading_headings(path, physical):
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError
    try:
        with open(path, 'rb') as stream:
            page = PdfReader(stream, strict=False).pages[physical - 1]
            content = page.get_contents()
            if content is not None and len(content.get_data()) <= MAX_PAGE_STREAM_BYTES:
                _, lines, _, mapped = _page_geometry(page)
                if mapped:
                    return reading_headings(lines)
    except (OSError, ValueError, IndexError, KeyError, TypeError, RuntimeError, OverflowError, PyPdfError):
        pass
    return []


def _citation_anchors(raw, spans):
    anchors = []
    for prior, span in zip(spans, spans[1:]):
        token = span['text'].strip()
        if not re.fullmatch(r'\d{1,3}(?:[ ,–−-]+\d{1,3})*', token):
            continue
        if (not 4 <= span['size'] <= .9 * prior['size'] or span['rotated'] or prior['rotated']
                or not .11 * prior['size'] <= span['y']-prior['y'] <= .6 * prior['size']
                or not 0 <= span['x']-prior['x'] <= 480):
            continue
        position = span['start'] + len(span['text']) - len(span['text'].lstrip())
        context = raw[max(0,position-42):position].rstrip()
        # Exclude exponents and ionic charges. Keep enough preceding prose
        # to identify the raised number within the extracted sentence.
        if (not re.search(r'[A-Za-z]{3}|[.)\]]$', context)
                or re.match(r'\s*[+⁺⁻]|\s*[−-](?!\d)', raw[position+len(token):])
                or raw[position+len(token):].startswith(',')):
            continue
        before = re.sub(r'\s+', ' ', context).strip()
        if len(before) >= 7:
            anchors.append({'before':before,'text':token})
        if len(anchors) == 100:
            break
    return anchors


def _pdf_metadata_text(metadata, *keys):
    for key in keys:
        value = metadata.get(key)
        try:
            if hasattr(value, 'get_object'):
                value = value.get_object()
        except Exception:
            continue
        if isinstance(value, str) and (text := normalized_text(value)):
            return text
    return ''


def _fragmented_front_title(lines, width, height):
    # Some preprints emit each word of the title as a separate extracted line.
    # Recover a title only from the first printed baseline in the page's top band.
    first = next((line for line in lines if line['text'].strip()), None)
    if not first or first['y'] is None or first['x'] is None or first['rotated']:
        return ''
    if not height * .80 <= first['y'] <= height * .96 or not 9 <= first['size'] <= 18:
        return ''
    pieces, positions = [], []
    for line in lines[lines.index(first):]:
        text = line['text'].strip()
        if not text:
            if pieces:
                break
            continue
        if line['y'] is None or line['x'] is None or abs(line['y'] - first['y']) > first['size'] * .18 or line['rotated']:
            break
        pieces.append(text)
        positions.append(line['x'])
    title = normalized_text(' '.join(pieces))
    if (5 <= len(pieces) <= 30 and 24 <= len(title) <= 250
            and max(positions) - min(positions) > width * .26
            and min(positions) > width * .08 and max(positions) < width * .92
            and not re.search(r'copyright|all rights reserved|downloaded via|arxiv:|^doi\s*[: ]', title, re.I)):
        return title
    return ''


def _ordered_lines(lines, width, height):
    import statistics
    warnings = []
    body = [x for x in lines if x['text'].strip() and x['x'] is not None and x['y'] is not None and len(x['text'])>30 and 5 <= x['size'] <= 16]
    left = [x for x in body if .06*width <= x['x'] < .43*width]
    right = [x for x in body if .48*width <= x['x'] < .70*width]
    if len(left)<6 or len(right)<6:
        return lines,'content_stream',warnings
    top,bottom = min(max(x['y'] for x in left),max(x['y'] for x in right)),max(min(x['y'] for x in left),min(x['y'] for x in right))
    if top-bottom < height*.17:
        return lines,'content_stream',warnings
    band=[x for x in lines if x['y'] is not None and bottom-2<=x['y']<=top+2]
    if any(x.get('mixed') for x in band) or any(len(x['text'])>1.7*statistics.median(len(v['text']) for v in left) for x in band):
        warnings.append('复杂宽栏/侧栏或跨栏文本：保留内容流顺序，列间阅读顺序需核对原 PDF')
        return lines,'content_stream',warnings
    lanes=[x['x']>=width*.48 for x in band if len(x['text'].strip())>15 and x['x'] is not None]
    switches=sum(a!=b for a,b in zip(lanes,lanes[1:]))
    if switches <= 2:
        return lines,'content_stream',warnings
    # Only reorder an alternating, geometrically separated text band. Existing
    # correct column-major streams (including figure captions) remain untouched.
    positions=[i for i,x in enumerate(lines) if x in band]
    if positions and positions[-1]-positions[0]+1==len(band):
        sorted_band=sorted(band,key=lambda x:(x['x']>=width*.48,-x['y'],x['x']))
        return lines[:positions[0]]+sorted_band+lines[positions[-1]+1:],'two_column_geometry',warnings
    warnings.append('检测到双栏交错但不能安全分离；保留内容流，请核对原 PDF')
    return lines,'content_stream',warnings


def structured_chunks(page, size=1400, overlap=180):
    """Offsets address cleaned pageText; rawRanges are contributing raw lines.
    They deliberately do not imply character-exact alignment after layout extraction.
    """
    text=page['text'];blocks=page.get('blocks') or [{'startOffset':0,'endOffset':len(text),'sectionTitle':None,'sectionRole':'other','blockType':'text'}]
    # Keep fine blocks for navigation, but avoid sending standalone headings,
    # figure-label words or each paragraph as separate retrieval fragments.
    grouped=[]
    for item in blocks:
        block=dict(item)
        previous=grouped[-1] if grouped else None
        identity=lambda value:(value.get('sectionTitle'),value.get('sectionRole','other'),value.get('blockType','text'))
        if previous and previous['endOffset']==block['startOffset'] and identity(previous)==identity(block) and not block.get('startsSection') and not block.get('startsCaption') and block.get('blockType')!='table':
            previous['endOffset']=block['endOffset']
        else:grouped.append(block)
    ordinal=0
    for block in grouped:
        value=text[block['startOffset']:block['endOffset']]
        for _,start,end,part in chunks(value,size,overlap):
            a,b=start+block['startOffset'],end+block['startOffset']
            ranges=[]
            for m in page.get('rawMappings',[]):
                if m['endOffset']>a and m['startOffset']<b:
                    pair=[m['rawStart'],m['rawEnd']]
                    if pair not in ranges:ranges.append(pair)
            yield {'ordinal':ordinal,'startOffset':a,'endOffset':b,'text':part,'sectionTitle':block.get('sectionTitle'),
                   'sectionRole':block.get('sectionRole','other'),'blockType':block.get('blockType','text'),'rawRanges':ranges,
                   'qualityWarnings':page.get('qualityWarnings',[])}
            ordinal+=1


def extract_pages(path, cancelled=lambda: False):
    from pypdf import PdfReader
    from collections import Counter
    p=Path(path)
    if p.stat().st_size>MAX_PDF_BYTES:raise ValueError('PDF 超过 128 MB 本地解析上限')
    reader=PdfReader(str(p),strict=False)
    if reader.is_encrypted and not reader.decrypt(''):raise ValueError('PDF 已加密，请先提供可读取的未加密副本')
    count=len(reader.pages)
    if count>MAX_PAGES:raise ValueError('PDF 超过 5000 页解析上限')
    try:labels=reader.page_labels
    except Exception:labels=[]
    info=reader.metadata or {}
    title=_pdf_metadata_text(info, '/Title')
    front = None
    # Publishers sometimes put a production filename in /Title. Only replace
    # that placeholder when front-page typography provides an unambiguous title.
    if count:
        try:
            page=reader.pages[0]
            stream=page.get_contents()
            if stream is None or len(stream.get_data())<=MAX_PAGE_STREAM_BYTES:
                front=_page_geometry(page)
        except Exception:pass
    from literature_bibliography import pdf_bibliography, file_title
    if front and (not title or file_title(title) or re.fullmatch(r'[A-Za-z0-9_.-]+',title)):
        try:
            _,front_lines,_,mapped=front
            width,height=float(reader.pages[0].mediabox.width),float(reader.pages[0].mediabox.height)
            candidates=[line for line in front_lines if mapped and line['y'] is not None and line['y']>height*.55 and len(line['text'].strip())>=4 and not line['rotated']]
            largest=max((line['size'] for line in candidates),default=0)
            selected=[line for line in candidates if largest>=12 and line['size']>=largest*.95]
            if 1<=len(selected)<=4:
                candidate=' '.join(line['text'].strip() for line in selected)
                if 20<=len(candidate)<=500 and not re.search(r'copyright|all rights reserved|downloaded via',candidate,re.I):title=candidate
            if not title and mapped:
                title=_fragmented_front_title(front_lines,width,height)
        except Exception:pass
    fields=pdf_bibliography(reader, info, title, front[0] if front else '')
    # For large collaborations the structured XMP byline can start halfway
    # through the author list. Keep the leading Info names for the existing
    # title/author identity check without changing the catalog bibliography.
    original_author = _pdf_metadata_text(info, '/Author')[:500]
    identity_authors = ', '.join(filter(None, [original_author, *fields.get('authors', [])]))[:1000]
    yield {'kind':'metadata','pageCount':count,'title':fields.get('title',''),'parser':PARSER,
           'author':identity_authors,'doi':fields.get('doi',''),'bibliography':fields}
    pages=[];total_chars=0;frequency=Counter()
    for i,page in enumerate(reader.pages):
        if cancelled():raise InterruptedError('已取消文献导入')
        try:
            content=page.get_contents();data=content.get_data() if content is not None else b''
            if len(data)>MAX_PAGE_STREAM_BYTES:raise ValueError('此页内容流超过 20 MB 解析上限')
            raw,lines,spans,mapped=front if i==0 and front else _page_geometry(page);total_chars+=len(raw)
            if total_chars>MAX_TEXT_CHARS:raise ValueError('PDF 提取文本超过 2000 万字符上限')
            width,height=float(page.mediabox.width),float(page.mediabox.height)
            keys={_margin_key(x['text']) for x in lines if x['text'].strip() and x['y'] is not None and (x['y']<height*.08 or x['y']>height*.92)}
            frequency.update(keys)
            mark=bool(content is not None and any(operator in (b'INLINE IMAGE',b'Do',b'S',b's',b'f',b'F',b'f*',b'B',b'B*',b'b',b'b*',b'sh') for _,operator in content.operations))
            pages.append({'kind':'page','page':i+1,'pageLabel':str(labels[i] if i<len(labels) else i+1),'rawText':raw,'lines':lines,'width':width,'height':height,'mapped':mapped,'hasMarks':mark,'pageObject':page,
                          'citationAnchors':_citation_anchors(raw,spans) if mapped else []})
        except Exception as exc:pages.append({'kind':'page','page':i+1,'pageLabel':str(i+1),'text':'','rawText':'','status':'failed','error':str(exc)[:600],'qualityWarnings':[str(exc)[:600]],'blocks':[]})
    section_title,section_role=None,'other'
    for row in pages:
        if cancelled():raise InterruptedError('已取消文献导入')
        if row.get('status')=='failed':yield row;continue
        raw=row['rawText'];width,height=row['width'],row['height'];warnings=[];filtered=[];removed=[]
        for line in row['lines']:
            t=line['text'].strip();y=line['y'];margin=y is not None and (y<height*.08 or y>height*.92)
            page_number=bool(re.fullmatch(r'(?:[Ss]\s*)?\d{1,6}(?:[-–]\d{1,4})?',t)) and margin
            repeated=margin and frequency[_margin_key(t)]>=max(2,min(4,count//3))
            side=line['rotated'] and line['x'] is not None and (line['x']<width*.06 or line['x']>width*.92)
            if t and (page_number or repeated or side):removed.append({'text':line['text'],'rawStart':line['rawStart'],'rawEnd':line['rawEnd']});continue
            filtered.append(line)
        notes=['重复页眉/页脚、页码或旋转边注已从检索文本去除；原始提取文本保留'] if removed else []
        if not row['mapped']:warnings.append('文本片段与原始内容流无法精确对齐，未进行几何重排或边注清理')
        if '\ufffd' in raw or re.search(r'\x00|\x01',raw):warnings.append('原 PDF 字符编码包含缺失/替换字符，术语与数值需核对原页')
        table=any(TABLE_CAPTION.match(line['text']) for line in filtered)
        fragmented=bool(re.search(r'\b\d\s*\n\s*\d|\d\s*\n\s*\.\d',raw))
        layout=None;tables=[]
        if row['mapped'] and table and len(raw)<30000 and section_role!='references' and bibliography_start(raw) is None:
            try:
                candidate=row['pageObject'].extract_text(extraction_mode='layout',layout_mode_space_vertically=False)
                tables=list(table_passages(candidate))
                if tables:
                    warnings.append('表格保留 PDF 提取的列间距。空白单元格、符号、单位及列标题仍需核对原表')
                    # Preserve the established layout-only path for small,
                    # isolated tables with fragmented numbers.
                    if fragmented and len(tables)==1 and candidate.strip().startswith(tables[0][0]) and len(candidate.splitlines())<=len(tables[0][1].splitlines())+2:
                        layout=candidate.strip('\n')
            except Exception:warnings.append('表格布局提取失败；保留原文本，数字行列对应未验证')
        if table and not tables:warnings.append('此页含表格/图文混排；单元格对应与表格在正文中的顺序未验证，请以原 PDF 为准')
        if fragmented and layout is None:warnings.append('检测到碎片化数字或页内换行；禁止自动拼接为定量结论')
        mappings=[];blocks=[]
        if layout is not None:
            text=layout;mode='table_layout';match=re.search(r'(Table\s+(?:S?\d+|[IVX]+)[^\n]*)',text,re.I)
            blocks=[{'startOffset':0,'endOffset':len(text),'sectionTitle':None,'sectionRole':'other','blockType':'table','label':match.group(1) if match else None}]
            mappings=[{'startOffset':0,'endOffset':len(text),'rawStart':0,'rawEnd':len(raw)}]
        else:
            lines,mode,order_warnings=_ordered_lines(filtered,width,height);warnings+=order_warnings
            ordered_text=''.join(line['text']+'\n' for line in lines)
            listed=contents_item_offsets(ordered_text)
            reference_start=bibliography_start(ordered_text,listed) if section_role!='references' else None
            pieces=[];offset=0;block_start=0;block_type='text';block_heading=False;block_caption=False;previous=None
            for line in lines:
                value=line['text'];line['gapBefore']=abs(previous['y']-line['y']) if previous and previous.get('y') is not None and line.get('y') is not None else 0
                line['allowGeneric']=not table
                line['currentRole']=section_role
                heading=None if offset in listed else heading_title(line)
                starts_references=offset==reference_start and (heading is None or heading_role(heading)!='references')
                if starts_references:heading=None
                caption=section_role!='references' and not starts_references and bool(re.match(r'^\s*(?:Fig(?:ure)?\.?|Table|Scheme)\s+[S\dIVX]',value,re.I))
                boundary=heading is not None or starts_references or caption or not value.strip() or (previous is not None and line['gapBefore']>max(22,line['size']*1.8))
                if boundary and offset>block_start:
                    blocks.append({'startOffset':block_start,'endOffset':offset,'sectionTitle':None if block_type=='caption' else section_title,'sectionRole':'other' if block_type=='caption' else section_role,'blockType':block_type,'startsSection':block_heading,'startsCaption':block_caption});block_start=offset;block_heading=False;block_caption=False
                if heading:
                    role=heading_role(heading)
                    section_role=section_role if role=='other' and section_role=='methods' and not re.fullmatch(r'summary|data availability|code availability|author contributions?|acknowledg(?:e)?ments?',heading,re.I) else role
                    section_title=heading;block_type='text';block_heading=True
                elif starts_references:
                    section_title=None;section_role='references';block_type='text';block_heading=True
                elif caption:block_type='caption';block_caption=True
                elif boundary and value.strip():block_type='text'
                pieces.append(value+'\n');mappings.append({'startOffset':offset,'endOffset':offset+len(value)+1,'rawStart':line['rawStart'],'rawEnd':line['rawEnd']});offset+=len(value)+1;previous=line
            text=''.join(pieces).rstrip('\n')
            if len(text)>block_start:blocks.append({'startOffset':block_start,'endOffset':len(text),'sectionTitle':None if block_type=='caption' else section_title,'sectionRole':'other' if block_type=='caption' else section_role,'blockType':block_type,'startsSection':block_heading,'startsCaption':block_caption})
            for caption,passage in tables:
                if not passage or len(passage)>12000:
                    continue
                start=len(text)+2
                text+='\n\n'+passage
                blocks.append({'startOffset':start,'endOffset':len(text),'sectionTitle':caption[:300],
                               'sectionRole':'other','blockType':'table','label':caption[:300]})
                mappings.append({'startOffset':start,'endOffset':len(text),'rawStart':0,'rawEnd':len(raw)})
            if any(block['blockType']=='table' for block in blocks):
                mode+=' + table_layout'
        # Nontext graphics may need OCR/visual review; a genuinely empty or
        # page-number-only sheet is blank, not a claim that OCR is necessary.
        status='indexed' if text.strip() else ('needs_ocr' if row['hasMarks'] else 'blank')
        if status=='needs_ocr':warnings.append('此页只有非文本内容，未执行 OCR；不能推断图中事实或数值')
        yield {'kind':'page','page':row['page'],'pageLabel':row['pageLabel'],'text':text,'rawText':raw,'status':status,'blocks':blocks,'rawMappings':mappings,
               'sectionTitle':next(iter({b.get('sectionTitle') for b in blocks}),None) if len({b.get('sectionTitle') for b in blocks})<=1 else None,
               'sectionRole':next(iter({b.get('sectionRole') for b in blocks}),'other') if len({b.get('sectionRole') for b in blocks})<=1 else 'other',
               'qualityWarnings':list(dict.fromkeys(warnings)),'readingOrder':mode,'removedMargins':removed,'readingNotes':notes,
               'citationAnchors':row.get('citationAnchors',[]),'readingHeadings':reading_headings(filtered),
               'offsetSemantics':'startOffset/endOffset address cleaned pageText; rawRanges are contributing raw lines or the physical page for table layout'}
