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


def loses_precision(frame, body):
    """Check simple whole-column conversions without evaluating any expressions.

    A result can be repeatable yet come from rounded inputs. Only recognize
    direct column references and literal scales. Derived columns, branches,
    unit conversions and arbitrary expressions still need scientific review.
    """
    import ast
    import numpy as np

    def column(node):
        if (isinstance(node, ast.Call) and not node.args and not node.keywords
                and isinstance(node.func, ast.Attribute) and node.func.attr == 'to_numpy'):
            node = node.func.value
        if isinstance(node, ast.Attribute):
            key = node.attr
        elif isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Constant):
            key = node.slice.value
        else:
            return None
        if isinstance(node.value, ast.Name) and node.value.id == 'df' and isinstance(key, str):
            return key

    def conversion(call):
        op = call.func
        if not isinstance(op, ast.Attribute):
            return None
        args = call.args
        if isinstance(op.value, ast.Name) and op.value.id == 'np':
            if op.attr not in ('rint', 'round', 'around') or not args:
                return None
            operand, args = args[0], args[1:]
        elif op.attr == 'round':
            operand = op.value
        else:
            return None
        if call.keywords:
            if args or len(call.keywords) != 1 or call.keywords[0].arg != 'decimals':
                return None
            args = [call.keywords[0].value]
        if args:
            if (op.attr == 'rint' or len(args) != 1 or not isinstance(args[0], ast.Constant)
                    or type(args[0].value) is not int or not 0 <= args[0].value <= 12):
                return None
            return column(operand), 10**args[0].value
        if isinstance(operand, ast.BinOp) and isinstance(operand.op, ast.Mult):
            for scale, values in ((operand.left, operand.right), (operand.right, operand.left)):
                if (isinstance(scale, ast.Constant) and type(scale.value) in (int, float)
                        and 1 <= scale.value <= 10**12 and int(scale.value) == scale.value):
                    return column(values), int(scale.value)
        return column(operand), 1

    # Stop at control flow or a possible mutation of the frame. Don't apply
    # the full-table test to a subset, an assertion or a branch not taken.
    seen = set()
    for statement in ast.parse(body).body:
        if not isinstance(statement, ast.Assign):
            break
        # The right-hand side still uses the old frame in df = df.assign(...).
        mutates = any(not isinstance(t, ast.Name) or t.id == 'df' for t in statement.targets)
        value = statement.value
        expressions = [value]
        if (isinstance(value, ast.Call) and isinstance(value.func, ast.Attribute)
                and value.func.attr == 'assign'):
            expressions = [kw.value for kw in value.keywords]
        for expr in expressions:
            if not isinstance(expr, ast.Call):
                continue
            if isinstance(expr.func, ast.Attribute) and expr.func.attr == 'astype':
                expr = expr.func.value
            if not isinstance(expr, ast.Call):
                continue
            item = conversion(expr)
            if not item or item in seen or item[0] not in frame:
                continue
            name, scale = item
            if frame[name].dtype.kind != 'f':
                continue
            seen.add(item)
            values = frame[name].to_numpy()
            valid = values[np.isfinite(values)]
            with np.errstate(over='ignore'):
                if not np.array_equal(np.rint(valid * scale) / scale, valid):
                    return True
        if mutates:
            break
    return False
