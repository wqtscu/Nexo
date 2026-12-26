"""Each expected value must agree with a second calculation on the serialized data."""
from collections import defaultdict
from math import fsum, sqrt, isclose
from statistics import fmean
import sqlite3


def scalar(ref, check):
    if ref.keys() != check.keys() or any(not isclose(v,check[k],rel_tol=1e-9,abs_tol=1e-7) for k,v in ref.items()):
        raise ValueError((ref, check))
    return ref


def contrast(rows, db, y, g, threshold, levels):
    buckets = defaultdict(lambda: ([],[]))
    groups = ([],[])
    for r in rows:
        s = r[g] >= threshold
        groups[s].append(r[y])
        buckets[tuple(r[k] for k in levels)][s].append(r[y])
    d = [fmean(b)-fmean(a) for a,b in buckets.values() if a and b]
    ref = dict(raw=fmean(groups[1])-fmean(groups[0]), common=len(d), absent=len(buckets)-len(d),
               balanced=fmean(d), negative=sum(v<0 for v in d), positive=sum(v>0 for v in d))
    expr = f'avg(case when {g}>={threshold} then {y} end)-avg(case when {g}<{threshold} then {y} end)'
    raw, = db.execute(f'select {expr} from t').fetchone()
    n,m,b,l,h = db.execute(f'''select count(v), count(*)-count(v),avg(v),sum(v<0),sum(v>0)
        from (select {expr} v from t group by {",".join(levels)})''').fetchone()
    return scalar(ref,dict(raw=raw,common=n,absent=m,balanced=b,negative=l,positive=h))


def transfer(rows, db, x, y, split, boundary):
    train = [(r[x],r[y]) for r in rows if r[split]<boundary]
    test = [(r[x],r[y]) for r in rows if r[split]>=boundary]
    xs,ys = zip(*train)
    a,b = fmean(xs),fmean(ys)
    slope = fsum((i-a)*(j-b) for i,j in train)/fsum((i-a)**2 for i in xs)
    errors = [slope*(i-a)+b-j for i,j in test]
    lo,hi = min(xs),max(xs)
    ref = dict(n=len(test),slope=slope,rmse=sqrt(fmean(e*e for e in errors)),
               baseline=sqrt(fmean((b-j)**2 for i,j in test)),bias=fmean(errors),
               outside=sum(not lo<=i<=hi for i,j in test))
    beta,m,c,left,right = db.execute(f'''select (avg({x}*{y})-avg({x})*avg({y}))/
        (avg({x}*{x})-avg({x})*avg({x})),avg({x}),avg({y}),min({x}),max({x})
        from t where {split} < ?''',(boundary,)).fetchone()
    n,sq,base,bias,num = db.execute(f'''select count(*),avg(e*e),avg(z*z),avg(e),sum(outside)
        from (select ?*{x}+?-{y} e,?-{y} z,({x} not between ? and ?) outside from t where {split}>=?)''',
        (beta,c-beta*m,c,left,right,boundary)).fetchone()
    return scalar(ref,dict(n=n,slope=beta,rmse=sqrt(sq),baseline=sqrt(base),bias=bias,outside=num))


def screen(rows, db, x, threshold, y, target):
    detected = {i for i,r in enumerate(rows) if r[x]>=threshold}
    truth = {i for i,r in enumerate(rows) if r[y]>=target}
    hits = len(detected & truth)
    ref = dict(tp=hits,fp=len(detected-truth),fn=len(truth-detected),
               precision=hits/len(detected),recall=hits/len(truth))
    tp,fp,fn,p,r = db.execute(f'''select sum(a and b),sum(a and not b),sum(not a and b),
         avg(case when a then b end),avg(case when b then a end)
         from (select {x}>=? a,{y}>=? b from t)''',(threshold,target)).fetchone()
    return scalar(ref,dict(tp=tp,fp=fp,fn=fn,precision=p,recall=r))


def paired(rows, db, y, unit, period, slot, a, b):
    pairs = defaultdict(dict)
    for r in rows:
        if r[slot] in (a,b) and r[y] is not None:
            p = pairs[r[unit],r[period]]
            if r[slot] in p:
                raise ValueError('nonunique key')
            p[r[slot]]=r[y]
    by = defaultdict(list)
    for (u,_),p in pairs.items():
        if len(p)==2:
            by[u].append(p[b]-p[a])
    diffs = [d for ds in by.values() for d in ds]
    ref = dict(pairs=len(diffs),single=len(pairs)-len(diffs),delta=fmean(diffs),
               balanced=fmean(fmean(ds) for ds in by.values()),nonPositive=sum(d<=0 for d in diffs))
    n,m,d,w,l = db.execute(f'''with diff as
        (select {unit} u, max(case when {slot}=? then {y} end)-max(case when {slot}=? then {y} end) d
         from t where {slot} in (?,?) and {y} is not null group by {unit},{period})
        select count(d),count(*)-count(d),avg(d),(select avg(v) from (select avg(d) v from diff group by u)),
        sum(d<=0) from diff''',(b,a,a,b)).fetchone()
    return scalar(ref,dict(pairs=n,single=m,delta=d,balanced=w,nonPositive=l))


def joint(rows, db, y, cutoff, unit, slot, minimum):
    events = defaultdict(set)
    valid = hits = 0
    for r in rows:
        if r[y] is not None:
            valid += 1
            if r[y]>=cutoff:
                hits += 1
                events[r['day'],r[slot]].add(r[unit])
    shared = [(d,s) for (d,s),v in events.items() if len(v)>=minimum]
    ref = dict(valid=valid,hits=hits,slots=len(events),joint=len(shared),days=len(set(d for d,s in shared)))
    n,h,k,j,d = db.execute(f'''with high as (select day,{slot},count(distinct {unit}) c from t
        where {y}>=? group by day,{slot}) select count({y}),sum({y}>=?),(select count(*) from high),
        (select count(*) from high where c>=?),(select count(distinct day) from high where c>=?) from t''',
        (cutoff,cutoff,minimum,minimum)).fetchone()
    return scalar(ref,dict(valid=n,hits=h,slots=k,joint=j,days=d))


def bounds(rows, db, y, cutoff):
    valid = [r[y] for r in rows if r[y] is not None]
    hits = sum(x>=cutoff for x in valid)
    n = len(rows)
    ref = dict(missing=n-len(valid),observed=hits/len(valid),low=hits/n,high=(hits+n-len(valid))/n)
    m,p,l,h = db.execute(f'''select count(*)-count({y}),avg({y}>=?),avg(coalesce({y}>=?,0)),
        avg(coalesce({y}>=?,1)) from t''',(cutoff,)*3).fetchone()
    return scalar(ref,dict(missing=m,observed=p,low=l,high=h))


def verify(rows, header, method, args):
    db = sqlite3.connect(':memory:')
    try:
        db.execute(f'create table t ({",".join(header)})')
        db.executemany(f'insert into t values ({",".join("?"*len(header))})', (tuple(r.values()) for r in rows))
        return method(rows,db,*args)
    finally:
        db.close()
