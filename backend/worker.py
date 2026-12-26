"""Run one local request from the macOS application and emit its JSON result."""
import base64
import json
import sys
from pathlib import Path


def inspect_battery(data, meta, fields, file, metadata=None):
    import plot_engine
    import table_io

    metadata = metadata or Path(file).with_suffix('.metadata.json')
    context = plot_engine.dataset_context(meta, fields, data)
    context['capabilities'] = list(dict.fromkeys(context['capabilities'] + table_io.TYPES))
    context['columns'] = table_io.profile(data, fields)
    return {
        'path': str(file), 'metadata': str(metadata), 'title': meta.get('title', meta['id']),
        'rows': len(data), 'fields': fields, 'meta': meta, 'context': context,
        'sha256': plot_engine.digest(file), 'metadata_sha256': plot_engine.digest(metadata),
    }


def inspect_or_preview(req):
    import materials_engine
    import table_io

    file, metadata = req['path'], req.get('metadata')
    is_material = materials_engine.kind(file, metadata)
    if req['action'] != 'inspect':
        if is_material:
            if req.get('lookup') is not None:
                raise ValueError('请用材料数据的预览字段查看，当前原始文件不支持按表格行索引。')
            return materials_engine.preview(file, metadata, req.get('offset', 0), req.get('limit', 50))
        return table_io.preview(req)

    if is_material:
        return materials_engine.inspect(file, metadata)
    if table_io.is_table(file, metadata):
        return table_io.inspect(file, metadata)

    from plot_engine import load_data
    data, meta, fields = load_data(file, metadata)
    return inspect_battery(data, meta, fields, file, metadata)


def interpret(req):
    import materials_engine

    if req.get('artifact'):
        project_file = Path(req['artifact']) / 'project.json'
        project = json.loads(project_file.read_text())
        if project.get('material_analysis'):
            return materials_engine.interpret(req)
        if project.get('scientific_analysis'):
            from scientific_analysis import interpret as interpret_science
            return interpret_science(req)
    if req.get('path') and materials_engine.kind(req['path'], req.get('metadata')):
        return {'available': False, 'sources': [], 'limitations': ['请先生成材料表征图并完成寻峰或分割，再查询对应测量表。']}

    from research_engine import interpret as interpret_research
    return interpret_research(req)


def plot(req):
    import materials_engine
    import research_engine

    config, patch = req['config'], req.get('patch', {})
    if patch.get('plot_type', config['plot_type']) in materials_engine.TYPES:
        config = materials_engine.merge(config, patch)
        return config if req['action'] == 'validate' else materials_engine.render(req, config)

    config = research_engine.merge({key: value for key, value in config.items() if key != 'materials'}, patch)
    if req['action'] == 'validate':
        return config
    if config['plot_type'] in research_engine.TYPES:
        return research_engine.render(req, config)

    from plot_engine import render
    result = render(req['path'], config, req['out'], req.get('metadata'), req.get('instruction', ''),
                    'deepseek', req.get('parent'), req.get('inputs'))
    target = Path(req['out'])
    with (target/'plot_data.csv').open() as values:
        rows = sum(1 for _ in values) - 1
    response = {'project': result, 'config': config, 'rows': rows, 'warnings': result['warnings']}
    if req.get('media') != 'files':
        for ext, mime in [('svg', 'svg+xml'), ('png', 'png')]:
            response[ext] = 'data:image/' + mime + ';base64,' + base64.b64encode((target/('figure.' + ext)).read_bytes()).decode()
    return response


def inspect_batch(items):
    from plot_engine import ValidationError

    if not isinstance(items, list) or len(items) > 1000:
        raise ValidationError('恢复的数据文件过多')
    results = []
    for item in items:
        try:
            results.append({'info': inspect_or_preview({**item, 'action': 'inspect'})})
        except Exception as error:
            results.append({'error': str(error)})
    return results


def run(req):
    action = req['action']
    match action:
        case 'lab':
            from lab_store import run as run_lab
            return run_lab(req)
        case 'workflow_artifact_edit':
            from workflow_artifacts import revise
            return revise(req)
        case 'interaction':
            from artifact_interaction import recover
            return recover(req['artifact'])
        case 'compose':
            from composition import render
            return render(req)
        case 'images' | 'bundle':
            from exporter import bundle, images
            export = images if action == 'images' else bundle
            return export(req['artifact'], req['target'], req.get('formats', ['png', 'pptx']))
        case 'material_import':
            from materials_engine import import_data
            return import_data(req)
        case 'refinement_attach':
            from refinement_inputs import attach
            return attach(req)
        case 'preview' | 'table_preview' | 'inspect':
            return inspect_or_preview(req)
        case 'interpret':
            return interpret(req)
        case 'validate' | 'render':
            return plot(req)
        case 'workbook_image':
            from workbook_images import extract
            return extract(req)
        case 'workbook_columns':
            from workbook_io import column_context
            return column_context(req)
        case 'scientific_columns':
            from table_io import header_review
            return header_review(req['path'], columns_only=True, scientific=True)
        case 'scientific_review':
            from scientific_review import evaluate
            return evaluate(req['path'], req['sha256'], req['plan'])
        case 'measure_columns':
            from table_io import header_review
            return header_review(req['path'], columns_only=True)
        case 'table_measures':
            from table_measures import evaluate
            return evaluate(req['path'], req['sha256'], req['metrics'], req.get('derive'), req.get('group'))
        case 'delimited_preview':
            from table_io import header_review
            return header_review(req['path'], include_preview=True)
        case 'workbook_preview':
            from workbook_io import preview
            return preview(req)
        case 'workbook_memory':
            from workbook_io import memory_rules
            return memory_rules(req)
        case 'nyquist_memory_coordinates':
            from appearance_artists import nyquist_coordinates
            return nyquist_coordinates(req)
        case 'reference_bar_colors':
            from appearance_artists import sample_bar_gradient
            return sample_bar_gradient(req)
        case 'reference_measurements':
            from reference_measurements import measure
            return measure(req)
        case 'registered_pdf':
            from pypdf import PdfReader
            file = Path(req['path'])
            if file.name != 'figure.pdf' or file.stat().st_size > 100*1024**2:
                raise ValueError('图卡 PDF 名称或大小不符合要求')
            reader = PdfReader(file)
            count = len(reader.pages)
            if not count: raise ValueError('PDF 缺少页面')
            return {'pages':count,'text':[(reader.pages[i].extract_text() or '')[:3600] for i in range(min(3,count))] if req.get('text') else []}
        case 'table_import':
            from table_io import import_table
            return import_table(req)
        case 'inspect_batch':
            return inspect_batch(req['items'])
        case 'fill_template':
            from template_fill import fill
            return fill(req['path'], req.get('metadata'), req['config'])
        case 'defaults':
            from plot_engine import DEFAULT
            return DEFAULT
        case 'import':
            from battery_import import import_source
            file, data, meta, fields = import_source(req)
            return inspect_battery(data, meta, fields, file)
        case _:
            from plot_engine import ValidationError
            raise ValidationError('未知操作')


if __name__ == '__main__':
    try:
        print(json.dumps({'ok': True, 'result': run(json.load(sys.stdin))}, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)}, ensure_ascii=False))
        sys.exit(1)
