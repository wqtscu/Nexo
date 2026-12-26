"""Public-data end-to-end numerical validation; runs the actual optional engine."""
import json,pathlib,sys,time
ROOT=pathlib.Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
from rietveld_engine import refine,write
p=ROOT/'resources/materials15/rietveld';m=json.loads((p/'pbso4.metadata.json').read_text())
r=refine({'data_file':str(p/'pbso4.csv'),'instrument_file':str(p/'refinement/INST_XRY.PRM'),'cif_files':[str(p/'refinement/PbSO4-Wyckoff.cif')],'axis':'two_theta_deg','options':m['refinement_options']},ROOT/'outputs/rietveld15/validation')
import numpy as np
A={k:np.array(v) for k,v in r['arrays'].items()};metrics=r['metrics'];checks={
 'true_structure_refinement':len(r['phases'][0]['atoms'])==5 and any('dAx' in v['name'] for v in r['refined_variables']),
 'refined_cell':abs(r['phases'][0]['cell']['length_a']-8.48)>1e-5,
 'full_pattern_arrays':len(A['observed'])==5697 and all(np.isfinite(v).all() for v in A.values()),
 'residual_identity':bool(np.allclose(A['observed']-A['calculated'],A['difference'],atol=1e-7)),
 'independent_rwp':abs(metrics['Rwp']-metrics['independent_Rwp'])<1e-10,
 'independent_gof':abs(float(np.sqrt(np.sum(A['weights']*A['difference']**2)/(metrics['Nobs']-metrics['Nvars'])))-metrics['GOF'])<1e-9,
 'bragg_reflections':len(r['reflections'])==383,
 'improves_rwp':r['stages'][-1]['Rwp']<r['stages'][0]['Rwp'],
 'baseline_repeat':abs(metrics['Rwp']-16.64620452685365)<.002,
 'quality_warning':any('GOF' in x for x in r['warnings']),
 'immutable_input_hash':r['inputs'][0]['sha256']==m['sha256']}
report={'status':'passed' if all(checks.values()) else 'failed','checks':checks,'metrics':metrics,'elapsed_seconds':r['elapsed_seconds'],'source':m['source_url'],'license':m['license'],'stages':r['stages'],'sample':'Historical PbSO4 tutorial; not a lithium-battery specimen','limitations':r['warnings']}
write(ROOT/'outputs/rietveld15/validation.json',report);print(json.dumps(report,ensure_ascii=False,indent=2));assert all(checks.values())
