def run(inputs):
    reference = inputs['reference']
    if reference < 1:
        raise ValueError('基准圈需要是正整数')
    baseline = {item['cell_id']: item for item in inputs['cycles'] if item['cycle_index'] == reference}
    result = []
    for item in inputs['cycles']:
        cell = item['cell_id']
        same_cell = baseline.get(cell)
        if not same_cell or same_cell['discharge_capacity_mAh'] <= 0:
            raise ValueError(f'{cell} 缺少可用的基准圈 {reference}')
        result.append({**item, 'reference_cycle': reference,
                       'reference_source_rows': same_cell['source_rows'],
                       'retention_percent': 100 * item['discharge_capacity_mAh'] / same_cell['discharge_capacity_mAh']})
    return {'retention': result}
