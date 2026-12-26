'use strict';

const {createHash} = require('node:crypto');
const {stat} = require('node:fs/promises');
const {sha256File} = require('../data/storage.cjs');
const {profile} = require('./agent-permissions.cjs');
const {normalizeTeamConfig} = require('./team-runner.cjs');

// A stopped node may have committed a write before sending its receipt.
// Only observations tied to the captured workspace can be reused or retried.
const replayable = new Set(['list_workspace','get_plot_schema','get_battery_tool_schema',
    'inspect_data','analyze_data','search_literature','read_literature','classify_literature',
    'gather_hypothesis_evidence','inspect_research_workspace','query_records','read_record',
    'read_database_context','read_computed_report']);

function continuation(session, text, references) {
    const run = session.teamRun;
    if (session.agentRun?.status !== 'interrupted' || run?.id !== session.agentRun.id ||
        !/^(?:(?:请)?继续(?:上次(?:的)?(?:团队)?任务|执行)?[。！!]?|(?:please )?(?:continue|resume)(?: (?:the )?(?:last )?(?:team )?(?:run|task))?[.!]?)$/iu.test(text.trim())) return null;
    const checkpoint = session.teamCheckpoint;
    if (!session.teamConfig?.enabled || checkpoint?.runId !== run.id) throw Error('这次中断没有可接续的团队检查点。请指定接下来要做的一步。');
    if (references.length) throw Error('继续会沿用上次任务的引用。需要更换资料时请描述一项新任务。');
    if (session.messages.some(m=>m.runId===run.id && m.kind==='agent_supplement') ||
        run.nodes.some(node=>node.steps?.some(step=>!replayable.has(step.tool)))) {
        throw Error('上次任务包含修改或运行中的补充指令。请查看已保留的结果，指定要继续的节点或操作。');
    }
    return {...checkpoint,run};
}

async function workspaceStamp({session, referenceIds, getDataset, research, literature, verify, signal}) {
    const allowed = session.nativeAllowedDatasets;
    const datasets = await Promise.all((session.datasetEntries || [])
        .filter(entry=>!allowed?.length || allowed.includes(entry.id))
        .map(async ({id})=>{
            const item = getDataset(id);
            if (!item) return {id,missing:true};
            const file = async (name,expected)=>{
                if (!name) return null;
                const value = await stat(name).catch(()=>null);
                if (value && verify && expected && await sha256File(name,signal)!==expected)
                    throw Error('上次任务的数据文件已变化，请重新准备资料。');
                return value ? [name,value.size,value.mtimeMs,value.ctimeMs,expected] : [name,null];
            };
            return {id,data:await file(item.path,item.sha256),metadata:await file(item.metadata,item.metadata_sha256)};
        }));
    const data = {team:normalizeTeamConfig(session.teamConfig),permission:profile(session),referenceIds,
        projectRootId:session.projectRootId, research, literature, datasets,
        figures:session.figures.map(f=>[f.id,f.artifact?.id]),
        activeFigureId:session.activeFigureId, datasetId:session.datasetId};
    return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

module.exports = {continuation,workspaceStamp};
