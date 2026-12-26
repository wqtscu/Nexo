"""Portable end-to-end analysis evidence, separate from presentation export."""
import json,shutil,hashlib
from pathlib import Path
from lab_parsers import digest
from lab_store import dumps

CODE=['lab_store.py','lab_parsers.py','dm4.py','microscopy_tools.py','lab_analysis.py','table_io.py','workbook_io.py','lab_workflow.py','lab_replay.py','lab_notebook.py','lab_field_links.py']
def export(store,project,id,target):
    a=store.get(id,project,'analysis');records={};assets={}
    def include(id,revision=None):
        r=store.get(id,project)
        if revision is not None:
            from lab_history import historical
            r=historical(store.db,id,revision,a['id'])
        records[(id,r['revision'])]=r
        return r
    include(project)
    for binding in a['payload']['recipe']['bindings']:
        association=include(binding['association_id'],binding['association_revision']);include(binding['sample_id'],binding['sample_revision'])
        d=include(association['payload']['dataset_id']);raw=include(d['payload']['asset_id']);assets[raw['id']]=raw
    dest=Path(target);dest.mkdir(parents=True,exist_ok=False)
    try:
        (dest/'metadata').mkdir();(dest/'code').mkdir();(dest/'metadata'/'analysis.json').write_text(dumps(a));(dest/'metadata'/'records.json').write_text(dumps(list(records.values())))
        for raw in assets.values():
            source=store.path(raw['payload']['relative_path'])
            if digest(source)!=raw['payload']['sha256']:raise ValueError('源文件校验失败')
            file=dest/raw['payload']['relative_path'];file.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source,file)
        code_root=store.path(a['payload']['engine_code_path']) if a['payload'].get('engine_code_path') else Path(__file__).parent
        for file in a['payload'].get('code_sha256',{}) or CODE:
            source=code_root/file;expected=a['payload'].get('code_sha256',{}).get(file)
            if expected and digest(source)!=expected:raise ValueError('历史分析代码与当前代码不同，不能替换导出；请保留原归档或创建新分析版本')
            shutil.copyfile(source,dest/'code'/file)
        (dest/'README.txt').write_text('VoltFigure reproducible analysis archive\nRaw source files, frozen records, recipe and code are separate.\nRun: python code/lab_replay.py\nPython standard library; openpyxl is needed for XLSX inputs. No cloud API.\nThis regenerates measurements/statistics from raw sources; use the independent figure export for presentation editing.\n',encoding='utf-8')
        dependencies=a['payload'].get('runtime_dependencies',{})
        if dependencies:
            (dest/'code/requirements.txt').write_text(''.join(k+'=='+v+'\n' for k,v in dependencies.items()))
            readme=dest/'README.txt';readme.write_text(readme.read_text().replace('Python standard library; openpyxl is needed for XLSX inputs. No cloud API.','Neware inputs require the pinned packages in code/requirements.txt. No cloud API.'))
            notices=Path(__file__).resolve().parent.parent/'docs'
            shutil.copytree(notices/'neware',dest/'licenses/neware')
            shutil.copyfile(notices/'THIRD_PARTY_NOTICES.txt',dest/'licenses/THIRD_PARTY_NOTICES.txt')
        manifest={str(p.relative_to(dest)):digest(p) for p in dest.rglob('*') if p.is_file()}
        (dest/'manifest.json').write_text(dumps({'schema':1,'files':manifest}))
        return {'path':str(dest),'files':len(manifest)+1,'analysis_id':id,'result_hash':a['payload']['result_hash']}
    except Exception:
        shutil.rmtree(dest);raise
