"""Convert the official PbSO4 tutorial scan with GSAS-II's own reader/weights."""
import hashlib,json,math,pathlib,shutil,sys
ROOT=pathlib.Path(__file__).resolve().parents[1];ENG=ROOT/'work/rietveld15';DEST=ROOT/'resources/materials15/rietveld'
sys.path[:0]=[str(ENG/'gsas-source'),str(ENG/'deps')]
from GSASII import GSASIIpath
GSASIIpath.LocalG2Dir=lambda:str(ENG/'config')
from GSASII import GSASIIscriptable as G
p=G.G2Project(newgpx=str(ENG/'conversion.gpx'))
h=p.add_powder_histogram(str(ENG/'PBSO4.XRA'),str(ENG/'INST_XRY.PRM'),fmthint='GSAS powder')
DEST.mkdir(parents=True,exist_ok=True);(DEST/'refinement').mkdir(exist_ok=True)
import numpy as np
x,y,w=[np.asarray(h.getdata(k),dtype=float) for k in ('x','yobs','yweight')]
assert np.all(w>0)
np.savetxt(DEST/'pbso4.csv',np.column_stack((x,y,1/np.sqrt(w))),delimiter=',',fmt='%.17g',header='two_theta_deg,intensity,sigma',comments='')
for name in ('PbSO4-Wyckoff.cif','INST_XRY.PRM'):shutil.copy2(ENG/name,DEST/'refinement'/name)
shutil.copy2(ENG/'PBSO4.XRA',DEST/'PBSO4.XRA')
shutil.copy2(ENG/'tutorial-license.txt',DEST/'LICENSE-GSAS-II-tutorials.txt')
base='https://advancedphotonsource.github.io/GSAS-II-tutorials/PythonScript/data/'
def sha(p):return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()
inputs={'cif_files':[{'path':'refinement/PbSO4-Wyckoff.cif','sha256':sha(DEST/'refinement/PbSO4-Wyckoff.cif'),'source_url':base+'PbSO4-Wyckoff.cif'}],'instrument_file':{'path':'refinement/INST_XRY.PRM','sha256':sha(DEST/'refinement/INST_XRY.PRM'),'source_url':base+'INST_XRY.PRM'}}
meta={'id':'gsas-ii-pbso4-rietveld','title':'PbSO₄ · GSAS-II 实测精修样例','kind':'xrd','axis':'two_theta_deg','license':'GSAS-II Argonne license; full text supplied. Tutorial repository license; not CC0/BSD.','license_url':'https://github.com/AdvancedPhotonSource/GSAS-II-tutorials/blob/main/LICENSE','source_url':base,'source_data_url':base+'PBSO4.XRA','conditions':'官方 GSAS-II 教程实测 PbSO4，文件标记 22.9.89；Cu Kα1=1.5405 Å、Kα2=1.5443 Å 来自配套 INST_XRY.PRM。历史方法验收样例，不是锂电池材料。','uncertainty_source':'sigma=1/sqrt(weights)；weights 由 GSAS-II 官方 GSAS powder reader 从 PBSO4.XRA 导入，未由 VoltFigure 猜测泊松权重。','refinement_inputs':inputs,'original_file':'PBSO4.XRA','original_sha256':sha(ENG/'PBSO4.XRA'),'sha256':sha(DEST/'pbso4.csv'),'rows':len(x),'sample_purpose':'验证真实结构全谱精修；不证明所有锂电池结构都可可靠自动精修','refinement_options':{'background_terms':3,'max_cycles':8,'refine_cell':True,'refine_positions':True,'refine_profile':True,'refine_sample_shift':True,'range':[16,158.4]}}
(DEST/'pbso4.metadata.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({'data':str(DEST/'pbso4.csv'),'metadata':str(DEST/'pbso4.metadata.json'),'rows':len(x),'sigma_min':float(min(1/np.sqrt(w))),'sha256':meta['sha256']},ensure_ascii=False))
