'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const figures = require('./figures.cjs');

const formatsSupported = ['png', 'svg', 'pdf', 'pptx'];
const directoryDialog = ['openDirectory', 'createDirectory'];

function createExports({current, activeCalls, dialog, engine, publicSession, json, openPath, onExport,storeRoot,commitExport}) {
    const exportedFolders = new Set();

    function exportPlan(choice){
        if(!storeRoot)return {directory:choice.filePaths[0]};
        if(typeof choice.exportToken!=='string'||typeof commitExport!=='function')throw Error('请重新选择导出位置');
        return {token:choice.exportToken};
    }

    async function beginExport(plan){
        if(!plan.token)return;
        const scratch=path.join(storeRoot(),'cache','store-exports');
        await fs.mkdir(scratch,{recursive:true,mode:0o700});
        plan.directory=await fs.mkdtemp(path.join(scratch,'job-'));
    }

    async function finishExport(plan,target){
        if(!plan.token)return target;
        const result=await commitExport({token:plan.token,path:target});
        if(!result?.path)throw Error(result?.error||'无法写入所选位置，请重新选择导出文件夹');
        return result.path;
    }

    async function endExport(plan){
        if(!plan?.token)return;
        await Promise.allSettled([
            plan.directory&&fs.rm(plan.directory,{recursive:true,force:true}),
            Promise.resolve().then(()=>commitExport({token:plan.token})),
        ]);
    }

    async function exportBundle({id, format = 'svg', artifactId}, all) {
        if (!['svg', 'pdf', 'png'].includes(format)) throw Error('未知导出格式');
        const session = current(id);
        if (activeCalls.has(id)) throw Error('请等待绘图结束');
        const artifact = artifactId ? session.versions.find(item => item.id === artifactId) : session.artifact;
        if (!artifact) throw Error('还没有可导出的图');

        const controller=new AbortController();
        activeCalls.set(id,controller);
        let plan,target,ownedTarget=false,published=false;
        try{
            const choice = await dialog({title:'选择保存位置',properties:directoryDialog,storeExport:!!storeRoot});
            if(choice.canceled)return null;
            plan=exportPlan(choice);
            controller.signal.throwIfAborted();
            await beginExport(plan);
            target=path.join(plan.directory,'VoltFigure-'+artifact.config.plot_type+'-'+Date.now());
            let work;
            if(!plan.token){
                await fs.mkdir(target);
                ownedTarget=true;
                work=await fs.mkdtemp(path.join(target,'.export-'));
            }
            const contents=work?path.join(work,'contents'):target;
            await engine({action:'bundle',artifact:artifact.out,target:contents,formats:all?['svg','pdf','png']:[format]},controller.signal);
            controller.signal.throwIfAborted();
            if(work){
                for(const entry of await fs.readdir(contents))await fs.rename(path.join(contents,entry),path.join(target,entry));
                await fs.rm(work,{recursive:true,force:true});
            }else{
                await finishExport(plan,target);
            }
            published=true;
            const figure=session.figures.find(item=>item.versions.some(version=>version.id===artifact.id));
            if(figure)await onExport?.(session,figure,artifact).catch(()=>{});
            return {name:path.basename(target),session:publicSession(session)};
        }finally{
            if(ownedTarget&&!published)await fs.rm(target,{recursive:true,force:true}).catch(()=>{});
            await endExport(plan);
            activeCalls.delete(id);
        }
    }

    async function exportSelected({id, format = 'png', includeProject = false, selections, formats: requestedFormats, messageId}) {
        if (![...formatsSupported, 'images', 'all'].includes(format)) throw Error('未知导出格式');
        if (typeof includeProject !== 'boolean') throw Error('项目导出选项无效');
        const session = current(id);
        if (activeCalls.has(id)) throw Error('请等待当前操作完成');
        figures.sync(session);
        const message=messageId?session.messages?.find(item=>item.id===messageId&&item.role==='assistant'):null;
        if(messageId&&!message)throw Error('聊天中的图表已不可用，请重新选择');

        if (!Array.isArray(selections) || !selections.length || selections.length > 30 ||
            new Set(selections.map(item => item.figureId)).size !== selections.length) {
            throw Error('请选择要导出的图');
        }
        const chosen = selections.map(({figureId, artifactId, messageId:cardId}) => {
            const card=cardId&&session.messages?.find(m=>m.id===cardId&&m.role==='assistant');
            if(cardId&&(!card||!require('./conversation-gallery.cjs').references(card).some(x=>x.figureId===figureId&&x.artifactId===artifactId)))throw Error('图组中的来源版本已经失效，请刷新');
            const figure = session.figures.find(item => item.id === figureId);
            const artifact = figure?.versions.find(item => item.id === artifactId);
            if (!artifact) throw Error('选择的图或版本已过期，请重新选择');
            const messageArtifact=message?.artifactId||message?.interpretationArtifactId;
            if(message&&((message.figureId&&message.figureId!==figureId)||(messageArtifact&&messageArtifact!==artifact.id)))throw Error('选择的版本与聊天中的图表不一致');
            if(message&&!message.figureId&&!messageArtifact)throw Error('这条消息没有图表');
            if (!card && artifact.id !== figure.artifact?.id && messageArtifact!==artifact.id) throw Error('导出必须使用该图当前显示的版本');
            return {figure, artifact};
        });

        const defaults = requestedFormats ?? (format === 'all' ? formatsSupported : [format === 'images' ? 'png' : format]);
        const hasComposition = chosen.some(({artifact}) => artifact.config.plot_type === 'composition');
        const controller=new AbortController();
        activeCalls.set(id,controller);
        let createdFolder,plan;
        try {
            const choice = await dialog({
                title: message||selections.some(item=>item.messageId)?'导出聊天中的图表版本':'导出所选图的当前显示版本',
                properties: directoryDialog,
                exportOptions: true,
                supportedFormats: hasComposition ? ['png', 'svg', 'pptx'] : formatsSupported,
                defaultFormats: defaults,
                includeProject,
                storeExport:!!storeRoot,
            });
            if (choice.canceled) return null;
            plan=exportPlan(choice);
            controller.signal.throwIfAborted();

            const formats = choice.formats ?? defaults;
            if (!Array.isArray(formats) || !formats.length || formats.length > formatsSupported.length ||
                new Set(formats).size !== formats.length || formats.some(item => !formatsSupported.includes(item))) {
                throw Error('请选择有效导出格式');
            }
            includeProject = choice.includeProject ?? includeProject;
            if (typeof includeProject !== 'boolean') throw Error('项目导出选项无效');

            await beginExport(plan);
            const target = path.join(plan.directory, 'Nexo-figures-' + Date.now() + '-' + randomUUID().slice(0, 6));
            await fs.mkdir(target);
            createdFolder = target;
            const entries = [];
            for (const [index, {figure, artifact}] of chosen.entries()) {
                controller.signal.throwIfAborted();
                const safeTitle = figure.title.replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 60);
                const folder = String(index + 1).padStart(2, '0') + '-' + safeTitle + '-v' + artifact.versionNumber;
                await engine({
                    action: includeProject ? 'bundle' : 'images',
                    artifact: artifact.out,
                    target: path.join(target, folder),
                    formats,
                },controller.signal);
                entries.push({
                    figure_id: figure.id, title: figure.title, artifact_id: artifact.id, version: artifact.versionNumber,
                    folder, manifest: folder + '/metadata/manifest.json',
                });
            }
            if (includeProject) {
                await json(path.join(target, 'collection.json'), {
                    schema_version: 1, selection: message||selections.some(item=>item.messageId)?'The figure versions referenced by this conversation.':'Each figure exports its currently displayed version.', figures: entries,
                });
                await fs.writeFile(path.join(target, 'README.txt'),
                    (message?'导出的是所选聊天消息对应的图表版本。':'每个子目录对应一张图当前显示的版本。')+'figures 是图形，data 是数值，metadata 是参数与来源，code 是该图对应的可视化代码。版本对应关系见 collection.json。');
            }
            controller.signal.throwIfAborted();
            const destination=await finishExport(plan,target);
            exportedFolders.add(destination);
            if(chosen.length===1&&!message)await onExport?.(session,chosen[0].figure,chosen[0].artifact).catch(()=>{});
            return {name: path.basename(destination), path: destination, count: entries.length, session: publicSession(session)};
        } catch (error) {
            if (createdFolder&&!plan?.token) await fs.rm(createdFolder, {recursive: true, force: true});
            throw error;
        } finally {
            await endExport(plan);
            activeCalls.delete(id);
        }
    }

    async function openExport({path: folder}) {
        if (!exportedFolders.has(folder)) throw Error('导出位置已过期');
        await openPath(folder);
        return true;
    }

    return {exportBundle, exportSelected, openExport};
}

module.exports = {createExports};
