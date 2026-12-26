'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{spawnSync}=require('node:child_process');
const reference=require('../../app/figures/reference-style.cjs');
const root=path.resolve(__dirname,'../..'),out=path.join(root,'build/reference-tests/reference-appearance-regression');
// These fixtures deliberately reproduce two independent failures from real model
// scripts: oversized text in manual layouts and incomplete errorbar/hist colors.
for(const layout of ['manual-bars','constrained-step'])test(`appearance preserves scientific artists, inset hierarchy and canvas: ${layout}`,async()=>{
 await fs.mkdir(out,{recursive:true});
 const style={palette_colors:['#16818B','#E07836'],font_pt:32,legend_font_pt:30,font_family:'DejaVu Sans',line_pt:2.5,grid:true,grid_alpha:.2,tick_direction:'out',tick_length:4,tick_width:1};
 const fixture=`import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
import json
from matplotlib.colors import to_rgba
from matplotlib.lines import Line2D
from matplotlib.collections import Collection
from matplotlib.patches import Patch
from matplotlib.text import Text
layout=${JSON.stringify(layout)}
fig,axs=plt.subplots(1,2,figsize=(8.2,3.8),dpi=150,layout='constrained' if layout=='constrained-step' else None)
if layout=='manual-bars':fig.subplots_adjust(left=.1,right=.98,bottom=.18,top=.86,wspace=.28)
x=np.linspace(0,3,12);ys=[.2+.6*x,1.1+.6*x];old=['#7584FF','#F5CB67'];new=['#16818B','#E07836']
inset=axs[0].inset_axes([.08,.61,.36,.32])
curves=[];bars=[];scatter=[];hist=[]
for i,y in enumerate(ys):
    container=axs[0].errorbar(x,y,yerr=.07,fmt='o-',color=old[i],markerfacecolor=old[i],markeredgecolor=old[i],markersize=3,capsize=2,label=['A','B'][i])
    curves.append(container.lines[0]);bars.append(container)
    scatter.append(axs[1].scatter(x,y,s=16,color=old[i],edgecolors='white',linewidth=.4,label=['A','B'][i]))
    _,_,patches=inset.hist(y,bins=5,histtype='step' if layout=='constrained-step' else 'bar',color=old[i],alpha=.5)
    hist.append(list(patches))
inset.set_xlabel('y',fontsize=6);inset.set_ylabel('Count',fontsize=6);inset.tick_params(labelsize=5.5,pad=1)
for a in axs:
    a.set(xlabel='Measured time (s)',ylabel='Measured voltage (V)',xlim=(-.1,3.1),ylim=(0,3.2))
    a.legend(title='group',fontsize=7.5,title_fontsize=7.5,loc='lower right')
axs[0].set_title('a',loc='left',fontsize=12);axs[1].set_title('b',loc='left',fontsize=12)
fig.suptitle('Synthetic fixture — no experimental data',fontsize=8,**({'y':.98} if layout=='manual-bars' else {}))
# A numeric color encoding is scientific: neither its colors, normalization,
# color map, data array nor point sizes may be changed by a categorical palette.
scalar=axs[1].scatter([.3,.6,.9],[2.8,2.8,2.8],c=[1.,2.,3.],cmap='viridis',s=[8.,16.,24.])
fig.canvas.draw()
all_axes=[*axs,inset]
positions=[a.get_position().bounds for a in all_axes]
limits=[(a.get_xlim(),a.get_ylim()) for a in all_axes]
arrays=[(c.get_xdata().copy(),c.get_ydata().copy()) for c in curves]
segments=[[s.copy() for s in c.lines[2][0].get_segments()] for c in bars]
vertices=[[p.get_patch_transform().transform(p.get_path().vertices).copy() for p in group] for group in hist]
scalar_colors=scalar.get_facecolors().copy();scalar_sizes=scalar.get_sizes().copy()
original_sizes={id(t):t.get_fontsize() for t in fig.findobj(Text)}
${reference.codeAppearanceEdit(style)}
assert np.allclose(positions,[a.get_position().bounds for a in all_axes],atol=1e-8)
assert limits==[(a.get_xlim(),a.get_ylim()) for a in all_axes]
assert [a.get_xlabel() for a in axs]==['Measured time (s)']*2
assert [a.get_ylabel() for a in axs]==['Measured voltage (V)']*2
checks=0
def same(color,expected):
    global checks
    assert np.allclose(to_rgba(color)[:3],to_rgba(expected)[:3]),(color,expected)
    checks+=1
for i,(curve,container) in enumerate(zip(curves,bars)):
    assert np.array_equal(curve.get_xdata(),arrays[i][0]) and np.array_equal(curve.get_ydata(),arrays[i][1])
    for getter in ['get_color','get_markerfacecolor','get_markeredgecolor']:same(getattr(curve,getter)(),new[i])
    for cap in container.lines[1]:same(cap.get_color(),new[i]);same(cap.get_markeredgecolor(),new[i])
    assert all(np.array_equal(a,b) for a,b in zip(segments[i],container.lines[2][0].get_segments()))
    for color in container.lines[2][0].get_colors():same(color,new[i])
    for color in scatter[i].get_facecolors():same(color,new[i])
    for color in scatter[i].get_edgecolors():assert np.allclose(color,to_rgba('white'))
    for j,p in enumerate(hist[i]):
        assert np.array_equal(p.get_patch_transform().transform(p.get_path().vertices),vertices[i][j])
        color=p.get_edgecolor() if layout=='constrained-step' else p.get_facecolor()
        same(color,new[i]);assert color[3]==.5
assert np.array_equal(scalar.get_array(),[1.,2.,3.]) and scalar.get_cmap().name=='viridis'
assert np.array_equal(scalar.get_facecolors(),scalar_colors) and np.array_equal(scalar.get_sizes(),scalar_sizes)
legend_colors=[]
for a in axs:
    for artist in a.get_legend().findobj(lambda a:isinstance(a,(Line2D,Collection,Patch))):
        if isinstance(artist,Line2D):legend_colors += [to_rgba(artist.get_color())[:3],to_rgba(artist.get_markerfacecolor())[:3],to_rgba(artist.get_markeredgecolor())[:3]]
        elif isinstance(artist,Collection):legend_colors += [tuple(c[:3]) for c in artist.get_facecolors()]+[tuple(c[:3]) for c in artist.get_edgecolors()]
for color in legend_colors:
    assert not any(np.allclose(color,to_rgba(c)[:3]) for c in old),'Old series color survived in legend'
assert all(any(np.allclose(color,to_rgba(c)[:3]) for color in legend_colors) for c in new)
ratio=axs[0].xaxis.label.get_fontsize()/original_sizes[id(axs[0].xaxis.label)]
assert ratio<3.2,'Oversized request was not fitted to original layout'
for a in all_axes:
    for t in [a.xaxis.label,a.yaxis.label]:assert np.isclose(t.get_fontsize()/original_sizes[id(t)],ratio)
assert inset.xaxis.label.get_fontsize()<axs[0].xaxis.label.get_fontsize()
# Check bounds independently of the helper's diagnostic.
fig.canvas.draw();renderer=fig.canvas.get_renderer()
texts=[fig._suptitle]+[t for a in all_axes for t in [a.xaxis.label,a.yaxis.label,a._left_title]]
for a in all_axes:
    for axis in [a.xaxis,a.yaxis]:
        lo,hi=sorted(axis.get_view_interval())
        texts += [tick.label1 for tick in axis.get_major_ticks() if lo<=tick.get_loc()<=hi]
for t in texts:
    if not t.get_text():continue
    box=t.get_window_extent(renderer)
    assert box.x0>=0 and box.y0>=0 and box.x1<=fig.bbox.x1 and box.y1<=fig.bbox.y1,(t.get_text(),box)
assert fig._vf_reference_appearance['axes_position_delta']==0
assert fig._vf_reference_appearance['font_limited_by_layout']
fig.savefig(${JSON.stringify(path.join(out,layout+'.png'))})
print(json.dumps({'passed':True,'color_checks':checks,'adaptation':fig._vf_reference_appearance}))
`;
 const file=path.join(out,layout+'.py');await fs.writeFile(file,fixture);
 const result=spawnSync(path.join(root,'work/.venv/bin/python'),['-B',file],{encoding:'utf8',env:{...process.env,MPLCONFIGDIR:path.join(out,'mpl-cache')},timeout:90000});
 assert.equal(result.status,0,result.stderr);const report=JSON.parse(result.stdout);assert.equal(report.passed,true);assert(report.color_checks>=20);await fs.writeFile(path.join(out,layout+'.json'),JSON.stringify(report,null,2));
});
