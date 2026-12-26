"""Bounded read-only queries; model output selects columns, never executable code."""
import math
import operator
import numpy as np
import table_io as table

FIT_DEGREES = {'linear_fit': 1, 'quadratic_fit': 2}
METHODS = ['summary', 'pearson', *FIT_DEGREES]
ORDERED_FILTERS = {'gt': operator.gt, 'lt': operator.lt, 'gte': operator.ge, 'lte': operator.le}


def filtered_records(rows, filters):
    for rownum, row in enumerate(rows, 2):
        keep = True
        for f in filters:
            v, wanted, op = row.get(f['column']), f['value'], f['op']
            def equal(value):
                return table.number(v) == value if type(value) in (int, float) else str(v) == str(value)
            if op == 'eq': ok = equal(wanted)
            elif op == 'ne': ok = not equal(wanted)
            elif op == 'in': ok = any(equal(w) for w in wanted)
            else:
                number, threshold = table.number(v), table.number(wanted)
                if threshold is None: raise ValueError('数值筛选阈值不是有限数字')
                ok = number is not None and ORDERED_FILTERS[op](number, threshold)
            keep = keep and ok
        if keep: yield rownum, row


def catalog(rows, fields):
    return {'fields': [{'column': c['name'], 'numeric': c['numeric'],
                        **({'categories': c.get('categories', [])[:8], 'categories_truncated': c.get('category_count',0)>8} if not c['numeric'] else {})}
                       for c in table.profile(rows, fields[:40])],
            'fields_truncated': len(fields) > 40,
            'methods': METHODS}


def validate(query, fields):
    if not isinstance(query, dict) or set(query) != {'source_id', 'method', 'columns', 'group_by', 'filters'}:
        raise ValueError('查询仅允许 source_id、method、columns、group_by、filters')
    cols, group, filters = query['columns'], query['group_by'], query['filters']
    if not isinstance(query['source_id'], str) or query['method'] not in METHODS:
        raise ValueError('不支持此查询方法')
    if not isinstance(cols, list) or not 1 <= len(cols) <= 4 or any(not isinstance(c, str) or c not in fields for c in cols) or len(set(cols)) != len(cols):
        raise ValueError('查询需指定 1–4 个实际数值列')
    if group is not None and (not isinstance(group, str) or group not in fields): raise ValueError('分组列不存在')
    if query['method'] != 'summary' and len(cols) != 2:
        raise ValueError('相关或拟合查询需指定两个数值列。拟合顺序为自变量、因变量。')
    if not isinstance(filters, list) or len(filters) > 8: raise ValueError('查询筛选条件最多 8 项')
    def scalar(v): return type(v) in (str, int, float) and (not isinstance(v, float) or math.isfinite(v))
    for f in filters:
        if not isinstance(f, dict) or set(f) != {'column', 'op', 'value'} or f['column'] not in fields or f['op'] not in ('eq', 'ne', 'in', *ORDERED_FILTERS):
            raise ValueError('无效的字段或筛选操作')
        values = f['value'] if f['op'] == 'in' else [f['value']]
        if not isinstance(values, list) or not 1 <= len(values) <= 20 or any(not scalar(v) for v in values): raise ValueError('查询筛选值格式无效')
    return cols, group, filters


def fit(records, cols, degree, units):
    x, y = np.array([[float(row[c]) for c in cols] for row in records], dtype=float).T
    if len(x) < degree + 2 or len(np.unique(x)) < degree + 1:
        raise ValueError('拟合需要足够的完整记录、不同的自变量值和剩余自由度')
    low, high = float(x.min()), float(x.max())
    center = low/2 + high/2
    scale = max(abs(low-center), abs(high-center))
    if scale == 0:
        raise ValueError('自变量没有变异，无法拟合')
    u = (x-center)/scale
    design = np.vander(u,degree+1,increasing=True)
    yscale = max(float(np.max(np.abs(y))), np.finfo(float).tiny)
    ys = y/yscale
    weights, _, rank, _ = np.linalg.lstsq(design,ys,rcond=None)
    if rank != degree + 1:
        raise ValueError('拟合矩阵的秩不足，无法唯一估计参数')
    errors = ys-design@weights
    rss = float(np.dot(errors,errors))
    centered = ys-float(np.mean(ys))
    total = float(np.dot(centered,centered))
    coefficients = [float(value)*yscale for value in weights]
    rmse = math.sqrt(rss/len(y))*yscale
    if any(not math.isfinite(v) for v in [*coefficients,rmse]):
        raise ValueError('拟合结果超出可表示的数值范围')
    validation = {'status':'insufficient_rows','method':'five_fold_interleaved_rows',
                  'note':'Row-wise holdout; it does not establish independent replication or temporal/generalization validity.'}
    if len(x) >= 10:
        residuals = np.empty(len(x))
        fold_indices = np.arange(len(x)) % 5
        for fold in range(5):
            test = fold_indices == fold
            estimate, _, fold_rank, _ = np.linalg.lstsq(design[~test],ys[~test],rcond=None)
            if fold_rank != degree+1:
                validation['status'] = 'rank_deficient_fold'
                break
            residuals[test] = ys[test]-design[test]@estimate
        else:
            holdout_rmse = float(np.sqrt(np.mean(residuals**2)))*yscale
            holdout_mae = float(np.mean(np.abs(residuals)))*yscale
            if math.isfinite(holdout_rmse) and math.isfinite(holdout_mae):
                validation.update(status='computed',folds=5,rows=len(x),rmse=holdout_rmse,mae=holdout_mae)
            else:
                validation['status'] = 'nonfinite_holdout'
    def unit(column):
        value=units.get(column)
        return value[:80] if isinstance(value,str) and value else None
    original_x = {}
    if degree == 1:
        slope = coefficients[1] / scale
        intercept = coefficients[0] - slope * center
        if math.isfinite(slope) and math.isfinite(intercept) and (slope or not coefficients[1]):
            original_x = {'original_x_slope': slope, 'original_x_intercept': intercept}
    return {'x_column':cols[0], 'y_column':cols[1], 'degree':degree,
            'basis':'y = b0 + b1*u [+ b2*u^2]; u = (x - x_center) / x_scale',
            'b0':coefficients[0], 'b1':coefficients[1], **({'b2':coefficients[2]} if degree==2 else {}),
            'x_center':center, 'x_scale':scale, 'x_min':low, 'x_max':high,
            'x_unit':unit(cols[0]), 'coefficient_unit':unit(cols[1]),
            'residual_df':len(x)-degree-1, 'rmse':rmse,
            'mean_residual':float(np.mean(errors))*yscale, 'validation':validation,
            **original_x,
            'r_squared':None if total==0 else 1-rss/total}


def calculate(rows, fields, query, scope, units=None):
    cols, group, filters = validate(query, fields)
    selected = list(filtered_records(rows, filters))
    required = cols + ([group] if group else [])
    clean = [r for _, r in selected if not any(table.absent(r.get(f)) for f in required)]
    if any(table.number(r[c]) is None for r in clean for c in cols): raise ValueError('查询列含非数值，不能擅自删除或转换')
    groups = {}
    for r in clean:
        name = str(r[group]) if group else '全部'
        groups.setdefault(name, []).append(r)
        if len(groups) > 8: raise ValueError('查询分组超过 8 个，请用自然语言缩小筛选范围')
    result = {'method': 'query_' + query['method'], 'scope': scope,
              'input_rows': len(rows), 'selected_rows': len(selected), 'used_rows': len(clean),
              'missing_rows': len(selected)-len(clean), 'filters': filters, 'group_by': [group] if group else [],
              'group_count': len(groups), 'n_scope': 'complete_query_records_not_independent_replicates',
              'sd_ddof': 1, 'inference_performed': False, 'fit_performed': query['method'] in FIT_DEGREES, 'significance_test': False,
              'data_scope': 'complete cases of requested columns and group, within the explicitly selected source scope',
              'groups': []}
    if not clean: raise ValueError('筛选或排除缺失后没有有效记录，无法回答该数值问题')
    for name, records in groups.items():
        item = {'values': [name], 'n': len(records), 'fields': [{'column': c, **table.numeric_summary([r[c] for r in records])} for c in cols]}
        if query['method'] == 'pearson':
            data = np.array([[float(r[c]) for c in cols] for r in records])
            if len(data) < 3 or np.any(np.std(data, axis=0) == 0): raise ValueError('Pearson 相关需要至少 3 个完整记录且两列均有变异')
            r = float(np.corrcoef(data, rowvar=False)[0, 1])
            if not math.isfinite(r): raise ValueError('相关计算产生非有限值，请检查数据量纲')
            item['coefficients'] = [{'x_column': cols[0], 'y_column': cols[1], 'r': r}]
        if query['method'] in FIT_DEGREES:
            item['fit'] = fit(records,cols,FIT_DEGREES[query['method']],units if isinstance(units,dict) else {})
        result['groups'].append(item)
    return result
