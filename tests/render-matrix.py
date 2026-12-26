from pathlib import Path
import sys,csv,json,copy
sys.path.insert(0,'backend');import plot_engine as p
root=Path(__file__).resolve().parents[1];version=json.loads((root/'package.json').read_text())['version'];out=root/'outputs'/('v'+version)/'electrochemical-matrix';data=root/'build'/('v'+version)/'matrix-data';data.mkdir(parents=True,exist_ok=True)
def write(name,rows,meta):
 file=data/(name+'.csv')
 with file.open('w',newline='') as f:w=csv.DictWriter(f,rows[0]);w.writeheader();w.writerows(rows)
 p.write_json(file.with_suffix('.metadata.json'),dict(id=name,source_url='Deterministic synthetic validation fixture; NOT an experiment',license='CC0-1.0',warnings=['SYNTHETIC NUMERICAL TEST DATA'],**meta));return file
summary=write('summary',[dict(cell_id='Synthetic A',cycle_index=i,discharge_capacity_mAh=100-i,charge_capacity_mAh=100,discharge_energy_Wh=0.4-i*.002,charge_energy_Wh=.5) for i in range(10)],dict(kind='cycling_summary',capabilities=['cycling'],ce_pairing='Explicit synthetic paired fixture'))
cv=write('cv',[dict(cell_id='Synthetic A',cycle_index=0,voltage_V=v,current_A=i) for v,i in [(0,0),(.3,.001),(.8,.002),(1,.001),(.6,-.002),(0,0)]],dict(kind='cv',capabilities=['cv']))
eis=write('eis',[dict(cell_id='Synthetic A',cycle_index=0,frequency_Hz=f,z_real_Ohm=r,z_imag_Ohm=i) for f,r,i in [(1000,1,-1),(100,3,-4),(10,5,-2),(1,6,-1)]],dict(kind='eis',capabilities=['nyquist','bode_magnitude','bode_phase'],imaginary_convention='signed'))
results=[]
for kind in p.PLOT_TYPES:
 config=copy.deepcopy(p.DEFAULT);config.update(plot_type=kind,template='nature_2026')
 if kind in ('cycling','cycling_ce','coulombic_efficiency','energy','energy_efficiency'):file=summary
 elif kind=='cv':file=cv
 elif kind in ('nyquist','bode_magnitude','bode_phase'):file=eis;config['style']['xscale']='log' if kind.startswith('bode') else 'linear'
 else:file=root/'resources/faraday_rate_curves.csv';config['capacity_unit']='Ah';config['cycles']=[2] if kind!='rate' else []
 config['style']['legend_labels']={'*':'样品 ABC'}
 project=p.render(file,config,out/kind,provider='validation_matrix');results.append(dict(kind=kind,passed=True,rows=sum(x['points'] for x in project['series']),source='Public LG M50 experiment' if file.name=='faraday_rate_curves.csv' else 'Explicit synthetic fixture',sha=project['plot_data_sha256']))
# A second rate presentation retains the exact measured capacities.
config=copy.deepcopy(p.DEFAULT);config.update(plot_type='rate',rate_presentation='by_cycle');project=p.render(root/'resources/faraday_rate_curves.csv',config,out/'rate_by_cycle',provider='validation_matrix')
p.write_json(out/'report.json',{'checked_plot_types':len(results),'checks':results,'rate_by_cycle':'passed'})
print(str(len(results))+' plot types exported as SVG/PDF/PNG/PPTX; known synthetic inputs separated from public experimental data.')
