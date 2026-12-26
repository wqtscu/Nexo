"""Read-through table evidence for current and legacy PDF indexes. Never mutate indexed text."""
import io
import re

CAPTION = re.compile(r'(?im)^[ \t]*(?:table|表)[ \t]*([sS]?\d{1,3}[a-z]?)(?=[\s.:：|–—]|$)[.:：|–—]?[ \t]*')
NUMERIC = re.compile(r'\d+(?:\.\d+)?')
AREA = re.compile(r'([uμµmnpk]?A)\s*[/·]?\s*(c|m)?\s*m\s*(?:\^?\s*[-−]\s*2|⁻²)')
ROW_END = re.compile(r'(?im)^\s*(?:Fig(?:ure)?\.?\s+\d|https?://|©|doi:|[^\n]{0,12}creativecommons\.org)')


def captions(text):
    hits=list(CAPTION.finditer(text))
    for index, m in enumerate(hits):
        end=hits[index+1].start() if index+1<len(hits) else len(text)
        region=text[m.start():min(end,m.start()+6500)]
        footer=ROW_END.search(region)
        if footer:region=region[:footer.start()]
        lines=region.splitlines()
        if not lines:continue
        first=next((i for i,line in enumerate(lines[1:56],1)
                    if not re.match(r'^\s*\d+\.\d+\s+[A-Za-zµμ]',line) and len(NUMERIC.findall(line))>=3 and
                    (re.match(r'^\s*[+−-]?\d+\s+(?:[A-Za-z]+|\d)',line) or
                     len(re.findall(r'\d+\.\d+',line))>=2)),None)
        if first is None:continue
        # Retain exact offsets, line breaks, multi-level headers and row conditions together.
        yield {'number':m[1].upper(),'offset':m.start(),'text':region.rstrip(),
               'header':'\n'.join(lines[:first]),'truncated':len(region)>=6500}


def page_tables(body):
    # Some PDFs encode the same table in both a text and an accessibility layer.
    # Prefer a delimited caption over a reference in the running text.
    items={}
    for entry in captions(body):
        n=entry['number']
        prior=items.get(n)
        if not prior or (CAPTION.match(prior['header'])[0].rstrip()[-1].isalnum()
                         and not CAPTION.match(entry['header'])[0].rstrip()[-1].isalnum()):
            items[n]=entry
    return items.values()


def directory(db,revision):
    """Build a small jump list only on reader requests. Use physical pages."""
    rows=db.execute("SELECT page,text FROM revision_pages WHERE revision_id=? "
                    "AND (text LIKE '%table%' OR text LIKE '%表%') ORDER BY page LIMIT 500",(revision,))
    sections=[]
    for page,body in rows:
        for item in page_tables(body):
            sections.append({'title':item['header'].splitlines()[0].strip()[:88],'page':page})
            if len(sections)>=100:return sections
    return sections


def outline(entries):
    """Remove spurious numeric headings without losing numbered sub-sections."""
    seen=set()
    result=[]
    for entry in entries:
        title=' '.join(str(entry.get('title','')).split())
        k=(entry.get('page'),title)
        if not title or k in seen:continue
        if re.match(r'^\d',title) and (re.match(r'^\d{3,}\b',title)
                or re.match(r'^\d+(?:\.\d+)?\s*(?:[°%]|[a-zA-ZµμΩ]{1,3}(?:\b|\d))',title)
                or len(re.findall(r'(?<![.\d])\d+\.\d+',title))>=2):continue
        seen.add(k)
        result.append(entry)
    return result


def _micro_shape(font):
    """Distinguish an apparent Latin m from a two-stem glyph descending on the left.
    Geometry is a warning, never a certified Unicode mapping."""
    if font.get('/ToUnicode') or font.get('/Encoding')!='/WinAnsiEncoding':return False
    descriptor=font.get('/FontDescriptor')
    if not descriptor:return False
    embedded=descriptor.get_object().get('/FontFile3')
    if not embedded:return False
    from fontTools.cffLib import CFFFontSet
    from fontTools.pens.recordingPen import RecordingPen
    raw=embedded.get_object().get_data()
    if len(raw)>2_000_000:return False
    face=CFFFontSet()
    face.decompile(io.BytesIO(raw),None)
    top=face[0]
    if 'm' not in top.charset:return False
    pen=RecordingPen()
    top.CharStrings['m'].draw(pen)
    points=[xy for _,coords in pen.value for xy in coords if xy]
    if not points:return False
    left=min(x for x,y in points)
    width=max(x for x,y in points)-left
    height=max(y for x,y in points)
    if width<=0 or height<=0 or min(y for x,y in points)>-0.20*height:return False
    descending=[x for x,y in points if y<-0.12*height]
    return bool(descending and max(descending)<left+width*.44 and
                any(x>left+.60*width and y>.85*height for x,y in points))


def glyph_prefixes(pdf, page_no):
    """Use adjacency of text runs, not a whole-document replacement of m."""
    parts=[]
    cache={}
    def visit(text, cm, tm, font, size):
        if not text.strip():return
        parts.append((text,font,tm[5],size))
    pdf.pages[page_no-1].extract_text(visitor_text=visit)
    suspected=set()
    for i,(text,font,y,size) in enumerate(parts[:-1]):
        if text.strip()!='m' or not font:continue
        following,_,yn,_=parts[i+1]
        if abs(y-yn)>max(size*.45,1):continue
        m=re.match(r'\s*(mol|[AVFWJHKNSgm])',following)
        if not m:continue
        if id(font) not in cache:cache[id(font)]=_micro_shape(font)
        if cache[id(font)]:suspected.add(m[1])
    return suspected


def evidence(db,revision,path,page,request):
    """Bounded, caption-directed read. The caller verifies project, revision and file hash."""
    spec=request if isinstance(request,dict) else {}
    numbers={str(x).upper() for x in spec.get('numbers',[])[:8]}
    pages={x for x in spec.get('pages',[])[:8] if type(x) is int and x>0}
    terms={x.upper() for x in spec.get('terms',[])[:8] if isinstance(x,str) and x.isascii() and 2<=len(x)<=18}
    matches=[]
    rows=db.execute('SELECT page,text FROM revision_pages WHERE revision_id=? AND (?=1 OR page=?) ORDER BY page LIMIT 2000',
                    (revision,int(bool(numbers or terms or pages)),page))
    for n,body in rows:
        if pages and not (numbers or terms) and n not in pages:continue
        for item in page_tables(body or ''):
            if numbers and item['number'] not in numbers:continue
            is_term=any(re.search(r'\b'+re.escape(t)+r'\b',item['header'].upper()) for t in terms)
            if not numbers and (terms or pages) and not (n in pages or is_term or n==page and not pages):continue
            matches.append({**item,'page':n,'rank':(n in pages,is_term,n==page)})
    matches.sort(key=lambda x:x['rank'],reverse=True)
    result=[]
    reader=None
    prefix_cache={}
    for item in matches:
        if len(result)>=6:break
        if any(r['page']==item['page'] and r['number']==item['number'] for r in result):continue
        item.pop('rank')
        n=item['page']
        header=item['header']
        if re.search(r'(?<![a-zA-Z])m\s*(?:[AVFWJHKNS]|mol|g|m)',header):
            try:
                if not path:raise ValueError()
                if reader is None:
                    from pypdf import PdfReader
                    reader=PdfReader(path)
                if n not in prefix_cache:prefix_cache[n]=glyph_prefixes(reader,n)
                for symbol in sorted(prefix_cache[n]):
                    if re.search(r'(?<![A-Za-z])m\s*'+re.escape(symbol),header):
                        item.setdefault('uncertainPrefixes',[]).append(symbol)
            except Exception:
                item['glyphCheckUnavailable']=True
        item['areaUnits']=[m[1]+' '+(m[2] or '')+'m⁻²' for m in AREA.finditer(header)]
        result.append(item)
    return result

