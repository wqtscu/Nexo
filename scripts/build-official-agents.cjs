'use strict';

const fs = require('node:fs');
const path = require('node:path');
const c = require('../app/workflows/contract.cjs');
const {bundle} = require('../app/workflows/agent-package.cjs');
const {base, extended, neware, region, comparison} = require('./build-official-workflows.cjs');
const {operatorID} = require('../app/workflows/bundled-executor.cjs');

function build(destination, {store = false} = {}) {
    const entries = [
        ['cycling-report', '电池循环报告', '电化学', '导入标准化循环 CSV，核对完整循环，计算容量保持率并导出 CSV 报告。', extended, [base]],
        ['neware-review', '新威数据质控', '电化学', '检查 NDA / NDAX 的充放电工步和循环闭合情况，返回保持率、被排除的循环及原始记录号。', neware, []],
        ['region-measurement', '图像区域测量', '图像分析', '依据标定值把像素矩形换算成实际面积。输入图像尺寸、像素大小和框选坐标。', region, []],
        ['cycling-comparison', comparison.title, '电化学', comparison.description, comparison, [base]],
    ];
    if(!store && process.platform==='darwin'){
        const stem=require('../app/workflows/stem-workflow.cjs');
        const lattice=stem.definition(stem.identity);
        entries.push(['stem-columns','STEM 原子列与取向 · 标定样例','电镜','独立检查二维取向与候选点。内置 96×96 合成样例含 48 个亮斑，用于验证定位。',lattice,[]]);
    }
    fs.mkdirSync(destination, {recursive: true});
    if (store) {
        const directory = path.join(destination, 'operators');
        fs.mkdirSync(directory, {recursive:true});
        for (const workflow of [base, extended, neware, region, comparison]) for (const node of workflow.nodes) {
            if (!node.python) continue;
            const main = `
if __name__ == '__main__':
    import json, sys
    from importlib.metadata import version
    try:
        for spec in ${JSON.stringify(node.python.requires || [])}:
            name, expected = spec.split('==', 1)
            if version(name) != expected:
                raise ValueError('需要内置依赖 ' + spec)
        print(json.dumps({'ok': True, 'result': run(json.load(sys.stdin))}, allow_nan=False))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)[:1200]}))
        sys.exit(1)
`;
            fs.writeFileSync(path.join(directory, operatorID(node.python) + '.py'), node.python.source + '\n' + main);
        }
    }
    for (const [slug, title, category, description, definition, dependencies] of entries) {
        const workflow = c.refOf(c.definition(definition));
        const agent = {format: 'nexo.agent/1', id: 'nexo/' + slug, version: definition.version, title, description, category, workflow};
        const document = bundle({format: 'nexo.agent-bundle/1', agent,
            workflow: {format: 'nexo.bundle/1', entry: workflow, workflows: [definition, ...dependencies]}});
        fs.writeFileSync(path.join(destination, slug + '.nexoagent'), JSON.stringify(document, null, 2) + '\n');
    }
}

if (require.main === module) build(path.resolve(process.argv[2]), {store:process.argv[3] === '--store'});
module.exports = {build};
