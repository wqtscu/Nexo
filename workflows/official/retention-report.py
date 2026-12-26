import base64
import csv
import io


def run(inputs):
    summary = io.StringIO(newline='')
    writer = csv.writer(summary)
    writer.writerow(['cell_id', 'cycle_index', 'reference_cycle', 'discharge_capacity_mAh', 'retention_percent', 'source_rows', 'reference_source_rows'])
    for item in inputs['retention']:
        cell_id = item['cell_id']
        if cell_id.startswith(('=', '+', '-', '@', '\t', '\r', '\n')):
            cell_id = "'" + cell_id
        writer.writerow([cell_id, item['cycle_index'], item['reference_cycle'], item['discharge_capacity_mAh'], item['retention_percent'],
                         ' '.join(map(str, item['source_rows'])), ' '.join(map(str, item['reference_source_rows']))])
    return {'report': {'name': 'retention.csv', 'base64': base64.b64encode(summary.getvalue().encode('utf-8')).decode('ascii')}}
