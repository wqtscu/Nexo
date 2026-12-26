'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createStudio}=require('../studio-core.cjs');

const root=path.resolve(__dirname,'../..');
const python=path.join(root,'runtime/darwin-arm64/python/bin/python3');
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));

test('new chart learns automatically, follows edits and reuses the accepted Nyquist recipe across chats',async()=>{
    const base=await fs.mkdtemp(path.join(root,'build','user-memory-'));
    const fixtures=path.join(base,'fixtures'),dataRoot=path.join(base,'data');
    await fs.mkdir(fixtures);
    execFileSync(python,['-B','-c',`
from openpyxl import Workbook
from pathlib import Path
import sys
root=Path(sys.argv[1])
for name,count,header in [('first',9,'0% Si'),('next',14,'0% Si'),('different',14,'Voltage')]:
    w=Workbook()
    s=w.active
    s.title='Nyquist图'
    s.append(['XY',None,None,None])
    s.append([None,header,None,'0% Fit'])
    for i in range(1,count+1):s.append([i,i*.2,i,i*.19])
    w.save(root/(name+'.xlsx'))
`,fixtures]);
    const options={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[fixtures]}),
        openPath:async()=>{},openExternal:async()=>{}};
    let studio=createStudio(options);
    const firstPlot=(id,adjust='')=>`
df=data[${JSON.stringify(id)}]
fig,ax=plt.subplots()
ax.plot(df['A'],df['B'],marker='s',mfc='none',color='#355C99',ls='none',label='0% Si')
ax.plot(df['C'],df['D'],color='#355C99',label='Fit')
ax.set(xlabel="Z' (ohm)",ylabel="−Z'' (ohm)")
ax.legend(loc='lower right',frameon=False)
${adjust}
`;
    try{
        await studio.initialize();
        let h=studio.handlers,s=await h.createSession();
        await h.settingsSave({networkMode:'offline'});
        s=await h.agentGrantFolder({id:s.id});
        const rootId=s.agentFolders[0].id;
        const first=await h.importFiles({id:s.id,rootId,
            files:[{path:'first.xlsx',sheet:'Nyquist图',cellRange:'A4:D11',headerMode:'column_letters'}]});
        assert.equal(first.complete,true);
        const id=first.results[0].dataset.id;
        let generated=await h.runPlotCode({id:s.id,datasetIds:[id],title:'奈奎斯特图',chartKind:'nyquist',code:firstPlot(id)});
        let memory=await h.plotSkills();
        assert.equal(memory.styleMemories[0].state,'draft');
        assert.equal(memory.dataMemories[0].hasProcessing,false);
        const corrected=await h.importFiles({id:s.id,rootId,
            files:[{path:'first.xlsx',sheet:'Nyquist图',cellRange:'A3:D11',headerMode:'column_letters'}]});
        assert.equal(corrected.complete,true);
        const correctedId=corrected.results[0].dataset.id;
        generated=await h.runPlotCode({id:s.id,figureId:generated.figureId,datasetIds:[correctedId],title:'奈奎斯特图',
            code:firstPlot(correctedId,"ax.lines[0].set_color('#A32769')\nax.lines[1].set_color('#A32769')")});
        memory=await h.plotSkills();
        assert.equal(memory.dataMemories.length,1);
        assert.equal(memory.dataMemories[0].hasProcessing,true);
        const updated=await read(path.join(dataRoot,'settings.json'));
        assert.deepEqual(updated.plotStyleMemory[0].style.palette_colors,['#a32769']);
        s=await h.chat({id:s.id,text:'好，就这样'});
        assert.match(s.messages.at(-1).text,/已按当前版本记住/);
        assert.equal((await h.plotSkills()).styleMemories[0].state,'confirmed');
        assert.equal((await h.plotSkills()).dataMemories[0].state,'confirmed');
        await studio.close();

        studio=createStudio(options);await studio.initialize();h=studio.handlers;
        s=await h.createSession();
        const imported=await h.importPaths({id:s.id,paths:[path.join(fixtures,'next.xlsx')]});
        assert.equal(imported.imported,1);
        assert.match(imported.warnings.join(' '),/已复用/);
        assert.equal(imported.session.datasets[0].rows,14);
        s=await h.chat({id:s.id,text:'帮我画一张奈奎斯特图'});
        assert.match(s.messages.at(-1).text,/已复用/);
        const project=await read(path.join(s.artifact.out,'project.json'));
        assert.equal(project.chartKind,'nyquist');
        assert.equal(project.presentation[0].series.length,2);
        assert(project.presentation[0].series.every(line=>line.finite_points===14&&line.color.startsWith('#a32769')));
        const different=await h.importPaths({id:(await h.createSession()).id,paths:[path.join(fixtures,'different.xlsx')]});
        assert.doesNotMatch(different.warnings.join(' '),/已复用/);

        await h.runPlotCode({id:s.id,datasetIds:[imported.session.datasets[0].id],title:'奈奎斯特图的另一次试画',
            chartKind:'nyquist',useRememberedStyle:false,useRememberedMethod:false,
            code:firstPlot(imported.session.datasets[0].id)});
        const final=await read(path.join(dataRoot,'settings.json'));
        assert.deepEqual(final.plotStyleMemory[0].style.palette_colors,['#a32769']);
        assert.equal(final.plotStyleMemory[0].state,'confirmed');
    }finally{
        await studio.close();
        await fs.rm(base,{recursive:true,force:true});
    }
});
