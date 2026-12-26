import sys, unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
from custom_interaction import geometry, apply_edits, OVERLAY

class LocalArtistTests(unittest.TestCase):
    def setUp(self):
        self.fig,self.ax=plt.subplots();self.line,=self.ax.plot([1,2,3],[3,5,4],marker='o',color='red',label='A');self.other,=self.ax.plot([1,2,3],[4,6,5],color='blue',label='B');self.legend=self.ax.legend();self.ax.set_xlabel('Time')
    def tearDown(self):plt.close(self.fig)
    def test_legend_text_only(self):
        original=self.line.get_xydata().copy();second=self.legend.get_texts()[1].get_fontsize()
        apply_edits(self.fig,[{'target':{'id':'a0:legend_text_0','kind':'component'},'changes':{'font_pt':18,'color':'green'}}])
        self.assertEqual(self.legend.get_texts()[0].get_fontsize(),18);self.assertEqual(self.legend.get_texts()[0].get_color(),'green');self.assertEqual(self.legend.get_texts()[1].get_fontsize(),second)
        np.testing.assert_array_equal(original,self.line.get_xydata());self.assertEqual(self.line.get_color(),'red');self.assertEqual(self.other.get_color(),'blue')
        objects=geometry(self.fig)['objects'];self.assertTrue(any(o['id']=='a0:legend_text_0' for o in objects));self.assertEqual(len([o for o in objects if o['kind']=='point']),6)
    def test_selected_point_only(self):
        original=self.line.get_xydata().copy()
        apply_edits(self.fig,[{'target':{'kind':'points','series':'a0:line0','point_indices':[2]},'changes':{'color':'green','marker_pt':12}}])
        self.assertEqual(self.line.get_markevery(),[0,2]);overlay=self.ax.lines[-1];self.assertEqual(overlay.get_gid(),OVERLAY);self.assertEqual(overlay.get_color(),'green');self.assertEqual(overlay.get_markersize(),12)
        np.testing.assert_array_equal(overlay.get_xydata(),[[2,5]]);np.testing.assert_array_equal(self.line.get_xydata(),original);self.assertEqual(self.other.get_color(),'blue')
    def test_repeated_point_edit_keeps_previous_color(self):
        target={'kind':'points','series':'a0:line0','point_indices':[2]}
        apply_edits(self.fig,[{'target':target,'changes':{'color':'green'}}]);apply_edits(self.fig,[{'target':target,'changes':{'marker_pt':12}}])
        self.assertEqual(self.ax.lines[-1].get_color(),'green');self.assertEqual(self.ax.lines[-1].get_markersize(),12);self.assertEqual(len(self.ax.lines),3)
    def test_segment_alpha_does_not_change_other_segment(self):
        apply_edits(self.fig,[{'target':{'kind':'segments','series':'a0:line0','segment_indices':[1]},'changes':{'alpha':0.2}}])
        colors=self.ax.collections[-1].get_colors();self.assertAlmostEqual(colors[0,3],0.2);self.assertAlmostEqual(colors[1,3],1)
        self.assertTrue(next(o for o in geometry(self.fig)['objects'] if o['id']=='curve:a0:line0')['connected'])
    def test_invalid_target_or_coordinate_edit(self):
        with self.assertRaises(ValueError):apply_edits(self.fig,[{'target':{'id':'a0:legend_text_9','kind':'component'},'changes':{'font_pt':12}}])
        with self.assertRaises(ValueError):apply_edits(self.fig,[{'target':{'id':'curve:a0:line0','kind':'curve'},'changes':{'xdata':[8,9]}}])

if __name__=='__main__':unittest.main()
