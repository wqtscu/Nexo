"""Snapshot the actual drawing source and build a separated portable export."""
import hashlib,json,os,shutil,sys
from pathlib import Path

def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
def write(file,value):Path(file).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def source_dir():return Path(os.environ.get('VOLTF_SOURCE_DIR',Path(__file__).resolve().parent))
def prepare_fonts(target,config=None,labels=()):
    """Copy only needed redistributable fonts; Arial stays a system dependency."""
    import matplotlib
    from matplotlib import font_manager
    from visualizer import register_system_arial
    register_system_arial()
    # Register the pinned fallback directly. A stale cache from an interrupted
    # debug run must not hide fonts that are present in the bundled runtime.
    registered={str(Path(f.fname).resolve()) for f in font_manager.fontManager.ttflist}
    for name in ('DejaVuSans.ttf','DejaVuSans-Bold.ttf','DejaVuSans-Oblique.ttf','DejaVuSans-BoldOblique.ttf'):
        font=Path(matplotlib.get_data_path())/'fonts/ttf'/name
        if not font.is_file():raise ValueError('本地绘图库缺少字体 '+name+'，请修复绘图环境后重试。')
        if str(font.resolve()) not in registered:font_manager.fontManager.addfont(str(font))
    src=source_dir();code=Path(target)/'code';code.mkdir(exist_ok=True)
    fonts=code/'fonts';fonts.mkdir(exist_ok=True)
    config=config or {};family=config.get('style',{}).get('font_family','Arial')
    candidates=[];system=[]
    if family=='Arial':
        for weight,style in [('normal','normal'),('bold','normal'),('normal','italic'),('bold','italic')]:
            try:font=Path(font_manager.findfont(font_manager.FontProperties(family='Arial',weight=weight,style=style),fallback_to_default=False))
            except ValueError:raise ValueError('此图使用 Arial。请在本机提供有许可的 Arial 字体后再绘制；不会静默替换字体。')
            system.append({'family':'Arial','weight':weight,'style':style,'sha256':sha(font)})
    elif family.startswith('DejaVu'):
        prefix={'DejaVu Sans':'DejaVuSans','DejaVu Serif':'DejaVuSerif','DejaVu Sans Mono':'DejaVuSansMono'}[family]
        candidates=[f for f in (Path(matplotlib.get_data_path())/'fonts/ttf').glob(prefix+'*.ttf') if ('Mono' in f.stem)==('Mono' in prefix) and 'Condensed' not in f.stem and 'ExtraLight' not in f.stem and 'Display' not in f.stem]
    # Rare scientific glyphs absent from Arial use the pinned Matplotlib font.
    for weight,style in [('normal','normal'),('bold','normal'),('normal','italic'),('bold','italic')]:
        font=Path(font_manager.findfont(font_manager.FontProperties(family='DejaVu Sans',weight=weight,style=style),fallback_to_default=False))
        system.append({'family':'DejaVu Sans','weight':weight,'style':style,'sha256':sha(font)})
    noto=Path(os.environ.get('VOLTF_FONT_PATH',src.parent/'resources/fonts/NotoSansSC-Regular.ttf'))
    text=json.dumps(config,ensure_ascii=False)+' '.join(labels)
    needs_cjk=family=='Noto Sans SC' or any('\u2e80'<=c<='\u9fff' or '\uac00'<=c<='\ud7af' or '\uff00'<=c<='\uffef' for c in text)
    if needs_cjk and noto.is_file():
        candidates.append(noto)
        # Matplotlib orders PDF font objects by absolute filename. Pin the
        # scientific-symbol fallback beside CJK fonts in both draw and replay.
        mpl_fonts=Path(matplotlib.get_data_path())/'fonts/ttf'
        candidates.extend(mpl_fonts/name for name in ('DejaVuSans.ttf','DejaVuSans-Bold.ttf','DejaVuSans-Oblique.ttf','DejaVuSans-BoldOblique.ttf'))
    if family=='Arimo':candidates.extend(noto.parent.glob('Arimo*.ttf'))
    for font in candidates:
        if (fonts/font.name).exists():continue
        try:os.link(font,fonts/font.name)
        except OSError:shutil.copy2(font,fonts/font.name)
    write(fonts/'system-fonts.json',{'fonts':system,'note':'Arial is supplied by the operating system and is NOT redistributed. Matching font versions are required for byte-identical regeneration. Noto Sans SC is included only when CJK text is used.'})
    return fonts

def code_license(code):
    (code/'LICENSE.txt').write_text('''MIT License
Copyright (c) 2026 VoltFigure Studio contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

This license covers only the supplied visualization/reproduction code.
Experimental data, fonts and dependencies retain their separate licenses.
''',encoding='utf-8')

def snapshot(target,points,xlabel,ylabel,config,attribution=None):
    import matplotlib
    target=Path(target);src=source_dir();code=target/'code';code.mkdir(exist_ok=True)
    for name in ('visualizer.py','scientific_layout.py','native_pptx.py','appearance_artists.py','reproduce.py','visualization_requirements.txt'):
        shutil.copy2(src/name,code/('requirements.txt' if name=='visualization_requirements.txt' else name))
    fonts=prepare_fonts(target,config,[xlabel,ylabel]+[str(v) for row in points for v in row.values() if isinstance(v,str)])
    notices=Path(os.environ.get('VOLTF_NOTICE_DIR',src.parent/'docs'))
    for name in ('FONT_LICENSE_DEJAVU.txt','NOTO_FONT_LICENSE.txt','ARIMO_FONT_LICENSE.txt'):
        if not (notices/name).is_file():raise ValueError('导出缺少字体许可通知：'+name)
        shutil.copy2(notices/name,fonts/name)
    code_license(code)
    field_types={}
    for key in dict.fromkeys(k for row in points for k in row):
        values=[r[key] for r in points if key in r]
        field_types[key]='integer' if all(isinstance(v,int) and not isinstance(v,bool) for v in values) else ('number' if all(isinstance(v,(int,float)) for v in values) else 'string')
    write(target/'plot_spec.json',{'schema_version':1,'attribution':attribution,'xlabel':xlabel,'ylabel':ylabel,'point_field_types':field_types,'capacity_unit':config['capacity_unit'],'plot_type':config['plot_type'],'calculation_boundary':'plot_data.csv contains the computed numerical points used by this exact drawing code; raw input and experimental metadata are separate.'})
    return {'extra_files':{'code/scientific_layout.py':sha(code/'scientific_layout.py'),'code/appearance_artists.py':sha(code/'appearance_artists.py')},'visualizer_sha256':sha(code/'visualizer.py'),'native_pptx_sha256':sha(code/'native_pptx.py'),'reproducer_sha256':sha(code/'reproduce.py'),'plot_spec_sha256':sha(target/'plot_spec.json'),'expected_figures':{ext:sha(target/('figure.'+ext)) for ext in ('svg','pdf','png','pptx')},'font_sha256':{f.name:sha(f) for f in fonts.glob('*.ttf')}}

def verified(artifact):
    src=Path(artifact).resolve()
    if (src/'plot.py').is_file():
        from code_plot_export import verified as code_verified
        return code_verified(src)
    if (src/'composition.json').is_file():
        from composition import verified as composition_verified
        return composition_verified(src)
    if not (src/"code/visualizer.py").is_file():raise ValueError("旧图缺少代码快照，请重新绘制后再导出")
    project=json.loads((src/'project.json').read_text());proof=project['reproducibility']
    checked={'code/visualizer.py':proof['visualizer_sha256'],'code/reproduce.py':proof['reproducer_sha256'],'plot_spec.json':proof['plot_spec_sha256'],project.get('data','input.csv'):project['input_sha256'],'metadata.json':project['metadata_sha256'],'plot_data.csv':project['plot_data_sha256'],'config.json':project['config_sha256']}
    if proof.get('native_pptx_sha256'):checked['code/native_pptx.py']=proof['native_pptx_sha256']
    for entry in project.get('inputs',[]):
        checked[entry['data']]=entry['input_sha256'];checked[entry['metadata']]=entry['metadata_sha256']
    checked.update({'figure.'+ext:digest for ext,digest in proof['expected_figures'].items()});checked.update({'code/fonts/'+name:digest for name,digest in proof['font_sha256'].items()})
    checked.update(proof.get('extra_files',{}))
    for file,expected in checked.items():
        if not (src/file).resolve().is_relative_to(src):raise ValueError('快照文件路径越界')
        if sha(src/file)!=expected:raise ValueError('图版本文件被修改，代码/数据/图形一致性校验失败：'+file)
    return src,project,proof

def validate_target(artifact,target,formats):
    if not isinstance(formats,list) or not formats or any(x not in ("svg","pdf","png","pptx") for x in formats):raise ValueError("未知导出格式")
    src=Path(artifact).resolve();dst=Path(target).resolve()
    if dst==src or src in dst.parents:raise ValueError("不能将导出包写入内部图版本目录")
    return dst

def bundle(artifact,target,formats):
    if (Path(artifact)/'plot.py').is_file():
        from code_plot_export import export
        return export(artifact,target,formats,include_project=True)
    if (Path(artifact)/'composition.json').is_file():
        from composition import export
        return export(artifact,target,formats,project=True)
    dst=validate_target(artifact,target,formats);src,project,proof=verified(artifact)
    dst.mkdir(parents=True,exist_ok=False)
    try:
        for name in ('figures','data','metadata'): (dst/name).mkdir()
        expected=dict(proof['expected_figures'])
        for ext in dict.fromkeys(formats):
            if ext=='pptx' and 'pptx' not in expected:
                from native_pptx import replay
                replay(src,dst/'figures/figure.pptx');expected['pptx']=sha(dst/'figures/figure.pptx')
            else:shutil.copy2(src/('figure.'+ext),dst/'figures'/('figure.'+ext))
        if project.get('provenance'):
            write(dst/'data/plot_data.provenance.json',project['provenance'])
        for file in (project.get('data','input.csv'),'plot_data.csv'):shutil.copy2(src/file,dst/'data'/file)
        for file in project.get('analysis_files',[]):
            (dst/'data'/file).parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src/file,dst/'data'/file)
        for source,name in (('metadata.json','experiment.json'),('config.json','config.json'),('plot_spec.json','plot_spec.json'),('caption.txt','attribution.txt')):shutil.copy2(src/source,dst/'metadata'/name)
        exported_inputs=[]
        for entry in project.get('inputs',[]):
            raw='data/input.csv' if entry['data']=='input.csv' else 'data/'+entry['data']
            meta='metadata/experiment.json' if entry['metadata']=='metadata.json' else 'metadata/'+entry['metadata']
            for source,name in [(entry['data'],raw),(entry['metadata'],meta)]:
                (dst/name).parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src/source,dst/name)
            exported_inputs.append({**entry,'data':raw,'metadata':meta})
        provenance={**project,'inputs':exported_inputs,'data':'data/'+project.get('data','input.csv'),'metadata':'metadata/experiment.json','config':'metadata/config.json','plot_data':'data/plot_data.csv','original_internal_project_sha256':sha(src/'project.json')}
        write(dst/'metadata/provenance.json',provenance)
        shutil.copytree(src/'code',dst/'code',ignore=shutil.ignore_patterns('__pycache__','*.pyc','font-cache'))
        if 'pptx' in formats and not proof.get('native_pptx_sha256'):
            shutil.copy2(dst/'code/reproduce.py',dst/'code/legacy_reproduce.py')
            for name in ['native_pptx.py','reproduce.py']:shutil.copy2(source_dir()/name,dst/'code'/name)
            write(dst/'metadata/native_pptx.json',{'derived_from_verified_version':True,'source_visualizer_sha256':proof['visualizer_sha256'],'native_renderer_sha256':sha(dst/'code/native_pptx.py'),'original_formats_verified_before_native_export':True})
        (dst/'README.txt').write_text('''VoltFigure 可复现图形包

figures/     选定版本的图形（默认 PNG+原生可编辑 PPTX；可选 SVG / PDF）
data/        原始导入数值 input.csv、叠加来源 inputs/ 与实际绘图数值 plot_data.csv
metadata/    实验条件 experiment.json、图形配置 config.json、计算与来源
             provenance.json、字段定义 plot_spec.json、指纹 manifest.json
code/        生成该版本图形时保存的真实绘图代码、依赖版本、字体与许可

Python 3.12 环境中运行：
  python -m venv .venv
  .venv/bin/python -m pip install -r code/requirements.txt
  .venv/bin/python code/reproduce.py --verify
生成图形放在 reproduced/；--verify 校验原始文件指纹及生成图形指纹。
相同 Python、依赖与字体环境可检验字节级一致性。跨平台渲染可能产生字节差异，
程序会报告差异，不把未通过的结果称为相同。SVG 保留文字，编辑需安装对应字体；
PPTX 的文字、曲线、每个数据点、图例、标注和坐标组件是原生 PowerPoint 文字框与形状，选择窗格显示组件名称；不是嵌入图片，也不是绑定 Excel 数据表的 PowerPoint 图表。可编辑形状与文字，改变数值后应在本软件重新生成。PPTX 不嵌入字体，缺字体可能替换；可再分发字体与许可在 code/fonts/；Arial 使用本机已获许可的字体，不随导出包分发，字体版本要求见 system-fonts.json，跨软件排版可能稍有差异。手动改 PPTX 不会回写配置或同步原始数据。
PDF 嵌入字体。SVG 中的文字、曲线、单独数据点、坐标轴、刻度、图例、文字/箭头标注与形状保留为独立矢量对象，可在矢量编辑器中取消分组后逐项编辑。对象 ID 见 metadata/manifest.json。SVG 不含位图、不把文字转轮廓，也不使用共享点符号；可再分发字体位于 code/fonts/，Arial 需由系统提供。PDF 的对象分组和文字编辑体验取决于编辑软件，因此组件级编辑默认优先 SVG。

修改 metadata/config.json 或 data/plot_data.csv 后，去掉 --verify 重新生成。
修改实验原始数据 input.csv 不会自动重新计算 plot_data.csv：此包的代码专门
重现已计算数值的可视化。需要从原始实验数据重新计算时，在应用重新导入并绘制。
SVG 手工编辑不会同步回数据/配置。许可范围分别见 metadata/attribution.txt
和 code/LICENSE.txt、code/fonts/ 的许可文本。
包内不含 API Key、聊天数据库或原始模型请求。
''',encoding='utf-8')
        if project.get('raster_source'):
            readme=dst/'README.txt';text=readme.read_text();text=text.replace('SVG 不含位图、不把文字转轮廓，也不使用共享点符号','此显微图的像素以位图嵌入；文字、轮廓、标尺和标注独立可编辑，不把文字转轮廓');text=text.replace('不是嵌入图片，也不是绑定 Excel 数据表的 PowerPoint 图表','显微图像素保留为嵌入位图，标注与轮廓为原生形状；不是绑定 Excel 数据表的 PowerPoint 图表');readme.write_text(text)
        if project.get('material_analysis'):
            readme=dst/'README.txt';text=readme.read_text().replace('实验原始数据 input.csv','实验原始数据 '+project['data'])
            readme.write_text(text+'\n材料表征：实际峰/区域测量表为 data/measurements.csv。显微图像数组与轮廓分别保存于 data/image_arrays.npz 和 data/material_display.json；可视化模块为 code/material_visualizer.py。复现绘图使用已计算结果，不重新分析原始数据。外观可编辑；修改背景/拟合/阈值/降噪/标定/ROI 等分析参数需在应用中重算后导出，不能仅改配置来重命名旧结果。\n')
        files={f.relative_to(dst).as_posix():sha(f) for f in sorted(dst.rglob('*')) if f.is_file()}
        manifest={'schema_version':1,'algorithm':'sha256','files':files,'expected_figures':expected,'environment':project['environment'],'editable_components':{'svg':{'text_is_text':True,'markers_are_independent_paths':True,'raster_images':bool(project.get('raster_source')),'component_ids':['curve_N','curve_N_point_N','x_axis_title','y_axis_title','x_tick_label_N','y_tick_label_N','spine_NAME','legend_text_N','legend_symbol_N','point_label_N','point_highlight_N_N','annotation_N','annotation_arrow_N','shape_N']},'pdf':'vector paths and embedded text; object grouping depends on the editing application'},'correspondence':[{'figure':'figures/figure.'+ext,'figure_sha256':expected[ext],'numeric_data':'data/plot_data.csv','raw_data':'data/'+project.get('data','input.csv'),'all_inputs':exported_inputs,'experimental_metadata':'metadata/experiment.json','config':'metadata/config.json','plot_spec':'metadata/plot_spec.json','visualization_code':'code/visualizer.py','run_code':'code/reproduce.py','code_sha256':proof['visualizer_sha256']} for ext in dict.fromkeys(formats)]}
        if 'pptx' in formats:
            manifest['editable_components']['pptx']={'native_text_boxes':True,'native_custom_geometry':True,'embedded_svg_or_bitmap':bool(project.get('raster_source')),'renderer':'code/native_pptx.py','renderer_sha256':sha(dst/'code/native_pptx.py'),'data_remains_in_separate_project_files':True}
            for item in manifest['correspondence']:
                if item['figure'].endswith('.pptx'):item.update(native_renderer='code/native_pptx.py',native_renderer_sha256=sha(dst/'code/native_pptx.py'),run_code_sha256=sha(dst/'code/reproduce.py'))
        if project.get('scientific_analysis'):
            for item in manifest['correspondence']:item.update(analysis_data=['data/'+f for f in project['analysis_files']],analysis_code='code/scientific_analysis.py')
        if project.get('material_analysis'):
            for item in manifest['correspondence']:
                item.update(analysis_data=['data/'+f for f in project['analysis_files']],material_visualizer='code/material_visualizer.py',material_visualizer_sha256=sha(dst/'code/material_visualizer.py'))
        write(dst/'metadata/manifest.json',manifest)
        return {'path':str(dst),'formats':formats,'files':len(files),'code_sha256':proof['visualizer_sha256']}
    except Exception:
        shutil.rmtree(dst);raise


def images(artifact,target,formats):
    if (Path(artifact)/'plot.py').is_file():
        from code_plot_export import export
        return export(artifact,target,formats)
    if (Path(artifact)/'composition.json').is_file():
        from composition import export
        return export(artifact,target,formats)
    """Only images, verified against the stored snapshot; embedded credits preserve source notices."""
    from xml.sax.saxutils import escape
    from PIL import Image,PngImagePlugin
    dst=validate_target(artifact,target,formats);src,project,proof=verified(artifact)
    credits="\n".join("Data: "+str(e.get('label',''))+"; Source: "+str(e.get('source_url',''))+"; License: "+str(e.get('license','')) for e in project.get('inputs',[]))
    if not credits:credits=(src/'caption.txt').read_text(encoding='utf-8')
    # Caption holds required Oxford attribution and additional source notices.
    if 'oxford' in (src/'metadata.json').read_text(encoding='utf-8').lower():credits+='\n'+(src/'caption.txt').read_text(encoding='utf-8')
    dst.mkdir(parents=True,exist_ok=False)
    try:
        for ext in dict.fromkeys(formats):
            output=dst/('figure.'+ext)
            if project.get('provenance') and ext in ('png','svg','pdf'):
                # New renders already include both full credits and the recipe.
                # Re-encoding at export would invalidate the recorded file hash.
                shutil.copy2(src/('figure.'+ext),output)
            elif ext=='svg':
                text=(src/'figure.svg').read_text(encoding='utf-8')
                start=text.index('<svg');end=text.index('>',start)+1
                text=text[:end]+'\n <metadata id="voltfigure-attribution"><desc xmlns="http://www.w3.org/2000/svg">'+escape(credits)+'</desc></metadata>'+text[end:]
                output.write_text(text,encoding='utf-8')
            elif ext=='png':
                with Image.open(src/'figure.png') as im:
                    meta=PngImagePlugin.PngInfo()
                    for k,v in im.info.items():
                        if isinstance(v,str):meta.add_text(k,v)
                    meta.add_text('Attribution',credits);im.save(output,pnginfo=meta,dpi=im.info.get('dpi',(600,600)))
            elif ext=='pptx':
                if 'pptx' in proof['expected_figures']:shutil.copy2(src/'figure.pptx',output)
                else:
                    from native_pptx import replay
                    replay(src,output)
            else:
                shutil.copy2(src/'figure.pdf',output)
                # Legacy PDF snapshots do not carry source credits inside the PDF.
                if not project.get('embedded_attribution'): (dst/'attribution.txt').write_text(credits+'\n',encoding='utf-8')
        return {'path':str(dst),'formats':formats,'files':len(list(dst.iterdir()))}
    except Exception:
        shutil.rmtree(dst);raise
