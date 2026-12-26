'use strict';

const fs = require('node:fs');
const path = require('node:path');
const c = require('../app/workflows/contract.cjs');
const {catalogDocument, catalogEntry} = require('../app/workflows/catalog.cjs');
const {createLibrary} = require('../app/workflows/library.cjs');
const root = path.resolve(__dirname, '..');
const source = name => fs.readFileSync(path.join(root, 'workflows/official', name + '.py'), 'utf8');
const reader = fs.readFileSync(path.join(root, 'backend/neware_io.py'), 'utf8');
const summarizeSource = 'from collections import defaultdict\n' + reader.slice(reader.indexOf('\ndef summarize('), reader.indexOf('\ndef read('));
const bind = from => ({from});
const port = (schema, from) => ({schema, bind: bind(from)});
const string = {type: 'string'}, integer = {type: 'integer'}, number = {type: 'number'};
const typed = (semantic, unit) => ({type: 'number', semantic, unit});
const table = (semantic, properties) => ({type: 'array', semantic, items: {type: 'object', properties}});
const file = (semantic, extensions) => ({type: 'file', semantic, extensions});
const columns = {cell_id: string, cycle_index: integer, source_rows: {type: 'array', items: integer}};
const capacities = {...columns, charge_capacity_mAh: typed('battery.capacity', 'mAh'), discharge_capacity_mAh: typed('battery.capacity', 'mAh')};
const measurements = table('battery.cycle-measurements.v1', {source_row: integer, cell_id: string, cycle_index: integer, segment_id: string,
    phase: string, step_closed: integer, capacity_source: string, capacity_mAh: typed('battery.capacity', 'mAh'), energy_Wh: typed('battery.energy', 'Wh')});
const cycles = table('battery.closed-cycles.v1', capacities);
const excluded = table('battery.excluded-cycles.v1', {...columns, reason: string});
const retention = table('battery.cycle-retention.v1', {...capacities, reference_cycle: integer, reference_source_rows: columns.source_rows,
    retention_percent: typed('battery.capacity-retention', '%')});
const csvFile = file('battery.normalized-cycling.v1', ['csv']);
const ndaxFile = file('battery.neware-cycling.v1', ['nda', 'ndax']);
const report = file('battery.retention-report.v1', ['csv']);
const node = (id, title, inputs, outputs, bind, code, requires = []) => ({id, title, inputs, outputs, bind, python: {source: code, requires}});
const workflow = (id, title, description, task, inputs, outputs, nodes, examples) => ({format: 'nexo.workflow/1', id, version: '1.0.0', title, description,
    task, inputs, outputs, nodes, ...(examples ? {examples} : {})});
const sampleInput = values => ({file: {name: 'synthetic-cycling.csv', base64: Buffer.from([
    'cell_id,cycle_index,segment_id,phase,step_closed,capacity_source,capacity_mAh,energy_Wh',
    ...values.flatMap(([cycle, charge, discharge, closed]) => [
        `S1,${cycle},${cycle * 2},charge,1,recorded,${charge},${charge * 0.003}`,
        `S1,${cycle},${cycle * 2 + 1},discharge,${closed},recorded,${discharge},${discharge * 0.003}`,
    ]),
].join('\n')).toString('base64')}});
const cases = [
    {id: 'retention_80_percent', inputs: sampleInput([[1, 11, 10, 1], [2, 9, 8, 1], [3, 6, 5, 0]]),
        checks: [{port: 'retention', path: [1, 'retention_percent'], equals: 80, tolerance: 1e-10},
            {port: 'retention', path: [1, 'reference_source_rows'], equals: [2, 3]},
            {port: 'excluded', path: [0, 'cycle_index'], equals: 3}, {port: 'excluded', path: [0, 'source_rows'], equals: [6, 7]}]},
    {id: 'retention_66_percent', inputs: sampleInput([[1, 4, 3, 1], [2, 3, 2, 1]]),
        checks: [{port: 'retention', path: [1, 'retention_percent'], equals: 200 / 3, tolerance: 1e-10}, {port: 'excluded', equals: []}]},
];

function cyclingGraph(first) {
    return [first, node('summarize', '识别可配对的完整循环', {records: measurements}, {cycles, excluded}, {records: bind('read.records')}, summarizeSource + '\n' + source('cycling-summary')),
        node('retention', '按所选基准圈计算保持率', {cycles, reference: integer}, {retention}, {cycles: bind('summarize.cycles'), reference: {value: 1}}, source('cycling-retention'))];
}

const outputs = {retention: port(retention, 'retention.retention'), excluded: port(excluded, 'summarize.excluded')};
const base = workflow('nexo/battery-cycling', '电池循环质控与保持率', '读取规范化循环 CSV，按第 1 圈计算放电容量保持率，返回被排除的工步和原始行号。',
    'battery/cycle-retention', {file: csvFile}, outputs, cyclingGraph(node('read', '读取规范化 CSV', {file: csvFile}, {records: measurements}, {file: bind('inputs.file')}, source('cycling-csv'))), cases);
const neware = workflow('nexo/neware-cycling', '新威工步质控与循环保持率', '读取新威 NDA/NDAX，用已闭合的记录计算保持率并提供原始记录号。需要锁定的新威科学运行环境。',
    'battery/neware-retention', {file: ndaxFile}, outputs, cyclingGraph(node('read', '读取新威原始文件', {file: ndaxFile}, {records: measurements}, {file: bind('inputs.file')},
        reader + '\n' + source('neware-read'), ['newarenda==2026.6.11', 'numpy==2.5.4', 'pandas==3.1.0', 'xmltodict==1.0.4'])));
// Five synthetic, explicitly recorded charge/discharge steps with a final unpaired charge.
neware.version = '1.1.0';
neware.examples = [{id:'synthetic_nda',inputs:{file:{name:'synthetic-cycling.nda',
    base64:fs.readFileSync(path.join(root,'resources/samples/synthetic-cycling.nda')).toString('base64')}},
    checks:[{port:'retention',path:[0,'retention_percent'],equals:100},
        {port:'retention',path:[1,'retention_percent'],equals:80,tolerance:1e-8},
        {port:'excluded',path:[0,'cycle_index'],equals:3}]}];
const baseRef = c.refOf(base);
const reportOutput = port(report, 'report.report');
const reportCase = {id: 'report_has_expected_name', inputs: cases[0].inputs,
    checks: [{port: 'report', path: ['name'], equals: 'retention.csv'}, {port: 'retention', path: [1, 'retention_percent'], equals: 80, tolerance: 1e-10},
        {port: 'excluded', path: [0, 'cycle_index'], equals: 3}]};
const extended = {...workflow('nexo/battery-cycling-report', '电池循环报告', '调用同一套电池循环计算，并生成可用 Excel 查看和继续处理的逐行报告。',
    'battery/cycle-report', base.inputs, {retention: port(retention, 'base.retention'), excluded: port(excluded, 'base.excluded'), report: reportOutput},
    [{id: 'base', title: base.title, use: baseRef, bind: {file: bind('inputs.file')}},
        node('report', '导出保持率表', {retention}, {report}, {retention: bind('base.retention')}, source('retention-report'))], [reportCase]), parent: baseRef};
const reportOnly = workflow('nexo/report-cycling-table', '导出循环保持率表', '接收符合电池保持率语义的记录，生成可以转交给同事的 CSV。',
    'battery/export-retention', {retention}, {report: reportOutput},
    [node('report', '导出保持率表', {retention}, {report}, {retention: bind('inputs.retention')}, source('retention-report'))],
    [{id: 'render_retention', inputs: {retention: [{cell_id: 'S1', cycle_index: 1, source_rows: [2, 3], charge_capacity_mAh: 11,
        discharge_capacity_mAh: 10, reference_cycle: 1, reference_source_rows: [2, 3], retention_percent: 100}]},
    checks: [{port: 'report', path: ['name'], equals: 'retention.csv'}]}]);

const image = {type: 'object', semantic: 'image.calibrated.v1', properties: {id: string, width: integer, height: integer, pixel_um: typed('image.pixel-size', 'µm/px')}};
const regions = table('image.rectangles.pixel.v1', {id: string, left: integer, top: integer, right: integer, bottom: integer});
const areas = table('image.region-areas.v1', {id: string, image_id: string, area_um2: typed('image.region-area', 'µm²')});
const testImage = {id: 'area_from_calibration', inputs: {image: {id: 'sample', width: 100, height: 100, pixel_um: 0.5},
    regions: [{id: 'particle', left: 10, top: 12, right: 20, bottom: 28}]},
checks: [{port: 'areas', equals: [{id: 'particle', image_id: 'sample', area_um2: 40}]}]};
const region = workflow('nexo/image-region-areas', '图像标定与区域面积', '按显式标定将像素框换算成面积，保留图像标识和每个区域标识。',
    'image/region-area', {image, regions}, {areas: port(areas, 'measure.areas')},
    [node('measure', '测量已标定的区域', {image, regions}, {areas}, {image: bind('inputs.image'), regions: bind('inputs.regions')}, source('image-regions'))], [testImage]);

const experiment = {type:'object',description:'实验条件',required:[],properties:{
    cell:{...string,description:'电池构型'},reference:{...string,description:'电压参照'},
    lower_v:{...number,description:'截止电压下限',unit:'V'},upper_v:{...number,description:'截止电压上限',unit:'V'},
    current_ma_g:{...number,description:'质量比电流',unit:'mA/g'},mass_basis:{...string,description:'归一化质量基准'},
    temperature_c:{...number,description:'测试温度',unit:'°C'},protocol:{...string,description:'循环程序'}}};
const comparisonInputs = {file:{...base.inputs.file,description:'循环原始数据'}, experiment, paper:{type:'file',extensions:['pdf'],description:'论文条件表 PDF'},
    paper_page:{type:'integer',description:'论文物理页码'}, cell_id:{type:'string',description:'样品编号'},
    target_cycle:{type:'integer',description:'对照圈数'}};
const comparisonSummary = {type:'object', properties:{
    verdict:string, lab_retention:{type:'number',unit:'%',nullable:true},paper_retention:{type:'number',unit:'%',nullable:true},
    differences:string,missing:string,source_rows:string,baseline_rows:string,evidence_rows:{type:'array',items:integer}}};
const comparisonCase = {id:'different_upper_voltage', inputs:{...cases[0].inputs,
    experiment:{cell:'half-cell',reference:'Li/Li+',lower_v:2.8,upper_v:4.3,current_ma_g:100,mass_basis:'active material',
        temperature_c:25,protocol:'constant current'},
    paper:{name:'cycling-comparison-paper.pdf',base64:fs.readFileSync(path.join(root,'resources/samples/cycling-comparison-paper.pdf')).toString('base64')},
    paper_page:1, cell_id:'S1', target_cycle:2}, checks:[
    {port:'comparison',path:['lab_retention'],equals:80},{port:'comparison',path:['paper_retention'],equals:90},
    {port:'comparison',path:['verdict'],equals:'已列条件存在差异'},{port:'comparison',path:['source_rows'],equals:'4, 5'},
    {port:'retention',path:[1,'reference_cycle'],equals:1},{port:'excluded',path:[0,'cycle_index'],equals:3}]};
const comparePorts = {...comparisonInputs,retention};
delete comparePorts.file;
const comparison = {...workflow('nexo/compare-cycling-conditions','循环保持率条件对照',
    '用循环 CSV 计算保持率，对照实验条件与论文指定页的带单位字段表，列出差异、缺项和数据行号。',
    'battery/condition-comparison',comparisonInputs,{comparison:port(comparisonSummary,'compare.comparison'),
        retention:port(retention,'cycles.retention'),excluded:port(excluded,'cycles.excluded')},[
        {id:'cycles',title:base.title,use:baseRef,bind:{file:bind('inputs.file')}},
        node('compare','逐项核对实验与论文条件',comparePorts,{comparison:comparisonSummary},
            Object.fromEntries(Object.keys(comparePorts).map(k=>[k,bind(k==='retention'?'cycles.retention':'inputs.'+k)])),
            source('compare-cycling'),[runtimePin('pypdf')])],[comparisonCase]),
    resultCard:{fields:[
        {label:'对照结论',port:'comparison',path:['verdict']},{label:'实验保持率',port:'comparison',path:['lab_retention']},
        {label:'论文保持率',port:'comparison',path:['paper_retention']},{label:'条件差异（实验 / 论文）',port:'comparison',path:['differences'],kind:'warning'},
        {label:'待核对字段',port:'comparison',path:['missing'],kind:'warning'},{label:'基准圈原始行',port:'comparison',path:['baseline_rows']},
        {label:'对照圈原始行',port:'comparison',path:['source_rows']},{label:'排除的循环数',port:'excluded',count:true}],
        sources:[{input:'file',label:'循环原始数据',rowsFrom:{port:'comparison',path:['evidence_rows']}},
            {input:'experiment',label:'实验条件'},{input:'paper',label:'查看论文原页',pageInput:'paper_page'}],
        note:'按第 1 圈放电容量归一。论文页需有样例所示的带单位字段，未识别的条件需人工核对。'}};
function runtimePin(name) {
    const pins = fs.readFileSync(path.join(root,'requirements-verified.txt'),'utf8').split(/\r?\n/);
    const pin = pins.find(line=>line.startsWith(name+'=='));
    if (!pin) throw Error('Missing runtime pin for '+name);
    return pin;
}
const official = [base, extended, reportOnly, neware, region, comparison];
const standards = [base, extended, region].map(item => c.suite({format: 'nexo.task/1', id: item.task, version: '1.0.0', title: item.title,
    description: item.description, inputs: item.inputs, outputs: c.outputSchemas(item), cases: item.examples}));

function writePackages(directory, packages) {
    fs.mkdirSync(directory, {recursive: true});
    const write = (name, data) => {
        const bytes = JSON.stringify(data, null, 2) + '\n';
        fs.writeFileSync(path.join(directory, name), bytes);
        return bytes;
    };
    const entries = [];
    for (const [entry, bundle] of packages) {
        const name = entry.id.split('/')[1] + '.nexoworkflow';
        entries.push(catalogEntry(entry, name, write(name, bundle)));
    }
    write('index.nexocatalog', catalogDocument('Nexo 官方工作流', entries));
    for (const standard of standards) write(standard.id.replace('/', '-') + '.nexotask', standard);
}

function build(directory) {
    const previews = official.map(entry => {
        const included = new Set();
        function collect(item) {
            if (included.has(item)) return;
            included.add(item);
            const refs = [...item.nodes.flatMap(node=>node.use ? [node.use] : []), ...(item.parent ? [item.parent] : [])];
            for (const ref of refs) {
                const dependency = official.find(other=>c.digest(other) === ref.digest);
                if (!dependency) throw Error('Missing official dependency '+ref.id);
                collect(dependency);
            }
        }
        collect(entry);
        return [entry,{format:'nexo.bundle/1',entry:c.refOf(c.definition(entry)),workflows:[...included]}];
    });
    writePackages(directory, previews);
    return {directory, base, extended, reportOnly, neware, region, comparison};
}

async function publish(directory) {
    const cache = path.join(root, 'build/workflow-authoring');
    fs.mkdirSync(cache, {recursive: true});
    const author = fs.mkdtempSync(path.join(cache, 'official-'));
    const library = createLibrary({projectRoot: root, directory: author});
    try {
        for (const standard of standards) library.installSuite(standard);
        // Verify against the existing local reference. Original fixture bytes
        // stay in this temporary library and are never included in the bundle.
        const fixture = path.join(root, 'test-data/电化学数据/HE-20241125-rate-1_25-4-HE-20241125-rate-1.ndax');
        library.installSuite({format: 'nexo.task/1', id: neware.task, version: '1.0.0', title: '本机新威方法验收',
            description: '按已核验的新威读法与原始工步记录核对循环。', inputs: neware.inputs, outputs: c.outputSchemas(neware),
            cases: [{id: 'recorded_cycling', inputs: {file: {name: 'local-reference.ndax', base64: fs.readFileSync(fixture).toString('base64')}},
                checks: [{port: 'retention', path: [1, 'retention_percent'], equals: 99.81480567343016, tolerance: 1e-9},
                    {port: 'retention', path: [21, 'cycle_index'], equals: 22}, {port: 'excluded', path: [0, 'reason'], equals: '缺少按顺序配对的充放电'}]}]});
        const packages = [], reports = [];
        for (const workflow of official) {
            const draft = library.saveDraft({workflow});
            const {ref, verification} = await library.publish(draft);
            packages.push([workflow, library.exportBundle(ref)]);
            reports.push({ref, checks: verification.cases.map(item => ({id: item.id, passed: item.passed})), quality: verification.quality});
        }
        writePackages(directory, packages);
        fs.writeFileSync(path.join(cache, 'verification.json'), JSON.stringify({published: reports}, null, 2) + '\n');
        process.stdout.write(JSON.stringify({directory, published: reports.length}) + '\n');
    } finally {
        library.close();
        fs.rmSync(author, {recursive: true, force: true});
    }
}

if (require.main === module) {
    const checked = process.argv[2] === '--publish';
    const directory = path.resolve(process.argv[checked ? 3 : 2] || path.join(root, 'build/workflow-packages'));
    if (checked) publish(directory).catch(error => {process.stderr.write(error.message + '\n');process.exitCode = 1;});
    else process.stdout.write(build(directory).directory + '\n');
}

module.exports = {build, base, extended, reportOnly, neware, region, comparison};
