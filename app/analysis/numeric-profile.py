"""Profile simple numeric CSVs before importing pandas in the sandbox.

Return None on the first unsupported case so pandas makes every inference
for that table. The actual calculation always uses pandas on the same bytes.
"""
import base64
import csv
import io
import math
import re
import statistics


_NUMBER = re.compile(r'-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,15})?')
_TIME = re.compile(r'(?:^|_)(?:day|date|ordinal|doy|time)(?:$|_)|日序|日期', re.I)
# Bound the cost of a speculative scan on the standard library path.
_MAX_ENCODED_BYTES = 2_800_000
_MAX_CELLS = 250_000


def numeric_profile(inputs):
    columns = inputs['columns']
    if (not columns or len(columns) > 200 or len(set(columns)) != len(columns)
            or len(inputs['data']) > _MAX_ENCODED_BYTES
            or any(not name.strip() or _TIME.search(name) for name in columns)):
        return None
    raw = base64.b64decode(inputs['data'])
    if b'"' in raw or b'\0' in raw:
        return None
    reader = csv.reader(io.StringIO(raw.decode('utf-8-sig'), newline=''))
    try:
        if next(reader, None) != columns:
            return None
        values = [[] for _ in columns]
        floating = [False] * len(columns)
        count = 0
        for count, row in enumerate(reader, 1):
            if len(row) != len(columns) or count * len(columns) > _MAX_CELLS:
                return None
            for i, cell in enumerate(row):
                if not _NUMBER.fullmatch(cell):
                    return None
                floating[i] |= '.' in cell
                values[i].append(float(cell))
    except csv.Error:
        # A field may exceed csv's size limit but be valid for pandas.
        return None
    if not count:
        return None
    fields = []
    for column, decimal in zip(values, floating):
        kind = 'float64' if decimal else 'int64'
        distinct = len(set(column))
        if inputs.get('checkScale') and distinct >= 5:
            nonzero = [abs(x) for x in column if x]
            if len(nonzero) >= 20:
                order = math.floor(math.log10(statistics.median(nonzero)))
                kind += f' (stored decimal order {order})'
        fields.append([kind, 0, distinct])
    return {'rows': count, 'layout': ['dtype', 'missing', 'distinctNonMissing'],
            'fields': fields, 'matches': [], 'zeroPadded': []}
