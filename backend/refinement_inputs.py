"""Local file-dialog attachments for structural refinement; model never chooses paths."""
import json,hashlib,shutil,uuid
from pathlib import Path

def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def resolve(data,meta):
    spec=meta.get('refinement_inputs')
    if not isinstance(spec,dict):raise ValueError('Rietveld 缺少结构 CIF 与仪器文件，请在数据页添加精修资料')
    root=Path(data).resolve().parent
    def one(entry):
        if not isinstance(entry,dict) or not isinstance(entry.get('path'),str) or not isinstance(entry.get('sha256'),str):raise ValueError('精修资料缺少路径或文件指纹')
        rel=Path(entry['path']);file=(root/rel).resolve()
        if rel.is_absolute() or not file.is_relative_to(root) or not file.is_file():raise ValueError('精修资料须位于当前数据目录，不能引用外部路径')
        if sha(file)!=entry['sha256']:raise ValueError('精修资料指纹变化，请重新导入确认')
        return file
    cifs=spec.get('cif_files')
    if not isinstance(cifs,list) or not 1<=len(cifs)<=4:raise ValueError('需要 1–4 个已导入结构 CIF')
    return [one(x) for x in cifs],one(spec.get('instrument_file'))

def summary(data,meta):
    try:
        cifs,inst=resolve(data,meta)
        return {'ready':True,'phase_count':len(cifs),'phase_names':[x.name for x in cifs],'instrument_name':inst.name}
    except ValueError as e:return {'ready':False,'phase_count':0,'message':str(e)}

def copy_to(source,meta,target):
    cifs,inst=resolve(source,meta);root=Path(target);folder=root/'refinement';folder.mkdir(exist_ok=True)
    entries=[]
    for i,file in enumerate(cifs):
        dest=folder/(str(i+1)+'-'+file.name);shutil.copy2(file,dest);entries.append({'path':str(dest.relative_to(root)),'sha256':sha(dest),'source_url':meta['refinement_inputs']['cif_files'][i].get('source_url','User supplied')})
    dest=folder/('instrument'+inst.suffix.lower());shutil.copy2(inst,dest)
    return {'cif_files':entries,'instrument_file':{'path':str(dest.relative_to(root)),'sha256':sha(dest),'source_url':meta['refinement_inputs']['instrument_file'].get('source_url','User supplied')}}

def attach(req):
    from rietveld_engine import validate_request
    from materials_engine import read_xrd
    data=Path(req['path']);mp=Path(req['metadata']);meta=json.loads(mp.read_text());read_xrd(data,meta)
    checked=validate_request({'data_file':str(data),'cif_files':req['cif_files'],'instrument_file':req['instrument_file'],'axis':'two_theta_deg'})
    # A new revision avoids rewriting files used by previous metadata snapshots.
    folder=data.parent/('refinement-'+uuid.uuid4().hex);folder.mkdir()
    try:
        entries=[]
        for i,file in enumerate(checked['cif_files']):
            dest=folder/(str(i+1)+'.cif');shutil.copy2(file,dest);entries.append({'path':str(dest.relative_to(data.parent)),'sha256':sha(dest),'source_name':Path(file).name,'source_url':'User selected local structure'})
        dest=folder/('instrument'+Path(checked['instrument_file']).suffix.lower());shutil.copy2(checked['instrument_file'],dest)
        meta['refinement_inputs']={'cif_files':entries,'instrument_file':{'path':str(dest.relative_to(data.parent)),'sha256':sha(dest),'source_name':Path(checked['instrument_file']).name,'source_url':'User selected local instrument file'}}
        tmp=mp.with_name(mp.name+'.tmp');tmp.write_text(json.dumps(meta,ensure_ascii=False,indent=2)+'\n');tmp.replace(mp)
    except Exception:
        shutil.rmtree(folder);raise
    from materials_engine import inspect
    return inspect(data,mp)
