"""Pinned UCI snapshots. No application imports or calls to model services."""
import csv
import hashlib
import io
import json
import shutil
import subprocess
import urllib.error
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
LOCK = json.loads((ROOT/'benchmarks/research-tables/sources.lock.json').read_text(encoding='utf-8'))
NEW = [
    (275, 'Bike Sharing Dataset', 'Hadi Fanaee-T', 'C5W894', 279992,
     'b70182d0d0508e9abbb79306ce5c0cec34869000f8220175ac83d11dbe845401'),
    (186, 'Wine Quality', 'P. Cortez, A. Cerdeira, F. Almeida, T. Matos, J. Reis', 'C56S3T', 91353,
     '3ed56667f4b828242bd732d7d1dd7f2861e54432239d7fa63877014cbb0304d4'),
    (291, 'Airfoil Self-Noise', 'T. Brooks, D. Pope, M. Marcolini', 'C5VW2C', 60126,
     '5c7767ba53ad827d3f48ba1eb9434117f4892df8f10bc4c99e118a9e8a7ae07c'),
]
for uid, name, authors, doi, n, digest in NEW:
    slug = name.lower().replace(' ', '+').replace('-', '+')
    LOCK[str(uid)] = dict(name=name, creators=[authors], dataset_doi='10.24432/'+doi,
                          url=f'https://archive.ics.uci.edu/static/public/{uid}/{slug}.zip',
                          license='CC BY 4.0', license_url='https://creativecommons.org/licenses/by/4.0/',
                          bytes=n, sha256=digest)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def archive(uid, out, cache, offline):
    source = LOCK[str(uid)]
    path = out/'raw'/f'{uid}.zip'
    if cache and (cache/path.name).is_file():
        path = cache/path.name
    if not path.is_file() and not offline:
        try:
            with urllib.request.urlopen(source['url'], timeout=90) as response:
                data = response.read(source['bytes']+1)
        except urllib.error.URLError:
            # On macOS a standalone Python may lack the system trust store.
            curl = shutil.which('curl')
            if not curl:
                raise
            data = subprocess.check_output([curl, '--disable', '--proto', '=https', '--fail',
                                            '--silent', '--show-error', '--location', '--max-time', '90',
                                            '--max-filesize', str(source['bytes']), source['url']])
        if sha(data) != source['sha256']:
            raise ValueError(f'Unexpected archive {uid}')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    if sha(path.read_bytes()) != source['sha256']:
        raise ValueError(f'Archive mismatch {uid}')
    return zipfile.ZipFile(path)


def read(z, file, delimiter=',', header=True):
    with z.open(file) as handle:
        rows = csv.reader(io.TextIOWrapper(handle, encoding='utf-8-sig', newline=''), delimiter=delimiter)
        if header:
            next(rows)
        yield from rows


def load(uid, z):
    """Return original member names, derivation, column labels, observations."""
    if uid == 182:
        m = 'slump_test.data'
        return [m], 'All mixes. 28-day strength in MPa.', 'mix cement slag ash water sp coarse fine slump flow strength', list(read(z, m))
    if uid == 198:
        m = 'Faults.NNA'
        rows = list(read(z, m, '\t', False))
        assert all(sum(map(int, r[27:])) == 1 and int(r[11])+int(r[12]) == 1 for r in rows)
        return [m,'Faults27x7_var'], 'All faults. grade is A400 indicator. scratch is K_Scatch.', \
            'area length grade thickness edge brightness scratch bumps', [[r[i] for i in (4,10,12,13,14,25,29,32)] for r in rows]
    if uid == 291:
        m = 'airfoil_self_noise.dat'
        rows = list(read(z,m,'\t',False))
        return [m], 'All spectra. Geometry identifies chord and angle.', 'hz angle chord speed displacement db geometry', \
            [r+[r[2]+'_'+r[1]] for r in rows]
    if uid == 464:
        m = 'train.csv'
        rows = list(read(z,m,header=False))
        keys = [rows[0].index(k) for k in ('number_of_elements','wtd_mean_Valence','range_atomic_radius',
                                         'mean_ThermalConductivity','critical_temp')]
        return [m], 'First occurrence of each exact complete source row.', 'elements valence radius thermal tc', \
            [[r[j] for j in keys] for r in dict.fromkeys(map(tuple,rows[1:]))]
    if uid == 551:
        names = [f'gt_{year}.csv' for year in range(2011,2016)]
        rows = [[year]+[r[j] for j in (0,2,3,5,7,9,10)] for year,m in enumerate(names,2011) for r in read(z,m)]
        return names, 'All annual observations. Repeated readings retained.', 'year temp humidity filterdrop inlet output co nox', rows
    if uid == 851:
        m = 'Steel_industry_data.csv'
        rows = []
        for r in read(z,m):
            t = datetime.strptime(r[0], '%d/%m/%Y %H:%M')
            rows.append([t.strftime('%Y%m%d'),t.month,t.strftime('%H%M'),r[1],r[2],r[5],r[8],r[10]])
        return [m], 'All recorded stamps. HHMM refers to source label, no midnight correction.', \
            'day month slot kwh reactive factor daytype load', rows
    if uid == 275:
        m = 'hour.csv'
        return [m], 'All recorded hours. Month ID is YYYYMM.', 'day month year hour work weather temp casual members trips', \
            [[r[1],r[1][:7].replace('-',''),r[1][:4]]+[r[j] for j in (5,8,9,10,14,15,16)] for r in read(z,m)]
    if uid == 186:
        names = [f'winequality-{kind}.csv' for kind in ('red','white')]
        return names, 'Concatenate both styles. Keep repeated records.', 'white acidity sugar density alcohol score', \
            [[style]+[r[j] for j in (1,3,7,10,11)] for style,m in enumerate(names) for r in read(z,m,';')]
    if uid == 849:
        m = 'Tetuan City power consumption.csv'
        rows = []
        for r in read(z,m):
            t = datetime.strptime(r[0],'%m/%d/%Y %H:%M')
            rows.append([t.strftime('%Y%m%d'), t.month,t.strftime('%H%M'),r[1],r[2],*r[6:]])
        return [m], 'All ten-minute readings, HHMM labels.', 'day month slot temp humidity z1 z2 z3', rows
    if uid == 501:
        m = 'PRSA2017_Data_20130301-20170228.zip'
        rows = []
        with zipfile.ZipFile(io.BytesIO(z.read(m))) as sub:
            names = sorted(n for n in sub.namelist() if n.endswith('.csv'))
            for n in names:
                for r in read(sub,n):
                    if r[1] not in ('2014','2015'):
                        continue
                    day = f'{r[1]}{int(r[2]):02d}{int(r[3]):02d}'
                    rows.append([r[17],day,int(r[4])]+[None if r[i]=='NA' else r[i] for i in (8,10,11)])
        return [m+'!'+n for n in names], 'Twelve stations, 2014–2015 inclusive, NA as blank.', 'station day hour no2 ozone temp', rows
    raise ValueError(uid)
