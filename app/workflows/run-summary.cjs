'use strict';
const c = require('./contract.cjs');
const previewExtension = /\.(?:png|jpe?g|tiff?|webp|bmp)$/iu;
const canPreview = file => previewExtension.test(file?.name || '') &&
    typeof file?.base64 === 'string' && file.base64.length < 4 * 1024 ** 2;

function pngSize(file) {
    if (!canPreview(file) || !/\.png$/iu.test(file.name)) return {};
    const header=Buffer.from(file.base64.slice(0,32),'base64');
    if (header.length!==24 || header.toString('hex',0,8)!=='89504e470d0a1a0a' || header.toString('ascii',12,16)!=='IHDR') return {};
    const width=header.readUInt32BE(16),height=header.readUInt32BE(20);
    return width>0 && height>0 && width*height<=24000000 ? {width,height} : {};
}

function summarize(workflow, outputs) {
    const ports = Object.entries(outputs).map(([port, value]) => ({port,
        ...(workflow.outputs[port].schema.type === 'file' ? {name: value.name,...pngSize(value)} : {type: workflow.outputs[port].schema.type})}));
    function concise(value) {
        if (Array.isArray(value)) {
            return value.length <= 8 ? value.map(concise) :
                {count: value.length, first: value.slice(0, 4).map(concise), last: concise(value.at(-1))};
        }
        if (c.object(value)) return Object.fromEntries(Object.entries(value)
            .filter(([key]) => key !== 'base64').map(([key, item]) => [key, concise(item)]));
        return typeof value === 'string' && value.length > 260 ? value.slice(0, 259) + '…' : value;
    }
    const summary = Object.fromEntries(Object.entries(outputs).map(([port, value]) => [port,
        workflow.outputs[port].schema.type === 'file' ? {file: value.name} : Array.isArray(value)
            ? {count: value.length, rows: value.slice(0, 2).map(concise), ...(value.length > 2 ? {last: concise(value.at(-1))} : {})} : concise(value)]));
    const verified = Buffer.byteLength(JSON.stringify(summary)) <= 12000 ? summary
        : Object.fromEntries(Object.entries(summary).map(([port, value]) => [port, c.object(value) && typeof value.count === 'number' ? {count: value.count} : {available: true}]));
    const resultCard = require('./result-card.cjs').present(workflow, outputs);
    return {ports, summary: verified, ...(resultCard ? {resultCard} : {})};
}

function previewImage(outputs, port) {
    const visible = port ? [[port,outputs[port]]] : Object.entries(outputs);
    const selected = visible.find(([, item]) => canPreview(item));
    return selected ? {image:selected[1].base64,imagePort:selected[0]} : {};
}

module.exports = {summarize, previewImage};
