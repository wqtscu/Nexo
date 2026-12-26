"""Whole-library, local bibliographic statistics. No model-generated measures.

Main records are counted separately from SI. DOI duplicates share one paper;
records without a DOI remain separate (a similar title is not proof of identity).
"""
from collections import Counter, defaultdict
import csv
import io
import json
import re
from itertools import combinations
from literature_attachment import DOI, doi_key, bibliographic_text, text_key

FACETS = {'year', 'journal', 'author', 'affiliation', 'coverage'}
REFERENCE_LIMIT = 120

def document_filter(store, args, alias='d'):
    """Use the same paper groups as the chart, including duplicate/SI rules."""
    facet = args.get('facet')
    if not facet:
        return '', []
    if not isinstance(facet, dict) or facet.get('field') not in FACETS or not isinstance(facet.get('value'), str) or len(facet['value']) > 500:
        raise ValueError('文献统计筛选无效')
    field, value = facet['field'], facet['value']
    if field == 'coverage' and value not in ('fulltext', 'missing', 'indexed'):
        raise ValueError('全文状态筛选无效')
    _, groups, _, _ = paper_groups(store, args)
    selected = []
    for items in groups.values():
        row, meta = items[0]
        if field == 'year': matched = str(meta.get('year') or '') == value
        elif field == 'journal': matched = bibliographic_text(meta.get('journal') or meta.get('publicationTitle')) == value
        elif field in ('author', 'affiliation'):
            matched = value in names(meta, 'authors' if field == 'author' else 'affiliations')
        else:
            eligible = [r for r, _ in items if r['managed_path'] and (value != 'indexed' or r['status'] in ('indexed','partial'))]
            matched = not eligible if value == 'missing' else bool(eligible)
            if eligible: row = eligible[0]
        if matched: selected.append(row['id'])
    # One JSON parameter avoids SQLite's bind-variable limit on large libraries.
    return f' AND {alias}.id IN (SELECT value FROM json_each(?))', [json.dumps(selected)]

def paper_groups(store, args, *, document_ids=()):
    pid = store.project(args.get('projectId'))['id']
    where = 'd.project_id=? AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)'
    values = [pid]
    if document_ids:
        where += ' AND d.id IN (?,?)'
        values.extend(document_ids)
    if args.get('folder'):
        folder = str(args['folder'])[:1000]
        where += " AND EXISTS(SELECT 1 FROM json_each(d.metadata_json,'$.folders') f WHERE f.value=? OR f.value LIKE ? ESCAPE '\\')"
        values += [folder, folder.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'/%']
    rows = store.db.execute('SELECT d.id,d.title,d.metadata_json,d.managed_path,d.status,d.active_revision,d.parser FROM documents d WHERE '+where, values)
    groups, attachments, records = defaultdict(list), 0, 0
    for row in rows:
        meta = json.loads(row['metadata_json'])
        if meta.get('parentDocumentId'):
            attachments += 1
            continue
        records += 1
        doi = doi_key(meta.get('doi'))
        groups['doi:'+doi if doi else 'id:'+row['id']].append((row, meta))
    for items in groups.values():
        items.sort(key=lambda item:(-sum(bool(item[1].get(k)) for k in ('year','journal','authors','affiliations')),item[0]['id']))
    return pid, groups, attachments, records

def missing_full_text(store, args):
    _, groups, _, _ = paper_groups(store, args)
    return {'documentIds': sorted(items[0][0]['id'] for items in groups.values()
                                  if doi_key(items[0][1].get('doi')) and not any(row['managed_path'] for row, _ in items))}

def bibliography_pages(store, row):
    from literature_pdf import PARSER

    revision = row['active_revision']
    if not revision:
        return
    for page in store.db.execute('SELECT page,text FROM revision_pages WHERE revision_id=? ORDER BY page', (revision,)):
        spans = store.reference_ranges(revision, page['page'], legacy=row['parser'] != PARSER)
        if spans:
            yield page['page'], ''.join(page['text'][start:end] for start, end in spans)


def printed_dois(text, own_doi):
    for match in DOI.finditer(text):
        value = match[0].rstrip('.,;')
        while value.endswith(')') and value.count(')') > value.count('('):
            value = value[:-1]
        doi = doi_key(value)
        if doi and doi != own_doi and len(doi) <= 300:
            yield doi


def reference_pages(store, row, own_doi):
    pages = {}
    for page, text in bibliography_pages(store, row):
        for doi in printed_dois(text, own_doi):
            pages.setdefault(doi, page)
    return pages


# A printed volume and first page/article number can identify a work even when
# neither a title nor a DOI is printed (common in Wiley reference lists).
YEAR_FIRST = re.compile(r'\b(?P<year>(?:18|19|20)\d{2})\s*[,;]\s*(?P<vol>\d{1,4})(?:\s*\(\d+\))?\s*[,:]\s*(?P<loc>[A-Za-z]?\d+)\b')
YEAR_LAST = re.compile(r'\b(?P<vol>\d{1,4})(?:\s*\(\d+\))?\s*[:,]\s*(?P<loc>[A-Za-z]?\d(?:\s*\d){0,8})(?:\s*[−–—-]\s*[A-Za-z]?\d(?:\s*\d){0,8})?\s*\((?P<year>(?:18|19|20)\d{2})\)')
IMPRINT = re.compile(r'\|\s*\((?P<year>(?:18|19|20)\d{2})\)\s*(?P<vol>\d{1,4})\s*:\s*(?P<loc>[A-Za-z]?\d+)\b')
MARKER = re.compile(r'^[ \t]*(?:\[(\d{1,4})\]|\((\d{1,4})\)|(\d{1,4})\.|(\d{1,3})(?=[ \t]+[A-Z][a-z]))[ \t]+', re.M)
AFTER_REFERENCES = re.compile(r'^[ \t]*(?:acknowledg(?:e)?ments?|author contributions?|competing interests?|additional information|figure captions?|supplementary materials?(?: for\b.*)?|publisher[’\']s note)\s*[:.]?\s*$', re.M | re.I)


# Distinguish journals which share the last word (e.g. Nature Communications
# and Electrochemistry Communications). Unknown abbreviations stay literal.
JOURNAL_WORDS = {
    'nature':'nat','journal':'j','science':'sci','sciences':'sci','materials':'mater',
    'material':'mater','communications':'commun','computational':'comput',
    'chemistry':'chem','chemical':'chem','physical':'phys','physics':'phys',
    'letters':'lett','review':'rev','reviews':'rev','advanced':'adv','applied':'appl',
    'environmental':'environ','electrochemical':'electrochem','society':'soc'
}
JOURNAL_ABBREVS = set(JOURNAL_WORDS.values()) | {'proc','acad','int','electron','trans','res','technol','amer','am','physiol','mol','biol'}


def journal_words(name):
    return tuple(JOURNAL_WORDS.get(word,word) for word in re.findall(r'[a-z]+',name.casefold())
                 if word not in {'of','the','and'})


def publication(text, patterns):
    """Require the printed venue, year, volume and first locator."""
    for pattern in patterns:
        match = pattern.search(text)
        if match:
            prefix = re.split(r'[,;]',text[:match.start()])[-1].strip(' .|\t\n')
            # Titles end in a period. Periods inside journal abbreviations remain.
            for end in reversed(list(re.finditer(r'\b([^\W_]+)[)\]]?\.\s+',prefix))):
                if len(end[1])>2 and end[1].casefold() not in JOURNAL_ABBREVS:
                    prefix = prefix[end.end():]
                    break
            venue = journal_words(prefix)
            if 0<len(venue)<=8:
                return (match['year'], match['vol'], ''.join(match['loc'].lower().split()), venue)


def numbered_entries(text):
    # Ignore post-bibliography administrative text even if an older index
    # marks the rest of the page as references. Page numbers stay physical.
    text = AFTER_REFERENCES.split(text, maxsplit=1)[0]
    markers = list(MARKER.finditer(text))
    for i, mark in enumerate(markers):
        stop = markers[i+1].start() if i+1 < len(markers) else len(text)
        entry = text[mark.end():stop]
        number = next(n for n in mark.groups() if n)
        parts = re.split(r'(?:^|;\s*)([a-z])\)\s+', entry)
        if len(parts) == 1:
            yield number, entry[:2000].strip()
        else:
            if parts[0].strip():
                yield number, parts[0][:2000].strip()
            for letter, part in zip(parts[1::2],parts[2::2]):
                yield number+letter, part[:2000].strip()


def author_key(name):
    # Both 'Tarascon, J. M.' and 'J. M. Tarascon, ...' occur in the same collection.
    names = re.findall(r"[^\W\d_]+(?:[-’'][^\W\d_]+)*",name.split(',',1)[0],re.UNICODE)
    if not names or len(names[-1])<=1:
        return ''
    start = len(names)-1
    while start and names[start-1].lower() in {'de','del','der','van','von','da','dos','la','le'}:
        start -= 1
    return ' '.join(text_key(part) for part in names[start:])


def publication_key(author, coords):
    if author and coords:
        year, volume, first, venue = coords
        return (author,year,volume,first,venue)


def cited_title_keys(value):
    """Titles start after an author-list delimiter and end before the venue.

    Store only long complete title candidates; e.g. 'Erratum to: ...' or
    'Supplemental data for ...' must never imply citation of the base paper.
    """
    end = re.search(r'\b(?:18|19|20)\d{2}\b',value)
    if not end:
        return ()
    front = value[:end.start()] if end.start()>12 else value
    spans = re.split(r'(?<=[.,;])\s+',front)
    keys = []
    for start in range(1,len(spans)):
        if len(spans[start]) < 10:
            continue
        title = ''
        for part in spans[start:start+8]:
            title += text_key(part)
            if len(title) >= 38:
                keys.append(title)
    return keys


def read_collection_references(store, row, node, meta, graph):
    revision = row['active_revision']
    own = node['doi']
    authors = meta.get('authors')
    if revision and isinstance(authors,list) and authors and isinstance(authors[0],str) and meta.get('year'):
        front = store.db.execute('SELECT raw_text FROM revision_pages WHERE revision_id=? AND page=1', (revision,)).fetchone()
        for line in front['raw_text'].splitlines() if front else ():
            coord = publication(line,(IMPRINT,YEAR_FIRST))
            if coord and coord[0]==str(meta['year']):
                key = publication_key(author_key(authors[0]),coord)
                # The stamped venue must also agree with this paper's metadata.
                venue = journal_words(bibliographic_text(meta.get('journal') or meta.get('publicationTitle')))
                if key and venue == key[-1]:
                    graph['ownPrint'][key].add(node['id'])
    for page, text in bibliography_pages(store,row):
        text = AFTER_REFERENCES.split(text,maxsplit=1)[0]
        for doi in printed_dois(text, own):
            graph['doi'][doi].setdefault(node['id'],page)
        for number, entry in numbered_entries(text):
            author = author_key(entry)
            coords = publication(entry,(YEAR_LAST,YEAR_FIRST))
            key = publication_key(author,coords)
            proof = (page,number)
            if key:
                graph['coverage'].add(node['id'])
                graph['print'][key].setdefault(node['id'],proof)
                entry_dois = set(printed_dois(entry,own))
                if len(entry_dois)==1:
                    graph['aliases'][key].update(entry_dois)
            for title in cited_title_keys(entry):
                targets = graph['titles'].get(title)
                if targets and len(targets)==1:
                    target,year,first_author,target_doi = targets[0]
                    if target != node['id'] and (not year or year in entry) and (not first_author or first_author==author):
                        printed = set(printed_dois(entry,own))
                        if target_doi and printed and printed != {target_doi}:
                            continue
                        graph['titleEdges'].setdefault((node['id'],target),proof)
                        graph['coverage'].add(node['id'])


def paper_references(store, args):
    project = store.project(args.get('projectId'))
    pid = project['id']
    row = store.db.execute("""SELECT d.* FROM documents d WHERE d.id=? AND d.project_id=?
        AND json_extract(d.metadata_json,'$.parentDocumentId') IS NULL
        AND EXISTS(SELECT 1 FROM sources s WHERE s.document_id=d.id)""", (str(args.get('documentId')),pid)).fetchone()
    if not row:
        raise ValueError('中心论文不属于当前文献集合')
    doi = doi_key(json.loads(row['metadata_json']).get('doi'))
    pages = reference_pages(store, row, doi)
    return {'projectId':pid, 'documentId':row['id'], 'doi':doi, 'archived':bool(project['archivedAt']),
            'localCount':len(pages), 'indexRevision':row['active_revision'] or '',
            'references':[{'doi':key,'page':pages[key]} for key in list(pages)[:REFERENCE_LIMIT]]}


def reference_matches(store, args):
    values = args.get('dois')
    if not isinstance(values, list) or len(values) > REFERENCE_LIMIT * 2:
        raise ValueError('参考 DOI 数量超限')
    keys = {doi_key(value) for value in values if isinstance(value, str) and len(value) <= 300}
    pid, groups, _, _ = paper_groups(store, {'projectId':args.get('projectId')})
    items = []
    for doi in sorted(keys - {''}):
        candidates = groups.get('doi:'+doi)
        if candidates:
            row, _ = next(((r,m) for r,m in candidates if r['active_revision']), candidates[0])
            items.append({'doi':doi,'documentId':row['id'],'title':bibliographic_text(row['title']),
                          'hasFullText':bool(row['managed_path'])})
    return {'projectId':pid,'items':items}


def paper_relations(store, args, *, full=False):
    pins = args.get('pinnedPair')
    if pins is not None and (
        not isinstance(pins, dict) or len(pins) != 2 or
        any(not isinstance(key, str) or not key.strip() or len(key) > 160 or
            not isinstance(revision, str) or len(revision) > 160 for key, revision in pins.items())
    ):
        raise ValueError('请选择两篇论文并提供其索引版本')
    pid, groups, _, _ = paper_groups(store, args, document_ids=tuple(pins or ()))
    if pins is not None and len(groups) != 2:
        raise ValueError('两篇论文须是当前文献集合中不同的题录')
    ordered = sorted(groups.items(), key=lambda group: (
        not any(row['active_revision'] for row, _ in group[1]),
        group[1][0][0]['title'].casefold(), group[0]))
    nodes, revisions, read_rows = [], {}, []
    refs = {'doi':defaultdict(dict),'print':defaultdict(dict),'aliases':defaultdict(set),
            'ownPrint':defaultdict(set),'titles':defaultdict(list),'titleEdges':{},'coverage':set()}
    samples = {}
    if full:
        from literature_map import topic_sample
    for key, items in (ordered if full else ordered[:120]):
        row, meta = next(((r,m) for r,m in items if r['active_revision']), items[0])
        revision = row['active_revision'] or ''
        if pins is not None and pins[row['id']] != revision:
            raise ValueError('论文索引版本已变化，请在 Nexo 刷新关系图后重新复制任务')
        node = {'id': row['id'], 'title': bibliographic_text(row['title']),
                'doi': doi_key(meta.get('doi')), 'hasFullText': bool(row['managed_path']),
                'indexRevision': revision}
        if full:
            journal = bibliographic_text(meta.get('journal') or meta.get('publicationTitle'))
            year = str(meta.get('year') or '')
            node.update(journal=journal, year=int(year) if re.fullmatch(r'[12]\d{3}', year) else 0)
            samples[node['id']] = topic_sample(store, row, meta, node['title'])
        nodes.append(node)
        revisions[row['id']] = revision
        read_rows.append((row,node,meta))
        title_key = text_key(node['title'])
        if len(title_key)>=38:
            authors = meta.get('authors') or []
            first_author = author_key(authors[0]) if isinstance(authors,list) and authors and isinstance(authors[0],str) else ''
            refs['titles'][title_key].append((node['id'],str(meta.get('year') or ''),first_author,node['doi']))
    for row,node,meta in read_rows:
        read_collection_references(store,row,node,meta,refs)
    by_doi = {node['doi']: node['id'] for node in nodes if node['doi']}
    by_id = {node['id']:node for node in nodes}
    direct, shared, printed_numbers = {}, defaultdict(list), {}
    for key, citing in refs['print'].items():
        aliases = refs['aliases'][key]
        if len(aliases)==1:
            doi = next(iter(aliases))
            for source,(page,number) in citing.items():
                if source not in refs['doi'][doi]:
                    refs['doi'][doi][source]=page
                    printed_numbers[doi,source]=number
    for doi, citing in sorted(refs['doi'].items()):
        target = by_doi.get(doi)
        if target:
            for source,page in citing.items():
                if source != target:
                    direct[source,target] = {'doi':doi,'fromPage':page,'fromRevision':revisions[source]}
                    if (doi,source) in printed_numbers:
                        direct[source,target]['fromNumber']=printed_numbers[doi,source]
        for left, right in combinations(sorted(citing), 2):
            ref={'doi':doi,'fromPage':citing[left],'toPage':citing[right],
                 'fromRevision':revisions[left],'toRevision':revisions[right]}
            for side,source in [('from',left),('to',right)]:
                if (doi,source) in printed_numbers:
                    ref[side+'Number']=printed_numbers[doi,source]
            shared[left,right].append(ref)
    for key,citing in sorted(refs['print'].items()):
        targets = refs['ownPrint'].get(key, ())
        if len(targets)==1:
            target = next(iter(targets))
            aliases = refs['aliases'][key]
            if len(aliases)>1 or (aliases and by_id[target]['doi'] and by_id[target]['doi'] not in aliases):
                continue
            for source,proof in citing.items():
                if source != target:
                    refs['titleEdges'].setdefault((source,target),proof)
        if refs['aliases'][key]:
            continue
        author,year,vol,first,_ = key
        label = f'{author.title()} ({year}) · {vol}, {first}'
        for left,right in combinations(sorted(citing),2):
            left_page,left_no = citing[left]
            right_page,right_no = citing[right]
            shared[left,right].append({'label':label,'fromPage':left_page,'fromNumber':left_no,'fromRevision':revisions[left],
                                       'toPage':right_page,'toNumber':right_no,'toRevision':revisions[right]})
    for (source,target),(page,number) in refs['titleEdges'].items():
        direct.setdefault((source,target),{'label':by_id[target]['title'],'fromPage':page,'fromNumber':number,'fromRevision':revisions[source]})
    cited = [{'from':a,'to':b,'references':[ref]} for (a,b),ref in sorted(direct.items())]
    shared_edges = [{'from':left,'to':right,'count':len(refs),'references':refs[:20]}
                    for (left,right),refs in shared.items()]
    shared_edges.sort(key=lambda edge:(-edge['count'],edge['from'],edge['to']))
    covered = refs['coverage'] | {source for citing in refs['doi'].values() for source in citing}
    report = {'projectId':pid,'nodes':nodes,'direct':cited,'shared':shared_edges[:600],
            'totalPapers':len(groups),'referenceCoverage':len(covered),'totalSharedPairs':len(shared_edges)}
    if not full:
        return report
    from literature_map import assemble, metrics
    return assemble(report, samples, metrics(store))

def names(meta, key):
    values = meta.get(key) or []
    if not isinstance(values, list): values = [values]
    return {bibliographic_text(n) for n in values if isinstance(n, str) and bibliographic_text(n)}

def analytics(store, args):
    pid, groups, attachments, records = paper_groups(store, args)
    years, journals, authors, institutions = (Counter() for _ in range(4))
    fulltext = indexed = doi_count = missing_year = missing_journal = 0
    for items in groups.values():
        row, meta = items[0]
        fulltext += any(r['managed_path'] for r, _ in items)
        indexed += any(r['managed_path'] and r['status'] in ('indexed','partial') for r, _ in items)
        doi_count += bool(doi_key(meta.get('doi')))
        year = str(meta.get('year') or '')
        if re.fullmatch(r'(1[5-9]\d{2}|2\d{3})', year): years[year] += 1
        else: missing_year += 1
        journal = bibliographic_text(meta.get('journal') or meta.get('publicationTitle') or '')
        if journal: journals[journal] += 1
        else: missing_journal += 1
        for key, counter in [('authors',authors),('affiliations',institutions)]:
            counter.update(names(meta,key))
    total = len(groups)
    def bins(counter, field, chronological=False):
        ordered = sorted(counter.items()) if chronological else sorted(counter.items(),key=lambda item:(-item[1],item[0].casefold()))
        return [{'label':label,'count':count,'field':field,'value':label} for label,count in ordered]
    result = {'projectId':pid,'scope':'entire_collection','folder':args.get('folder') or '',
        'paperCount':total,'recordCount':records,'duplicateRecords':records-total,'attachmentCount':attachments,
        'fullTextCount':fulltext,'indexedCount':indexed,'missingFullTextCount':total-fulltext,
        'doiCount':doi_count,'missingYearCount':missing_year,'missingJournalCount':missing_journal,
        'years':bins(years,'year',True),'journals':bins(journals,'journal'),
        'authors':bins(authors,'author'),'institutions':bins(institutions,'affiliation'),
        'method':'基于整个集合的本地题录；相同 DOI 合并统计与筛选，无 DOI 条目单独计数；SI 单列。作者与机构每篇只计一次，合计可超过论文数。缺失元数据不推测，不代表引文量或研究质量。'}
    if args.get('exportCSV'):
        output = io.StringIO(newline='')
        writer = csv.writer(output)
        writer.writerow(['维度','名称','论文数'])
        def safe(value):
            text = str(value)
            return "'"+text if text.lstrip().startswith(('=','+','-','@','\t','\r')) else text
        for kind, key in [('年份','years'),('期刊','journals'),('作者','authors'),('机构','institutions')]:
            for item in result[key]: writer.writerow([kind,safe(item['label']),item['count']])
        for label,value in [('论文',total),('题录',records),('SI附件',attachments),('重复题录',records-total),('已有全文',fulltext),('可检索全文',indexed),('缺少年份',missing_year),('缺少期刊',missing_journal)]:
            writer.writerow(['汇总',label,value])
        result['csv'] = '\ufeff'+output.getvalue()
    return result
