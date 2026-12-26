def run(inputs):
    cycles, excluded = summarize(inputs['records'])
    rows = {}
    for point in inputs['records']:
        key = (point['cell_id'], point['cycle_index'])
        rows.setdefault(key, []).append(point['source_row'])
    for item in cycles + excluded:
        item['source_rows'] = rows[(item['cell_id'], item['cycle_index'])]
    return {'cycles': cycles, 'excluded': excluded}
