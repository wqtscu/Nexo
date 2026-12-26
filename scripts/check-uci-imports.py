"""Read-only regression for the original five-column Iris and fourteen-column Wine CSVs."""
import argparse
import csv
from pathlib import Path
import statistics
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
import table_io
import lab_parsers


def normalized(source, destination, count, width):
    before = table_io.sha(source)
    review = lab_parsers.preview(source)['headerReview']
    if review['mode'] != 'none' or review['records'] != count or review['sha256'] != before:
        raise ValueError('Database preview needs to retain the first sample')
    item = table_io.import_table({'path': str(source), 'target': str(destination)})
    headered = table_io.header_review(item['path'])
    if headered['mode'] != 'labels':
        raise ValueError('The exported table has real labels and must not gain a data row')
    locate = table_io.original_rows(item['meta'])
    if not locate or any(locate(i) != i for i in range(1, count + 1)):
        raise ValueError('Original sample row mapping changed')
    layout = item['context']['source_layout']
    if (layout['first_data_row'] != 1 or item['meta']['extraction'].get('row_breaks')
            or item['rows'] != count or len(item['fields']) != width):
        raise ValueError(f'{source.name} does not match the original headerless dataset')
    if before != table_io.sha(source) or item['meta']['original_sha256'] != before:
        raise ValueError('The import does not match the original')
    with Path(item['path']).open(encoding='utf-8', newline='') as f:
        return list(csv.DictReader(f)), layout['source_columns']


def check(iris, wine):
    (ROOT / 'build').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / 'build', prefix='uci-') as temp:
        rows, fields = normalized(iris, Path(temp) / 'iris', 150, 5)
        groups = sorted({r['column_5'] for r in rows})
        medians = [round(statistics.median(float(r['column_3']) for r in rows
                                          if r['column_5'] == group), 2) for group in groups]
        if fields['column_3'] != 3 or medians != [1.50, 4.35, 5.55]:
            raise ValueError('Iris source column or group medians changed')
        print('Iris', len(rows), 'column', fields['column_3'], medians)
        rows, fields = normalized(wine, Path(temp) / 'wine', 178, 14)
        values = [(float(r['column_2']), int(r['column_1']), i) for i, r in enumerate(rows, 1)]
        groups = [[v for v, c, _ in values if c == k] for k in (1, 2, 3)]
        if list(map(len, groups)) != [59, 71, 48]:
            raise ValueError('Wine source class counts changed')
        for i, mean, q1 in [(0, 13.74474576, 13.4), (2, 13.15375, 12.805)]:
            if abs(statistics.mean(groups[i]) - mean) > 1e-8 or abs(statistics.quantiles(
                    groups[i], method='inclusive')[0] - q1) > 1e-9:
                raise ValueError('Wine group mean or inclusive Q1 changed')
        extremes = {min(values)[0], max(values)[0]}
        ends = [v for v in sorted(values) if v[0] in extremes]
        if fields['column_2'] != 2 or ends != [(11.03, 2, 116), (14.83, 1, 9)]:
            raise ValueError('Wine source column, extrema, ties or original rows changed')
        q1, _, q3 = statistics.quantiles([v for v, c, i in values if c == 2], method='inclusive')
        lo, hi = q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)
        above = [i for v, c, i in values if c == 2 and v > hi]
        below = [i for v, c, i in values if c == 2 and v < lo]
        if ([round(x, 3) for x in (q1, q3, lo, hi)] != [11.915, 12.515, 11.015, 13.415]
                or above != [63, 72, 73] or below):
            raise ValueError('Wine inclusive quartiles or original outlier rows changed')
        print('Wine', len(rows), ends, 'upper', above, 'lower', below)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iris', type=Path)
    parser.add_argument('wine', type=Path)
    args = parser.parse_args()
    check(args.iris, args.wine)

