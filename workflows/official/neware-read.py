import base64


def run(inputs):
    attachment = inputs['file']
    with tempfile.TemporaryDirectory(prefix='neware-') as folder:
        file = Path(folder) / ('source' + Path(attachment['name']).suffix.lower())
        file.write_bytes(base64.b64decode(attachment['base64'], validate=True))
        records, _, _ = read(file)
    fields = ('source_row', 'cell_id', 'cycle_index', 'segment_id', 'phase', 'step_closed', 'capacity_source', 'capacity_mAh', 'energy_Wh')
    return {'records': [{key: item[key] for key in fields} for item in records]}
