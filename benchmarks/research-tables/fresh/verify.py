"""Validate the fresh CSVs and their reference answers independently using SQLite."""
import csv
import hashlib
import json
import math
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SQL = {
    'energy2': '''
        SELECT sum(Usage_kWh) total_kwh, sum(CO2_t) total_t,
               1000.0*sum(CO2_t)/sum(Usage_kWh) intensity FROM t''',
    'air2': '''
        WITH valid AS (SELECT WSPM x, PM25 y FROM t WHERE WSPM IS NOT NULL AND PM25 IS NOT NULL),
             model AS (SELECT count(*) n, avg(x) mx, avg(y) my,
                       (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) b FROM valid)
        SELECT n, b slope, my-b*mx intercept FROM model''',
    'grid2': '''
        WITH deltas AS (SELECT a.Zone2-b.Zone2 d FROM t a JOIN t b ON a.rowid=b.rowid+1)
        SELECT max(d) max_rise, -min(d) max_drop, avg(abs(d)) mean_abs FROM deltas'''
}


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def verify(task, source, previous):
    name = task['id']
    assert task['split'] == 'fresh' and task['csv'] == f'fresh/{name}.csv'
    assert source['url'] == previous['url'] == task['url']
    assert source['zip_sha256'] == previous['sha256'] and source['member'] == previous['member']
    assert source['prior_window'] == [1, previous['rows']]
    first, last = source['fresh_window']
    assert first > previous['rows'] and source['overlap_rows'] == 0
    path = ROOT / task['csv']
    assert path.stat().st_size == source['csv_bytes'] < 2_000_000
    assert hashlib.sha256(path.read_bytes()).hexdigest() == source['csv_sha256']
    with path.open(encoding='utf-8', newline='') as f:
        columns, *rows = csv.reader(f)
    assert len(rows) == task['rows'] == source['rows'] == last-first+1
    assert columns == source['output_columns'] and all(c.replace('_','').isalnum() for c in columns)
    with sqlite3.connect(':memory:') as db:
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE t (' + ','.join(f'"{c}" NUMERIC' for c in columns) + ')')
        db.executemany('INSERT INTO t VALUES (' + ','.join('?' * len(columns)) + ')',
                       ([v or None for v in row] for row in rows))
        answer = dict(db.execute(SQL[name]).fetchone())
    assert answer.keys() == task['expected'].keys() == task['tolerance'].keys()
    for key, value in answer.items():
        ref = task['expected'][key]
        assert math.isfinite(ref) and abs(value-ref) <= min(1e-7, task['tolerance'][key]), (name, key)
    print('OK', task['split'], name, len(rows))


if __name__ == '__main__':
    tasks = read(ROOT / 'manifest.json')
    sources = {s['id']: s for s in read(ROOT / 'provenance.json')}
    prior = {s['id']: s for s in read(ROOT.parent / 'provenance.json')}
    assert len(tasks) == len(SQL) and set(SQL) == {t['id'] for t in tasks} == set(sources)
    for task in tasks:
        name = task['id']
        verify(task, sources[name], prior[name.removesuffix('2')])
