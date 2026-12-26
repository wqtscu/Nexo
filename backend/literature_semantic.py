"""On-device sentence retrieval. Each model revision and language has its own vector space."""
import base64
import binascii
import hashlib
from heapq import heappush, heapreplace
import json
import os
import re
import subprocess
import time
import literature_multilingual


def host():
    path = os.environ.get('NEXO_EMBEDDING_HOST', '')
    return path if os.path.isabs(path) and os.access(path, os.X_OK) and os.path.isfile(path) else None


def configured():
    return bool(os.environ.get('NEXO_MULTILINGUAL_MODEL') or host())


def unavailable_prefix():
    settings = [os.environ.get(name, '') for name in ('NEXO_MULTILINGUAL_MODEL','NEXO_EMBEDDING_HOST')]
    fingerprint = hashlib.sha256(json.dumps(settings).encode()).hexdigest()
    return 'unavailable|' + fingerprint + '|'


def encode(texts, role='passage'):
    multilingual = literature_multilingual.encode(texts, role)
    if multilingual is not None:
        return multilingual
    executable = host()
    if not executable:
        return None
    try:
        output = subprocess.run([executable, '--local-text-embeddings'], input=json.dumps(texts), capture_output=True,
                                text=True, timeout=25, check=True)
        packet = json.loads(output.stdout)
        signature = packet['encoder']
        if not packet.get('available') or not re.fullmatch(r'apple-sentence-v1\|(?:en|zh-Hans)/\d+/\d+(?:,(?:en|zh-Hans)/\d+/\d+)?', signature):
            return None
        spaces = set(signature.partition('|')[2].split(','))
        entries = packet['vectors']
        if not isinstance(entries, list) or len(entries) != len(texts):
            return None
        vectors = []
        for entry in entries:
            if entry is None:
                vectors.append((None, None))
                continue
            space = entry['space']
            if space not in spaces:
                return None
            dimension = int(space.rsplit('/', 1)[1])
            raw = base64.b64decode(entry['vector'], validate=True)
            if not 0 < dimension <= 4096 or len(raw) != 4 * dimension:
                return None
            vectors.append((space, raw))
        return signature, vectors
    except (OSError, subprocess.SubprocessError, KeyError, ValueError, TypeError, binascii.Error):
        return None


def maintain(db):
    initial = encode([])
    if initial is None:
        if configured():
            with db:
                db.execute('INSERT OR REPLACE INTO sentence_model VALUES(1,?)',
                           (unavailable_prefix() + str(int(time.time())),))
        return {'status': 'model_unavailable'}
    encoder, _ = initial
    with db:
        db.execute('INSERT OR REPLACE INTO sentence_model VALUES(1,?)', (encoder,))
    after = 0
    indexed = 0
    while True:
        rows = db.execute('''SELECT c.rowid,c.id,c.text FROM chunks c
            LEFT JOIN chunk_vectors v ON v.chunk_id=c.id AND v.encoder=?
            WHERE c.rowid>? AND v.chunk_id IS NULL ORDER BY c.rowid LIMIT 48''', (encoder, after)).fetchall()
        if not rows:
            return {'status': 'complete', 'indexed': indexed}
        batch = encode([r['text'][:5000] for r in rows])
        if batch is None or batch[0] != encoder or len(batch[1]) != len(rows):
            return {'status': 'model_unavailable', 'indexed': indexed}
        with db:
            db.executemany('INSERT OR REPLACE INTO chunk_vectors VALUES(?,?,?,?)',
                           ((r['id'], encoder, space, vector) for r, (space, vector) in zip(rows, batch[1])))
        indexed += len(rows)
        after = rows[-1]['rowid']


def rank(db, queries, scope, params, eligible, literal, limit):
    if not configured():
        return [], 'model_unavailable', False
    model = db.execute('SELECT encoder FROM sentence_model WHERE id=1').fetchone()
    if not model:
        return [], 'index_pending', False
    if not model[0]:
        return [], 'index_pending', False
    if model[0].startswith(unavailable_prefix()):
        last_attempt = model[0].rsplit('|', 1)[-1]
        if last_attempt.isdigit() and 0 <= time.time() - int(last_attempt) < 60:
            return [], 'model_unavailable', False
        return [], 'index_pending', False
    batch = encode(queries, 'query')
    if batch is None:
        return [], 'model_unavailable', False
    encoder = batch[0]
    if encoder != model[0] and not db.execute('SELECT 1 FROM chunk_vectors WHERE encoder=? LIMIT 1', (encoder,)).fetchone():
        return [], 'encoder_changed', False
    try:
        import numpy as np
    except (ImportError, OSError):
        return [], 'model_unavailable', False
    by_space = {}
    for space, vector in batch[1]:
        if vector is not None:
            by_space.setdefault(space, []).append(np.frombuffer(vector, dtype='<f4'))
    if not by_space:
        return [], 'language_unavailable', False
    matrices = {space: np.stack(vectors).T for space, vectors in by_space.items()}
    cursor = db.execute('SELECT c.id,c.revision_id,c.page,c.start_offset,c.end_offset,d.parser,'
                        'v.encoder,v.space,v.vector FROM chunks c LEFT JOIN chunk_vectors v ON v.chunk_id=c.id AND v.encoder=?'
                        + scope, (encoder, *params))
    best, pending, searched = [], False, False
    while rows := cursor.fetchmany(96):
        groups = {}
        for row in rows:
            if not eligible(row):
                continue
            if row['encoder'] is None:
                pending = True
                continue
            space, vector = row['space'], row['vector']
            if space not in matrices or not isinstance(vector, bytes) or len(vector) != 4 * matrices[space].shape[0]:
                continue
            groups.setdefault(space, []).append((row['id'], np.frombuffer(vector, dtype='<f4')))
        for space, vectors in groups.items():
            scores = (np.stack([v for _, v in vectors]) @ matrices[space]).max(axis=1)
            searched = True
            for (key, _), score in zip(vectors, scores):
                # The local Chinese encoder assigns high cosine even to unrelated short text.
                # Require lexical corroboration in this space before using it to reorder a hit.
                minimum = .72 if space == literature_multilingual.SPACE else .45
                if not np.isfinite(score) or score < minimum or space.startswith('zh-Hans/') and key not in literal:
                    continue
                hit = (float(score), key)
                if len(best) < limit:
                    heappush(best, hit)
                elif hit > best[0]:
                    heapreplace(best, hit)
    status = ('partial' if searched else 'index_pending') if pending else ('searched' if searched else 'no_supported_passages')
    return [key for _, key in sorted(best, reverse=True)], status, searched
