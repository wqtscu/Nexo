'use strict';

const path = require('node:path');
const c = require('./contract.cjs');

const images = new Set(['.png', '.jpg', '.jpeg', '.tiff', '.tif', '.webp', '.bmp']);
const idFor = (message, port) => 'workflow-result:' + message + ':' + port;
const extension = name => path.extname(name || '').toLowerCase();
const imageResult = ref => images.has(extension(ref?.filename));
const tableResult = ref => ['.csv','.tsv'].includes(extension(ref?.filename));
const enterImageMode = /^(?:(?:请)?(?:进入|打开|开启|切换到|开始|启用)?(?:图片|图像|图表|出图)编辑(?:模式)?|(?:enter|open|start)\s+(?:the\s+)?image edit(?:ing)?(?: mode)?)[。！!. ]*$/iu;
const leaveImageMode = /^(?:退出|关闭|结束|取消)(?:这张图的|图片|图像|图表)?编辑(?:模式)?[。！! ]*$/u;
const editing = /改|调(?:整|大|小)|放大|缩小|去掉|去除|删|排序|保留|透明|裁|缩放|替换|换成|设置|隐藏|展示|筛选|\b(edit|set|sort|crop|resize|replace|keep|remove|filter|hide|show)\b/iu;
const drawingNew = /(?:画|绘制|出|生成|做|制作|创建)\s*(?:一|几|两)(?:张|幅|个)\s*[^，。！？\n]{0,30}(?:图|散点)|\b(?:make|draw|create) (?:a|another|a new) (?:[\w-]+ ){0,4}(?:plot|figure|chart)\b/iu;
const focusedResult = (session, selected, all) => selected.some(ref => ['figure','image','data','workflow_file','workflow_result'].includes(ref.kind))
    ? null : all.find(ref => ref.kind === 'workflow_result' && ref.id === session.workflowArtifactFocus);

function references(session) {
    return (session.messages || []).filter(message => message.role === 'assistant' && message.marketResult?.receipt)
        .reverse().flatMap(message => (message.marketResult.ports || []).map(port => ({
            id: idFor(message.id, port.port), kind: 'workflow_result', messageId: message.id, port: port.port,
            title: port.name || port.port, filename:port.name, detail:message.marketResult.title || '工具结果',
            ...(port.name ? {imagePreview: /\.(?:png|jpe?g)$/iu.test(port.name)} : {}),
        })));
}

function isMarkedStem(target, ports) {
    return target.port==='overlay'&&target.filename==='atomic-columns-color.png'&&
        ports.some(port=>port.port==='denoised'&&extension(port.name)==='.png')&&
        ports.some(port=>port.port==='coordinates'&&extension(port.name)==='.csv');
}

function localImageEdit(instruction) {
    const text = instruction.normalize('NFKC').trim();
    if (/^(?:请|帮我)?(?:(?:把|将)?(?:这张|上一张)?(?:图片|图像|图|画布)?的?[，, ]*)?(?:不[要用加]|去掉|去除|移除|取消)(?:白色|黑色|外部|画布)?(?:背[景底]|底色|底)[。！! ]*$/iu.test(text) ||
        /^(?:请|帮我)?(?:将|把)?(?:这张|上一张)?(?:图片|图像|图|画布)?的?(?:背景|底色|画布)(?:设(?:置)?为|改成|改为|调成|变成|变为)?透明(?:的)?[。！! ]*$/u.test(text) ||
        /^(?:透明背景|(?:remove(?: the)?|transparent) (?:background|backdrop)|(?:make|set) (?:the )?background (?:to )?transparent)[.! ]*$/iu.test(text)) {
        return {operation:'transparent'};
    }
    const crop = /^(?:请)?(?:将|把)?(?:图片|图像|这张图|图)?(?:裁切|裁剪)(?:到|为|至)?\s*[\[(]?\s*(\d+)\s*[,、]\s*(\d+)\s*[,、]\s*(\d+)\s*[,、]\s*(\d+)\s*[\])]?\s*(?:px|像素)?[。 ]*$/u.exec(text);
    if (crop) return {operation:'crop',box:crop.slice(1).map(Number)};
    const size = /^(?:把)?(?:图片|图像|图)(?:缩放|宽度(?:设为|改成|改为)?)(?:到|为)?\s*(\d+)\s*(?:px|像素)[。 ]*$/iu.exec(text);
    return size ? {operation:'resize',width:Number(size[1])} : null;
}

function stemEdit(text) {
    const normalized = text.normalize('NFKC').trim().replace(/[。！!]+$/u,'');
    if (/^(?:(?:请)?(?:把|将)?(?:图像|图片|这张图)?[，, ]*)?(?:只(?:显示|保留)|仅(?:显示|保留)|突出)(?:候选)?原子(?:点|列)(?:[，, ]*(?:不(?:要|显示)|隐藏|去掉)(?:图像|底图|背景|取向线))*$/u.test(normalized)) {
        return {operation:'stem_style',style:{layout:'overlay',showImage:false,showAtoms:true,showDirections:false,canvas:'transparent'}};
    }
    if (/^(?:去掉|去除|隐藏|不要|移除)(?:灰度|原始|原图)?(?:底图|底层图像|图像背景)$/u.test(normalized)) {
        return {operation:'stem_style',style:{layout:'overlay',showImage:false,canvas:'transparent'}};
    }
    const background = /^(?:请|帮我)?(?:将|把)?(?:这张图|图片|图像)?的?(?:背景|底色|画布)(?:改成|改为|设为|调成)(白色|黑色)$/u.exec(normalized);
    if (background) return {operation:'stem_style',style:{canvas:background[1]==='白色'?'light':'dark'}};
    if (/^(?:只|仅)(?:显示|保留)(?:分析结果|叠加图|右图)$/u.test(normalized)) {
        return {operation:'stem_style',style:{layout:'overlay'}};
    }
    if (/^(?:请)?(?:隐藏|移除|去掉|不要)(?:晶格)?(?:取向线|方向线)$/u.test(normalized)) {
        return {operation:'stem_style',style:{showDirections:false}};
    }
    const colors = {'红':'#e74646','蓝':'#4587ff','绿':'#39bf7a','黄':'#ffd173','白':'#ffffff','黑':'#121212','紫':'#b48cff'};
    const color = /^(?:请)?(?:将|把)?(?:候选)?原子(?:点|列)(?:的?颜色)?(?:改成|改为|调成|设为|用)(#[0-9a-f]{6}|[红蓝绿黄白黑紫]色?)$/iu.exec(normalized);
    if (color) return {operation:'stem_style',style:{atomColor:colors[color[1][0]] || color[1]}};
    const visibility = /^(?:请)?(显示|隐藏)(?:候选)?原子(?:点|列)$/u.exec(normalized);
    if (visibility) return {operation:'stem_style',style:{showAtoms:visibility[1]==='显示'}};
    const radius = /^(?:请)?(?:将|把)?(?:候选)?原子(?:点|列)(?:的)?半径(?:改成|改为|设为)\s*(\d+)\s*(?:px|像素)?$/iu.exec(normalized);
    if (radius) return {operation:'stem_style',style:{atomRadius:Number(radius[1])}};
    return null;
}

function locallyPlan(port, text) {
    if (imageResult(port)) {
        const style = port.stem ? stemEdit(text) : null;
        if (port.stemLayers==='markers') {
            return style&&Object.keys(style.style).every(key=>['atomColor','showAtoms'].includes(key)) ? style : localImageEdit(text);
        }
        const edit = style || localImageEdit(text);
        return port.stem && edit?.operation==='transparent' ? {operation:'stem_style',style:{canvas:'transparent'}} : edit;
    }
    if (tableResult(port)) {
        const sort = /^(?:请|帮我)?(?:(?:把|将)?(?:当前|这张|这份)?表格?)?按\s*[「“"]?([^「“"」”"\n]{1,80}?)[」”"]?\s*(?:列\s*)?(升序|降序|从小到大|从大到小)(?:排序|排列)?[。 ]*$/u.exec(text.trim());
        if (sort) return {operation:'sort',column:sort[1].trim(),descending:['降序','从大到小'].includes(sort[2])};
    }
    const limit = /^(?:表格)?(?:只)?保留前\s*(\d+)\s*行[。 ]*$/u.exec(text.trim());
    if (limit && (['.csv','.tsv'].includes(extension(port.filename)))) return {operation:'limit',count:Number(limit[1])};
    if (limit && !port.filename) return {operation:'limit',count:Number(limit[1])};
    if (!port.filename) {
        const change = /^(?:把|将|设置)?\s*([a-z][a-z\d_.]*)\s*(?:改为|改成|设为|为)\s*(.+)$/iu.exec(text.trim());
        if (change) {
            try { return {operation:'set',path:change[1]===port.port ? [] : change[1].split('.'),value:JSON.parse(change[2])}; }
            catch { return null; }
        }
    }
    return null;
}

function updateValue(value, edit) {
    if (edit.operation === 'limit') {
        c.requireThat(Array.isArray(value) && Number.isSafeInteger(edit.count) && edit.count >= 0, '请选择数组及保留的条数');
        return value.slice(0, edit.count);
    }
    c.requireThat(edit.operation === 'set' && Array.isArray(edit.path) && edit.path.length <= 12 && c.own(edit,'value'), '请指定要修改的字段和值');
    if (!edit.path.length) return edit.value;
    const result = structuredClone(value);
    let container = result;
    for (const [index, field] of edit.path.entries()) {
        c.requireThat(container !== null && typeof container === 'object' && typeof field === 'string' && c.own(container,field),
            '结果中没有指定字段');
        if (index === edit.path.length - 1) Object.defineProperty(container,field,{value:edit.value,writable:true,enumerable:true,configurable:true});
        else container = container[field];
    }
    return result;
}

function install({handlers,savedOutputs,getLanguage,engine,current,publicSession,saveSessions,activeCalls}) {
    const en = () => getLanguage() === 'en';
    const matches = (session, id) => references(session).find(ref => ref.id === id);
    function subject(session, ref) {
        const target = matches(session,ref.id);
        c.requireThat(target, '请选择当前聊天中的工具结果');
        const run = savedOutputs(session.id,target.messageId);
        const workflow = run.library.resolve(run.receipt.workflow);
        const spec = workflow.outputs[target.port]?.schema;
        c.requireThat(spec && c.own(run.outputs,target.port), '运行结果中的输出已不可用');
        return {target,run,workflow,spec,value:run.outputs[target.port]};
    }

    function metadata(session, target) {
        const message = session.messages.find(item => item.id === target.messageId);
        const item = message.marketResult;
        const marked=isMarkedStem(target,item.ports||[]);
        return {...target,
            ...(imageResult(target) ? {image:true} : {}),
            ...(tableResult(target) ? {table:true} : {}),
            ...(marked ? {stem:true,stemLayers:'markers'} : item.workflow?.id === 'stem-columns' || target.filename === 'stem-analysis.png' ? {stem:true} : {}),
            ...(target.id === session.workflowArtifactFocus ? {editing:true} : {}),
            preview: JSON.stringify(item.preview?.[target.port] ?? '').slice(0,580)};
    }

    function retarget(session, id) {
        if (!id) {delete session.workflowArtifactFocus;return;}
        const {target} = subject(session,{id});
        session.workflowArtifactFocus = target.id;
        return target;
    }

    handlers.marketFocusResult = async ({id,referenceId}) => {
        const session = current(id);
        c.requireThat(!activeCalls.has(id), '请等待当前指令完成');
        retarget(session,referenceId);
        await saveSessions();
        return publicSession(session);
    };
    handlers._workflowArtifactContext = (session, selected = []) => {
        const all = references(session);
        const explicitlySelected = selected.filter(ref => ref.kind === 'workflow_result');
        if (explicitlySelected.length) return explicitlySelected.map(ref => metadata(session,ref)).slice(0,12);
        const focused = focusedResult(session,selected,all);
        if (selected.length && focused) return [metadata(session,focused)];
        if (selected.length) return [];
        const recent = [...new Set(all.map(ref => ref.messageId))].slice(0,2);
        return [...(focused ? [focused] : []),...all.filter(ref => recent.includes(ref.messageId) && ref.id !== focused?.id)]
            .slice(0,12).map(ref => metadata(session,ref));
    };
    handlers._workflowEditTarget = (session, selected, instruction) => {
        if (!editing.test(instruction) || drawingNew.test(instruction) ||
            /新建|重新(?:绘制|分析|计算)|另[做绘画]|\bnew (?:plot|figure)\b/iu.test(instruction)) return null;
        const chosen=selected.filter(ref=>ref.kind==='workflow_result');
        return chosen.length===1 ? chosen[0] : focusedResult(session,selected,references(session));
    };
    handlers._readWorkflowArtifact = (session, ref) => subject(session,ref).value;
    handlers._reviseWorkflowArtifact = async (session, ref, edit, {signal,append}) => {
        const {target,run,workflow,spec,value} = subject(session,ref);
        c.requireThat(c.object(edit) && typeof edit.operation === 'string', '请指定需要执行的编辑操作');
        const stem = workflow.task === 'microscopy/stem-columns' && value?.name === 'stem-analysis.png';
        const marked = workflow.task === 'microscopy/stem-columns' && isMarkedStem(target,Object.entries(run.outputs).map(([port,artifact])=>({port,name:artifact?.name})));
        let report;
        if (edit.operation === 'stem_style') {
            c.requireThat((stem||marked) && c.object(edit.style),'当前输出没有可编辑的原子列和晶格取向数据');
            const allowed=marked?['atomColor','showAtoms']:['layout','canvas','showImage','showAtoms','showDirections','atomColor','atomRadius'];
            c.keys(edit.style,allowed,'STEM 图层');
            let receipt=run.receipt, depth=0, style=edit.style;
            while (receipt.edit && depth++ < 80) {
                if (marked&&receipt.edit.port===target.port&&receipt.edit.operation!=='stem_style')
                    throw Error('此版本已编辑图像像素；请选择仍保留底图与原子点关系的版本调整标记。');
                if (receipt.edit.port === target.port && receipt.edit.operation==='transparent') {
                    style={canvas:'transparent',...style};
                }
                if (receipt.edit.port === target.port && receipt.edit.style) {
                    style={...receipt.edit.style,...style};
                    break;
                }
                receipt=run.library.runReceipt(receipt.edit.parent);
                c.requireThat(receipt,'找不到上一次图层编辑');
            }
            let original=run.receipt, parents=0;
            while (original.edit && parents++ < 80) {
                original=run.library.runReceipt(original.edit.parent);
                c.requireThat(original,'找不到原始运行凭据');
            }
            c.requireThat(!original.edit,'编辑历史过长，请从原始输出开始');
            const originalOutputs=run.library.runOutputs(original.id);
            c.requireThat(originalOutputs && c.digest(originalOutputs)===original.resultDigest,'找不到可复现的原始运行输出');
            c.keys(style,allowed,'STEM 图层');
            edit={operation:'stem_style',style};
            report=await engine({action:'workflow_artifact_edit',artifact:value,edit,
                recipe:{overlay:originalOutputs.overlay,coordinates:originalOutputs.coordinates,
                    ...(marked?{denoised:originalOutputs.denoised}:{orientations:originalOutputs.orientations,summary:originalOutputs.summary})}},signal);
        } else {
            report=spec.type === 'file' ? await engine({action:'workflow_artifact_edit',artifact:value,edit,
                stem:stem && !run.receipt.edit},signal) : updateValue(value,edit);
        }
        c.requireThat(c.digest(value) !== c.digest(report), en() ? 'The result already has this value.' : '结果已经是指定的内容。');
        signal.throwIfAborted();
        const result = run.library.reviseOutput(run.receipt,run.outputs,target.port,report,edit);
        const title = run.context?.title || run.result.title || workflow.title;
        const text = en() ? 'Updated ' + target.title : '已更新「' + target.title + '」';
        const message=append(text,{kind:'workflow_result',marketResult:{receipt:result.receipt.id,
            title,workflow:result.receipt.workflow,ports:result.ports,inputs:result.receipt.inputs,
            preview:result.summary,edit:result.receipt.edit,...(result.resultCard ? {resultCard:result.resultCard} : {})}});
        session.workflowArtifactFocus=idFor(message.id,target.port);
        return {receipt:result.receipt.id,referenceId:session.workflowArtifactFocus,
            title:target.title,operation:edit.operation};
    };
    handlers._editWorkflowArtifact = async (session, selected, instruction, {signal,authorize,append,modelReady}) => {
        const all = references(session);
        if (leaveImageMode.test(instruction.trim()) && session.workflowArtifactFocus) {
            retarget(session,null);
            append(en()?'Closed result editing.':'已退出结果编辑。',{kind:'agent'});
            return true;
        }
        const chosen = selected.filter(ref => ref.kind === 'workflow_result');
        const focused = focusedResult(session,selected,all);
        const recent = all.find(imageResult);
        const recentImages = all.filter(ref => ref.messageId === recent?.messageId && imageResult(ref));
        const active = session.figures?.find(figure => figure.id === session.activeFigureId)?.artifact;
        const message = session.messages.find(item => item.id === recent?.messageId);
        const recentImageAllowed = !active || (active.createdAt || 0) <= (message?.createdAt || 0);
        const entering = enterImageMode.test(instruction.trim());
        const target = chosen.length === 1 ? chosen[0] : focused ||
            (!selected.length && recentImages.length === 1 && recentImageAllowed ? recentImages[0] : null);
        if (entering) {
            if (!target || !imageResult(target)) {
                if (active && !chosen.length) return null;
                append(en()?'Choose the image to edit from an extension result.':'请选择要编辑的插件结果图片。',{kind:'agent'});
                return true;
            }
            retarget(session,target.id);
            append(en()?'Selected '+target.title+'. Try “make the background transparent”.':
                '已选中「'+target.title+'」。例如，可以说「把背景改成透明」。',{kind:'agent'});
            return true;
        }
        if (!target) return null;
        const local = locallyPlan(metadata(session,target),instruction);
        if (local && (chosen.length === 1 || focused || imageResult(target))) {
            await authorize(target.title);
            await handlers._reviseWorkflowArtifact(session,target,local,{signal,append});
            return true;
        }
        if (!modelReady && (chosen.length === 1 || focused) && editing.test(instruction)) {
            append(en()?'This instruction needs a connected model. Background, crop and layer edits are available locally.':
                '这条修改需要模型连接。背景、裁切和图层调整可直接在本机执行。',{kind:'agent'});
            return true;
        }
        return null;
    };
}

module.exports = {install,references,idFor,tableResult,focusedResult};
