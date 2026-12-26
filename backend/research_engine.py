"""Whitelisted research calculations. The model supplies column names, never executable code."""
import copy
import csv
import json
import math
import shutil
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
import matplotlib
import table_io as table
import interpretation_query as iq

TYPES = table.TYPES
MAPPING = {'x': None, 'y': [], 'group': None, 'error': None, 'value': None, 'lower': None, 'upper': None}
ANALYSIS = {'aggregation': 'none', 'error': 'none', 'fit': 'none', 'bins': 20, 'missing': 'omit', 'sort_x': False,
            'color_map': 'auto', 'color_range': None, 'cell_labels': False, 'color_label': None, 'scientific': None}

def descriptive_summary(selected, clean, config, numeric_fields, required):
    """Describe exactly the complete source records used by this computation."""
    kind, mapping = config['plot_type'], config['mapping']
    numeric_fields = list(dict.fromkeys(numeric_fields))
    role = {field: 'measured_value' for field in mapping['y']}
    if mapping['x'] in numeric_fields: role[mapping['x']] = 'numeric_x'
    if mapping['value']: role[mapping['value']] = 'cell_value'
    if kind == 'forest': role[mapping['y'][0]] = 'supplied_estimate'
    for key in ('error', 'lower', 'upper'):
        if mapping[key]: role[mapping[key]] = 'supplied_' + key
    fields = numeric_fields[:8]
    def describe(records, selected_fields):
        return [{'column': field, 'role': role.get(field, 'source_value'),
                 **table.numeric_summary([row[field] for _, row in records])} for field in selected_fields]
    group_by = [mapping['group']] if mapping['group'] else []
    if kind in ('bar', 'forest') or config['analysis']['aggregation'] == 'mean' and kind in ('line', 'scatter'):
        group_by += [mapping['x']]
    if kind == 'heatmap': group_by = [mapping['x'], mapping['y'][0]]
    group_by = list(dict.fromkeys(field for field in group_by if field))
    counts, buckets = {}, {}
    if group_by:
        for record in clean:
            key = tuple(str(record[1][field]) for field in group_by)
            counts[key] = counts.get(key, 0) + 1
            if key not in buckets and len(buckets) < 8: buckets[key] = []
            if key in buckets: buckets[key].append(record)
    summary = {'method': 'descriptive_summary', 'scope': 'figure_source_records',
               'data_scope': 'complete source records after the stored filters; before aggregation, fitting, density estimation, layout jitter or axis clipping',
               'n_scope': 'supplied_estimate_rows_not_underlying_sample_size' if kind == 'forest' else 'complete_source_records',
               'selected_rows': len(selected), 'used_rows': len(clean), 'missing_rows': len(selected)-len(clean),
               'sd_ddof': 1, 'numeric_field_count': len(numeric_fields), 'fields_truncated': len(numeric_fields) > len(fields),
               'fields': describe(clean, fields), 'group_by': group_by, 'group_count': len(counts),
               'groups_truncated': len(counts) > len(buckets),
               'groups': [{'values': list(key), 'n': counts[key], 'fields': describe(records, fields[:4]),
                           'fields_truncated': len(numeric_fields) > 4} for key, records in buckets.items()],
               'missing_by_field': [{'column': field, 'missing': sum(table.absent(row.get(field)) for _, row in selected)} for field in required[:12]],
               'missing_fields_truncated': len(required) > 12,
               'inference_performed': False, 'fit_performed': False}
    return summary

def merge(config, patch):
    import plot_engine as p
    patch = copy.deepcopy(patch)
    config = copy.deepcopy(config)
    kind = patch.get('plot_type', config['plot_type'])
    if kind not in TYPES:
        for key in ('mapping', 'analysis', 'filters'):
            config.pop(key, None)
            if key in patch:
                raise ValueError('电化学图使用已核实实验字段，不能附加通用表格计算配置')
        return p.merge_patch(config, patch)
    ext = {}
    for name, default in [('mapping', MAPPING), ('analysis', ANALYSIS)]:
        old = config.pop(name, default)
        incoming = patch.pop(name, {})
        if not isinstance(incoming, dict) or set(incoming)-set(default):
            raise ValueError('未知或无效的 '+name+' 字段')
        if name == 'mapping' and kind in ('box', 'violin') and incoming.get('x'):
            category = incoming['x']
            if incoming.get('group') not in (None, category):
                raise ValueError('箱线图和小提琴图只支持一个横轴分组字段，请统一 x 与 group')
            incoming.update(x=None, group=category)
        ext[name] = {**default, **old, **incoming}
        if name=='analysis' and isinstance(incoming.get('scientific'),dict):
            ext[name]['scientific']={**(old.get('scientific') or {}),**incoming['scientific']}
    ext['filters'] = patch.pop('filters', config.pop('filters', []))
    config['plot_type'] = 'cycling'
    patch['plot_type'] = 'cycling'
    result = p.merge_patch(config, patch)
    result.update(ext, plot_type=kind)
    m, a = result['mapping'], result['analysis']
    from scientific_analysis import validate as validate_scientific
    a['scientific']=validate_scientific(a['scientific'])
    if a['scientific'] and a['scientific']['operation']!='none':
        if kind not in ('line','scatter') or a['aggregation']!='none' or a['fit']!='none' or a['error']!='none' or result['derived_series']:
            raise ValueError('科学分析使用 line/scatter，不能同时聚合、普通拟合、统计误差或仿射派生')
        if any(m[k] for k in ('error','value','lower','upper')):raise ValueError('科学分析不能混入普通误差列或热图映射')
    if not isinstance(m['y'], list) or len(m['y']) > 40 or len(m['y']) != len(set(m['y'])):
        raise ValueError('mapping.y 需要不重复的字段名称列表，最多 40 列')
    for field in [m['x'], m['group'], m['error'], m['value'], m['lower'], m['upper'], *m['y']]:
        if field is not None and (not isinstance(field, str) or not field.strip() or len(field) > 200):
            raise ValueError('映射必须引用实际表头名称')
    for key, choices in [('aggregation', ['none', 'mean']), ('error', ['none', 'sd', 'sem']), ('fit', ['none', 'linear']), ('missing', ['omit', 'error'])]:
        if a[key] not in choices:
            raise ValueError('不支持的统计方法 '+key+'；不能自由改写计算过程')
    if type(a['bins']) is not int or not 2 <= a['bins'] <= 100:
        raise ValueError('直方图分箱数需为 2–100 的整数')
    if type(a['sort_x']) is not bool:
        raise ValueError('sort_x 必须是布尔值')
    if a['color_map'] not in ('auto', 'viridis', 'cividis', 'coolwarm', 'magma', 'plasma', 'Blues'):
        raise ValueError('不支持的热图色带')
    if type(a['cell_labels']) is not bool:
        raise ValueError('cell_labels 必须是布尔值')
    if a['color_label'] is not None and (not isinstance(a['color_label'],str) or len(a['color_label'])>200):
        raise ValueError('色带标题过长或格式无效')
    if a['color_range'] is not None and (not isinstance(a['color_range'],list) or len(a['color_range'])!=2 or any(type(v) not in (int,float) or not math.isfinite(v) for v in a['color_range']) or a['color_range'][0]>=a['color_range'][1]):
        raise ValueError('color_range 必须是递增的有限数值 [min,max]')
    if kind not in ('heatmap','correlation') and (a['color_map']!='auto' or a['color_range'] is not None or a['cell_labels'] or a['color_label'] is not None):
        raise ValueError('色带与单元格标签仅用于热图或相关矩阵')
    if not isinstance(ext['filters'], list) or len(ext['filters']) > 12:
        raise ValueError('筛选条件超过上限或格式无效')
    for f in ext['filters']:
        if not isinstance(f, dict) or set(f) != {'column', 'op', 'value'} or f['op'] not in ('eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'in'):
            raise ValueError('筛选格式为 column / op(eq,ne,gte,lte,in) / value')
        if f['op'] == 'in' and (not isinstance(f['value'], list) or len(f['value']) > 100):
            raise ValueError('in 筛选需要最多 100 个值的列表')
    if a['fit'] != 'none' and kind not in ('scatter', 'line'):
        raise ValueError('线性拟合仅支持散点图和折线图')
    if a['error'] != 'none' and (a['aggregation'] != 'mean' or kind not in ('line', 'scatter', 'bar')):
        raise ValueError('SD/SEM 误差线需要明确按组计算均值，仅支持折线、散点或柱状图')
    if m['error'] and (a['aggregation'] != 'none' or a['error'] != 'none' or kind not in ('line', 'scatter', 'bar', 'forest')):
        raise ValueError('已有误差列只能直接显示，不能同时计算聚合误差')
    if kind in ('box', 'violin', 'histogram', 'correlation', 'ecdf', 'strip', 'raincloud', 'forest') and a['aggregation'] != 'none':
        raise ValueError('当前图型不能同时进行均值聚合')
    if bool(m['lower']) != bool(m['upper']):
        raise ValueError('界限列 lower 和 upper 必须同时指定')
    if (m['lower'] or m['upper']) and (kind not in ('forest','line','scatter') or m['error'] or a['aggregation']!='none' or len(m['y'])!=1):
        raise ValueError('上下界限用于单个估计列的森林图/XY图，不能同时聚合或使用对称误差列')
    if kind in ('ecdf', 'strip', 'raincloud') and (m['x'] or m['value']):
        raise ValueError('分布图使用数值 y 列和可选 group，不能附加 x 或 value 映射')
    if kind == 'forest' and (len(m['y']) != 1 or m['value']):
        raise ValueError('森林图需要一个估计值 y 列，不接受 value 映射')
    if result['derived_series'] and kind not in ('line', 'scatter'):
        raise ValueError('派生曲线仅支持折线和散点图，原始数据保持不变')
    return result

def compute(rows, fields, c):
    if c['analysis'].get('scientific',{}):
        if c['analysis']['scientific']['operation']!='none':
            from scientific_analysis import compute as scientific_compute
            return scientific_compute(rows,fields,c)[:5]
    kind, m, a = c['plot_type'], c['mapping'], c['analysis']
    names = [m['x'], m['group'], m['error'], m['value'], m['lower'], m['upper'], *m['y']] + [f['column'] for f in c['filters']]
    missing = [x for x in names if x is not None and x not in fields]
    if missing:
        raise ValueError('数据缺少指定字段：'+', '.join(map(str, missing)))
    if kind != 'heatmap' and not m['y']:
        raise ValueError('尚未指定 y 字段；请根据实际列名选择绘图变量')
    if kind in ('scatter', 'line', 'bar', 'heatmap', 'forest') and not m['x']:
        raise ValueError('此图需要实际 x 字段，不能猜测时间或实验条件')
    if kind == 'heatmap' and (len(m['y']) != 1 or not m['value']):
        raise ValueError('热图需要 x、一个 y 类别列和 value 数值列')
    if kind == 'correlation' and (len(m['y']) < 2 or m['group']):
        raise ValueError('相关矩阵需至少两个数值列；分组矩阵请分别筛选后生成')
    warnings, methods = [], []
    selected = list(iq.filtered_records(rows, c['filters']))
    if not selected: raise ValueError('筛选后没有数据，未生成图形')
    if c['filters']: methods.append({'method': 'explicit_filters', 'filters': c['filters'], 'input_rows': len(rows), 'selected_rows': len(selected)})
    required = list(dict.fromkeys(x for x in [m['x'] if kind != 'correlation' else None, m['group'], m['error'], m['value'], m['lower'], m['upper'], *m['y']] if x))
    clean, omitted = [], []
    numeric_fields = list(m['y']) if kind != 'heatmap' else [m['value']]
    numeric_fields += [m['x']] if kind in ('line', 'scatter') else []
    numeric_fields += [m['error']] if m['error'] else []
    numeric_fields += [f for f in (m['lower'], m['upper']) if f]
    for rownum, r in selected:
        if any(table.absent(r.get(f)) for f in required):
            omitted.append(rownum)
            continue
        for f in numeric_fields:
            if table.number(r[f]) is None:
                raise ValueError(f'第 {rownum} 行「{f}」不是有限数值，不能静默删除或转换')
        clean.append((rownum, r))
    if omitted and a['missing'] == 'error': raise ValueError(f'所选字段有 {len(omitted)} 行缺失，已停止；可以明确要求按完整行绘制')
    if omitted: warnings.append(f'按完整行规则排除 {len(omitted)} 行缺失值；原始文件保留。')
    if not clean: raise ValueError('所选字段没有完整的有效行')
    methods.append({'method': 'complete_case', 'policy': a['missing'], 'input_rows': len(selected), 'used_rows': len(clean), 'omitted_rows': omitted})
    methods.append(descriptive_summary(selected, clean, c, numeric_fields, required))
    points = []
    def point(series, x, y, **extra):
        if any(isinstance(v,(int,float,np.number)) and not math.isfinite(float(v)) for v in [x,y,*extra.values()]):raise ValueError('统计计算产生了非有限数值，请检查量纲、数值范围或零方差')
        points.append({'series': series, 'x': float(x), 'y': float(y), 'phase': 'data', 'cell_id': series, **extra})
    if kind == 'correlation':
        data = np.array([[float(r[f]) for f in m['y']] for _, r in clean])
        if len(data) < 3 or np.any(np.std(data, axis=0) == 0):
            raise ValueError('Pearson 相关需至少 3 个完整样本且每一列有变异')
        corr = np.corrcoef(data, rowvar=False)
        for j, yf in enumerate(m['y']):
            for i, xf in enumerate(m['y']): point('Pearson r', i, j, value=float(corr[j, i]), x_category=xf, y_category=yf, n=len(clean))
        pairs = [{'x_column': m['y'][i], 'y_column': m['y'][j], 'r': float(corr[j, i])}
                 for j in range(len(m['y'])) for i in range(j)]
        methods.append({'method': 'Pearson correlation', 'n': len(clean), 'missing': 'listwise complete cases; same n for all cells', 'significance_test': False,
                        'coefficients': pairs[:24], 'coefficient_count': len(pairs), 'coefficients_truncated': len(pairs) > 24})
        xlabel = ylabel = ''
    elif kind == 'heatmap':
        if m['group']: raise ValueError('单张热图不接受 group；可筛选各组后分别绘制')
        xs, ys = [], []
        cells = defaultdict(list)
        for rownum, r in clean:
            x, y = str(r[m['x']]), str(r[m['y'][0]])
            if x not in xs: xs.append(x)
            if y not in ys: ys.append(y)
            cells[(x, y)].append(float(r[m['value']]))
        if len(xs)*len(ys) > 10000: raise ValueError('热图超过 1 万单元格，请筛选数据')
        for (x, y), vals in cells.items():
            if len(vals) > 1 and a['aggregation'] != 'mean': raise ValueError('热图有重复坐标，请明确要求均值聚合或筛选唯一单元格')
            point(m['value'], xs.index(x), ys.index(y), value=float(np.mean(vals)), x_category=x, y_category=y, n=len(vals))
        absent_cells = len(xs)*len(ys)-len(cells)
        if absent_cells: warnings.append(f'热图有 {absent_cells} 个未测单元格，保持空白，不填零。')
        methods.append({'method': 'long-form heatmap', 'aggregation': a['aggregation'], 'missing_cells': absent_cells})
        xlabel, ylabel = m['x'], m['y'][0]
    else:
        series = defaultdict(list)
        for rownum, r in clean:
            for y in m['y']:
                group = str(r[m['group']]) if m['group'] else None
                name = (group if len(m['y']) == 1 else group+' · '+y) if group else y
                series[name].append((rownum, r, y))
        if len(series) > 40: raise ValueError('曲线或分组超过 40 个，请先筛选')
        categories = list(dict.fromkeys(str(r[m['x']]) for _, r in clean)) if kind in ('bar', 'forest') else []
        for si, (name, records) in enumerate(series.items()):
            vals = np.array([float(r[y]) for _, r, y in records])
            if kind == 'ecdf':
                values, counts = np.unique(vals, return_counts=True)
                cumulative = np.cumsum(counts)
                for value, count, total in zip(values, counts, cumulative):
                    point(name, value, int(total)/len(vals), n=len(vals), count=int(count), cumulative_count=int(total))
                methods.append({'method': 'empirical cumulative distribution; F(x)=count(values<=x)/n; right-continuous; ties counted together', 'series': name, 'n': len(vals), 'unique_values': len(values), 'normalization': 'probability', 'smoothing': False})
            elif kind in ('strip', 'raincloud'):
                if kind == 'raincloud' and (len(vals) < 2 or np.ptp(vals) == 0):
                    raise ValueError('雨云图的 KDE 各组至少需两个有变异的样本；恒定或单个样本可用散点分布图')
                for (rownum, _, _), y in zip(records, vals):
                    # Fixed source-row sequence affects layout only, never measured y.
                    fraction = (rownum * 0.6180339887498949) % 1
                    jitter = (fraction-.5)*.32 if kind == 'strip' else .17+fraction*.18
                    point(name, si+jitter, y, source_row=rownum, x_category=name, x_center=si, layout_jitter=jitter)
                methods.append({'method': 'raw observations; deterministic horizontal layout jitter' if kind == 'strip' else 'raincloud: raw observations + half Gaussian KDE (Scott bandwidth; 100 evaluation points) + box (linear quartiles; 1.5 IQR whiskers)', 'series': name, 'n': len(vals), 'jitter': 'source-row golden-ratio sequence; horizontal layout only', 'measured_values_unchanged': True, **({'median': float(np.median(vals)), 'q1': float(np.quantile(vals,.25)), 'q3': float(np.quantile(vals,.75)), 'kde_bandwidth': 'scott', 'kde_evaluation_points': 100} if kind == 'raincloud' else {})})
            elif kind == 'forest':
                seen = set()
                for rownum, row, field in records:
                    category = str(row[m['x']])
                    if category in seen:
                        raise ValueError('森林图同组同类别有多条估计值，请明确分组或筛选，不会自动聚合')
                    seen.add(category)
                    estimate = float(row[field])
                    error = float(row[m['error']]) if m['error'] else 0
                    if error < 0: raise ValueError('误差列不能是负值')
                    lower = float(row[m['lower']]) if m['lower'] else estimate-error
                    upper = float(row[m['upper']]) if m['upper'] else estimate+error
                    if lower > estimate or upper < estimate:
                        raise ValueError(f'第 {rownum} 行界限必须满足 lower ≤ estimate ≤ upper')
                    category_index = categories.index(category)
                    display_y = category_index+(si-(len(series)-1)/2)*.56/len(series)
                    point(name, estimate, display_y, source_row=rownum, y_category=category, y_center=category_index, x_error_low=estimate-lower, x_error_high=upper-estimate, supplied_lower=lower, supplied_upper=upper)
                methods.append({'method': 'forest plot; supplied point estimates and supplied intervals only; no aggregation or inferential calculation', 'series': name, 'n': len(records), 'n_scope': 'displayed_estimates_not_underlying_sample_size', 'estimate_column': m['y'][0], 'interval': 'supplied bounds' if m['lower'] else 'supplied symmetric error' if m['error'] else 'none', 'error_column': m['error'], 'lower_column': m['lower'], 'upper_column': m['upper'], 'confidence_level': None, 'significance_test': False})
            elif kind in ('box', 'violin'):
                if kind == 'violin' and (len(vals) < 2 or np.ptp(vals) == 0): raise ValueError('小提琴图各组至少需两个有变异的样本')
                for (rownum, _, _), y in zip(records, vals): point(name, si, y, source_row=rownum, x_category=name)
                methods.append({'method': 'box: linear quartiles, 1.5 IQR whiskers, show outliers' if kind == 'box' else 'violin: Gaussian KDE, Scott bandwidth, 100 evaluation points', 'series': name, 'n': len(vals), 'median': float(np.median(vals))})
            elif kind == 'histogram':
                # Shared bin edges make group comparisons meaningful.
                all_values = [float(r[y]) for _, r in clean for y in m['y']]
                edges = np.histogram_bin_edges(all_values, bins=a['bins'])
                counts, _ = np.histogram(vals, bins=edges)
                for i, count in enumerate(counts): point(name, (edges[i]+edges[i+1])/2, int(count), bin_left=float(edges[i]), bin_right=float(edges[i+1]), n=int(count))
                methods.append({'method': 'equal-width histogram; shared edges; counts', 'series': name, 'n': len(vals), 'bins': a['bins'], 'edges': edges.tolist()})
            else:
                grouped = defaultdict(list)
                aggregate_groups = []
                for rownum, r, y in records:
                    x = categories.index(str(r[m['x']])) if kind == 'bar' else float(r[m['x']])
                    grouped[x].append((rownum, r, y))
                if kind == 'bar' and a['aggregation'] == 'none' and any(len(v) > 1 for v in grouped.values()):
                    raise ValueError('同组同类别有多条记录；请明确选择均值柱状图，或使用箱线/小提琴图展示分布')
                ordered = sorted(grouped.items()) if a['sort_x'] else grouped.items()
                if a['aggregation'] == 'none':
                    ordered = [(categories.index(str(r[m['x']])) if kind == 'bar' else float(r[m['x']]), [(rn,r,y)]) for rn,r,y in records]
                    if a['sort_x']: ordered.sort(key=lambda item:item[0])
                for x, block in ordered:
                    display_x = x + (si-(len(series)-1)/2)*.72/len(series) if kind == 'bar' else x
                    if a['aggregation'] == 'mean':
                        v = [float(r[y]) for _, r, y in block]
                        if a['error'] != 'none' and len(v) < 2: raise ValueError('SD/SEM 每组需要至少 2 个重复测量')
                        error = float(np.std(v, ddof=1))/(math.sqrt(len(v)) if a['error'] == 'sem' else 1) if a['error'] != 'none' else 0
                        point(name, display_x, np.mean(v), y_error=error, n=len(v), x_category=categories[int(x)] if kind == 'bar' else '')
                        aggregate_groups.append({'category':categories[int(x)] if kind == 'bar' else float(x),'n':len(v),'mean':float(np.mean(v)),'error_value':error})
                    else:
                        for rownum, r, y in block:
                            error = float(r[m['error']]) if m['error'] else 0
                            if error < 0: raise ValueError('误差列不能是负值')
                            bounds={}
                            if m['lower']:
                                lo,hi=float(r[m['lower']]),float(r[m['upper']])
                                if not lo<=float(r[y])<=hi:raise ValueError('区间必须满足 lower ≤ y ≤ upper')
                                bounds={'y_lower':lo,'y_upper':hi}
                            point(name, display_x, float(r[y]), **bounds, y_error=error, source_row=rownum, x_category=categories[int(x)] if kind == 'bar' else '')
                methods.append({'method': 'mean' if a['aggregation'] == 'mean' else 'direct measured values', 'series': name, 'n': len(vals), 'error': ('supplied bounds: '+m['lower']+' / '+m['upper']+'; confidence level not inferred') if m['lower'] else a['error'] if not m['error'] else 'supplied column: '+m['error'], 'sd_ddof': 1, 'sort_x': a['sort_x'], **({'n_scope':'total_series_observations','group_count':len(aggregate_groups),'groups':aggregate_groups} if aggregate_groups else {})})
                if a['fit'] == 'linear':
                    fit_points = [p for p in points if p['series'] == name]
                    xx, yy = np.array([p['x'] for p in fit_points]), np.array([p['y'] for p in fit_points])
                    if len(xx) < 3 or np.ptp(xx) == 0: raise ValueError('线性拟合需要至少 3 个点及有变异的 x 值')
                    slope, intercept = np.polyfit(xx, yy, 1)
                    sse = float(np.sum((yy-(slope*xx+intercept))**2)); sst = float(np.sum((yy-yy.mean())**2))
                    for x in [float(xx.min()), float(xx.max())]: point(name+' · OLS fit', x, slope*x+intercept, derived_id='ols_'+str(si), source_series=name, fit_line=1)
                    methods.append({'method': 'unweighted ordinary least squares; no confidence interval', 'series': name, 'n': len(xx), 'slope': float(slope), 'intercept': float(intercept), 'r_squared': 1-sse/sst if sst else None})
        xlabel = (' / '.join(m['y']) if kind in ('histogram', 'ecdf', 'forest') else (m['group'] or '') if kind in ('box', 'violin', 'strip', 'raincloud') else m['x'])
        ylabel = 'Count' if kind == 'histogram' else 'Cumulative probability' if kind == 'ecdf' else m['x'] if kind == 'forest' else ' / '.join(m['y'])
    originals = list(points)
    for d in c['derived_series']:
        selected = [p for p in originals if d['source'] in ('*', p['series'], p.get('source_series'))]
        if not selected: raise ValueError('找不到派生曲线的实际数据源')
        for p in selected:
            q = {**p, 'series': p['series']+' · '+d['label']+' (derived)', 'derived_id': d['id'], 'source_series': p['series'], 'x': p['x']*d['x_scale']+d['x_offset'], 'y': p['y']*d['y_scale']+d['y_offset']}
            if 'y_error' in q: q['y_error'] *= abs(d['y_scale'])
            if 'y_lower' in q:q['y_lower'],q['y_upper']=sorted([p[k]*d['y_scale']+d['y_offset'] for k in ('y_lower','y_upper')])
            if not math.isfinite(q['x']) or not math.isfinite(q['y']): raise ValueError('派生数值不是有限值')
            points.append(q)
        methods.append({'method': 'explicit affine derived series, not measured data', **d})
    if len(points) > 30000: raise ValueError('可编辑矢量图当前最多 3 万个点，请明确筛选范围；不会自动降采样')
    return points, xlabel, ylabel, warnings, methods

def _interpretation_steps(methods):
    """Keep methods and aggregates; source records and source-row indices never leave here."""
    allowed = {'method', 'scope', 'data_scope', 'n_scope', 'selected_rows', 'input_rows', 'used_rows',
               'missing_rows', 'sd_ddof', 'numeric_field_count', 'non_numeric_field_count',
               'fields_truncated', 'groups_truncated', 'group_by', 'group_count', 'missing_fields_truncated',
               'inference_performed', 'fit_performed', 'policy', 'series', 'n', 'error', 'sort_x',
               'slope', 'intercept', 'r_squared', 'missing', 'significance_test', 'coefficient_count',
               'coefficients_truncated', 'aggregation', 'missing_cells', 'unique_values', 'normalization',
               'smoothing', 'jitter', 'measured_values_unchanged', 'median', 'q1', 'q3', 'kde_bandwidth',
               'kde_evaluation_points', 'estimate_column', 'interval', 'error_column', 'lower_column',
               'upper_column', 'confidence_level', 'bins', 'id', 'source', 'label', 'x_scale', 'x_offset',
               'y_scale', 'y_offset', 'x_label', 'y_label', 'endpoint_order'}
    field_keys = {'column', 'role', 'n', 'missing', 'min', 'max', 'mean', 'median', 'sd', 'first', 'last'}
    def scalar(value):
        if value is None or type(value) in (bool, int): return value
        if type(value) is float: return value if math.isfinite(value) else None
        if isinstance(value, str): return value[:240]
        if isinstance(value, list): return [scalar(v) for v in value[:12] if not isinstance(v, (dict, list))]
        return None
    def fields(values):
        return [{k: scalar(v) for k, v in item.items() if k in field_keys} for item in values[:8] if isinstance(item, dict)]
    result = []
    for step in methods[:32]:
        if not isinstance(step, dict): continue
        item = {k: scalar(v) for k, v in step.items() if k in allowed}
        if 'omitted_rows' in step: item['omitted_count'] = len(step['omitted_rows'])
        if 'fields' in step: item['fields'] = fields(step['fields'])
        if 'groups' in step:
            item['groups'] = []
            for group in step['groups'][:8]:
                block = {k: scalar(v) for k, v in group.items() if k in {'values', 'n', 'category', 'mean', 'error_value', 'fields_truncated', 'axis', 'derived', 'x_label', 'y_label'}}
                if 'fields' in group: block['fields'] = fields(group['fields'])
                if 'coefficients' in group: block['coefficients'] = group['coefficients'][:1]
                if isinstance(group.get('fit'),dict):
                    fitted=group['fit']
                    block['fit']={k:scalar(v) for k,v in fitted.items() if k!='validation'}
                    block['fit']['validation']={k:scalar(v) for k,v in fitted.get('validation',{}).items()}
                item['groups'].append(block)
            item['groups_truncated'] = bool(step.get('groups_truncated') or len(step['groups']) > 8)
        if 'missing_by_field' in step:
            item['missing_by_field'] = [{k: scalar(v) for k, v in f.items() if k in {'column', 'missing'}} for f in step['missing_by_field'][:12]]
        if 'filters' in step:
            item['filters'] = [{k: scalar(v) for k, v in f.items() if k in {'column', 'op', 'value'}} for f in step['filters'][:12]]
        if 'coefficients' in step:
            item['coefficients'] = [{k: scalar(v) for k, v in f.items() if k in {'x_column', 'y_column', 'r'}} for f in step['coefficients'][:24]]
        result.append(item)
    return result

def _interpretation_source(meta, dataset_id, steps):
    source = {'dataset_id': str(dataset_id)[:120], 'title': str(meta.get('title', dataset_id))[:200],
              'source_url': str(meta.get('source_url', ''))[:500], 'license': str(meta.get('license', 'Not specified'))[:240],
              'derived': meta.get('derived') is True, 'steps': _interpretation_steps(steps),
              'steps_truncated': len(steps) > 32}
    # These are source declarations, never inferred from the supplied error column.
    stats = meta.get('statistics')
    if isinstance(stats, dict):
        source['declared_statistics'] = {k: str(v)[:400] for k, v in stats.items() if k in {'estimate', 'interval', 'missing'}}
        counts = stats.get('n_by_species')
        if isinstance(counts, dict):
            source['declared_statistics']['n_by_species'] = {str(k)[:120]: v for k, v in list(counts.items())[:8] if type(v) is int and v >= 0}
    return source

def _plotted_coordinate_summary(points, spec, config):
    """Stored drawing coordinates are observations of the drawing, not independent replicates."""
    groups = {}
    for row in points:
        groups.setdefault((row['series'], row.get('axis') or 'left'), []).append(row)
    style = config.get('style', {})
    def label(axis):
        supplied = style.get(axis+'label')
        return supplied if supplied is not None else spec.get(axis+'label', '')
    summary = {'method': 'plotted_coordinate_summary', 'scope': 'figure_plotted_coordinates',
               'data_scope': 'hash-verified stored plot_data.csv coordinates, before visibility and viewport clipping; not the full input dataset',
               'n_scope': 'plot_coordinates_not_independent_samples', 'used_rows': len(points),
               'endpoint_order': 'first and last in saved curve order, not sorted extrema',
               'group_by': ['series', 'axis'], 'group_count': len(groups), 'groups_truncated': len(groups) > 8,
               'inference_performed': False, 'fit_performed': False, 'groups': []}
    for (name, axis), rows in list(groups.items())[:8]:
        fields = []
        for column in ('x', 'y'):
            values = [table.number(row.get(column)) for row in rows]
            if any(value is None for value in values): raise ValueError('保存的绘图坐标缺失或非有限数值，不能解读')
            stats = table.numeric_summary(values)
            stats.pop('sd')  # A curve's coordinate spread is not replicate uncertainty.
            fields.append({'column': column, 'role': 'plotted_coordinate', 'first': values[0], 'last': values[-1], **stats})
        summary['groups'].append({'values': [name], 'axis': axis, 'derived': any(row.get('derived_id') for row in rows),
                                  'n': len(rows), 'fields': fields, 'x_label': label('x'),
                                  'y_label': (style.get('y2label') if style.get('y2label') is not None else 'Coulombic efficiency (%)') if axis == 'right' else label('y')})
    return summary

def interpret(req):
    """Read-only description of a saved figure, or an explicitly selected whole dataset."""
    if bool(req.get('artifact')) == bool(req.get('path')):
        raise ValueError('解读需要且只能选择一个已保存图形或数据文件')
    is_fit = (req.get('query') or {}).get('method') in iq.FIT_DEGREES
    limitations = ['No causal inference or significance test. A row-wise holdout does not establish independent samples or future predictive validity.'] if is_fit else ['Descriptive summaries do not establish causality or statistical significance; no new inferential test or fit is performed.']
    if req.get('path'):
        file = Path(req['path'])
        rows, fields, _ = table.read(file, req.get('sheet'))
        mp = Path(req.get('metadata') or file.with_suffix('.metadata.json'))
        meta = json.loads(mp.read_text()) if mp.is_file() else {'title': file.stem}
        source_id = str(meta.get('id', 'selected'))
        query = req.get('query')
        if query and query.get('source_id') != source_id: raise ValueError('查询来源不属于当前数据')
        units = req.get('declared_units') or meta.get('field_units') or meta.get('units')
        step = iq.calculate(rows, fields, query, 'dataset',units) if query else table.describe_columns(rows, fields)
        source = _interpretation_source(meta, source_id, [step])
        source['query_catalog'] = iq.catalog(rows, fields)
        return {'schema_version': 1, 'scope': 'dataset', 'available': True,
                'data_scope': 'all rows of the selected dataset/sheet, per-column available values; no figure filters applied',
                'source_count': 1, 'sources_truncated': False,
                'sources': [source],
                'limitations': limitations + ['Missingness is counted per column; sample sizes can differ. No units or experimental conditions are inferred.']}
    root = Path(req['artifact']).resolve()
    def saved(name, expected=None):
        relative = Path(name)
        path = (root/relative).resolve()
        if relative.is_absolute() or not path.is_relative_to(root) or not path.is_file():
            raise ValueError('图形快照引用缺失或越过快照目录，不能解读')
        if expected is not None and (not isinstance(expected, str) or table.sha(path) != expected):
            raise ValueError('图形快照校验失败：输入或参数已改变，不能据此解读旧图')
        return path
    project = json.loads(saved('project.json').read_text())
    if not project.get('config_sha256'):
        raise ValueError('图形快照缺少参数校验，不能确认解读对应当前图')
    config = json.loads(saved(project.get('config', 'config.json'), project['config_sha256']).read_text())
    inputs = project.get('inputs') or [{'dataset_id': 'primary', 'data': project.get('data', 'input.csv'),
                                      'metadata': project.get('metadata', 'metadata.json'),
                                      'input_sha256': project.get('input_sha256'), 'metadata_sha256': project.get('metadata_sha256')}]
    if not isinstance(inputs, list) or len(inputs) > 1000: raise ValueError('图形输入清单格式无效或过大')
    loaded = []
    for source in inputs:
        if not source.get('input_sha256') or not source.get('metadata_sha256'):
            raise ValueError('图形快照缺少数据校验，不能确认解读对应当前图')
        data = saved(source['data'], source['input_sha256'])
        metadata = saved(source['metadata'], source['metadata_sha256'])
        loaded.append((source, data, metadata))
    generic = config.get('plot_type') in TYPES
    result = {'schema_version': 1, 'scope': 'figure', 'plot_type': config.get('plot_type'),
              'available': generic, 'data_scope': 'saved figure inputs and stored filters, verified by snapshot hashes',
              'source_count': len(loaded), 'sources_truncated': len(loaded) > 4, 'sources': [],
              'limitations': limitations}
    if generic:
        config = merge(config, {})
        for source, file, mp in loaded[:4]:
            rows, fields, _ = table.read(file)
            _, _, _, _, methods = compute(rows, fields, config)
            omitted = next(m['omitted_rows'] for m in methods if m['method'] == 'complete_case')
            omitted = set(omitted)
            selected = [r for i, r in iq.filtered_records(rows, config['filters']) if i not in omitted]
            sid = str(source.get('dataset_id', 'primary'))
            meta = json.loads(mp.read_text())
            if req.get('query'):
                if req['query'].get('source_id') != sid: continue
                methods = [iq.calculate(selected, fields, req['query'], 'figure_source_records',meta.get('field_units') or meta.get('units'))]
            block = _interpretation_source(meta, sid, methods)
            block['query_catalog'] = iq.catalog(selected, fields)
            result['sources'].append(block)
        limitations.append('Source summaries use complete records after stored filters, before aggregation, derived series, layout jitter and viewport clipping; n does not count rendered marks or independent experimental replicates.')
        if config.get('derived_series'): limitations.append('Explicit derived series are transformations, not new independent measurements; source summaries describe their original records.')
        if config['plot_type'] == 'forest': limitations.append('Forest n counts supplied estimates, not underlying sample size. Supplied errors are not automatically confidence intervals; uncertainty meaning is only declared source metadata.')
    else:
        result['data_scope'] = 'saved electrochemistry method declarations only; numeric figure summary unavailable'
        calculations = project.get('calculations', {})
        # Battery snapshots historically store general method text, not per-figure statistics.
        relevant = {'gcd': ['capacity', 'gcd'], 'cycling': ['capacity', 'retention'] if config.get('y_mode') == 'retention' else ['capacity'],
                    'rate': ['capacity', 'rate'], 'cycling_ce': ['capacity', 'ce'], 'coulombic_efficiency': ['ce'],
                    'dqdv': ['derivatives'], 'dvdq': ['derivatives'], 'nyquist': ['eis'],
                    'bode_magnitude': ['eis'], 'bode_phase': ['eis']}.get(config.get('plot_type'), [])
        steps = [{'method': str(calculations[key])[:240]} for key in relevant if isinstance(calculations, dict) and calculations.get(key)]
        proof = project.get('reproducibility', {})
        plot_rows = None
        if project.get('plot_data_sha256') and proof.get('plot_spec_sha256'):
            plot_file = saved('plot_data.csv', project['plot_data_sha256'])
            spec = json.loads(saved('plot_spec.json', proof['plot_spec_sha256']).read_text())
            plot_rows, plot_fields, _ = table.read(plot_file)
            if not {'series', 'x', 'y'}.issubset(plot_fields): raise ValueError('保存的图形缺少可核实坐标列')
            known_ids = {str(source.get('dataset_id', 'primary')) for source, _, _ in loaded}
            for row in plot_rows:
                if not row.get('source_dataset_id') and len(loaded) == 1: row['source_dataset_id'] = next(iter(known_ids))
                if row.get('source_dataset_id') not in known_ids: raise ValueError('绘图数值无法对应到已保存的数据来源')
            result.update(available=True, data_scope='hash-verified stored plotted coordinates, separated by source and curve; not full raw input records')
        for source, _, mp in loaded[:4]:
            source_steps = list(steps)
            if plot_rows is not None:
                points = [row for row in plot_rows if row['source_dataset_id'] == str(source.get('dataset_id', 'primary'))]
                if points: source_steps.insert(0, _plotted_coordinate_summary(points, spec, config))
            sid = str(source.get('dataset_id', 'primary'))
            if req.get('query'):
                if req['query'].get('source_id') != sid: continue
                if plot_rows is None: raise ValueError('旧图缺少已核实坐标，无法执行数值查询')
                source_steps = [iq.calculate(points, ['x', 'y', 'series', 'axis'], req['query'], 'figure_plotted_coordinates')]
            block = _interpretation_source(json.loads(mp.read_text()), sid, source_steps)
            if plot_rows is not None: block['query_catalog'] = iq.catalog(points, ['x', 'y', 'series', 'axis'])
            result['sources'].append(block)
        if plot_rows is None:
            limitations.append('No verified numerical summary is available for this electrochemistry figure. Do not invent numerical findings.')
        else:
            limitations.append('Curve n counts stored drawing coordinates, not independent experimental replicates. Coordinate means are unweighted by time or x spacing. No uncertainty, new physical quantity, mass normalization or C-rate was inferred. First/last follow saved curve order; hidden or axis-clipped data may be included.')
    if req.get('query') and not result['sources']: raise ValueError('查询来源不属于当前图的可用数据')
    if result['sources_truncated']: limitations.append('Only the first four sources are summarized; remaining sources are omitted and must not be described numerically.')
    return result

def render(req, config):
    from exporter import prepare_fonts, snapshot
    from visualizer import draw_plot
    from plot_engine import digest, write_json
    sources = req.get('inputs') or [{'path': req['path'], 'metadata': req.get('metadata'), 'dataset_id': 'primary'}]
    if len(sources) > 1 and config['plot_type'] not in ('scatter', 'line'):
        raise ValueError('多数据文件叠加目前支持折线和散点；其他图请分别绘制')
    all_points, warnings, methods, loaded = [], [], [], []
    scientific_results=[];scientific_residuals=[]
    scientific=bool(config['analysis'].get('scientific') and config['analysis']['scientific']['operation']!='none')
    xlabel = ylabel = None
    for index, src in enumerate(sources):
        rows, fields, _ = table.read(src['path'])
        metadata_file=Path(src.get('metadata') or Path(src['path']).with_suffix('.metadata.json'))
        meta=json.loads(metadata_file.read_text()) if metadata_file.exists() else {'title':Path(src['path']).stem,'kind':'table','source_url':'','license':'User supplied; not specified'}
        label=src.get('label') or meta.get('title',Path(src['path']).stem)
        if scientific:
            from scientific_analysis import compute as scientific_compute
            points,xl,yl,ws,ms,measurements,residuals=scientific_compute(rows,fields,config,meta)
            scientific_results.extend(dict(r,source_dataset_id=src['dataset_id']) for r in measurements)
            scientific_residuals.extend(dict(r,source_dataset_id=src['dataset_id']) for r in residuals)
        else:points, xl, yl, ws, ms = compute(rows, fields, config)
        if xlabel is not None and (xl != xlabel or yl != ylabel): raise ValueError('叠加图的字段/单位不一致')
        xlabel, ylabel = xl, yl
        # source_row stays the location in the exported, headered input.csv.
        # Direct observations can additionally be traced through the parser's
        # recorded line breaks. Never infer a source line for an aggregate.
        locate=table.original_rows(meta) if not scientific else None
        for point in points:
            if locate and 'source_row' in point:
                point['original_file_row']=locate(point['source_row']-1)
            point['source_dataset_id'] = src['dataset_id']
            if len(sources) > 1: point['series'] = f'{index+1} {label} · '+point['series']
        all_points.extend(points); warnings.extend(ws)
        methods.append({'dataset_id': src['dataset_id'], 'steps': ms})
        loaded.append((src, meta, label))
    if len(all_points) > 30000: raise ValueError('叠加结果超过 3 万个矢量点，请筛选数据')
    target = Path(req['out']); target.mkdir(parents=True, exist_ok=False)
    inputs = []
    for index, (src, meta, label) in enumerate(loaded):
        raw, md = ('input.csv', 'metadata.json') if index == 0 else (f'inputs/input_{index+1}.csv', f'input_metadata/experiment_{index+1}.json')
        (target/raw).parent.mkdir(exist_ok=True); (target/md).parent.mkdir(exist_ok=True)
        shutil.copy2(src['path'], target/raw); write_json(target/md, meta)
        inputs.append({'dataset_id': src['dataset_id'], 'label': label, 'data': raw, 'metadata': md, 'input_sha256': digest(target/raw), 'metadata_sha256': digest(target/md), 'source_url': meta.get('source_url', ''), 'license': meta.get('license', 'Not specified')})
    write_json(target/'config.json', config)
    analysis_files=[]
    if scientific:
        from materials_engine import csv_write
        csv_write(target/'measurements.csv',scientific_results)
        csv_write(target/'residuals.csv',scientific_residuals)
        write_json(target/'scientific_display.json',{'scientific':config['analysis']['scientific']})
        analysis_files=['measurements.csv','residuals.csv','scientific_display.json']
    # Every row has all fields, so round-trip field typing stays deterministic.
    fields = list(dict.fromkeys(k for p in all_points for k in p))
    numeric = {'x', 'y', 'value', 'n', 'y_error', 'bin_left', 'bin_right', 'fit_line', 'count', 'cumulative_count', 'x_center', 'y_center', 'layout_jitter', 'x_error_low', 'x_error_high', 'supplied_lower', 'supplied_upper'}
    for point in all_points:
        for key in fields: point.setdefault(key, 0 if key in numeric else '')
    with (target/'plot_data.csv').open('w', newline='', encoding='utf-8') as f:
        writer = csv.DictWriter(f, fieldnames=fields); writer.writeheader(); writer.writerows(all_points)
    if 'original_file_row' in fields:
        for item,(_, meta, _) in zip(inputs,loaded):
            if table.original_rows(meta):
                item['row_mapping']={'source_row':'one-based input CSV record including header',
                                     'original_file_row':'one-based starting line in original delimited file',
                                     'original_sha256':(meta.get('databaseSource') or {}).get('sha256') or meta.get('original_sha256')}
    attribution = '\n'.join('Data: '+m['title']+'; Source: '+m.get('source_url', '')+'; Creator: '+m.get('creator', 'User supplied')+'; License: '+m.get('license', 'Not specified') for _, m, _ in loaded)
    from plot_engine import source_manifest
    provenance = source_manifest(target, sources, inputs)
    attribution += '\n' + provenance['token']
    prepare_fonts(target, config, [xlabel, ylabel]+[str(v) for p in all_points for v in p.values() if isinstance(v, str)])
    tpl = draw_plot(all_points, xlabel, ylabel, config, target, attribution)
    proof = snapshot(target, all_points, xlabel, ylabel, config, attribution)
    if scientific:
        shutil.copy2(Path(__file__).with_name('scientific_analysis.py'),target/'code/scientific_analysis.py')
        proof['extra_files']={**{f:digest(target/f) for f in analysis_files},'code/scientific_analysis.py':digest(target/'code/scientific_analysis.py')}
    grouped = defaultdict(list)
    for p in all_points: grouped[p['series']].append(p)
    project = {'project_version': 3, 'provenance': provenance, 'embedded_attribution': True, 'calculation_version': 'research-1.0', 'created_utc': datetime.now(timezone.utc).isoformat(),
               'inputs': inputs, 'data': 'input.csv', 'metadata': 'metadata.json', 'config': 'config.json', 'instruction': req.get('instruction', ''),
               'provider': 'deterministic-local', 'reproducibility': proof, 'calculations': methods, 'warnings': warnings,
               'input_sha256': digest(target/'input.csv'), 'metadata_sha256': digest(target/'metadata.json'), 'plot_data_sha256': digest(target/'plot_data.csv'), 'config_sha256': digest(target/'config.json'),
               'series': [{'key': key, 'points': len(p), 'cell_id': p[0]['cell_id'], 'source_dataset_id': p[0]['source_dataset_id'], 'derived_id': p[0].get('derived_id')} for key, p in grouped.items()],
               'resolved_template': tpl, 'environment': {'python': sys.version.split()[0], 'numpy': np.__version__, 'matplotlib': matplotlib.__version__},
               'cloud_payload_scope': 'Instructions, config, column types, limited category names and verified computed summaries; no raw numeric rows. Figure preview only when enabled.'}
    if scientific:project.update(scientific_analysis=True,analysis_files=analysis_files)
    write_json(target/'project.json', project)
    (target/'caption.txt').write_text(attribution+'\n\nDeterministic methods:\n'+json.dumps(methods, ensure_ascii=False, indent=2)+'\n'+ '\n'.join(warnings))
    return {'project': project, 'config': config, 'rows': len(all_points), 'warnings': warnings,**({'measurements':scientific_results[:60],'measurement_count':len(scientific_results)} if scientific else {})}
