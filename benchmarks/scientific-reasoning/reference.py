"""Python estimates and independent SQLite checks on the generated, model-visible tables."""
import csv
import math
import sqlite3
from collections import defaultdict
from statistics import fmean


def contrasts(rows, materials):
    groups = defaultdict(list)
    totals = defaultdict(list)
    for r in rows:
        if materials:
            layer = int(r[1])
            if not 2 <= layer <= 6:
                continue
            high, value = float(r[2]) >= 50, float(r[4])
        else:
            layer, high, value = r[2], r[1] == 'Weekday', float(r[3])
        groups[layer,high].append(value)
        totals[high].append(value)
    layers = ({n: 'd'+str(n) for n in range(2,7)} if materials else
              {'Light_Load':'light','Medium_Load':'medium','Maximum_Load':'heavy'})
    diffs = {key: fmean(groups[layer,True])-fmean(groups[layer,False]) for layer,key in layers.items()}
    return dict(raw=fmean(totals[True])-fmean(totals[False]), **diffs, balanced=fmean(diffs.values()))


def regression(rows, turbine):
    train, test = [], []
    for r in rows:
        if turbine:
            early, x, y = int(r[0]) <= 2013, r[2], r[5]
        else:
            early, x, y = int(r[1]) <= 20151231, r[4], r[3]
        if x and y:
            (train if early else test).append((float(x), float(y)))
    xs, ys = zip(*train)
    xm, ym = fmean(xs), fmean(ys)
    slope = math.fsum((x-xm)*(y-ym) for x,y in train) / math.fsum((x-xm)**2 for x in xs)
    intercept = ym - slope*xm
    errors = [intercept+slope*x-y for x,y in test]
    rmse = math.sqrt(fmean(d*d for d in errors))
    baseline = math.sqrt(fmean((ym-y)**2 for _,y in test))
    if turbine:
        low, high = min(xs), max(xs)
        return dict(slope=slope, intercept=intercept, rmse=rmse, baseline=baseline,
                    outside=sum(x<low or x>high for x,_ in test))
    return dict(n=len(test), rmse=rmse, baseline=baseline, bias=fmean(errors))


def events(rows):
    simultaneous = defaultdict(set)
    valid = high = 0
    for station, date, hour, pm25, _ in rows:
        if pm25:
            valid += 1
            if float(pm25) >= 150:
                high += 1
                simultaneous[date,hour].add(station)
    return dict(valid=valid, high=high, days=len({d for d,h in simultaneous}),
                shared=sum(len(v)>=4 for v in simultaneous.values()))


def matched(rows):
    readings = defaultdict(dict)
    for monitor, date, hour, value in rows:
        if hour in ('8','14') and value:
            readings[monitor,date][hour] = float(value)
    by_monitor = defaultdict(list)
    diffs = []
    for (monitor,_), pair in readings.items():
        if len(pair) == 2:
            d = pair['8']-pair['14']
            diffs.append(d)
            by_monitor[monitor].append(d)
    return dict(pairs=len(diffs), delta=fmean(diffs), exceptions=sum(v<=0 for v in diffs),
                balanced=fmean(fmean(a) for a in by_monitor.values()))


PYTHON = {'q01':lambda r: contrasts(r, True), 'q02':lambda r: contrasts(r, False),
          'q03':lambda r: regression(r, True), 'q04':lambda r: regression(r, False),
          'q05':events, 'q06':matched}

# Contrasts are recomputed using separate case aggregates. Regression uses raw sums of
# products, in contrast with the centered sums in the reference implementation.
SQL = {
    'q01': '''
        WITH subset AS (SELECT * FROM t WHERE elements BETWEEN 2 AND 6),
        d AS (SELECT elements, avg(CASE WHEN mass>=50 THEN temp END)
                -avg(CASE WHEN mass<50 THEN temp END) v FROM subset GROUP BY elements)
        SELECT (SELECT avg(CASE WHEN mass>=50 THEN temp END)-avg(CASE WHEN mass<50 THEN temp END)
                FROM subset) raw, avg(v) balanced,
        max(CASE WHEN elements=2 THEN v END) d2, max(CASE WHEN elements=3 THEN v END) d3,
        max(CASE WHEN elements=4 THEN v END) d4, max(CASE WHEN elements=5 THEN v END) d5,
        max(CASE WHEN elements=6 THEN v END) d6 FROM d''',
    'q02': '''
        WITH d AS (SELECT load, avg(CASE WHEN daytype='Weekday' THEN kwh END)
                   -avg(CASE WHEN daytype='Weekend' THEN kwh END) v FROM t GROUP BY load)
        SELECT (SELECT avg(CASE WHEN daytype='Weekday' THEN kwh END)
               -avg(CASE WHEN daytype='Weekend' THEN kwh END) FROM t) raw, avg(v) balanced,
        max(CASE WHEN load='Light_Load' THEN v END) light,
        max(CASE WHEN load='Medium_Load' THEN v END) medium,
        max(CASE WHEN load='Maximum_Load' THEN v END) heavy FROM d''',
    'q03': '''
        WITH train AS (SELECT AT x, TEY y FROM t WHERE year BETWEEN 2011 AND 2013),
        fit AS (SELECT avg(x) xm,avg(y) ym,min(x) l,max(x) h,
             (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) b FROM train),
        err AS (SELECT b,ym-b*xm a,AT<l OR AT>h isout,ym+b*(AT-xm)-TEY d,ym-TEY c
                FROM t CROSS JOIN fit WHERE year IN (2014,2015))
        SELECT max(b) slope,max(a) intercept,sum(isout) outside,avg(d*d) rmse,avg(c*c) baseline FROM err''',
    'q04': '''
        WITH valid AS (SELECT datecode,pm10 x,pm25 y FROM t WHERE pm10 IS NOT NULL AND pm25 IS NOT NULL),
        fit AS (SELECT avg(x) xm,avg(y) ym,
               (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) b FROM valid WHERE datecode<20160101),
        err AS (SELECT ym+b*(x-xm)-y d,ym-y c FROM valid CROSS JOIN fit WHERE datecode>=20160101)
        SELECT count(*) n,avg(d*d) rmse,avg(c*c) baseline,avg(d) bias FROM err''',
    'q05': '''
        WITH events AS (SELECT datecode,hour,count(DISTINCT station) sites FROM t
                       WHERE pm25>=150 GROUP BY datecode,hour)
        SELECT (SELECT count(pm25) FROM t) valid, (SELECT count(*) FROM t WHERE pm25>=150) high,
               count(DISTINCT datecode) days,sum(sites>=4) shared FROM events''',
    'q06': '''
        WITH pairs AS (SELECT a.monitor,a.no2-b.no2 d FROM t a JOIN t b
             ON a.monitor=b.monitor AND a.datecode=b.datecode
             WHERE a.hour=8 AND b.hour=14 AND a.no2 IS NOT NULL AND b.no2 IS NOT NULL),
        eq AS (SELECT avg(d) v FROM pairs GROUP BY monitor)
        SELECT count(*) pairs, avg(d) delta, sum(d<=0) exceptions,(SELECT avg(v) FROM eq) balanced FROM pairs'''
}


def evaluate(ident, path):
    with path.open(encoding='utf-8', newline='') as f:
        header, *rows = csv.reader(f)
    expected = PYTHON[ident](rows)
    if not all(c.replace('_','').isalnum() for c in header):
        raise ValueError('Invalid header')
    with sqlite3.connect(':memory:') as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA temp_store = MEMORY')
        db.execute('CREATE TABLE t (' + ','.join(f'"{k}" NUMERIC' for k in header) + ')')
        db.executemany('INSERT INTO t VALUES (' + ','.join('?' * len(header)) + ')',
                       ([x or None for x in row] for row in rows))
        result = dict(db.execute(SQL[ident]).fetchone())
    if ident in ('q03','q04'):
        for k in ('rmse','baseline'):
            result[k] = math.sqrt(result[k])
    if result.keys()!=expected.keys():
        raise ValueError(f'Independent check returned different fields for {ident}')
    for k,v in expected.items():
        if not math.isfinite(v) or not math.isfinite(result[k]) or abs(result[k]-v) > (0 if type(v) is int else 1e-7):
            raise ValueError(f'Independent check failed for {ident} {k}')
    return expected
