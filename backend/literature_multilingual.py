"""Local, shared query/passage space for multilingual scientific literature."""
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'resources/retrieval/multilingual-e5-small.json'
SPACE = 'multilingual-e5-small/384'
MAX_TOKENS = 512


@lru_cache(maxsize=1)
def load(directory):
    if not directory or not os.path.isabs(directory):
        return None
    try:
        manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
        assets = {}
        for name, entry in manifest['files'].items():
            file = Path(directory) / name
            if file.stat().st_size != entry['bytes']:
                return None
            with file.open('rb') as stream:
                data = stream.read(entry['bytes'] + 1)
            if hashlib.sha256(data).hexdigest() != entry['sha256']:
                return None
            assets[name] = data
        # Official CPU wheels read this opt-out during import/initialization.
        os.environ['ORT_DISABLE_TELEMETRY'] = '1'
        import onnxruntime as ort
        import sentencepiece
        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        try:
            session = ort.InferenceSession(assets['model.onnx'], options, providers=['CPUExecutionProvider'])
            tokenizer = sentencepiece.SentencePieceProcessor(model_proto=assets['sentencepiece.model'])
        except Exception:
            # ORT's platform-specific native exceptions need not inherit RuntimeError.
            return None
        # The signature binds token IDs, prefixes, pooling and both weight files.
        return ('e5-mean-l2-v1|' + manifest['revision'], session, tokenizer)
    except (OSError, ValueError, KeyError, ImportError, RuntimeError):
        return None


def encode(texts, role):
    model = load(os.environ.get('NEXO_MULTILINGUAL_MODEL', ''))
    if model is None:
        return None
    signature, session, tokenizer = model
    if not texts:
        return signature, []
    try:
        return signature, _vectors(texts, role, session, tokenizer)
    except Exception:
        # The caller can still run sparse retrieval when native inference fails.
        return None


def _vectors(texts, role, session, tokenizer):
    import numpy as np
    tokens = {}
    vectors = [(None, None)] * len(texts)
    for index, text in enumerate(texts):
        if not text.strip():
            continue
        pieces = tokenizer.encode(role + ': ' + text[:5000], out_type=int)[:MAX_TOKENS - 2]
        # XLM-R's SentencePiece IDs have a one-place offset. Its BOS, PAD,
        # EOS and UNK tokens occupy IDs 0 through 3 in the exported model.
        tokens[index] = [0, *(piece + 1 if piece else 3 for piece in pieces), 2]
    ordered = sorted(tokens, key=lambda index: len(tokens[index]))
    start = 0
    while start < len(ordered):
        end = start + 1
        while end < len(ordered) and end - start < 12 and (end - start + 1) * len(tokens[ordered[end]]) <= 1024:
            end += 1
        batch = ordered[start:end]
        ids = np.full((len(batch), len(tokens[batch[-1]])), 1, dtype=np.int64)
        for row, index in enumerate(batch):
            ids[row, :len(tokens[index])] = tokens[index]
        mask = (ids != 1).astype(np.int64)
        hidden = session.run(['last_hidden_state'], {'input_ids':ids, 'attention_mask':mask,
                                                     'token_type_ids':np.zeros_like(ids)})[0]
        if hidden.shape != (*ids.shape, 384):
            raise ValueError('Invalid multilingual embedding shape')
        pooled = (hidden * mask[:, :, None].astype(np.float32)).sum(axis=1)
        norms = np.linalg.norm(pooled, axis=1)
        for row, index in enumerate(batch):
            if np.isfinite(norms[row]) and norms[row] > 0:
                vectors[index] = (SPACE, (pooled[row] / norms[row]).astype('<f4').tobytes())
        start = end
    return vectors
