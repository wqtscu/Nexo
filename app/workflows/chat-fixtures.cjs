'use strict';

// Only schema hints travel with the model request. The original file stays in
// the local execution pipeline and is never embedded in a portable example.
const {crc32, deflateSync} = require('node:zlib');
const {readBytes} = require('./service.cjs');
const c = require('./contract.cjs');

function columns(bytes, extension) {
    const first = bytes.subarray(0, 2049).toString('utf8').split(/[\r\n]/u, 1)[0].replace(/^\uFEFF/u, '');
    if (!first || first.length > 1024 || /[\0\uFFFD]/u.test(first)) return;
    const separator = extension === 'tsv' || first.includes('\t') ? '\t' : first.includes(';') && !first.includes(',') ? ';' : ',';
    const names = first.split(separator).map(x => x.trim().replace(/^"([^"]*)"$/u, '$1'));
    // Avoid treating a prose line, measurement row or identifier as a header.
    if (names.length > 48 || !names.every(x => /^[\p{L}_][\p{L}\p{N} _./%°μµ()⁻²³⁰¹·+-]{0,71}$/u.test(x)
        && !/^(?:nan|inf|null|none|true|false|sk-[a-z0-9]{16,})$/iu.test(x))) return;
    return {separator, columns:names};
}

// Compare shared fields without exposing cell values. Skip ambiguous quoting,
// incomplete lines and non-rectangular files rather than guessing a join key.
function tableSample(buffer, {separator,columns}) {
    const bytes = buffer.subarray(0, 65536);
    const lines = bytes.toString('utf8').split(/\r\n|\n|\r/u);
    if (bytes.length < buffer.length) lines.pop();
    const sample = lines.slice(1).filter(line => line.trim()).slice(0,256);
    if (!sample.length || sample.some(row => row.includes('"') || row.includes('\uFFFD'))) return;
    const fields = new Map(columns.map(name=>[name,new Set()]));
    for (const row of sample) {
        const cells = row.split(separator);
        if (cells.length !== columns.length) return;
        for (let i=0; i<cells.length; i++) {
            const value = cells[i].trim();
            if (value) fields.get(columns[i]).add(value);
        }
    }
    return {rows:sample.length,fields};
}

// Positive evidence only. No marker in this bounded sample does not establish
// that a file is measured data. Never forward the values of source columns.
function tableEvidence(bytes, extension) {
    if (!['csv','tsv'].includes(extension)) return;
    const schema=columns(bytes,extension);
    const sources=schema?.columns.filter(name=>/^(?:(?:data[ _])?(?:source|provenance|origin)|(?:数据|数值)?来源|出处)$/iu.test(name));
    if (!sources?.length) return;
    const sample=tableSample(bytes,schema);
    if (!sample) return;
    const tags=sources.flatMap(name=>[...sample.fields.get(name)]);
    const estimated=tags.some(value=>!/\b(?:not|non)[ -]estimat|非估|未经估/iu.test(value) &&
        /\b(?:estimated|digitized|digitised|approximate|interpolated)\b|估算|估读|读图|图中提取|插值/iu.test(value));
    const synthetic=tags.some(value=>/^(?:simulated|synthetic|simulation|模拟(?:数据)?|合成数据)(?:$|[\s:：])/iu.test(value));
    return estimated||synthetic ? {...(estimated?{includesEstimates:true}:{}),...(synthetic?{includesSynthetic:true}:{})} : undefined;
}

function sharedFields(hints,samples) {
    for (const [index,hint] of hints.entries()) {
        const sample = samples.get(hint.id);
        if (!sample) continue;
        hint.sampleRows = sample.rows;
        const pairs = [];
        for (const other of hints.slice(0,index)) {
            const prior = samples.get(other.id);
            if (!prior) continue;
            for (const [field,values] of sample.fields) {
                const right = prior.fields.get(field);
                if (!right) continue;
                const overlap = [...values].filter(value=>right.has(value)).length;
                pairs.push({other:other.id,field,distinct:values.size,otherDistinct:right.size,matchingDistinct:overlap});
                if (pairs.length >= 16) break;
            }
            if (pairs.length >= 16) break;
        }
        if (pairs.length) hint.exactOverlapInSample = pairs;
    }
}

async function structures(session, files, signal) {
    const hints = [], samples = new Map();
    for (const {id,extension} of files) {
        signal?.throwIfAborted();
        if (!['csv','tsv','png'].includes(extension)) continue;
        const entry = session.workflowAttachments?.find(item => item.id === id);
        if (!entry) continue;
        const bytes = await readBytes(entry.path, c.limits.file);
        c.requireThat(c.sha256(bytes) === entry.sha256, '附件内容已改变，请重新选择文件');
        if (extension === 'png') {
            if (bytes.length >= 26 && bytes.readUInt32BE() === 0x89504e47 && bytes.toString('ascii',12,16) === 'IHDR')
                hints.push({id, width:bytes.readUInt32BE(16), height:bytes.readUInt32BE(20), bitDepth:bytes[24]});
        } else {
            const header = columns(bytes,extension);
            if (header) {
                hints.push({id,...header});
                if (files.length > 1) samples.set(id,tableSample(bytes,header));
            }
        }
    }
    sharedFields(hints,samples);
    return hints;
}

function chunk(tag, data) {
    const buf = Buffer.alloc(12 + data.length);
    buf.writeUInt32BE(data.length);
    buf.write(tag,4);
    data.copy(buf,8);
    buf.writeUInt32BE(crc32(buf.subarray(4,-4)),8 + data.length);
    return buf;
}

// Deterministic high-contrast phantom. Sufficient area for algorithms with
// size filters, a border exclusion zone and a scale-bar exclusion zone.
function phantom() {
    const width = 128, height = 96;
    const shapes = [{x:32,y:32,r:10},{x:86,y:44,r:14}];
    const raw = Buffer.alloc((width+1)*height, 230);
    for (let y=0; y<height; y++) {
        raw[y*(width+1)] = 0;
        for (let x=0; x<width; x++) {
            if (shapes.some(p => (x-p.x)**2+(y-p.y)**2 <= p.r**2)) raw[y*(width+1)+x+1] = 30;
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height,4);
    header[8] = 8;
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
        chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
    return {value:{name:'disks.png',base64:bytes.toString('base64')},
        info:{id:'disks_png',width,height,dtype:'uint8',background:230,foreground:30,
            disks:shapes.map(s=>({...s,area_px:raw.filter((v,i)=>v===30 && Math.abs(i%(width+1)-1-s.x)<=s.r).length}))}};
}

function fixtures(files) {
    const raster = files.some(file => file.extension === 'png') ? phantom() : null;
    const text = files.some(file => ['csv','tsv'].includes(file.extension));
    const materializeExampleFiles = workflow => {
        for (const example of Array.isArray(workflow.examples) ? workflow.examples : []) {
            for (const [port,input] of Object.entries(example?.inputs || {})) {
                if (workflow.inputs?.[port]?.type !== 'file' || !c.object(input)) continue;
                if (raster && input.exampleFile === 'disks_png') {
                    c.keys(input,['exampleFile'],'内置图像样例');
                    example.inputs[port] = {...raster.value};
                } else if (text && c.own(input,'exampleText')) {
                    c.keys(input,['name','exampleText'],'内置表格样例');
                    c.requireThat(typeof input.exampleText === 'string' && input.exampleText.trim() && Buffer.byteLength(input.exampleText) <= 8192, '合成表格样例需要 1 至 8192 字节的文本');
                    c.requireThat(typeof input.name === 'string' && /^[\w-]{1,60}\.(csv|tsv)$/u.test(input.name),'请使用简短的 CSV 或 TSV 样例文件名');
                    example.inputs[port] = {name:input.name,base64:Buffer.from(input.exampleText).toString('base64')};
                }
            }
        }
    };
    return {materializeExampleFiles, exampleFiles:raster ? [raster.info] : []};
}

module.exports = {structures,fixtures,columns,tableEvidence};
