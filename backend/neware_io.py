"""Pinned, local-only Neware adapter. Raw bytes are retained, never rewritten.

NewareNDA decodes the vendor format. This module validates it, records reconstruction,
normalizes units and defines charge-first cycle/closed-step aggregation explicitly.
"""
import csv
import hashlib
import io
import json
import math
import shutil
import tempfile
import zipfile
from collections import defaultdict
from importlib.metadata import version
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree as ET

VERSION = 'neware-adapter/1.0'
READER_VERSION = '2026.6.11'
MAX_BYTES = 100 * 1024 * 1024
MAX_UNPACKED = 256 * 1024 * 1024
STATES = {'Rest': ('rest', 'rest'), 'CC_Chg': ('charge', 'CC'),
          'CC_DChg': ('discharge', 'CC'), 'CC_Dchg': ('discharge', 'CC'),
          'CV_Chg': ('charge', 'CV'), 'CV_DChg': ('discharge', 'CV'),
          'CCCV_Chg': ('charge', 'CV'), 'CCCV_DChg': ('discharge', 'CV')}

def supported(file):
    return Path(file).suffix.lower() in ('.nda', '.ndax')

def digest(file):
    h = hashlib.sha256()
    with Path(file).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''): h.update(chunk)
    return h.hexdigest()

def preflight(file):
    file = Path(file)
    if not supported(file): raise ValueError('请选择新威 .nda 或 .ndax 文件')
    if file.stat().st_size > MAX_BYTES: raise ValueError('新威文件超过 100 MB')
    if file.stat().st_size < 16: raise ValueError('新威文件为空或被截断')
    info = {'xml': {}, 'members': []}
    if file.suffix.lower() == '.ndax':
        try:
            with zipfile.ZipFile(file) as z:
                entries = z.infolist(); names = [i.filename for i in entries]
                if len(entries) > 128 or len(set(names)) != len(names): raise ValueError('NDAX 成员过多或重名')
                if sum(i.file_size for i in entries) > MAX_UNPACKED: raise ValueError('NDAX 解压后超过 256 MB')
                if 'data.ndc' not in names: raise ValueError('NDAX 缺少 data.ndc')
                for i in entries:
                    if i.flag_bits & 1 or PurePosixPath(i.filename).name != i.filename or '\\' in i.filename:
                        raise ValueError('NDAX 包含加密或不安全的成员路径')
                    if i.filename.lower().endswith('.xml'):
                        if i.file_size > 2 * 1024 * 1024: raise ValueError('NDAX XML 过大')
                        raw = z.read(i); normalized = raw.replace(b'\x00', b'').upper()
                        if b'<!DOCTYPE' in normalized or b'<!ENTITY' in normalized: raise ValueError('NDAX XML 不允许实体定义')
                        try: text = raw.decode('utf-8-sig')
                        except UnicodeDecodeError: text = raw.decode('gb18030')
                        info['xml'][i.filename] = ET.fromstring(text)
                info['members'] = names
        except (zipfile.BadZipFile, ET.ParseError, UnicodeError) as e:
            raise ValueError('NDAX 容器或 XML 损坏，未导入') from e
    return info

def observed_indices(file, info):
    """Mark sparse runInfo anchors BEFORE the reader's documented reconstruction."""
    if 'data_runInfo.ndc' not in info['members']: return None
    from NewareNDA.NewareNDAx import read_ndc
    with tempfile.TemporaryDirectory(prefix='voltfigure-neware-') as folder:
        p = Path(folder) / 'data_runInfo.ndc'
        with zipfile.ZipFile(file) as z: p.write_bytes(z.read('data_runInfo.ndc'))
        df = read_ndc(str(p))
    if 'Index' not in df or 'Time' not in df: raise ValueError('新威 runInfo 结构不受支持')
    return set(int(v) for v in df.loc[df['Time'].notna(), 'Index'])

def protocol_info(info):
    result = {'steps': [], 'parameter_revisions': []}
    for name, xml in info['xml'].items():
        if name.startswith(('Step', 'EditStep')):
            result['parameter_revisions'].append(name)
            if name == 'Step.xml':
                head = xml.find('./config/Head_Info')
                if head is not None:
                    result['unverified_header_values'] = {k: head.find(k).get('Value') for k in ('SCQ', 'SCQ_F', 'MultCap', 'RateType') if head.find(k) is not None}
                for step in xml.findall('./config/Step_Info/*'):
                    values = {k: step.find('./Limit/Main/' + k).get('Value') for k in ('Rate', 'Curr', 'Stop_Volt') if step.find('./Limit/Main/' + k) is not None}
                    if values: result['steps'].append({'step_index': step.get('Step_ID'), 'raw_values': values})
        if name == 'TestInfo.xml':
            test = xml.find('./config/TestInfo')
            if test is not None: result['test'] = {k: test.get(k) for k in ('SN', 'StartTime', 'DevType', 'ChlID', 'ModifyCount') if test.get(k)}
    return result

def summarize(rows):
    """Sum each closed step's terminal accumulator ONCE, in recorded order.

    Exclude leading unpaired discharge, an unfinished final step, reconstructed
    endpoints, accumulator resets, and charge/discharge order anomalies.
    """
    grouped = defaultdict(list)
    for r in rows: grouped[(r['cell_id'], int(r['cycle_index']))].append(r)
    summaries, excluded = [], []
    for (cell, cycle), records in grouped.items():
        active = [r for r in records if r['phase'] != 'rest']
        if not active: continue
        segments = []
        for r in active:
            if not segments or segments[-1][-1]['segment_id'] != r['segment_id']: segments.append([])
            segments[-1].append(r)
        phases = [s[0]['phase'] for s in segments]
        reason = None
        if phases[0] != 'charge' or 'discharge' not in phases: reason = '缺少按顺序配对的充放电'
        elif 'charge' in phases[phases.index('discharge'):]: reason = '循环内充放电顺序不明确'
        elif any(int(s[-1]['step_closed']) != 1 for s in segments): reason = '末工步尚无结束边界'
        elif any(s[-1]['capacity_source'] != 'recorded' for s in segments): reason = '工步终值由读取库重建，未用于循环汇总'
        elif any(any(float(b['capacity_mAh']) < float(a['capacity_mAh']) - 1e-6 for a, b in zip(s, s[1:])) for s in segments): reason = '工步内容量回退'
        if reason:
            excluded.append({'cell_id': cell, 'cycle_index': cycle, 'reason': reason}); continue
        item = {'cell_id': cell, 'cycle_index': cycle}
        for phase in ('charge', 'discharge'):
            parts = [s for s in segments if s[0]['phase'] == phase]
            item[phase + '_capacity_mAh'] = sum(float(s[-1]['capacity_mAh']) for s in parts)
            item[phase + '_energy_Wh'] = sum(float(s[-1]['energy_Wh']) for s in parts)
        if item['charge_capacity_mAh'] <= 0:
            excluded.append({'cell_id': cell, 'cycle_index': cycle, 'reason': '充电容量非正'}); continue
        summaries.append(item)
    return summaries, excluded

def read(file):
    info = preflight(file)
    import NewareNDA
    if version('NewareNDA') != READER_VERSION: raise ValueError('新威读取库版本与已核验版本不符，请使用随程序提供的依赖')
    try:
        if Path(file).suffix != Path(file).suffix.lower():
            with tempfile.TemporaryDirectory(prefix='voltfigure-neware-case-') as folder:
                copy=Path(folder)/('source'+Path(file).suffix.lower());shutil.copyfile(file,copy)
                df = NewareNDA.read(str(copy), software_cycle_number=False, log_level='ERROR')
        else: df = NewareNDA.read(str(file), software_cycle_number=False, log_level='ERROR')
    except Exception as e:
        raise ValueError('新威读取失败：文件损坏或尚未适配的设备格式（' + type(e).__name__ + '）') from e
    if len(df) == 0: raise ValueError('新威文件没有有效数据记录')
    if len(df) > 200000: raise ValueError('新威文件超过当前 20 万行上限，请分段导出')
    required = {'Index', 'Cycle', 'Step', 'Step_Index', 'Status', 'Time', 'Voltage', 'Current(mA)', 'Charge_Capacity(mAh)', 'Discharge_Capacity(mAh)', 'Charge_Energy(mWh)', 'Discharge_Energy(mWh)', 'Timestamp'}
    if not required <= set(df.columns): raise ValueError('新威字段不完整，未自动猜测列')
    if df['Index'].duplicated().any() or (df['Index'].diff().dropna() <= 0).any(): raise ValueError('新威记录号重复或倒退，未排序修复')
    states = set(df['Status']); unknown = states - set(STATES)
    if unknown: raise ValueError('新威工步类型尚未适配：' + ', '.join(sorted(map(str, unknown))))
    protocol = protocol_info(info); cell = protocol.get('test', {}).get('SN') or Path(file).stem
    observed = observed_indices(file, info)
    rows = []; cycle = 1; previous_phase = None; previous_segment = None; offset = 0.0
    for item in df.to_dict('records'):
        phase, control = STATES[item['Status']]; seg = int(item['Step']); t = float(item['Time'])
        if phase != 'rest':
            if phase == 'charge' and previous_phase == 'discharge': cycle += 1
            previous_phase = phase
        if seg != previous_segment:
            if previous_segment is not None and seg <= previous_segment: raise ValueError('新威工步序号倒退或重复，未自动合并')
            if rows: offset += rows[-1]['segment_time_s']
            previous_segment = seg
        elif rows and t < rows[-1]['segment_time_s']: raise ValueError('新威工步时间倒退，未自动重排')
        charge, discharge = float(item['Charge_Capacity(mAh)']), float(item['Discharge_Capacity(mAh)'])
        cap = charge if phase == 'charge' else discharge if phase == 'discharge' else 0.0
        energy = float(item['Charge_Energy(mWh)'] if phase == 'charge' else item['Discharge_Energy(mWh)'] if phase == 'discharge' else 0.0) / 1000
        row = {'source_row': int(item['Index']), 'cell_id': cell, 'cycle_index': cycle,
               'source_cycle_index': int(item['Cycle']), 'segment_id': str(seg), 'step_index': int(item['Step_Index']),
               'source_status': item['Status'], 'phase': phase, 'control': control,
               'segment_time_s': t, 'test_time_s': offset + t, 'timestamp': str(item['Timestamp']),
               'voltage_V': float(item['Voltage']), 'current_A': float(item['Current(mA)']) / 1000,
               'capacity_mAh': cap, 'source_charge_capacity_mAh': charge, 'source_discharge_capacity_mAh': discharge,
               'energy_Wh': energy, 'capacity_source': 'recorded' if observed is None or int(item['Index']) in observed else 'reader_reconstructed',
               'step_closed': 0}
        if any(not math.isfinite(row[k]) for k in ('segment_time_s', 'voltage_V', 'current_A', 'capacity_mAh', 'energy_Wh')) or t < 0 or cap < 0: raise ValueError('新威记录存在无效时间、电流、电压或容量')
        for col in df.columns:
            if col not in required:
                value = item[col]
                row['source_' + col] = '' if value is None or isinstance(value, float) and not math.isfinite(value) else str(value)
        rows.append(row)
    last_segment = rows[-1]['segment_id']
    for row in rows: row['step_closed'] = int(row['segment_id'] != last_segment)
    summary, excluded = summarize(rows)
    rate_cycles = []
    discharge_groups = defaultdict(list)
    paired = {r['cycle_index'] for r in summary}
    for row in rows:
        if row['phase'] == 'discharge' and row['control'] == 'CC' and row['cycle_index'] in paired:
            discharge_groups[row['cycle_index']].append(row)
    import statistics
    currents = []
    for cyc, group in discharge_groups.items():
        values = [abs(r['current_A']) for r in group]; current = statistics.median(values)
        if len({r['segment_id'] for r in group}) == 1 and current > 0 and max(abs(v - current) for v in values) <= .01 * current:
            rate_cycles.append(cyc); currents.append(current)
    # A single current is not evidence of a rate-series experiment.
    if not currents or max(currents) < 1.1 * min(currents): rate_cycles = []
    caps = ['voltage_time', 'current_time']
    if any(r['control'] == 'CC' for r in rows): caps += ['gcd', 'dqdv', 'dvdq']
    if summary: caps += ['cycling', 'cycling_ce', 'coulombic_efficiency', 'energy', 'energy_efficiency']
    if rate_cycles: caps += ['rate']
    reconstructed = sum(r['capacity_source'] == 'reader_reconstructed' for r in rows)
    warnings = ['循环号按充电→放电序列重建，设备循环号保留在 source_cycle_index；两者不保证相同。',
                '未核实活性物质质量和 1C 定义：使用 mAh / 实测电流 A；协议原始参数保留供核对。',
                '循环/CE 汇总仅使用有后续工步边界且终值来自设备记录的配对；保留所有原始点。']
    if reconstructed: warnings.append(f'{reconstructed} 行的时间/容量/能量由 NewareNDA 按固定方法重建，已逐行标记；不是额外测量。')
    if excluded: warnings.append(f'{len(excluded)} 个未完成或不可配对循环未纳入汇总，详情见 metadata.neware.excluded_cycles。')
    if states == {'Rest'}: warnings.append('此文件只有静置记录，可以画电压/电流时间曲线，没有充放电/循环/倍率数据。')
    meta = {'id': 'neware-' + digest(file)[:20], 'title': Path(file).name, 'kind': 'timeseries',
            'source_url': 'User supplied local Neware instrument file', 'license': 'User-provided; redistribution rights not verified',
            'original_filename': Path(file).name, 'original_sha256': digest(file), 'capabilities': caps,
            'active_mass_g': None, 'active_mass_source': None, 'rate_reference_A': None, 'rate_reference_source': None,
            'rate_cycles': rate_cycles, 'warnings': warnings,
            'capacity_origin': 'NewareNDA step accumulators in mAh; sparse runInfo gaps reconstructed by pinned reader and flagged per row',
            'neware': {'adapter': VERSION, 'reader': 'NewareNDA', 'reader_version': READER_VERSION,
                       'cycle_rule': 'charge_after_discharge', 'summary_rule': 'closed_step_endpoints_v1',
                       'paired_cycles': len(summary), 'excluded_cycles': excluded, 'reconstructed_rows': reconstructed,
                       'paired_cycle_indices': [r['cycle_index'] for r in summary],
                       'protocol': protocol, 'raw_fields': list(df.columns)},
            'transformations': ['mA / 1000 -> A; mWh / 1000 -> Wh; phase from documented status, not current sign',
                                'Step-local time retained; elapsed active test time sums completed step clocks; timestamp retained',
                                'Charge-first sequence numbering; source device cycle number and step index retained']}
    return rows, list(rows[0]), meta

def preview(file):
    import table_io
    rows, fields, meta = read(file)
    return {'kind': 'neware', 'parser': VERSION, 'fields': fields, 'rows': len(rows), 'preview': rows[:8], 'sheets': [],
            'profile': {'columns': table_io.profile(rows, fields)}, 'warnings': meta['warnings'], 'capabilities': meta['capabilities']}

def write_csv(file, rows, fields):
    with Path(file).open('w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(rows)

def import_data(req):
    target = Path(req['target']); target.mkdir(parents=True, exist_ok=False)
    try:
        source = Path(req['path']); original = target / ('original' + source.suffix.lower())
        shutil.copyfile(source, original)
        rows, fields, meta = read(original)
        meta.update(title=source.name, original_filename=source.name, original_file=original.name)
        file = target / 'data.csv'; write_csv(file, rows, fields)
        metadata = file.with_suffix('.metadata.json'); metadata.write_text(json.dumps(meta, ensure_ascii=False, indent=2))
        return inspect(file, rows, fields, meta)
    except Exception:
        shutil.rmtree(target); raise

def inspect(file, rows, fields, meta):
    import table_io, plot_engine
    context = plot_engine.dataset_context(meta, fields, rows)
    context.update(kind='timeseries', columns=table_io.profile(rows, fields), capabilities=list(dict.fromkeys(context['capabilities'] + table_io.TYPES)))
    return {'path': str(file), 'metadata': str(Path(file).with_suffix('.metadata.json')), 'title': meta['title'], 'rows': len(rows),
            'fields': fields, 'meta': meta, 'context': context, 'sha256': digest(file), 'metadata_sha256': digest(Path(file).with_suffix('.metadata.json'))}
