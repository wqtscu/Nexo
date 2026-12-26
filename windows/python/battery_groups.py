"""Bounded, offline sample selection for exported instrument tables.

Match the shared reader's delimiter and encoding conventions. No inference from
filenames, voltages, cycle labels or row position. Preserve the source hash and
all original columns for the selected sample in the archived analysis input.
"""
import csv
import hashlib
import json
from pathlib import Path
import re
import sys

COLUMNS = ('cell_id', 'sample_id', '电芯编号', '样品编号', '电池编号')
LIMIT = 32 * 1024 * 1024

def inspect(file, selection, dest):
    with file.open('rb') as source:
        raw = source.read(LIMIT+1)
    if not 0 < len(raw) <= LIMIT:
        raise ValueError('size')
    result = {'inputSHA256': hashlib.sha256(raw).hexdigest()}
    try:
        text = raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        text = raw.decode('gb18030')
    # Shared battery_pack.table ignores empty and comment lines.
    lines = (s.strip() for s in text.splitlines() if s.strip() and not s.lstrip().startswith('#'))
    first = next(lines)
    sep = next((c for c in (',', '\t', ';') if c in first), None)
    if sep:
        header = next(csv.reader([first], delimiter=sep))
    else:
        header = first.split()
    keys = [s.strip().casefold() for s in header]
    cols = [n for n in COLUMNS if n in keys]
    if not cols:
        return result
    if any(keys.count(n) != 1 for n in cols):
        return {**result, 'error':'样品编号列重复，请整理表头后重试。'}
    indices = [keys.index(n) for n in cols]
    counts = [{} for _ in cols]
    selected = []
    rows = csv.reader(lines, delimiter=sep, strict=True) if sep else (line.split() for line in lines)
    for number, row in enumerate(rows, 1):
        if number > 250000 or len(row) != len(header):
            return {**result, 'error':'数据行数超过上限或列数不一致，请核对导出表。'}
        for idx, count in zip(indices, counts):
            key = row[idx]
            if not key.strip() or len(key)>150 or re.search(r'[\x00-\x1f]', key):
                return {**result, 'error':'样品编号缺失、过长或含控制字符，请先核对。'}
            count[key] = count.get(key,0)+1
            if len(count)>500:
                return {**result, 'error':'样品超过 500 个，请先按实验批次分表。'}
        if selection and any(row[idx]==selection for idx in indices):
            selected.append(row)
    multiple = [i for i,c in enumerate(counts) if len(c)>1]
    if not multiple:
        return result
    i = multiple[0]
    idx = indices[i]
    result['cellColumn'] = header[idx]
    result['cells'] = [{'id':k,'rows':n} for k,n in counts[i].items()]
    if selection and selection in counts[i] and dest:
        selected = [r for r in selected if r[idx]==selection]
        if any(len({r[j] for r in selected})>1 for j in indices):
            return {**result, 'error':'所选编号仍包含多个样品或电芯，请按两个编号分表。'}
        original = {'source':file.name,'sha256':result['inputSHA256'],'column':header[idx],
                    'id':selection,'selectedRows':len(selected),'sourceRows':sum(counts[i].values())}
        with dest.open('x', encoding='utf-8-sig', newline='') as out:
            out.write('# Nexo '+json.dumps(original, ensure_ascii=True)+'\n')
            writer=csv.writer(out,lineterminator='\n')
            writer.writerow(header)
            writer.writerows(selected)
        result['subset']=original
    return result

if __name__=='__main__':
    file, selection, name=sys.argv[1:]
    output=inspect(Path(file),selection,Path(name) if name else None)
    sys.stdout.write(json.dumps(output,ensure_ascii=True))
