"""Read a documented normalized cycling table without guessing columns."""

import base64
import csv
import io
import math


def run(inputs):
    content = base64.b64decode(inputs['file']['base64'], validate=True).decode('utf-8-sig')
    reader = csv.DictReader(io.StringIO(content, newline=''))
    columns = ('cell_id', 'cycle_index', 'segment_id', 'phase', 'step_closed', 'capacity_source', 'capacity_mAh', 'energy_Wh')
    if not reader.fieldnames or any(column not in reader.fieldnames for column in columns) or len(set(reader.fieldnames)) != len(reader.fieldnames):
        raise ValueError('CSV 列缺失或重复，需要规范化的电池逐点数据')
    rows = []
    for row in reader:
        if len(rows) >= 60000 or None in row or any(row.get(column) is None or not row[column].strip() for column in columns):
            raise ValueError(f'CSV 第 {reader.line_num} 行缺少字段，或超过 60000 行')
        record = {key: row[key].strip() for key in columns}
        record['cycle_index'] = int(record['cycle_index'])
        record['step_closed'] = int(record['step_closed'])
        for key in ('capacity_mAh', 'energy_Wh'):
            record[key] = float(record[key])
            if not math.isfinite(record[key]) or record[key] < 0:
                raise ValueError(f'CSV 第 {reader.line_num} 行的 {key} 无效')
        if record['cycle_index'] < 1 or record['step_closed'] not in (0, 1) or record['phase'] not in ('charge', 'discharge', 'rest'):
            raise ValueError(f'CSV 第 {reader.line_num} 行的循环、工步状态或相位无效')
        if record['capacity_source'] not in ('recorded', 'reader_reconstructed'):
            raise ValueError(f'CSV 第 {reader.line_num} 行需要声明容量来源')
        record['source_row'] = reader.line_num
        rows.append(record)
    if not rows:
        raise ValueError('CSV 未包含测试记录')
    return {'records': rows}
