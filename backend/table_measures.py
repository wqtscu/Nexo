"""Evaluate bounded, declarative measurements on one byte-verified delimited file."""
import csv
import hashlib
import io
import math
import operator
import statistics
from decimal import Decimal
from pathlib import Path

from table_io import absent, number, table_delimiter, text_encoding

TESTS = {'=': operator.eq, '!=': operator.ne, '>': operator.gt, '>=': operator.ge,
         '<': operator.lt, '<=': operator.le}
REDUCE = {'min': min, 'max': max, 'sum': math.fsum, 'mean': statistics.fmean,
          'median': statistics.median, 'stdev': statistics.stdev, 'pstdev': statistics.pstdev}


def require(valid):
    if not valid:
        raise ValueError('请核对列、筛选条件、有效观测数和统计口径。')


def condition(rule, index):
    require(isinstance(rule, list) and len(rule) == 3)
    column, op, target = rule
    i = index[column]
    if op in ('missing', 'present'):
        require(target is None)
        return lambda row: absent(row[i]) == (op == 'missing')
    compare = TESTS[op]
    if isinstance(target, dict):
        require(set(target) == {'column'})
        k = index[target['column']]

        def compare_columns(row):
            if absent(row[i]) or absent(row[k]):
                return False
            x, y = number(row[i]), number(row[k])
            require(x is not None and y is not None)
            return compare(x, y)
        return compare_columns
    if isinstance(target, str):
        require(op in ('=', '!=') and len(target) <= 128 and not absent(target))
        return lambda row: not absent(row[i]) and compare(row[i].strip(), target)
    require(type(target) in (int, float) and math.isfinite(target))

    def compare_number(row):
        if absent(row[i]):
            return False
        x = number(row[i])
        require(x is not None)
        return compare(x, target)
    return compare_number


def measure(rows, index, metric, nested=False):
    require(isinstance(metric, dict))
    if metric.get('op') in ('difference', 'ratio', 'percent', 'per_mille', 'percent_change'):
        require(not nested and set(metric) == {'key', 'op', 'left', 'right'})
        terms = {}
        for name in ('left', 'right'):
            sub = metric[name]
            value, trace = measure(rows, index, sub, nested=True)
            terms[name] = {**sub, **trace, 'value': value}
        a, b = terms['left']['value'], terms['right']['value']
        if metric['op'] == 'difference':
            return a - b, terms
        require(b != 0)
        if metric['op'] == 'percent_change':
            return (a - b) / b * 100, terms
        return a / b * {'ratio': 1, 'percent': 100, 'per_mille': 1000}[metric['op']], terms
    op = metric['op']
    if op == 'nearest_rank':
        require(set(metric) <= {'key', 'op', 'column', 'p', 'where', 'any'})
        require(type(metric.get('p')) in (int, float) and 0 < metric['p'] <= 1)
    else:
        require(set(metric) <= {'key', 'op', 'column', 'columns', 'where', 'any', 'by', 'tie'})
    rules = metric.get('where', [])
    require(isinstance(rules, list) and len(rules) <= 12)
    checks = [condition(rule, index) for rule in rules]
    some = metric.get('any', [])
    require(isinstance(some, list) and len(some) <= 12)
    options = [condition(rule, index) for rule in some]
    selected = [(j, row) for j, row in enumerate(rows, 1)
                if all(test(row) for test in checks) and (not options or any(test(row) for test in options))]
    audit = {'matched': len(selected)}
    if op in ('slope', 'intercept', 'paired_count'):
        require(set(metric) <= {'key', 'op', 'columns', 'where', 'any'})
        columns = metric['columns']
        require(isinstance(columns, list) and len(columns) == 2 and columns[0] != columns[1])
        a, b = (index[name] for name in columns)
        pairs = [(number(r[a]), number(r[b])) for _, r in selected if not absent(r[a]) and not absent(r[b])]
        require(all(x is not None and y is not None for x, y in pairs))
        audit['valid'] = len(pairs)
        if op == 'paired_count':
            return len(pairs), audit
        require(len(pairs) >= 2)
        x_mean, y_mean = (statistics.fmean(seq) for seq in zip(*pairs))
        xx = math.fsum((x - x_mean) ** 2 for x, _ in pairs)
        require(xx > 0 and math.isfinite(xx))
        slope = math.fsum((x - x_mean) * (y - y_mean) for x, y in pairs) / xx
        return (slope if op == 'slope' else y_mean - slope * x_mean), audit
    if op in ('unique_count', 'duplicates'):
        columns = metric['columns']
        require(isinstance(columns, list) and 1 <= len(columns) <= len(index) and len(set(columns)) == len(columns))
        ids = [index[c] for c in columns]
        # Parse whole numeric columns consistently. Keep mixed categories as text.
        numeric = {i for i in ids if all(absent(r[i]) or number(r[i]) is not None for _, r in selected)}
        def identity(r):
            return tuple(None if absent(r[i]) else number(r[i]) if i in numeric else r[i] for i in ids)
        unique = len({identity(row) for _, row in selected})
        return (unique if op == 'unique_count' else len(selected) - unique), audit
    if op == 'count':
        require(not metric.get('column'))
        return len(selected), audit
    i = index[metric['column']]
    valid = [(j, row) for j, row in selected if not absent(row[i])]
    audit['valid'] = len(valid)
    if op == 'missing':
        return len(selected) - len(valid), audit
    if op == 'distinct':
        return len({r[i].strip() for _, r in valid}), audit
    require(valid)
    pairs = [(number(row[i]), j, row) for j, row in valid]
    require(all(x is not None for x, _, _ in pairs))
    if op == 'nearest_rank':
        # Decimal prevents ceil(0.07 * 100) from jumping to the eighth item.
        rank = math.ceil(Decimal(str(metric['p'])) * len(pairs))
        x, j, _ = sorted(pairs, key=lambda entry: entry[0])[rank - 1]
        audit.update(record=j, rank=rank)
        return x, audit
    if op in ('max_change', 'max_decrease', 'mean_abs_change'):
        # Preserve file order. Never make two observations adjacent across a gap.
        require(set(metric) <= {'key', 'op', 'column'} and len(pairs) == len(rows) >= 2)
        changes = [pairs[k][0] - pairs[k-1][0] for k in range(1, len(pairs))]
        if op == 'mean_abs_change':
            return statistics.fmean(map(abs, changes)), audit
        peak = max(changes) if op == 'max_change' else min(changes)
        require(peak >= 0 if op == 'max_change' else peak <= 0)
        audit.update(record=changes.index(peak) + 2, ties=changes.count(peak))
        return abs(peak), audit
    if op in ('argmin', 'argmax', 'min', 'max', 'first', 'last'):
        if op in ('first', 'last'):
            x, j, witness = pairs[0 if op == 'first' else -1]
        else:
            best = (min if op.endswith('min') else max)(x for x, _, _ in pairs)
            tied = [p for p in pairs if p[0] == best]
            audit['ties'] = len(tied)
            if metric.get('tie'):
                tie = index[metric['tie']]
                require(all(number(p[2][tie]) is not None for p in tied))
                tied.sort(key=lambda p: number(p[2][tie]))
            x, j, witness = tied[0]
        audit['record'] = j
        if op in ('argmin', 'argmax'):
            x = j if metric['by'] == '$record' else number(witness[index[metric['by']]])
            require(x is not None)
        return x, audit
    return REDUCE[op]([p[0] for p in pairs]), audit


def prepare(rows, index, derived, grouping):
    """Optional row arithmetic followed by one explicit grouping stage."""
    steps = []
    require(isinstance(derived, list) and len(derived) <= 6)
    for field in derived:
        require(set(field) == {'key', 'op', 'columns'})
        key, op, names = field['key'], field['op'], field['columns']
        require(key not in index and 1 <= len(key) <= 64 and 2 <= len(names) <= 20)
        ids = [index[n] for n in names]
        require(op in ('sum', 'mean') or (len(names) == 2 and op in ('difference', 'ratio', 'percent')))
        for row in rows:
            if any(absent(row[i]) for i in ids):
                row.append('')
                continue
            values = [number(row[i]) for i in ids]
            require(None not in values)
            if op == 'sum':
                x = math.fsum(values)
            elif op == 'mean':
                x = statistics.fmean(values)
            elif op == 'difference':
                x = values[0] - values[1]
            else:
                require(values[1] != 0)
                x = values[0] / values[1] * (100 if op == 'percent' else 1)
            require(math.isfinite(x))
            row.append(str(x))
        index[key] = len(index)
        steps.append(key + ' = ' + op + '(' + ', '.join(names) + ')')
    if grouping is None:
        return rows, index, steps
    require(set(grouping) in ({'by', 'metrics'}, {'by', 'metrics', 'complete'}))
    by, metrics = grouping['by'], grouping['metrics']
    require(isinstance(by, list) and 1 <= len(by) <= 6 and isinstance(metrics, list) and 1 <= len(metrics) <= 8)
    slots = [index[c] for c in by]
    buckets = {}
    for row in rows:
        label = tuple(row[k] for k in slots)
        require(not any(absent(v) for v in label))
        buckets.setdefault(label, []).append(row)
    require(len(buckets) <= 30000)
    result = []
    names = by + [m['key'] for m in metrics]
    require(len(names) == len(set(names)))
    steps.append('group_by(' + ', '.join(by) + ') · ' + str(len(buckets)))
    for metric in metrics:
        require(set(metric) <= {'key', 'op', 'column'} and metric['op'] in ('count','distinct','missing','mean','sum','min','max','median'))
        steps.append(metric['key'] + ' = ' + metric['op'] + '(' + metric.get('column', '*') + ')')
    complete = grouping.get('complete')
    if complete is not None:
        require(isinstance(complete, list) and len(complete) == 3)
        column, low, high = complete
        require(type(low) is int and type(high) is int and 0 <= high - low <= 100000)
        slot = index[column]
        steps.append(f'complete({column}, {low}…{high})')
    for label, group in buckets.items():
        if complete is not None:
            if len(group) != high - low + 1:
                continue
            sequence = {number(row[slot]) for row in group}
            if len(sequence) != len(group) or not all(
                    v is not None and v.is_integer() and low <= v <= high for v in sequence):
                continue
        result.append(list(label) + [str(measure(group, index, m)[0]) for m in metrics])
    if complete is not None:
        steps[-1] += ' · ' + str(len(result))
    return result, {k: i for i, k in enumerate(names)}, steps


def evaluate(path, expected_digest, metrics, derived=None, grouping=None):
    file = Path(path)
    require(file.suffix.lower() in ('.csv', '.tsv') and file.stat().st_size <= 16 * 1024 ** 2)
    require(isinstance(metrics, list) and 1 <= len(metrics) <= 12)
    raw = file.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected_digest)
    text = raw.decode(text_encoding(raw))
    delimiter = table_delimiter(text, file.suffix.lower())
    reader = csv.reader(io.StringIO(text, newline=''), delimiter=delimiter, strict=True)
    nonempty = (row for row in reader if any(cell.strip() for cell in row))
    header = next(nonempty, [])
    index = {key: i for i, key in enumerate(header)}
    require(1 <= len(header) == len(index) <= 100 and all(key.strip() for key in header))
    rows = []
    for row in nonempty:
        require(len(row) == len(header) and (len(rows) + 1) * len(header) <= 2_000_000 and len(rows) < 250_000)
        rows.append(row)
    require(rows)
    original, columns = rows, index
    rows, index, steps = prepare(rows, index, derived or [], grouping)
    values = {}
    proof = []
    for metric in metrics:
        key = metric['key']
        require(isinstance(key, str) and 1 <= len(key) <= 64 and key not in values)
        if 'source' in metric:
            require(grouping is not None and metric['source'] == 'rows')
            request = {k: v for k, v in metric.items() if k != 'source'}
            value, audit = measure(original, columns, request)
        else:
            value, audit = measure(rows, index, metric)
        require(math.isfinite(value) and abs(value) <= 2 ** 53 - 1)
        values[key] = value
        proof.append({**metric, **audit})
    return {'rows': len(original), 'sha256': expected_digest, 'values': values, 'metrics': proof, 'steps': steps, 'grouped': grouping is not None}
