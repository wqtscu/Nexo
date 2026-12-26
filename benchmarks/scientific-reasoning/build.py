"""Generate public scientific reasoning tasks offline from pinned, independently verified archives."""
import argparse
import csv
import io
import json
import zipfile
from pathlib import Path

from archives import ROOT, LOCK, IDS, prepare, sha
from reference import evaluate
from tasks import TASKS

NESTED = 'PRSA2017_Data_20130301-20170228.zip'


def decode(archive, member):
    with archive.open(member) as handle:
        yield from csv.reader(io.TextIOWrapper(handle, encoding='utf-8-sig', newline=''))


def materials(raw):
    with zipfile.ZipFile(raw / '464.zip') as z:
        it = decode(z, 'train.csv')
        indices = next(it)
        keys = [indices.index(k) for k in ('number_of_elements','wtd_mean_atomic_mass','mean_Valence','critical_temp')]
        seen = set()
        for n, row in enumerate(it, 1):
            record = tuple(row)
            if record in seen:
                continue
            seen.add(record)
            yield [n] + [row[j] for j in keys]


def steel(raw):
    with zipfile.ZipFile(raw / '851.zip') as z:
        it = decode(z, 'Steel_industry_data.csv')
        header = next(it)
        assert header[1] == 'Usage_kWh' and header[8] == 'WeekStatus' and header[10] == 'Load_Type'
        for row in it:
            yield [row[0],row[8],row[10],row[1]]


def turbine(raw):
    with zipfile.ZipFile(raw / '551.zip') as z:
        seen = set()
        for year in range(2011,2016):
            it = decode(z, f'gt_{year}.csv')
            header = next(it)
            assert header[0] == 'AT' and header[7] == 'TEY'
            for i, row in enumerate(it,1):
                if tuple(row) in seen:
                    continue
                seen.add(tuple(row))
                yield [year,i,row[0],row[1],row[2],row[7]]


def beijing(raw, members):
    with zipfile.ZipFile(raw / '501.zip') as z, zipfile.ZipFile(io.BytesIO(z.read(NESTED))) as sub:
        for member in members:
            source = decode(sub, member)
            head = next(source)
            assert head[5:7] == ['PM2.5','PM10'] and head[17] == 'station'
            for row in source:
                code = f'{row[1]}{int(row[2]):02d}{int(row[3]):02d}'
                yield [row[17],code,int(row[4])] + ['' if x == 'NA' else x for x in row[5:7]]


def no2(raw):
    with zipfile.ZipFile(raw / '426021980.zip') as z, z.open('hourly_42602_1980.csv') as handle:
        rows = csv.reader(io.TextIOWrapper(handle, encoding='latin-1', newline=''))
        header = next(rows)
        assert header[9:11] == ['Date Local','Time Local'] and header[13] == 'Sample Measurement'
        for row in rows:
            if row[0] != '42':
                continue
            assert row[14] == 'Parts per billion' and row[10].endswith(':00')
            yield ['-'.join(row[:5]),row[9].replace('-',''),int(row[10][:2]),row[13]]


def selections(raw):
    with zipfile.ZipFile(raw / '501.zip') as z, zipfile.ZipFile(io.BytesIO(z.read(NESTED))) as sub:
        stations = sorted(k for k in sub.namelist() if k.endswith('.csv'))
        assert len(stations) == 12 and not set(stations[:6]).intersection(stations[6:])
    yield 464, ['train.csv'], 'First occurrence of each exact 82-field source record, original one-based row_id', \
        ['row_id','elements','mass','valence','temp'], 1, 21197, materials(raw)
    yield 851, ['Steel_industry_data.csv'], 'Complete 2018 table, timestamps preserved verbatim', \
        ['timestamp','daytype','load','kwh'], 1, 35040, steel(raw)
    yield 551, [f'gt_{y}.csv' for y in range(2011,2016)], 'All years, first occurrence of each exact 11-field source record. Original annual row numbers', \
        ['year','row_id','AT','AP','AH','TEY'], 2, 36726, turbine(raw)
    for members in (stations[:6],stations[6:]):
        yield 501, [NESTED+'!'+m for m in members], 'Complete stations, ordered by member name, NA converted to empty', \
            ['station','datecode','hour','pm25','pm10'], 3, 210384, beijing(raw,members)
    yield 426021980, ['hourly_42602_1980.csv'], 'All state code 42 records. Instrument ID joins the first five fields. Local date and hour.', \
        ['monitor','datecode','hour','no2'], 3, 142164, no2(raw)


def save(path, obj):
    tmp = path.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    tmp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT/'corpus')
    parser.add_argument('--raw', type=Path)
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True,exist_ok=True)
    raw = args.raw or out/'raw'
    prepare(raw, args.offline)
    manifest, evidence = [], []
    used = set()
    for i, (uid, members, method, header, nkeys, count, values) in enumerate(selections(raw),1):
        ident = f'q{i:02d}'
        path = out / f'{ident}.csv'
        source = LOCK[str(uid)]
        for member in members:
            if (uid,member) in used:
                raise ValueError('Repeated source member')
            used.add((uid,member))
        observed = set()
        with path.open('w',encoding='utf-8',newline='') as f:
            writer = csv.writer(f,lineterminator='\n')
            writer.writerow(header)
            for row in values:
                key = tuple(row[:nkeys])
                if key in observed or len(row) != len(header):
                    raise ValueError(f'Invalid or nonunique observation key in {ident}')
                observed.add(key)
                writer.writerow(row)
        size = path.stat().st_size
        if not (count == len(observed) <= 240000 and size < 14*1024**2 and 2 <= len(header) <= 9):
            raise ValueError(f'Unexpected size in {ident}: {len(observed)} rows {size} bytes')
        digest = sha(path.read_bytes())
        expected = evaluate(ident,path)
        tolerance = {k: 0 if type(v) is int else 0.0001 for k,v in expected.items()}
        body, rubric = TASKS[ident]
        q = ('对附件整表计算，不抽样。' + body +
             '只返回一个 JSON 对象，数值键为 ' + '、'.join(expected) +
             '，再加一个字符串键 diagnosis，用简短中文说明判断、依据与下一步。'
             '计数用整数，其他数值至少保留六位小数或给出原值。不要输出其他键、代码块或对象外的内容。')
        manifest.append(dict(id=ident, split='science', csv=path.name, question=q, expected=expected,
                             tolerance=tolerance, url=source['url'], rows=count, bytes=size, sha256=digest,
                             questionSha256=sha(q.encode()), rubric=rubric))
        evidence.append(dict(id=ident, source_id=uid, source=source, members=members, selection=method,
                             columns=header, key=header[:nkeys], rows=count, bytes=size, csv_sha256=digest))
        print('Verified',ident,count,size,flush=True)
    if len(evidence)!=len(TASKS) or {r['source_id'] for r in evidence}!=set(IDS):
        raise ValueError('Incomplete corpus')
    save(out/'provenance.json',evidence)
    save(out/'manifest.json',manifest)
    print('Total rows',sum(t['rows'] for t in manifest))


if __name__ == '__main__':
    main()
