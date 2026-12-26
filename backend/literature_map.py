"""Collection map from local, traceable bibliographic evidence."""
from collections import Counter, defaultdict
from itertools import combinations
from math import ceil, cos, isfinite, log, pi, sin, sqrt
import json
import re
import unicodedata

from literature_attachment import bibliographic_text

STOP_WORDS = set("""the and for are was its our but can via per not how why who
there these their which while about into within using use from both between with were
other each under such than more have has this those that study paper journal results based approach
analysis available author introduction copyright rights reserved data method research article""".split())


def journal_key(name):
    return ' '.join(unicodedata.normalize('NFKC', name).casefold().split())


def metric_table(store):
    store.db.execute('''CREATE TABLE IF NOT EXISTS journal_impact_factors(
        journal TEXT NOT NULL, edition INTEGER NOT NULL, factor REAL NOT NULL, source TEXT NOT NULL,
        PRIMARY KEY(journal, edition))''')


def metrics(store):
    metric_table(store)
    values = {
        'nature communications': {'value': 18.1, 'edition': 2025, 'source': 'https://www.nature.com/ncomms/journal-impact'},
        'acs applied materials & interfaces': {'value': 7.9, 'edition': 2025, 'source': 'https://pubs.acs.org/journal-metrics'},
    }
    for row in store.db.execute('SELECT * FROM journal_impact_factors ORDER BY edition'):
        if row['edition'] >= values.get(row['journal'], {}).get('edition', 0):
            values[row['journal']] = {'value': row['factor'], 'edition': row['edition'], 'source': row['source']}
    return values


def set_metric(store, args):
    project_id = store.project(args.get('projectId'), active=True)['id']
    paper = store.db.execute('SELECT metadata_json FROM documents WHERE project_id=? AND id=?',
                             (project_id, args.get('documentId'))).fetchone()
    if not paper:
        raise ValueError('论文不属于当前文献集合')
    metadata = json.loads(paper['metadata_json'])
    journal = bibliographic_text(metadata.get('journal') or metadata.get('publicationTitle'))
    value, edition, source = (args.get(k) for k in ('value', 'edition', 'source'))
    if (not journal or type(value) not in (int, float) or not isfinite(value) or not 0 <= value <= 10000
            or type(edition) is not int or not 1997 <= edition <= 2100
            or not isinstance(source, str) or not 1 <= len(source.strip()) <= 300):
        raise ValueError('请选择有期刊名称的论文，并填写实际影响因子、JCR 版次年份和来源')
    metric_table(store)
    with store.db:
        store.db.execute('INSERT OR REPLACE INTO journal_impact_factors VALUES(?,?,?,?)',
                         (journal_key(journal), edition, value, source.strip()))
    return {'journal': journal, 'value': value, 'edition': edition, 'source': source.strip()}


def tokens(text):
    text = unicodedata.normalize('NFKC', text).casefold()
    english = (term for term in re.findall(r'[a-z][a-z0-9]{2,32}', text) if term not in STOP_WORDS)
    cjk = re.findall(r'[\u3400-\u9fff]{2,}', text)
    return Counter([*english, *(text[i:i+2] for text in cjk for i in range(len(text)-1))])


def topic_sample(store, row, metadata, title):
    abstract = bibliographic_text(metadata.get('abstract'))[:3200]
    if abstract:
        return title + '\n' + title + '\n' + abstract, 'abstract'
    if row['active_revision']:
        page = store.db.execute('SELECT substr(text,1,2600) AS excerpt FROM revision_pages WHERE revision_id=? AND page=1',
                                (row['active_revision'],)).fetchone()
        if page and page['excerpt']:
            return title + '\n' + title + '\n' + page['excerpt'], 'first_page'
    return title, 'title'


def content_edges(samples):
    postings = defaultdict(list)
    for paper_id, (text, _) in samples.items():
        terms = dict(tokens(text).most_common(360))
        for term, count in terms.items():
            postings[term].append((paper_id, count))
    weighted, lengths = {}, Counter()
    for term, papers in postings.items():
        inverse = 1 + log((1 + len(samples)) / (1 + len(papers)))
        entries = [(paper, (1 + log(count)) * inverse) for paper, count in papers]
        for paper, weight in entries:
            lengths[paper] += weight * weight
        if 1 < len(entries) <= min(140, max(2, ceil(len(samples) * .65))):
            weighted[term] = entries
    pairs = defaultdict(lambda: [0.0, []])
    for term, entries in weighted.items():
        for (a, wa), (b, wb) in combinations(entries, 2):
            key = tuple(sorted((a, b)))
            score = wa * wb
            pair = pairs[key]
            pair[0] += score
            pair[1].append((score, term))
    results = []
    for (a, b), (score, terms) in pairs.items():
        cosine = score / sqrt(lengths[a] * lengths[b])
        if len(terms) < 2 or cosine < .13:
            continue
        results.append({'from': a, 'to': b, 'kind': 'content', 'score': round(cosine, 3),
                        'terms': [term for _, term in sorted(terms, reverse=True)[:6]],
                        'basis': [samples[a][1], samples[b][1]]})
    results.sort(key=lambda edge: (-edge['score'], edge['from'], edge['to']))
    accepted, counts = [], Counter()
    for edge in results:
        a, b = edge['from'], edge['to']
        if counts[a] >= 5 or counts[b] >= 5:
            continue
        accepted.append(edge)
        counts[a] += 1
        counts[b] += 1
    return accepted


def layout(nodes, edges):
    """Place isolated points too, using deterministic repulsion and edge springs."""
    count = len(nodes)
    if not count:
        return
    if count > 180:
        columns = ceil(sqrt(count * 1.6))
        rows = ceil(count / columns)
        for index, node in enumerate(sorted(nodes, key=lambda n: (n.get('journal', ''), n.get('title', '')))):
            node.update(x=(index % columns + .5) / columns, y=(index // columns + .5) / rows)
        return
    points = []
    for index in range(count):
        angle = index * pi * (3 - sqrt(5))
        radius = .43 * sqrt((index + .5) / count)
        points.append([cos(angle) * radius, sin(angle) * radius])
    ids = {node['id']: i for i, node in enumerate(nodes)}
    links = [(ids[edge['from']], ids[edge['to']]) for edge in edges]
    spacing = min(.30, .95 / sqrt(count))
    velocity = [[0., 0.] for _ in points]
    for iteration in range(48):
        force = [[-.055 * x, -.055 * y] for x, y in points]
        for i, (x, y) in enumerate(points):
            for j in range(i + 1, count):
                dx, dy = x - points[j][0], y - points[j][1]
                dist = max(dx*dx + dy*dy, .001)
                scale = .014 * spacing**2 / dist
                force[i][0] += scale * dx
                force[i][1] += scale * dy
                force[j][0] -= scale * dx
                force[j][1] -= scale * dy
        for a, b in links:
            dx, dy = points[b][0] - points[a][0], points[b][1] - points[a][1]
            dist = max(.01, sqrt(dx*dx + dy*dy))
            scale = .045 * (dist - spacing) / dist
            force[a][0] += scale * dx
            force[a][1] += scale * dy
            force[b][0] -= scale * dx
            force[b][1] -= scale * dy
        cooling = 1 - .55 * iteration / 48
        for i, point in enumerate(points):
            for axis in range(2):
                velocity[i][axis] = .55 * velocity[i][axis] + max(-.05, min(.05, force[i][axis]))
                point[axis] = max(-.8, min(.8, point[axis] + cooling * velocity[i][axis]))
    for axis, key in enumerate(('x', 'y')):
        bound = max(.09, *(abs(point[axis]) for point in points))
        for node, point in zip(nodes, points):
            node[key] = round(.5 + .44 * point[axis] / bound, 5)


def paper_communities(keys, adjacency):
    """Deterministic local modularity moves on the collection's weighted edges."""
    label = {k:k for k in keys}
    degree = {k:sum(adjacency[k].values()) for k in keys}
    total = sum(degree.values()) or 1.0
    volumes = degree.copy()
    order = sorted(keys, key=lambda k:(-degree[k], k))
    for _ in range(20):
        changed = False
        for k in order:
            own = label[k]
            volumes[own] -= degree[k]
            weights = Counter()
            for peer,weight in adjacency[k].items():
                weights[label[peer]] += weight
            def gain(group):
                return weights[group] - degree[k] * volumes[group] / total
            best = max(sorted(weights), key=gain, default=own)
            if gain(best) <= gain(own) + 1e-9: best = own
            volumes[best] += degree[k]
            label[k] = best
            changed |= own != best
        if not changed: break
    groups = defaultdict(list)
    for k in sorted(keys): groups[label[k]].append(k)
    return sorted(groups.values(), key=lambda group:(-len(group),group[0]))


def collection_layout(nodes, edges):
    """Lay out each connected component separately; isolates occupy a quiet region."""
    by_id = {node['id']: node for node in nodes}
    neighbors = {key: set() for key in by_id}
    for edge in edges:
        a, b = edge['from'], edge['to']
        if a != b:
            neighbors[a].add(b)
            neighbors[b].add(a)
    remaining = set(by_id)
    components, isolates = [], []
    for key in sorted(by_id):
        by_id[key]['degree'] = len(neighbors[key])
        if key not in remaining:
            continue
        remaining.remove(key)
        if not neighbors[key]:
            isolates.append(key)
            continue
        group, queue = [], [key]
        while queue:
            current = queue.pop()
            group.append(current)
            for candidate in neighbors[current]:
                if candidate in remaining:
                    remaining.remove(candidate)
                    queue.append(candidate)
        components.append(sorted(group))
    components.sort(key=lambda group: (-len(group), group[0]))
    for n, group in enumerate(components):
        for key in group:
            by_id[key]['component'] = n
    adjacency = {key:Counter() for key in by_id}
    for edge in edges:
        a,b = edge['from'], edge['to']
        if a==b: continue
        weight = 3 if edge['kind']=='direct' else (1+log(1+edge.get('count',1)) if edge['kind']=='shared' else max(.1,edge.get('score',.2)))
        adjacency[a][b] += weight
        adjacency[b][a] += weight
    groups = [community for component in components for community in paper_communities(component,adjacency)]
    counts = Counter()
    words = {key:set(tokens(node.get('title',''))) for key,node in by_id.items()}
    for terms in words.values(): counts.update(terms)
    labels = {}
    for node in nodes:
        for word in re.findall(r'\b[A-Za-z][A-Za-z0-9]{2,32}\b', unicodedata.normalize('NFKC',node.get('title',''))):
            if any(c.isupper() for c in word[1:]):
                labels.setdefault(word.casefold(),word)
    clusters = []
    for i,group in enumerate(groups):
        common = Counter(term for key in group for term in words[key])
        terms = sorted((term for term,n in common.items() if n>=2),
                       key=lambda term:(-common[term]*log(1+len(nodes)/counts[term]),term))
        clusters.append({'id':i,'size':len(group),'label':' · '.join(labels.get(term,term) for term in terms[:2])})
        for key in group: by_id[key]['cluster']=i
    for key in isolates: by_id[key].update(component=-1,cluster=-1)
    for key,node in by_id.items():
        node['crossLinks']=sum(by_id[peer]['cluster']!=node['cluster'] for peer in neighbors[key])
    grouped_edges = defaultdict(list)
    for edge in edges:
        group = by_id[edge['from']]['cluster']
        if group==by_id[edge['to']]['cluster']: grouped_edges[group].append(edge)
    # Recursively split the canvas in proportion to component size.
    def place(groups, x, y, w, h):
        if len(groups) == 1:
            items = [by_id[k] for k in groups[0]]
            component = items[0]['cluster']
            if component == -1 or len(items) > 180:
                # Adjacent cells follow network traversal for large components.
                if component != -1:
                    from collections import deque
                    first = min(groups[0], key=lambda k: (-len(neighbors[k]), k))
                    queue, seen, items = deque([first]), {first}, []
                    while queue:
                        current = queue.popleft()
                        items.append(by_id[current])
                        for adjacent in sorted(k for k in neighbors[current]-seen if by_id[k]['cluster']==component):
                            seen.add(adjacent)
                            queue.append(adjacent)
                    items.extend(by_id[k] for k in groups[0] if k not in seen)
                cols = max(1, min(len(items), ceil(sqrt(len(items) * w / max(.01, h)))))
                rows = ceil(len(items) / cols)
                for n, item in enumerate(items):
                    item.update(x=((n % cols) + .5) / cols, y=((n // cols) + .5) / rows)
            else:
                layout(items, grouped_edges[component])
            for item in items:
                item['x'] = x + w * (.07 + .86 * item['x'])
                item['y'] = y + h * (.07 + .86 * item['y'])
            return
        total = sum(map(len, groups))
        subtotal, index = len(groups[0]), 1
        while index < len(groups)-1 and abs(2*(subtotal+len(groups[index]))-total) < abs(2*subtotal-total):
            subtotal += len(groups[index])
            index += 1
        share = subtotal / total
        if w >= h:
            place(groups[:index], x, y, w*share, h)
            place(groups[index:], x+w*share, y, w*(1-share), h)
        else:
            place(groups[:index], x, y, w, h*share)
            place(groups[index:], x, y+h*share, w, h*(1-share))
    if groups or isolates: place(groups + ([isolates] if isolates else []), 0., 0., 1., 1.)
    return {'connectedGroups':len(components),'clusters':clusters,'isolatedPapers':len(isolates)}


def assemble(report, samples, metric_values):
    nodes = report['nodes']
    related = content_edges(samples)
    edges = [dict(edge, kind=kind) for kind, group in [('direct', report['direct']), ('shared', report['shared']), ('content', related)] for edge in group]
    topology = collection_layout(nodes, edges)
    venues = {}
    node_venue = {}
    for node in nodes:
        name = node.get('journal')
        if not name:
            continue
        key = journal_key(name)
        node_venue[node['id']] = key
        metric = metric_values.get(key)
        if metric:
            node['impactFactor'] = metric
        venue = venues.setdefault(key, {'id': key, 'title': name, 'journal': name, 'paperCount': 0, 'year': 0})
        venue['paperCount'] += 1
        venue['year'] = max(venue['year'], node.get('year') or 0)
        if metric:
            venue['impactFactor'] = metric
    links = {}
    for edge in edges:
        a, b = node_venue.get(edge['from']), node_venue.get(edge['to'])
        if not a or not b or a == b:
            continue
        key = tuple(sorted((a, b)))
        match = links.setdefault(key, {'from': key[0], 'to': key[1], 'count': 0, 'evidence': []})
        match['count'] += 1
        if len(match['evidence']) < 10:
            match['evidence'].append({k: edge[k] for k in ('from', 'to', 'kind', 'terms') if k in edge})
    journals, journal_edges = list(venues.values()), list(links.values())
    layout(journals, journal_edges)
    return {**report, **topology, 'content': related, 'journals': journals, 'journalLinks': journal_edges}
