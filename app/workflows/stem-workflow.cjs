'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {requireThat} = require('./contract.cjs');
const backend = path.resolve(__dirname, '../../backend');

const task = 'microscopy/stem-columns';
const identity={id:'nexo/stem-columns',version:'1.2.0'};
const defaults={display:'principal',polarity:'bright'};
const parameters={
    display:{type:'string',choices:['principal','reflections','gold','gray'],description:'主条纹方向、各区域反射、原始像素暖金或灰度'},
    polarity:{type:'string',choices:['bright','dark'],description:'识别亮原子列或暗原子列'},
};
const file = (extension, description) => ({type:'file', extensions:[extension], description});
const input = file('dm4', 'DigitalMicrograph 二维灰度图像');
const image = file('npy', '带原始数值的二维数组');
const calibration = {type:'object', semantic:'microscopy/axis-calibration'};
const outputs = {
    summary:{type:'object', semantic:'microscopy/stem-summary'},
    coordinates:file('csv', '逐点候选原子列坐标、强度与亚像素定位状态'),
    orientations:file('csv', '主条纹方向或分区衍射峰、间距与信噪指标'),
    overlay:file('png', '原图与候选点叠加图，或原始像素强度映射'),
};

function authoringResources(instruction) {
    const fft = fs.readFileSync(path.join(backend, 'stem_fft.py'), 'utf8');
    const png = file('png', 'FFT 降噪灰度图');
    const detectAfterFiltering = /\bfft\b|傅里叶/iu.test(instruction) &&
        /(?:降噪|去噪|滤波)[\s\S]{0,55}(?:提取|识别|检测|定位)[\s\S]{0,14}原子(?:点|列)|\b(?:detect|extract)\b.{0,35}\batom\w*\b.{0,40}\b(?:denois|filter)/iu.test(instruction);
    const oneOrientation = /(?:层|条纹|晶格).{0,6}取向.{0,12}(?:只有|只要|只保留|仅保留).{0,4}(?:一|1)|主(?:导|要)?(?:层|条纹|晶格)取向/u.test(instruction);
    const orientation = oneOrientation ? fs.readFileSync(path.join(backend,'stem_columns.py'),'utf8') + `

def run(inputs):
    image = np.load(io.BytesIO(base64.b64decode(inputs["image"]["base64"], validate=True)), allow_pickle=False)
    if image.ndim != 2 or min(image.shape) < 32 or not np.isfinite(image).all():
        raise ValueError("取向分析需要 32 像素以上的二维有限灰度图")
    rows = directions(image, calibration(inputs["calibration"]["axes"]))
    if not rows:
        raise ValueError("未找到可区分的周期峰，无法确定主层取向")
    dominant = max(rows, key=lambda row: row["peak_to_median"])
    names = ["angle_deg", "spacing_px", "spacing_nm", "peak_to_median"]
    return {"orientation": file_value("dominant-lattice-orientation.csv", csv_bytes(names, [[dominant[name] for name in names]]))}
` : null;
    return {
        requirement: oneOrientation ?
            'Use dominant_lattice_orientation for a single global row direction on the filtered array. For separate results, expose the denoised preview and the one-row CSV as separate outputs. Reuse calibration from the DM4 decoder.' :
            detectAfterFiltering ? 'The step producing atomic coordinates must consume the filtered image. Put the filtered array on its image input; merely displaying markers over a filtered preview does not implement the requested operation.' : undefined,
        check(workflow) {
            if (!detectAfterFiltering || !workflow.outputs.coordinates) return;
            const detector = workflow.nodes.find(node => node.id === workflow.outputs.coordinates.bind?.from?.split('.')[0]);
            const usesFFT = node => {
                const source = node?.python?.source || '';
                return /\b(?:ir?fft2|ifftn)\s*\(/u.test(source) && !/^run\s*=\s*mark\s*$/mu.test(source);
            };
            if (usesFFT(detector)) return;
            const connections = Object.values(detector?.bind || {}).map(bind => bind.from || '');
            const filtered = connections.some(connection => {
                const [id, key] = connection.split('.');
                const producer = workflow.nodes.find(node => node.id === id);
                return producer?.outputs?.[key]?.type === 'file' && usesFFT(producer);
            });
            requireThat(filtered, '提取候选原子列的步骤必须直接读取 FFT 降噪后的图像，请修正它的图像输入连接');
        },
        helpers: {
            read_dm4: {
                signature: 'image, axes = read_dm4(raw_bytes) — validated DigitalMicrograph scalar image and axis calibration reader',
                source: fs.readFileSync(path.join(backend, 'dm4.py'), 'utf8'),
            },
        },
        templates: {
            fft_denoise: {
                title: 'FFT 低通降噪',
                inputs: {image, cutoff: {type: 'number', unit: 'cycles/pixel', description: '截止频率，可用 0.30 试跑'}},
                outputs: {image, preview: png},
                python: {source: fft + '\nrun = denoise\n', requires: ['numpy==2.5.4', 'pillow==13.0.0', 'scipy==1.18.1']},
            },
            color_atomic_columns: {
                title: '在降噪图上标记候选原子点',
                inputs: {image: png, coordinates: outputs.coordinates, color: {type: 'string', description: '原子点颜色，例如 #63e0ce'}},
                outputs: {overlay: file('png', '带原子点着色的降噪图')},
                python: {source: fft + '\nrun = mark\n', requires: ['numpy==2.5.4', 'pillow==13.0.0', 'scipy==1.18.1']},
            },
            ...(orientation ? {dominant_lattice_orientation:{
                title:'从降噪数据提取主层取向',inputs:{image,calibration},
                outputs:{orientation:file('csv','主层取向、面间距和峰强指标（单行）')},
                python:{source:orientation,requires:['numpy==2.5.4','scipy==1.18.1','scikit-image==0.26.0','pillow==13.0.0']},
            }} : {}),
        },
        resultNames: {
            fft_denoise: {preview: 'fft-denoised.png', image: 'fft-denoised.npy'},
            color_atomic_columns: {overlay: 'atomic-columns-color.png'},
            ...(orientation ? {dominant_lattice_orientation:{orientation:'dominant-lattice-orientation.csv'}} : {}),
        },
        sampleValues: {fft_denoise: {cutoff: 0.30}, color_atomic_columns: {color: '#63e0ce'}},
    };
}

// A small independently defined image checks the DM4 container, dimensions,
// calibration, output type and two known row orientations.
function syntheticImage() {
    const integer = (value, width = 8) => {
        const b = Buffer.alloc(width);
        if (width === 8) b.writeBigUInt64BE(BigInt(value));
        else b.writeUIntBE(value, 0, width);
        return b;
    };
    const tag = (type, name, payload) => Buffer.concat([
        Buffer.from([type]), integer(Buffer.byteLength(name),2), Buffer.from(name), integer(payload.length), payload]);
    const group = tags => Buffer.concat([Buffer.from([1,0]), integer(tags.length), ...tags]);
    const directory = (name,tags) => tag(20,name,group(tags));
    const field = (name, types, data) => tag(21,name,Buffer.concat([
        Buffer.from('%%%%'), integer(types.length), ...types.map(t=>integer(t)), data]));
    const int = (name,n) => {const data=Buffer.alloc(4);data.writeInt32LE(n);return field(name,[3],data);};
    const axis = (name) => {
        const scale=Buffer.alloc(8);scale.writeDoubleLE(.02);
        return directory(name,[field('Scale',[7],scale),field('Units',[20,4,2],Buffer.from('nm','utf16le'))]);
    };
    const n=96, samples=Buffer.alloc(4*n*n);
    for (let y=0;y<n;y++) for (let x=0;x<n;x++) {
        const dx=(x+2)%12-6, dy=(y+4)%16-8;
        const spot=48*Math.exp(-(dx*dx+dy*dy)/3.6);
        const v=40 + 11*Math.cos(2*Math.PI*(x-4)/12) + 22*Math.cos(2*Math.PI*(y-4)/16) + spot;
        samples.writeFloatLE(v,4*(y*n+x));
    }
    const fields=[int('DataType',2),directory('Dimensions',[int('0',n),int('1',n)]),
        directory('Calibrations',[directory('Dimension',[axis('0'),axis('1')])]),
        field('Data',[20,6,n*n],samples)];
    const data=group([directory('ImageList',[directory('0',[directory('ImageData',fields)])])]);
    return Buffer.concat([integer(4,4),integer(data.length),integer(1,4),data]);
}

function definition(identity, {gradio = false} = {}) {
    const read=fs.readFileSync(path.join(backend,'dm4.py'),'utf8') + `

import base64
import io

def run(inputs):
    image, axes = read_dm4(base64.b64decode(inputs['file']['base64'], validate=True))
    buffer = io.BytesIO()
    np.save(buffer, image, allow_pickle=False)
    if buffer.tell() > 20 * 1024 ** 2:
        raise ValueError("解码后的数据超过工作流限制，请裁剪 ROI 或使用 32 位灰度导出")
    return {"image": {"name": "raw.npy", "base64": base64.b64encode(buffer.getvalue()).decode("ascii")},
            "calibration": {"axes": axes}}
`;
    const analyze=fs.readFileSync(path.join(backend,'stem_columns.py'),'utf8');
    return {
        format:'nexo.workflow/1', ...identity, task,
        title:'STEM 原子列与取向',
        description:'读取 DM4 及其标定，提取候选原子列坐标，计算二维晶格条纹取向，生成叠加图和可下载数据。',
        ...(gradio ? {interface:'gradio'} : {}),
        inputs:{file:input,...parameters}, outputs:Object.fromEntries(Object.entries(outputs).map(([port,schema])=>[port,{schema,bind:{from:'analyze.'+port}}])),
        nodes:[
            {id:'decode',title:'读取 DM4 与像素标定',inputs:{file:input},outputs:{image,calibration},
                bind:{file:{from:'inputs.file'}},python:{source:read,requires:['numpy==2.5.4']}},
            {id:'analyze',title:'提取候选原子列和二维取向',inputs:{image,calibration,...parameters},outputs,
                bind:{image:{from:'decode.image'},calibration:{from:'decode.calibration'},display:{from:'inputs.display'},polarity:{from:'inputs.polarity'}},
                python:{source:analyze,requires:['numpy==2.5.4','scipy==1.18.1','scikit-image==0.26.0','pillow==13.0.0']}},
        ],
        examples:[{id:'known_lattice',inputs:{...defaults,file:{name:'known-lattice.dm4',base64:syntheticImage().toString('base64')}},
            checks:[
                {port:'summary',path:['width_px'],equals:96},
                {port:'summary',path:['principal_row','angle_deg'],equals:0,tolerance:.1},
                {port:'summary',path:['candidate_count'],equals:48},
                {port:'summary',path:['pixel_size_nm',0],equals:.02},
                {port:'summary',path:['lattice_rows',0,'angle_deg'],equals:0,tolerance:.1},
                {port:'summary',path:['lattice_rows',1,'angle_deg'],equals:90,tolerance:.1},
                {port:'coordinates',path:['name'],equals:'atomic-columns.csv'},
                {port:'orientations',path:['name'],equals:'lattice-orientations.csv'},
                {port:'overlay',path:['name'],equals:'stem-analysis.png'},
            ]}],
    };
}

function matches(text) {
    return /原子[点列]|原子.{0,9}(?:取向|定位|坐标|识别)|晶格(?:条纹|取向)|\batom(?:ic)?\s+(?:columns?|positions?|points?|orientations?)\b|\blattice\s+(?:orientation|directions?)\b/i.test(text);
}

function asksToRun(text) {
    return matches(text) && /提取|识别|检测|定位|分析|计算|找出|\b(?:detect|extract|locate|calculate|analy[sz]e|measure|find)\b/i.test(text) &&
        !/不要|暂不|只(?:谈|讨论|介绍)|如何|怎么|原理|\b(?:do not|don't|how|why|explain|compare)\b/i.test(text);
}

module.exports = {task, identity, defaults, definition, matches, asksToRun, authoringResources};
