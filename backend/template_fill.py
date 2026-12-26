"""Bind a selected template to a newly imported, validated experiment.
Only presentation axes adapt; no numerical samples, mass or rate evidence change.
"""
import copy,math
import plot_engine as p

def fill(path,metadata,config):
 rows,meta,fields=p.load_data(path,metadata);context=p.dataset_context(meta,fields,rows);c=p.validate_config(config);kind=c['plot_type']
 if kind not in context['capabilities']:raise p.ValidationError('新数据缺少此模板图型所需字段或实验依据')
 c['cells']=[];c['cycles']=[];c['layers']=[];c['derived_series']=[];st=c['style']
 c['capacity_unit']='mAh_g' if context['has_recorded_specific_capacity'] else ('mAh' if c['capacity_unit']=='mAh_g' and not context['has_verified_mass'] else c['capacity_unit'])
 if kind=='rate' and not context['has_rate_definition']:c['rate_axis']='A'
 if kind=='rate' and st.get('rate_show_ce') and not meta.get('efficiency_definition'):raise p.ValidationError('此倍率模板包含 CE 右轴，新数据缺少已核实的效率字段/定义')
 # Names, scientific units, conditions and point references belong to the old data.
 st.update(legend_labels={},colors={},point_styles=[],point_highlights=[],point_labels=copy.deepcopy(p.DEFAULT['style']['point_labels']))
 st['series_styles']={k:v for k,v in st['series_styles'].items() if k=='*' or k.startswith(('axis:','phase:'))}
 st['legend_styles']={k:v for k,v in st['legend_styles'].items() if k=='*' or k.startswith(('axis:','phase:'))}
 st['annotations']=[a for a in st['annotations'] if len(a.get('text',''))==1 and not a.get('point_ref')]
 st['shapes']=[];st['xlabel']=st['ylabel']=st['y2label']=None
 # Fresh tick labels may have a different width; place titles from their actual renderer bounds.
 st['xlabel_position']=st['ylabel_position']=st['y2label_position']=None
 st['xlim']=st['ylim']=st['y2lim']=None;st['xticks']=st['yticks']=st['y2ticks']=None
 st['xtick_step']=st['ytick_step']=st['y2tick_step']=None
 st['xminortick_step']=st['yminortick_step']=st['y2minortick_step']=None
 points,xlabel,ylabel,warnings=p.compute(rows,meta,c)
 def bounds(values,zero=False):
  lo,hi=min(values),max(values)
  if lo==hi:lo-=max(abs(lo)*.05,1e-6);hi+=max(abs(hi)*.05,1e-6)
  gap=(hi-lo)/5;power=10**math.floor(math.log10(gap));step=next((f*power for f in [1,2,2.5,5,10] if f*power>=gap),10*power)
  lower=0 if zero and lo>=0 else math.floor(lo/step)*step;upper=math.ceil(hi/step)*step
  if upper<=hi:upper+=step
  if upper==lower:upper+=step
  return [lower,upper],step
 for prefix,values in [('x',[x['x'] for x in points]),('y',[x['y'] for x in points if x.get('axis','left')=='left']),('y2',[x['y'] for x in points if x.get('axis')=='right'])]:
  if not values:continue
  axis='x' if prefix=='x' else 'y'
  if st.get(prefix+'scale','linear')!='linear':continue
  limits,step=bounds(values,zero=prefix=='x' and kind in ['cycling','cycling_ce','rate','energy','energy_efficiency','coulombic_efficiency'])
  st[prefix+'lim']=limits;st[prefix+'tick_step']=step
  if kind in ['cycling','cycling_ce','rate','gcd']:st[prefix+'minortick_step']=step/2
 return p.validate_config(c)
