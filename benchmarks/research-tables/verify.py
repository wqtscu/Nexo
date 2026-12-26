"""Independently check the benchmark artifacts via SQLite, without calling the model or generator."""
import csv
import hashlib
import json
import sqlite3
from pathlib import Path

BASE = Path(__file__).resolve().parent
SQL = {
    'concrete': '''
        WITH filtered AS (SELECT * FROM t WHERE Cement >= 300 AND Strength_MPa < 40)
        SELECT (SELECT count(*) FROM filtered) exceptions, Strength_MPa minimum, No sample
        FROM filtered ORDER BY Strength_MPa, No LIMIT 1''',
    'energy': '''
        SELECT avg(CASE WHEN WeekStatus='Weekday' THEN Usage_kWh END) weekday_mean,
               avg(CASE WHEN WeekStatus='Weekend' THEN Usage_kWh END) weekend_mean,
               sum(WeekStatus='Weekend' AND Usage_kWh >= 75) high_count FROM t''',
    'plates': '''
        WITH filtered AS (SELECT * FROM t WHERE TypeOfSteel_A300=1 AND Pixels_Areas>=1000)
        SELECT (SELECT count(*) FROM filtered) count, Pixels_Areas peak, row_id evidence
        FROM filtered ORDER BY Pixels_Areas DESC, row_id LIMIT 1''',
    'air': '''
        SELECT sum(PM25 IS NULL OR PM10 IS NULL) missing, sum(PM25>PM10) anomalies,
               min(CASE WHEN PM25>PM10 THEN No END) first_no FROM t''',
    'plant': '''
        WITH dedup AS (SELECT DISTINCT AT,V,AP,RH,PE FROM t)
        SELECT count(*) unique_rows, (SELECT count(*) FROM t) - count(*) removed,
               sum(PE>=480) high_count FROM dedup''',
    'materials': '''
        SELECT avg(CASE WHEN number_of_elements=4 THEN critical_temp END)
             - avg(CASE WHEN number_of_elements=5 THEN critical_temp END) mean_delta,
               sum(number_of_elements=4 AND critical_temp>=90) hot_count,
               min(CASE WHEN number_of_elements=4 AND critical_temp>=90 THEN row_id END) first_id
        FROM t''',
    'turbine': '''
        WITH high AS (SELECT * FROM t WHERE TEY>=130),
             alerts AS (SELECT * FROM high WHERE CO>3 AND NOX>70)
        SELECT (SELECT count(*) FROM alerts) flagged,
               100.0*(SELECT count(*) FROM alerts)/(SELECT count(*) FROM high) percent,
               row_id evidence FROM alerts ORDER BY NOX DESC, row_id LIMIT 1''',
    'grid': '''
        WITH demand AS (SELECT *, Zone1+Zone2+Zone3 AS total FROM t)
        SELECT total peak, row_id evidence, 100.0*Zone1/total share
        FROM demand ORDER BY total DESC, row_id LIMIT 1''',
    'monitor': '''
        WITH valid AS (SELECT DateCode, avg(NO2_ppb) mean FROM t GROUP BY DateCode
                       HAVING count(*)=24 AND count(DISTINCT Hour)=24 AND min(Hour)=0 AND max(Hour)=23)
        SELECT (SELECT count(*) FROM valid) days, mean daily_peak, DateCode date_code
        FROM valid ORDER BY mean DESC, DateCode LIMIT 1''',
}


def read(name):
    return json.loads((BASE / name).read_text(encoding='utf-8'))


def verify(task, source):
    p = BASE / task['csv']
    assert p.stat().st_size == source['csv_bytes'] < 2_000_000
    assert hashlib.sha256(p.read_bytes()).hexdigest() == source['csv_sha256']
    with p.open(encoding='utf-8', newline='') as f:
        head, *rows = csv.reader(f)
    assert head == source['field_names']
    assert len(rows) == task['rows'] == source['rows'] <= 10000
    assert all(c.replace('_','').isalnum() for c in head)
    with sqlite3.connect(':memory:') as db:
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE t (' + ','.join(f'"{c}" NUMERIC' for c in head) + ')')
        db.executemany('INSERT INTO t VALUES (' + ','.join('?' * len(head)) + ')',
                       ([x or None for x in row] for row in rows))
        answer = dict(db.execute(SQL[task['id']]).fetchone())
    assert answer.keys() == task['expected'].keys() == task['tolerance'].keys()
    for key, value in answer.items():
        assert abs(value - task['expected'][key]) <= min(1e-9, task['tolerance'][key]), (task['id'], key)
    print('OK', task['split'], task['id'], len(rows))


if __name__ == '__main__':
    tasks = read('manifest.json')
    sources = {s['id']: s for s in read('provenance.json')}
    assert set(SQL) == {t['id'] for t in tasks} == set(sources)
    assert len({s['url'] for s in sources.values()}) == len(tasks)
    assert all(sum(t['split'] == group for t in tasks) == n for group,n in [('dev',3),('holdout',6)])
    for t in tasks:
        verify(t, sources[t['id']])
