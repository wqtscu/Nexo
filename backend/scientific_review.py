"""Read-only comparisons and single-predictor validation over one verified CSV."""
from array import array
from bisect import bisect_right
import csv
from datetime import datetime, timedelta, timezone
from decimal import Context, Decimal, Inexact
from fractions import Fraction
import hashlib
import io
from itertools import groupby, zip_longest
import json
import math
import operator
from pathlib import Path
import re

import table_io


_MAX_BYTES = 32 * 1024 ** 2
_MAX_ROWS = 1_000_000
_MAX_CELLS = 8_000_000
_COMPARE = dict(eq=operator.eq, ne=operator.ne, lt=operator.lt, lte=operator.le,
                gt=operator.gt, gte=operator.ge)
_DECIMAL = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?')
_ISO = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}'
                  r'(?::[0-9]{2}(?:\.[0-9]{1,6})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})?)?')


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _shape(obj, required, optional=()):
    _require(type(obj) is dict and set(required) <= obj.keys() <= set(required).union(optional),
             '分析计划缺少必要字段或含未支持字段')


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _label(value):
    return (type(value) is str and 0 < len(value) <= 128 and value == value.strip()
            and value.isprintable())


def _values(values, lower, upper):
    _require(type(values) is list and lower <= len(values) <= upper, '分组值数量无效')
    numeric = all(_number(v) for v in values)
    _require(numeric or all(_label(v) and not table_io.absent(v) for v in values),
             '分组须使用同一种类型的非空类别或有限数值')
    _require(len(set(values)) == len(values), '分组值不能重复')
    return numeric


def _columns(plan, header):
    """Compile the closed plan into column indexes and typed comparison operations."""
    required = dict(stratified=['group', 'strata'], holdout=['x', 'split'],
                    coincidence=['unit', 'period', 'occasion', 'threshold', 'high', 'minimumUnits'],
                    paired=['unit', 'period', 'condition', 'values'])
    _require(type(plan) is dict and type(plan.get('method')) is str and plan['method'] in required,
             '不支持的分析方法')
    method = plan['method']
    _shape(plan, ['method', 'y'] + required[method], ['filters', 'unit'])
    indexes = {name: i for i, name in enumerate(header)}

    def column(name):
        _require(_label(name) and name in indexes, '所选字段不属于该表或列名无效')
        return indexes[name]

    col = {'y': column(plan['y'])}
    if 'unit' in plan:
        col['unit'] = column(plan['unit'])
        _require(col['unit'] != col['y'], '响应列不能用作实验单元标识')
    filters = plan.get('filters', [])
    _require(type(filters) is list and len(filters) <= 8, '最多接受 8 个筛选条件')
    checks = []
    for item in filters:
        _shape(item, ['column', 'op', 'value'])
        i, op, value = column(item['column']), item['op'], item['value']
        _require(type(op) is str and op in _COMPARE, '未知筛选操作')
        numeric = _number(value)
        _require(numeric or (op in ('eq', 'ne') and _label(value) and not table_io.absent(value)),
                 '筛选值类型无效')
        _require(method != 'holdout' or i != col['y'], '留出验证不得按响应值筛选样本')
        checks.append((i, _COMPARE[op], value, numeric))
    if method in ('coincidence', 'paired'):
        dimension = 'occasion' if method == 'coincidence' else 'condition'
        col['period'] = column(plan['period'])
        col[dimension] = column(plan[dimension])
        _require(len(set(col.values())) == 4, '响应、单元、周期和场次或条件列必须互异')
        if method == 'coincidence':
            _require(_number(plan['threshold']) and plan['high'] in ('gt', 'gte')
                     and type(plan['minimumUnits']) is int and 1 <= plan['minimumUnits'] <= _MAX_ROWS,
                     '需要有限阈值、明确的高值边界和正整数单元数')
        else:
            col['numeric'] = _values(plan['values'], 2, 2)
    elif method == 'stratified':
        group = plan['group']
        _require(type(group) is dict, '请指定两组或明确阈值')
        if 'values' in group:
            _shape(group, ['column', 'values'])
            col['numeric'] = _values(group['values'], 2, 2)
        else:
            _shape(group, ['column', 'threshold'], ['high'])
            _require(_number(group['threshold']) and group.get('high', 'gte') in ('gt', 'gte'),
                     '阈值或边界约定无效')
            col['numeric'] = True
        col['group'] = column(group['column'])
        _require(col['group'] != col['y'], '分组列和响应列不得相同')
        levels = plan['strata']
        _require(type(levels) is list and 1 <= len(levels) <= 4, '请指定 1 至 4 个分层列')
        col['levels'] = []
        used = {col['group'], col['y']}
        for level in levels:
            _shape(level, ['column'], ['bins'])
            i = column(level['column'])
            _require(i not in used, '分层列、分组列和响应列必须互异')
            used.add(i)
            if 'bins' in level:
                cuts = level['bins']
                _require(_values(cuts, 1, 20) and cuts == sorted(cuts), '分箱切点须为严格递增的有限数值')
            col['levels'].append((i, level.get('bins')))
    else:
        col['x'] = column(plan['x'])
        _require(col['x'] != col['y'], '自变量和响应必须不同')
        split = plan['split']
        _require(type(split) is dict and split.get('mode') in ('row', 'group', 'time'), '切分方式无效')
        mode = split['mode']
        if mode == 'group':
            _shape(split, ['mode', 'column', 'heldOut'])
            col['numeric'] = _values(split['heldOut'], 1, 100)
        elif mode == 'time' and 'cutoff' in split:
            _shape(split, ['mode', 'column', 'cutoff'])
            cutoff = split['cutoff']
            _require(_number(cutoff) or (_label(cutoff) and _ISO.fullmatch(cutoff)), '时间分界须为数值或 ISO 日期')
        else:
            _shape(split, ['mode', 'trainFraction'] + (['column'] if mode == 'time' else []))
            fraction = split['trainFraction']
            _require(_number(fraction) and 0 < fraction < 1, '训练比例须在 0 和 1 之间')
        if mode != 'row':
            col['split'] = column(split['column'])
            _require(col['split'] != col['y'], '不能使用响应列切分训练集和验证集')
    _require(len(json.dumps(plan, ensure_ascii=False)) <= 4096, '分析计划过长')
    return col, checks


def _numeric(raw, line):
    value = table_io.number(raw)
    _require(value is not None and _DECIMAL.fullmatch(raw.strip()),
             f'第 {line} 行含无法核验的数值，未自动删除或换算')
    if value == 0 and re.search('[1-9]', raw.lower().partition('e')[0]):
        raise ValueError(f'第 {line} 行非零数值下溢，请调整单位再分析')
    return value


def _source(path, digest):
    file = Path(path)
    _require(file.suffix.lower() in ('.csv', '.tsv') and not file.is_symlink() and file.is_file(),
             '仅支持普通 CSV 或 TSV 文件')
    _require(type(digest) is str and re.fullmatch('[0-9a-fA-F]{64}', digest), '请提供原文件的 SHA-256')
    with file.open('rb') as stream:
        raw = stream.read(_MAX_BYTES + 1)
    _require(len(raw) <= _MAX_BYTES, '文件超过 32 MiB')
    _require(hashlib.sha256(raw).hexdigest() == digest.lower(), '原始文件指纹不一致，请重新选取数据')
    encoding = table_io.text_encoding(raw)
    prefix = raw[:262144].decode(encoding, errors='ignore')
    delimiter = table_io.table_delimiter(prefix, file.suffix.lower())
    return io.TextIOWrapper(io.BytesIO(raw), encoding=encoding, newline=''), delimiter


def _rows(stream, delimiter):
    # Bound the input to csv.reader per logical row, including quoted newlines.
    chars = 0

    def lines():
        nonlocal chars
        while True:
            chunk = stream.readline(262145)
            if not chunk:
                return
            chars += len(chunk)
            _require(chars <= 262144 and '\0' not in chunk, '表格含空字符或单条记录过长')
            yield chunk

    reader = csv.reader(lines(), delimiter=delimiter, strict=True)
    start = 1
    for values in reader:
        line, start, chars = start, reader.line_num + 1, 0
        if values:
            yield line, values


def _selected(records, header, filters, audit):
    for line, values in records:
        _require(len(values) == len(header), f'第 {line} 行列数与表头不符')
        audit['rows'] += 1
        n = audit['rows']
        _require(n <= _MAX_ROWS and n * len(header) <= _MAX_CELLS, '数据超过 100 万行或 800 万个单元格')
        for i, compare, target, numeric in filters:
            raw = values[i]
            if table_io.absent(raw):
                audit['missingFilterRows'] += 1
                break
            if not compare(_numeric(raw, line) if numeric else raw, target):
                break
        else:
            audit['selectedRows'] += 1
            yield line, values
            continue
        audit['filteredRows'] += 1


def _missing(values, required, header, audit):
    missing = False
    for i in required:
        if table_io.absent(values[i]):
            field = header[i]
            counts = audit['missingByColumn']
            counts[field] = counts.get(field, 0) + 1
            missing = True
    if missing:
        audit['missingRows'] += 1
    return missing


# A binary64 round-trip spans powers -324 through 308 with at most 17
# significant digits. Allow both squaring and two factors of row count.
# Fail closed if an unusually long source mantissa still needs rounding.
_EXACT = Context(prec=2 * (324 + 309 + 17 + len(str(_MAX_ROWS))))
_EXACT.traps[Inexact] = True


def _report(value):
    if value is None:
        return None
    number = float(value)
    _require(math.isfinite(number) and (number != 0 or not value), '统计结果超出数值范围，请调整单位')
    return number


class _Stats:
    __slots__ = ('n', 'total', 'squares', 'low', 'high', 'line')

    def __init__(self):
        self.n = 0
        self.total = self.squares = Decimal(0)
        self.low = self.high = self.line = None

    def add(self, value, exact, line):
        self.n += 1
        self.total = _EXACT.add(self.total, exact)
        self.squares = _EXACT.add(self.squares, _EXACT.multiply(exact, exact))
        if self.n == 1:
            self.low = self.high = value
            self.line = line
        else:
            self.low = min(self.low, value)
            self.high = max(self.high, value)

    def merge(self, other):
        if not other.n:
            return
        if not self.n:
            for attr in self.__slots__:
                setattr(self, attr, getattr(other, attr))
            return
        self.n += other.n
        self.total = _EXACT.add(self.total, other.total)
        self.squares = _EXACT.add(self.squares, other.squares)
        self.low = min(self.low, other.low)
        self.high = max(self.high, other.high)
        self.line = min(self.line, other.line)

    @property
    def mean(self):
        # Preserve the sign even if two distinct means round to the same float.
        return Fraction(self.total) / self.n if self.n else None

    def variance(self):
        numerator = _EXACT.subtract(_EXACT.multiply(self.squares, self.n),
                                    _EXACT.multiply(self.total, self.total))
        return numerator / (self.n * (self.n - 1))

    def describe(self):
        return dict(n=self.n, mean=_report(self.mean), min=self.low, max=self.high,
                    sd=_report(self.variance().sqrt()) if self.n > 1 else None, firstLine=self.line)


def _difference(a, b):
    if not a.n or not b.n:
        return None, None
    se = None
    if min(a.n, b.n) > 1:
        se = (a.variance() / a.n + b.variance() / b.n).sqrt()
    return b.mean - a.mean, se


def _pair(a, b):
    difference, se = _difference(a, b)
    return dict(a=a.describe(), b=b.describe(), difference=_report(difference), se=_report(se))


def _level(raw, bins, line):
    if bins is None:
        _require(_label(raw), f'第 {line} 行的分层标签过长或不明确')
        return raw
    index = bisect_right(bins, _numeric(raw, line))
    start = '[' + str(bins[index - 1]) if index else '(-inf'
    stop = str(bins[index]) if index < len(bins) else '+inf'
    return start + ',' + stop + ')'


def _units(units, audit, limits):
    if units is None:
        limits.append('未指定独立实验单元，重复行不能作为独立重复的证明。')
        return
    audit['unitCount'] = len(units)
    audit['repeatedUnitRows'] = audit['usedRows'] - len(units)
    if audit['repeatedUnitRows']:
        limits.append('同一实验单元有多行，存在伪重复风险。统计按行计权，未校正组内相关。')
    else:
        limits.append('实验单元编号互异不证明独立性。')


def _stratified(rows, header, col, plan, audit, limits):
    group = plan['group']
    needed = {col['y'], col['group'], *(i for i, _ in col['levels'])}
    units = None
    if 'unit' in col:
        needed.add(col['unit'])
        units = set()
    totals = [_Stats(), _Stats()]
    cells = {}
    code_candidates = {i: set() for i, cuts in col['levels'] if cuts}
    for line, values in rows:
        if _missing(values, needed, header, audit):
            continue
        g = values[col['group']]
        if col['numeric']:
            g = _numeric(g, line)
        if 'values' in group:
            if g not in group['values']:
                audit['otherGroupRows'] += 1
                continue
            side = group['values'].index(g)
        else:
            side = int(_COMPARE[group.get('high', 'gte')](g, group['threshold']))
        y = _numeric(values[col['y']], line)
        key = tuple(_level(values[i], bins, line) for i, bins in col['levels'])
        for i in tuple(code_candidates):
            value = float(values[i])
            if not value.is_integer() or not 0 <= value < 32:
                del code_candidates[i]
            else:
                code_candidates[i].add(value)
        if key not in cells:
            _require(len(cells) < 50000, '分层超过 5 万种组合，请明确分箱或缩小范围')
            cells[key] = [_Stats(), _Stats()]
        cells[key][side].add(y, Decimal(values[col['y']]) if y else Decimal(0), line)
        audit['usedRows'] += 1
        if units is not None:
            units.add(values[col['unit']])
    _require(cells, '筛选和缺失检查后没有可比较的记录')
    for i, cuts in col['levels']:
        codes = code_candidates.get(i)
        if codes and len(codes) > 1 and max(codes) < cuts[0] and len(codes) <= len(cuts)+1:
            raise ValueError('分箱切点会合并所有小整数类别，请核对是否已分箱')
    _units(units, audit, limits)
    pooled = [_Stats(), _Stats()]
    differences, errors = [], []
    for a, b in cells.values():
        totals[0].merge(a)
        totals[1].merge(b)
        delta, se = _difference(a, b)
        if delta is None:
            continue
        pooled[0].merge(a)
        pooled[1].merge(b)
        differences.append(delta)
        if se is not None:
            errors.append(se)
    overall = _pair(*totals)
    n = len(differences)
    equal = _report(sum(differences) / n) if n else None
    equal_se = _report(sum(s*s for s in errors).sqrt() / n) if n and n == len(errors) else None
    if not n:
        limits.append('没有两组均有有效响应的共同层，不能估计层内差或等权差。')
    elif n < len(cells):
        limits.append('单侧层只参与总体比较，层内比较和等权差仅覆盖共同层。')
    if n > len(errors):
        limits.append('部分共同层每组不足两行，无法估计完整的等权标准误。')
    limits.append('差为 B−A，按原始十进制值计算后再舍入。阈值分组的 B 为高组。分箱左闭右开。标准误假定各行独立，分层关联不能确定因果。')
    directions = dict(positive=0, negative=0, zero=0, oppositeOverall=0, oppositeEqualWeight=0)
    opposite, single, rest = [], [], []
    for key, (a, b) in cells.items():
        delta, se = _difference(a, b)
        bucket = single
        if delta is not None:
            directions['positive' if delta > 0 else 'negative' if delta < 0 else 'zero'] += 1
            vs_all = (delta < 0 < overall['difference'] or delta > 0 > overall['difference'])
            vs_equal = (delta < 0 < equal or delta > 0 > equal)
            directions['oppositeOverall'] += int(vs_all)
            directions['oppositeEqualWeight'] += int(vs_equal)
            bucket = opposite if vs_all or vs_equal else rest
        if len(bucket) < 8:
            bucket.append(dict(key=list(key), aN=a.n, bN=b.n, aMean=_report(a.mean),
                               bMean=_report(b.mean), difference=_report(delta), se=_report(se),
                               aLine=a.line, bLine=b.line))
    shown = (opposite[:6] + single[:2] + rest + opposite[6:] + single[2:])[:8]
    common = dict(sharedStrata=n, unmatchedStrata=len(cells)-n, equalWeightDifference=equal,
                  equalWeightSE=equal_se)
    return dict(**common, overall=overall, matched=_pair(*pooled), directions=directions,
                strata=shown, omittedStrata=len(cells)-len(shown),
                scalars=dict(**common, **directions, aN=totals[0].n, bN=totals[1].n,
                             aMean=overall['a']['mean'], bMean=overall['b']['mean'],
                             difference=overall['difference'], se=overall['se']))


def _code(index, value, line):
    # Store repeated labels only once. Codes never leave this evaluation.
    _require(_label(value), f'第 {line} 行的单元、周期或场次标识过长或不明确')
    return index.setdefault(value, len(index))


def _reading(raw, line):
    return Decimal(raw) if _numeric(raw, line) else Decimal(0)


def _with_proof(stats, buckets, total, audit):
    # Interleave evidence from different outcomes, including exceptions.
    shown = [item for group in zip_longest(*buckets) for item in group if item][:8]
    audit['unitCount'] = stats['units']
    audit['repeatedUnitRows'] = audit['usedRows'] - stats['units']
    stats.update(rows=audit['rows'], usedRows=audit['usedRows'])
    return dict(**stats, scalars=stats, proof=shown, omittedProof=total-len(shown))


def _coincidence(rows, header, col, plan, audit, limits):
    threshold = Decimal(str(plan['threshold']))
    compare = _COMPARE[plan['high']]
    units, periods, occasions = {}, {}, {}
    required = tuple(col.values())
    records = []
    high_rows = 0
    for line, values in rows:
        if _missing(values, required, header, audit):
            continue
        high = compare(_reading(values[col['y']], line), threshold)
        high_rows += high
        records.append((_code(periods, values[col['period']], line),
                        _code(occasions, values[col['occasion']], line),
                        _code(units, values[col['unit']], line), line, high))
    _require(records, '没有完整的单元、周期、场次和响应记录')
    audit['usedRows'] = len(records)
    records.sort()
    high_periods = shared_periods = slots = high_slots = shared = maximum = duplicates = 0
    examples = [[], [], []]
    for _, period in groupby(records, operator.itemgetter(0)):
        any_high = any_shared = False
        for _, occasion in groupby(period, operator.itemgetter(1)):
            slots += 1
            count = high_count = 0
            lines = []
            for _, readings in groupby(occasion, operator.itemgetter(2)):
                count += 1
                first = next(readings)
                example = first[3]
                hit = example if first[4] else None
                for item in readings:
                    duplicates += 1
                    if item[4] and hit is None:
                        hit = item[3]
                if hit is not None:
                    high_count += 1
                    if len(lines) < 8:
                        lines.append(hit)
            if high_count:
                any_high = True
                high_slots += 1
            meets = high_count >= plan['minimumUnits']
            if meets:
                shared += 1
                any_shared = True
            bucket = examples[0 if meets else 1 if high_count else 2]
            if len(bucket) < 8 or high_count > maximum:
                item = dict(lines=lines or [example], units=count, highUnits=high_count, shared=meets)
                bucket.insert(0 if high_count > maximum else len(bucket), item)
                del bucket[8:]
            maximum = max(maximum, high_count)
        high_periods += any_high
        shared_periods += any_shared
    limits.extend(['单元、周期、场次按原文字段匹配。高值行含重复测量，同周期同场次每个单元有一次高值即计一次。',
                   '同一周期可有多场，重复单元和相邻周期可能相关，不能视为独立重复或据此推断共同原因。',
                   '仅统计完整记录，缺测不等于低值。每场展示至多八个不同高值单元的源行，无高值时展示一个普通源行。'])
    stats = dict(units=len(units), periods=len(periods), occasions=slots, highRows=high_rows,
                 highPeriods=high_periods, highOccasions=high_slots, sharedOccasions=shared,
                 sharedPeriods=shared_periods, maxSimultaneousUnits=maximum, duplicateRows=duplicates)
    return _with_proof(stats, examples, slots, audit)


def _paired(rows, header, col, plan, audit, limits):
    keys = (col['unit'], col['period'], col['condition'])
    requested = [Decimal(str(v)) for v in plan['values']] if col['numeric'] else plan['values']
    units, periods = {}, {}
    records = []
    for line, values in rows:
        missing = _missing(values, (*keys, col['y']), header, audit)
        if missing and any(table_io.absent(values[i]) for i in keys):
            continue
        raw = values[col['condition']]
        condition = _reading(raw, line) if col['numeric'] else raw
        if condition not in requested:
            audit['otherGroupRows'] += int(not missing)
            continue
        # Retain missing readings for duplicate detection, never for calculation.
        records.append((_code(units, values[col['unit']], line),
                        _code(periods, values[col['period']], line),
                        requested.index(condition), line, None if missing else values[col['y']]))
        audit['usedRows'] += int(not missing)
    _require(audit['usedRows'], '没有指定条件下可用的单元、周期和响应记录')
    records.sort()
    positive = negative = zero = only_a = only_b = total_units = paired_units = largest = 0
    sum_a = sum_b = Decimal(0)
    unit_means = Fraction(0)
    examples = [[], [], [], []]
    for _, unit in groupby(records, operator.itemgetter(0)):
        seen = False
        count, unit_sum = 0, Decimal(0)
        for _, period in groupby(unit, operator.itemgetter(1)):
            pair = [None, None]
            for _, _, side, line, raw in period:
                _require(pair[side] is None, f'第 {line} 行的单元、周期与条件重复，不能唯一配对')
                pair[side] = (line, raw)
            a, b = (row if row and row[1] is not None else None for row in pair)
            if not (a or b):
                continue
            seen = True
            av = _reading(a[1], a[0]) if a else None
            bv = _reading(b[1], b[0]) if b else None
            if a and b:
                delta = _EXACT.subtract(bv, av)
                sum_a = _EXACT.add(sum_a, av)
                sum_b = _EXACT.add(sum_b, bv)
                unit_sum = _EXACT.add(unit_sum, delta)
                count += 1
                positive += delta > 0
                negative += delta < 0
                zero += delta == 0
                bucket = examples[0 if delta < 0 else 1 if delta > 0 else 2]
            else:
                only_a += int(bool(a))
                only_b += int(bool(b))
                delta, bucket = None, examples[3]
            if len(bucket) < 8:
                bucket.append(dict(aLine=a[0] if a else None, bLine=b[0] if b else None,
                                   difference=_report(delta)))
        total_units += seen
        if count:
            paired_units += 1
            largest = max(largest, count)
            unit_means += Fraction(unit_sum) / count
    pairs = positive + negative + zero
    limits.extend(['同一单元与周期按原文字段配对，差为第二条件减第一条件。仅完整对进入均值，单侧记录不插补。',
                   '各对等权时，多周期单元贡献更大。另先取各单元平均差再按单元等权，重复观测不保证独立。'])
    if not pairs:
        limits.append('没有完整配对，不能估计差异。')
    stats = dict(pairs=pairs, units=total_units, unitsWithPairs=paired_units, maxPairsPerUnit=largest,
                 unpaired=only_a+only_b, onlyA=only_a, onlyB=only_b,
                 positive=positive, negative=negative, zero=zero,
                 nonPositive=negative+zero, nonNegative=positive+zero,
                 aMean=_report(Fraction(sum_a)/pairs) if pairs else None,
                 bMean=_report(Fraction(sum_b)/pairs) if pairs else None,
                 difference=_report((Fraction(sum_b)-Fraction(sum_a))/pairs) if pairs else None,
                 equalUnitDifference=_report(unit_means/paired_units) if paired_units else None)
    return _with_proof(stats, examples, pairs+only_a+only_b, audit)


class _Time:
    """Keep subsecond ISO timestamps as exact integer microseconds, including ties."""
    kind = None

    def key(self, raw, line=0):
        if type(raw) is str and _ISO.fullmatch(raw):
            value = datetime.fromisoformat(raw.replace('Z', '+00:00'))
            if value.tzinfo is not None:
                kind = 'utc'
                value = value.astimezone(timezone.utc).replace(tzinfo=None)
            else:
                kind = 'local'
            delta = value - datetime.min
            key = (delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds
        else:
            kind = 'number'
            key = _numeric(raw, line) if line else raw
        _require(self.kind in (None, kind), '时间列与边界须统一使用数值、带时区 ISO 或无时区 ISO')
        self.kind = kind
        return key

    def display(self, value):
        if self.kind == 'number':
            return value
        dt = datetime.min + timedelta(microseconds=value)
        return dt.isoformat() + ('Z' if self.kind == 'utc' else '')


def _partition(rows, header, col, split, audit, limits):
    # Establish membership before excluding incomplete predictors or outcomes.
    mode = split['mode']
    clock = _Time()
    held = set(split.get('heldOut', []))
    seen = set()
    threshold = clock.key(split['cutoff']) if 'cutoff' in split else None
    times = keys = None
    needed = {col[k] for k in ('x', 'y', 'unit', 'split') if k in col}
    units = [] if 'unit' in col else None
    xs, ys, lines = array('d'), array('d'), array('I')
    eligible = 0
    for line, values in rows:
        missing = _missing(values, needed, header, audit)
        if mode != 'row' and table_io.absent(values[col['split']]):
            continue
        eligible += 1
        if mode == 'row':
            key = eligible
        elif mode == 'time':
            key = clock.key(values[col['split']], line)
            if threshold is None:
                if times is None:
                    times = array('d' if clock.kind == 'number' else 'q')
                times.append(key)
        else:
            raw = values[col['split']]
            item = _numeric(raw, line) if col['numeric'] else raw
            key = int(item in held)
            if key:
                seen.add(item)
        if missing:
            continue
        if keys is None:
            keys = array('d' if clock.kind == 'number' else 'q')
        keys.append(key)
        xs.append(_numeric(values[col['x']], line))
        ys.append(_numeric(values[col['y']], line))
        lines.append(line)
        if units is not None:
            units.append(values[col['unit']])
    _require(xs, '没有有效的预测和响应配对')
    audit['usedRows'] = len(xs)
    split_info = dict(mode=mode, eligibleRows=eligible)
    if mode == 'group':
        _require(seen == held, '指定的留出组未全部出现在筛选后的记录中')
        threshold = 1
        split_info['heldOutGroups'] = len(held)
    elif mode == 'row':
        threshold = math.floor(eligible * Fraction(str(split['trainFraction']))) + 1
        split_info['trainThroughRow'] = threshold - 1
        limits.append('按筛选后源文件顺序切分，行序本身不能证明时间先后或批次独立。')
    else:
        if threshold is None:
            threshold = sorted(times)[math.floor(eligible * Fraction(str(split['trainFraction'])))]
            del times
        split_info['cutoff'] = clock.display(threshold)
        limits.append('训练时间严格早于分界，分界时刻的全部记录归验证集。')
    train, test = array('I'), array('I')
    sides = {} if units is not None else None
    for i, key in enumerate(keys):
        validation = key >= threshold
        (test if validation else train).append(i)
        if units is not None:
            unit = units[i]
            if sides.setdefault(unit, validation) != validation:
                raise ValueError('同一实验单元跨越训练和验证集，请按实验单元分组切分')
    _require(len(train) >= 2 and test, '切分后须有至少两条训练记录和一条独立留出记录')
    if mode == 'time':
        split_info.update(trainMaxTime=clock.display(max(keys[i] for i in train)),
                          validationMinTime=clock.display(min(keys[i] for i in test)))
    _units(sides, audit, limits)
    return xs, ys, lines, train, test, split_info


def _holdout(rows, header, col, plan, audit, limits):
    x, y, lines, train, test, split = _partition(rows, header, col, plan['split'], audit, limits)
    # Center on training data only. Use the initial point as an origin to
    # preserve small changes on large offsets such as timestamps.
    x0, y0 = x[train[0]], y[train[0]]
    dx = math.fsum(x[i] - x0 for i in train) / len(train)
    dy = math.fsum(y[i] - y0 for i in train) / len(train)
    xx = math.fsum((x[i] - x0 - dx)**2 for i in train)
    _require(xx > 0, '训练集自变量恒定或变化过小，无法估计斜率')
    xy = math.fsum((x[i] - x0 - dx) * (y[i] - y0 - dy) for i in train)
    slope = xy / xx
    constant = y0 + dy
    model = dict(slope=slope, intercept=constant - slope * (x0 + dx))

    def describe(indices):
        n = len(indices)
        lo = min(x[i] for i in indices)
        hi = max(x[i] for i in indices)
        center = y[indices[0]]
        shift = math.fsum(y[i] - center for i in indices) / n
        total = math.fsum((y[i] - center - shift)**2 for i in indices)
        errors = array('d', (slope * (x[i] - x0 - dx) - (y[i] - y0 - dy) for i in indices))
        metrics = _metrics(errors, total)
        metrics.update(n=n, xMean=math.fsum(x[i] for i in indices) / n, yMean=center+shift,
                       xMin=lo, xMax=hi, firstLine=lines[indices[0]], lastLine=lines[indices[-1]])
        worst = max(range(n), key=lambda j: abs(errors[j]))
        return metrics, total, lines[indices[worst]], abs(errors[worst])

    fitted, _, _, _ = describe(train)
    validation, total, worst, magnitude = describe(test)
    baseline = _metrics(array('d', (constant-y[i] for i in test)), total)
    baseline['constant'] = constant
    drift = dict(xMeanShift=validation['xMean']-fitted['xMean'],
                 yMeanShift=validation['yMean']-fitted['yMean'],
                 outsideTrainX=sum(x[i] < fitted['xMin'] or x[i] > fitted['xMax'] for i in test),
                 rmseRatio=validation['rmse']/fitted['rmse'] if fitted['rmse'] else None,
                 rmseMinusBaseline=validation['rmse']-baseline['rmse'],
                 largestErrorLine=worst, largestAbsoluteError=magnitude)
    if drift['outsideTrainX']:
        limits.append('部分验证自变量超出训练范围，涉及外推。')
    if fitted['rmse'] == 0:
        limits.append('训练误差为零，验证与训练 RMSE 比值无定义。')
    if validation['r2'] is None or fitted['r2'] is None:
        limits.append('响应恒定或不足两行时 R² 无定义。')
    if validation['rmse'] >= baseline['rmse']:
        limits.append('验证 RMSE 未优于训练响应均值基线。')
    limits.append('仅一次留出验证，不能证明跨批稳定性。偏差为预测减实测，漂移为验证减训练。R² 以各自样本均值为参照。')
    scalars = dict(trainN=len(train), testN=len(test), **model,
                   **{key:drift[key] for key in ('outsideTrainX', 'rmseRatio', 'rmseMinusBaseline')})
    for prefix, metrics in [('train', fitted), ('test', validation), ('baseline', baseline)]:
        scalars.update({prefix + name.upper():metrics[name] for name in ('r2', 'mae', 'rmse')})
    return dict(model=model, train=fitted, validation=validation, baseline=baseline,
                drift=drift, split=split, scalars=scalars)


def _metrics(errors, total):
    n = len(errors)
    residual = math.fsum(e*e for e in errors)
    return dict(mae=math.fsum(map(abs, errors))/n, rmse=math.sqrt(residual/n),
                r2=1-residual/total if total else None, bias=math.fsum(errors)/n)


def evaluate(path, expected_digest, plan):
    """Validate a closed JSON plan and compute on the same bytes that were hashed."""
    try:
        stream, delimiter = _source(path, expected_digest)
        with stream:
            raw = _rows(stream, delimiter)
            _, header = next(raw, (0, []))
            _require(1 < len(header) <= 200 and all(_label(h) for h in header)
                     and len(header) == len(set(header)), '需要 2 至 200 个唯一且非空的明确表头')
            columns, checks = _columns(plan, header)
            audit = dict(rows=0, selectedRows=0, usedRows=0, filteredRows=0, missingFilterRows=0,
                         missingRows=0, otherGroupRows=0, missingByColumn={}, unitCount=None,
                         repeatedUnitRows=None, lineNumbers='1-based physical source lines, including header')
            limits = []
            records = _selected(raw, header, checks, audit)
            method = dict(stratified=_stratified, holdout=_holdout,
                          coincidence=_coincidence, paired=_paired)[plan['method']]
            result = method(records, header, columns, plan, audit, limits)
            result['scalars'].update(rows=audit['rows'], usedRows=audit['usedRows'])
            result.update(method=plan['method'], plan=plan, sha256=expected_digest.lower(),
                          audit=audit, limitations=limits)
            json.dumps(result, allow_nan=False)
            return result
    except (csv.Error, UnicodeError) as error:
        raise ValueError('CSV/TSV 编码或引号格式无效') from error
    except (ArithmeticError, TypeError) as error:
        raise ValueError('输入类型或数值范围不适合该分析') from error
    except OSError as error:
        raise ValueError('无法读取所选表格') from error
