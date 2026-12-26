'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const c = require('./contract.cjs');
const {localInputs} = require('./service.cjs');
const {summarize, previewImage} = require('./run-summary.cjs');
const {createPythonExecutor} = require('./execute.cjs');

function clean(text, files = {}) {
    let message = String(text || '');
    for (const file of Object.values(files)) {
        if (typeof file === 'string' && path.isAbsolute(file)) message = message.replaceAll(file, path.basename(file));
    }
    return message.replace(/(?:\/Users\/|\/private\/|\/var\/folders\/)[^\s"'<>]+/gu, '[路径]')
        .replace(/[A-Za-z0-9+/=_-]{256,}/gu, '[数据片段]').slice(0, 1800);
}

function diagnostic(error, files, stage = 'execute') {
    const {stdout, stderr, frames} = error.diagnostics || {};
    return {stage, error: clean(error.message || error, files), step: error.workflowStep,
        completed: error.workflowCompleted?.slice(-12), frames,
        ...(stdout ? {stdout: clean(stdout, files)} : {}), ...(stderr ? {stderr: clean(stderr, files)} : {})};
}

function describeInputs(workflow, inputs, files) {
    return Object.fromEntries(Object.entries(workflow.inputs).flatMap(([port, spec]) => {
        const value = inputs[port], file = files[port];
        if (spec.type === 'file') return value?.base64 !== undefined || typeof file === 'string' ? [[port, {
            name: typeof value?.name === 'string' ? path.basename(value.name) : path.basename(file || ''),
            bytes: typeof value?.base64 === 'string' ? Buffer.byteLength(value.base64, 'base64') : undefined,
        }]] : [];
        if (value === undefined) return [];
        if (typeof value === 'string') return [[port, clean(value)]];
        if (typeof value !== 'object' || value === null) return [[port, value]];
        return [[port, spec.type === 'array' ? {length: value.length, first: value.slice?.(0, 3).map(item => clean(JSON.stringify(item)))} :
            {keys: Object.keys(value).slice(0, 30)}]];
    }));
}

function preview(workflow, outputs) {
    const images = Object.keys(outputs).flatMap(port => {
        const image = previewImage(outputs, port);
        return image.image ? [image] : [];
    }).slice(0, 3);
    return {...summarize(workflow, outputs), ...images[0], images};
}

async function runTrial(library, draft, parameters = {}, files = {}, {validationError, signal} = {}) {
    const started = Date.now();
    let inputs = parameters, stage = 'input';
    try {
        if (validationError) throw Error(validationError);
        inputs = await localInputs(parameters, files);
        stage = 'execute';
        const result = await library.run({id: draft.id, revision: draft.revision, inputs, record: false}, signal);
        const output = summarize(draft.workflow, result.outputs);
        library.saveTrial(draft, started, {status: 'passed', at: started, inputs: describeInputs(draft.workflow, inputs, files),
            files, parameters: localParameters(draft.workflow, parameters), output});
        return result;
    } catch (error) {
        library.saveTrial(draft, started, {status: 'failed', at: started, inputs: describeInputs(draft.workflow, inputs || {}, files || {}),
            files, parameters: localParameters(draft.workflow, parameters), failure: diagnostic(error, files || {}, stage)});
        throw error;
    }
}

function localParameters(workflow, values) {
    const parameters = Object.fromEntries(Object.entries(values || {}).filter(([port]) => c.own(workflow.inputs, port) && workflow.inputs[port].type !== 'file'));
    return Buffer.byteLength(JSON.stringify(parameters)) <= 24 * 1024 ? parameters : {};
}

const extension = name => path.extname(name).slice(1).toLowerCase();
const accepts = (port, file) => port.type === 'file' && (!port.extensions || port.extensions.includes(file.extension));
const exampleImages = {
    png: {pixels: [[1,2,3,4],[1,5,9,13],[4,5,6,7],[0,8,4,12]], dtype: 'uint8',
        base64: 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAAAAACMmsGiAAAAHElEQVR4nGNkZGRkZGFgZmFhZGFkZGT6w/yPFQAHdAIhs3yWogAAAABJRU5ErkJggg=='},
    tiff: {pixels: [[1,2],[256,4095]], dtype: 'uint16',
        base64: 'SUkqAAgAAAAJAAABBAABAAAAAgAAAAEBBAABAAAAAgAAAAIBAwABAAAAEAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAAegAAABYBBAABAAAAAgAAABcBBAABAAAACAAAABwBAwABAAAAAQAAAAAAAAABAAIAAAH/Dw=='},
};

function portableExamples(candidates) {
    const examples = new Map();
    for (const suffix of new Set(candidates.map(file => file.extension))) {
        const format = suffix === 'tif' ? 'tiff' : suffix;
        if (!c.own(exampleImages, format)) continue;
        const {pixels, dtype, base64} = exampleImages[format];
        const id = 'tiny_' + suffix;
        examples.set(id, {name: 'example.' + suffix, pixels, dtype, base64});
    }
    return examples;
}

async function selectedFiles(paths, instruction, workflow) {
    c.requireThat(Array.isArray(paths) && paths.length <= 12 && paths.every(file =>
        typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0')), '请选择测试文件或文件夹');
    const files = new Map();
    const ports = Object.values(workflow?.inputs || {}).filter(port => port.type === 'file');
    const requested = new Set([...instruction.matchAll(/(?:\.|\b)([a-z][a-z0-9]{0,7})\b/giu)].map(match => match[1].toLowerCase()));
    function add(file, stat) {
        if (!stat.isFile() || stat.size > c.limits.file || files.size >= 512) return;
        const candidate = {path: file, name: path.basename(file), extension: extension(file), bytes: stat.size};
        files.set(file, candidate);
    }
    async function walk(directory, depth) {
        if (depth > 3 || files.size >= 512) return;
        const children = (await fs.readdir(directory, {withFileTypes: true}).catch(() => [])).filter(entry => !entry.name.startsWith('.'))
            .sort((a, b) => a.name.localeCompare(b.name, 'en'));
        for (const entry of children) {
            if (files.size >= 512) break;
            const file = path.join(directory, entry.name);
            if (entry.isFile()) {
                const info = await fs.lstat(file).catch(() => null);
                if (info) add(file, info);
            }
        }
        for (const entry of children) {
            if (entry.isDirectory()) await walk(path.join(directory, entry.name), depth + 1);
            if (files.size >= 512) break;
        }
    }
    for (const file of paths) {
        const stat = await fs.lstat(file).catch(() => null);
        if (stat?.isDirectory()) await walk(file, 0);
        else if (stat) add(file, stat);
    }
    const rank = file => Number(instruction.includes(file.name)) * 8 + Number(requested.has(file.extension)) * 4 +
        Number(ports.some(port => accepts(port, file))) * 2;
    return [...files.values()].sort((a, b) => rank(b) - rank(a)).slice(0, 32).map((file, i) => ({...file, id: `sample_${i + 1}`}));
}

function fileSelections(workflow, candidates, selection, previousFiles) {
    const ports = Object.entries(workflow.inputs).filter(([, port]) => port.type === 'file');
    if (!ports.length) return [{}];
    const byID = new Map(candidates.map(file => [file.id, file]));
    if (selection !== undefined) {
        c.requireThat(Array.isArray(selection) && selection.length >= 1 && selection.length <= 3, '试跑样本应包含 1 至 3 组');
        return selection.map(row => {
            const names = ports.map(([name]) => name);
            const aliasesFile = names.length === 1 && c.object(row) && Object.keys(row).length === 1 && c.own(row, 'file');
            c.keys(row, aliasesFile ? ['file'] : names, '试跑端口');
            return Object.fromEntries(ports.map(([name, port]) => {
                const file = byID.get(row[aliasesFile ? 'file' : name]);
                c.requireThat(file && accepts(port, file), `试跑端口 ${name} 请选择匹配的样本编号`);
                return [name, file.path];
            }));
        });
    }
    const byPath = new Map(candidates.map(file => [file.path, file]));
    const previous = ports.map(([name, port]) => {
        const candidate = byPath.get(previousFiles?.[name]);
        return [name, candidate && accepts(port, candidate) ? candidate.path : undefined];
    });
    if (previous.every(([, file]) => file !== undefined)) return [Object.fromEntries(previous)];
    if (ports.length === 1) {
        const [[name, spec]] = ports;
        return candidates.filter(file => accepts(spec, file)).slice(0, 2).map(file => ({[name]: file.path}));
    }
    const pairs = ports.map(([name, spec]) => [name, candidates.filter(file => accepts(spec, file))]);
    c.requireThat(pairs.every(([, files]) => files.length === 1) &&
        new Set(pairs.map(([, files]) => files[0].path)).size === ports.length, '请为各输入端口分配匹配的测试文件');
    return [Object.fromEntries(pairs.map(([name, files]) => [name, files[0].path]))];
}

function scalarValues(workflow, known) {
    return Object.fromEntries(Object.entries(workflow.inputs).filter(([, spec]) => spec.type !== 'file').map(([name, spec]) => {
        const examples = [known[name], ...(workflow.examples || []).map(sample => sample.inputs[name])];
        for (const value of examples) {
            if (value === undefined) continue;
            try {
                c.assertValue(value, spec, name);
                return [name, value];
            } catch { continue; }
        }
        throw Error(`试跑参数 ${name} 缺少有效值，请沿用上次参数或提供合理默认值`);
    }));
}

const parameterType = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;

function hasMixedOrNull(value, depth = 0) {
    if (value === null) return true;
    if (depth >= 6) return false;
    if (Array.isArray(value)) {
        const items = value.slice(0, 32);
        return new Set(items.map(parameterType)).size > 1 || items.some(item => hasMixedOrNull(item, depth + 1));
    }
    return c.object(value) && Object.values(value).slice(0, 32).some(item => hasMixedOrNull(item, depth + 1));
}

function describeParameter(value) {
    if (!c.object(value)) return {type: parameterType(value)};
    const fields = Object.entries(value).slice(0, 32);
    return {type: 'object', fields: Object.fromEntries(fields.map(([key, item]) => [key, parameterType(item)])),
        mixedOrNullFields: fields.filter(([, item]) => hasMixedOrNull(item)).map(([key]) => key)};
}

async function sampleFile(file, inspect, signal) {
    const table = /^(?:csv|tsv|txt|dat|asc|xy|xye)$/iu.test(file.extension);
    if (!table && !/^(?:dm4|png|jpe?g|tiff?|webp|bmp)$/iu.test(file.extension)) return {};
    try {
        if (table) {
            const handle = await fs.open(file.path, 'r');
            try {
                const head = Buffer.alloc(1300);
                const {bytesRead} = await handle.read(head, 0, head.length, 0);
                const beginning = head.toString('utf8', 0, bytesRead);
                if (/[\u0000-\u0008\u000e-\u001f]/u.test(beginning)) return {};
                const details = {sample: clean(beginning).slice(0, 1200)};
                if (file.bytes > bytesRead && !/^(?:csv|tsv)$/iu.test(file.extension)) {
                    const tail = Buffer.alloc(Math.min(file.bytes, 8192)), start = file.bytes - tail.length;
                    const {bytesRead: length} = await handle.read(tail, 0, tail.length, start);
                    const ending = tail.toString('utf8', 0, length);
                    if (!/[\u0000-\u0008\u000e-\u001f]/u.test(ending)) {
                        const excerpt = ending.slice(-800), line = excerpt.indexOf('\n');
                        if (line >= 0) details.sampleEnd = clean(excerpt.slice(line + 1));
                        const marker = [...ending.matchAll(/^\s*Data[ \t]*:[ \t]*\S.*$/gimu)].at(-1);
                        if (marker && !excerpt.includes(marker[0])) details.dataStart = clean(ending.slice(marker.index, marker.index + 450));
                    }
                }
                return {details};
            } finally { await handle.close(); }
        }
        const {file: value} = await localInputs({}, {file: file.path});
        return await inspect(value, signal);
    } catch (error) {
        return {details: {previewError: clean(error.message, {file: file.path})}};
    }
}

async function prepareTrials({library, active, paths = [], parameters = {}, instruction, directory, projectRoot, signal, vision}) {
    c.requireThat(c.object(parameters), '试跑参数需要按输入端口提供');
    c.json(parameters, '试跑参数');
    const fixed = active ? {} : parameters;
    const hasFixed = Object.keys(fixed).length > 0;
    const last = active ? library.lastTrial(active.id) : undefined;
    const candidates = await selectedFiles(paths.length ? paths : Object.values(last?.files || {}), instruction, active?.workflow);
    const executed = [];
    const images = [];
    const executor = createPythonExecutor({directory, projectRoot, pythonCommand: process.env.NEXO_WORKFLOW_PYTHON, configuredPython: library.configuredPython});
    let script, decoder;
    async function inspect(file, signal) {
        script ??= await fs.readFile(path.join(__dirname, 'trial-preview.py'), 'utf8');
        const dm4 = extension(file.name) === 'dm4';
        if (dm4) decoder ??= await fs.readFile(path.join(__dirname, '../../backend/dm4.py'), 'utf8');
        return executor({inputs: {file}, source: dm4 ? decoder + '\n' + script : script,
            requires: ['numpy==2.5.4', 'pillow==13.0.0'], signal});
    }
    const embedded = (active?.workflow.examples || []).flatMap(sample => Object.entries(sample.inputs).flatMap(([port, value]) =>
        active.workflow.inputs[port]?.type === 'file' && typeof value?.name === 'string' && typeof value.base64 === 'string' &&
        value.base64.length < 4 * 1024 * 1024 && /^(?:png|jpe?g|tiff?|webp|bmp)$/iu.test(extension(value.name))
            ? [{case: sample.id, port, value}] : [])).slice(0, 2);
    const [samples, embeddedImageExamples] = await Promise.all([
        Promise.all(candidates.slice(0, 2).map(async file => ({id: file.id, ...await sampleFile(file, inspect, signal)}))),
        Promise.all(embedded.map(async ({case: id, port, value}) => {
            try {
                return {case: id, port, name: value.name, ...(await inspect(value, signal)).details};
            } catch (error) {
                return {case: id, port, name: value.name, previewError: clean(error.message)};
            }
        })),
    ]);
    for (const sample of samples) {
        if (sample.image) images.push(sample.image);
    }
    const fixtureIds = new Map(candidates.map(file => [file.path, file.id]));
    const previousFixtureIds = Object.fromEntries(Object.entries(last?.files || {}).flatMap(([port, file]) =>
        fixtureIds.has(file) ? [[port, fixtureIds.get(file)]] : []));
    const fixedParameters = Object.fromEntries(Object.entries(fixed).map(([name, value]) => [name, describeParameter(value)]));
    const exampleFiles = active ? new Map() : portableExamples(candidates);
    const context = {lastRun: last && {status: last.status, inputs: last.inputs, error: last.failure, output: last.output, fixtures: previousFixtureIds},
        ...(hasFixed ? {fixedParameters} : {}),
        ...(exampleFiles.size ? {exampleFiles: [...exampleFiles].map(([id, {name, pixels, dtype}]) =>
            ({id, name, width: pixels[0].length, height: pixels.length, pixels, dtype}))} : {}),
        ...(embeddedImageExamples.length ? {embeddedImageExamples} : {}),
        fixtures: candidates.map(({path, ...file}) => ({...file, data: samples.find(sample => sample.id === file.id)?.details}))};
    if (!paths.length && !last && !hasFixed && !embeddedImageExamples.length) return {};
    function message(payload) {
        const text = JSON.stringify({...payload, trials: context, checked: executed.at(-1)});
        const views = images.slice(0, 3);
        if (!vision || !views.length) return text;
        return [{type: 'text', text}, ...views.map(image => ({type: 'image_url', image_url: {url: 'data:image/jpeg;base64,' + image}}))];
    }

    function validateInputs(workflow) {
        const declared = c.object(workflow.inputs) ? workflow.inputs : {};
        const missingPorts = Object.keys(fixed).filter(name => !c.own(declared, name) || declared[name]?.type === 'file');
        if (missingPorts.length) throw Object.assign(Error('工作流必须沿用已提供试跑参数的输入端口'), {
            workflowLocation: ['inputs'], workflowDetails: {missingPorts},
        });
        for (const [name, value] of Object.entries(fixed)) {
            try {
                c.schema(declared[name]);
                c.assertValue(value, declared[name], name);
            }
            catch (error) {
                error.workflowLocation = ['inputs', name, ...(error.workflowLocation || [])];
                throw error;
            }
        }
    }

    async function verify(workflow, selection, draft) {
        if (!candidates.length && !paths.length && !last?.parameters && !hasFixed) return;
        if (hasFixed) validateInputs(workflow);
        if (!candidates.length && Object.values(workflow.inputs).some(port => port.type === 'file')) {
            c.requireThat(!paths.length, '所选文件夹内没有可试跑的文件');
            c.requireThat(!hasFixed, '试跑需要符合工作流输入的文件');
            return;
        }
        const selected = fileSelections(workflow, candidates, selection, last?.files);
        c.requireThat(selected.length > 0, '所选测试文件和当前输入格式不匹配');
        const values = scalarValues(workflow, {...last?.parameters, ...parameters});
        let result, lastFiles;
        const checks = [];
        for (const files of selected) {
            const inputs = await localInputs(values, files);
            const input = describeInputs(workflow, inputs, files);
            try {
                result = draft ? await runTrial(library, draft, values, files, {signal}) :
                    await library.runWorkflow(workflow, inputs, signal);
                lastFiles = files;
                checks.push({status: 'passed', inputs: input, outputs: summarize(workflow, result.outputs)});
            } catch (error) {
                checks.push({status: 'failed', inputs: input, failure: diagnostic(error, files)});
                executed.push(checks);
                throw error;
            }
        }
        executed.push(checks);
        return {preview: {...preview(workflow, result.outputs), checks}, files: lastFiles, parameters: values, checks};
    }

    function materializeExampleFiles(workflow) {
        if (!Array.isArray(workflow.examples)) return;
        for (const sample of workflow.examples) {
            if (!c.object(sample?.inputs)) continue;
            for (const [port, value] of Object.entries(sample.inputs)) {
                if (workflow.inputs?.[port]?.type !== 'file' || !c.object(value) || !c.own(value, 'exampleFile')) continue;
                c.keys(value, ['exampleFile'], '内置合成文件样例');
                const fixture = exampleFiles.get(value.exampleFile);
                c.requireThat(fixture, '请选择有效的内置合成文件样例编号');
                sample.inputs[port] = {name: fixture.name, base64: fixture.base64};
            }
        }
    }

    const objectInputs = Object.fromEntries(Object.entries(fixedParameters).filter(([, description]) =>
        description.type === 'object' && (description.mixedOrNullFields.length || !Object.keys(description.fields).length))
        .map(([name]) => [name, {type: 'object'}]));
    return {message, verify, last, context, ...(hasFixed ? {validateInputs, objectInputs} : {}),
        ...(exampleFiles.size ? {materializeExampleFiles} : {})};
}

module.exports = {runTrial, preview, prepareTrials, diagnostic};
