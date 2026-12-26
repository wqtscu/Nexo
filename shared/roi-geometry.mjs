// Coordinates always refer to the original image, never the preview bitmap.
export function pointerToPixel(clientX,clientY,bounds,width,height){
 if(![clientX,clientY,bounds?.left,bounds?.top,bounds?.width,bounds?.height,width,height].every(Number.isFinite)||bounds.width<=0||bounds.height<=0||width<=0||height<=0)return null;
 return [Math.max(0,Math.min(width,(clientX-bounds.left)/bounds.width*width)),Math.max(0,Math.min(height,(clientY-bounds.top)/bounds.height*height))];
}
export function rectangleFromPoints(a,b,width,height){
 if(!a||!b||a[0]===b[0]||a[1]===b[1])return null;
 const r=[Math.max(0,Math.floor(Math.min(a[0],b[0]))),Math.max(0,Math.floor(Math.min(a[1],b[1]))),Math.min(width,Math.ceil(Math.max(a[0],b[0]))),Math.min(height,Math.ceil(Math.max(a[1],b[1])))];
 return r[2]>r[0]&&r[3]>r[1]?r:null;
}
export function lineFromPoints(a,b,width,height){
 if(!a||!b)return null;
 const clamp=(v,limit)=>Math.max(0,Math.min(limit-1,Math.round(v)));
 const line=[clamp(a[0],width),clamp(a[1],height),clamp(b[0],width),clamp(b[1],height)];
 return line[0]!==line[2]||line[1]!==line[3]?line:null;
}
export function parseCoordinates(text,width,height,mode='rectangle'){
 const p=String(text).trim().split(/[\s,，]+/).filter(Boolean).map(Number);
 if(p.length!==4||!p.every(Number.isInteger))throw Error('请输入 4 个整数，用逗号分隔。');
 if(p.some(v=>v<0)||p[0]>=width||p[1]>=height||p[2]>(mode==='line'?width-1:width)||p[3]>(mode==='line'?height-1:height))throw Error('坐标超出原始图像范围。');
 if(mode==='line'){if(p[0]===p[2]&&p[1]===p[3])throw Error('线段的两个端点不能重合。');}
 else if(p[2]<=p[0]||p[3]<=p[1])throw Error('右下角坐标必须大于左上角。');
 return p;
}
export const imageOperations=[
 {id:'zoom',group:'取景',name:'局部放大 · 保留原图框选',needs:'rectangle',description:'原图保留选区框，同时显示选区的放大视图。',instruction:'生成局部放大图，保留完整原图上的选区框与连线，旁边显示该区域的实际像素，不插值生成细节。'},
 {id:'crop',group:'取景',name:'裁剪选区',needs:'rectangle',description:'从原始像素裁剪；原始数据文件保持不变。',instruction:'裁剪该区域，生成独立的选区图。'},
 {id:'fft',group:'分析',name:'二维傅里叶变换',needs:'optional',description:'对选区或整幅图做 Hann 加窗 FFT；无标定时频率使用 cycles/px。',instruction:'对该区域做二维傅里叶变换，使用 Hann 窗，显示频谱；没有物理标定时使用 cycles/px，不猜测晶面。'},
 {id:'profile',group:'分析',name:'强度线剖面',needs:'line',description:'在图上画一条线，提取沿线的原始强度与距离。',instruction:'清除已有 ROI 限制，提取该线段的原始强度剖面，线宽设为 1 像素，在原图保留线段位置；没有标定时距离使用 px。'},
 {id:'atoms',group:'分析',name:'候选原子列 · 定位与着色',needs:'optional',description:'仅适用于原子分辨图。标记强度极值候选，不据此判断元素。',instruction:'定位候选原子列并按拟合强度进行着色，保留原图对照；仅标记强度极值候选，不将颜色解释为元素类别，也不自动做应变分析。'},
 {id:'segment',group:'分析',name:'二维区域分割与测量',needs:'optional',description:'阈值分割得到候选区域；需要核查轮廓及最小面积。',instruction:'做二维阈值分割，显示原图和轮廓对照，输出区域面积与等效直径；没有物理标定时使用像素单位。'},
 {id:'denoise',group:'显示与降噪',name:'降噪 · 原图与差值对照',needs:'optional',description:'非局部均值降噪，保留原图和差值以便核查。',instruction:'使用非局部均值降噪，显示原图、结果与差值。'},
 {id:'pseudocolor',group:'显示与降噪',name:'强度伪彩色',needs:'optional',description:'仅将强度映射为颜色，颜色不表示元素或物相。',instruction:'生成按像素强度映射的伪彩色图，附强度色标；颜色仅表示强度，不表示元素或物相。'}
];
export function selectionPrompt(dataset,operation,roi,line){
 const op=imageOperations.find(x=>x.id===operation);if(!op)throw Error('未知图像操作。');
 if(op.needs==='rectangle'&&!roi)throw Error('请先在原图框选一个区域。');
 if(op.needs==='line'&&!line)throw Error('请先在原图画出剖面线段。');
 const target=op.needs==='line'?`原始像素线段 [${line.join(', ')}]（x0,y0,x1,y1）`:roi?`原始像素区域 [${roi.join(', ')}]（x0,y0,x1,y1；左上含、右下不含）`:'整幅原图（清除已有 ROI 限制）';
 return {text:`使用「${dataset.title}」的${target}，${op.instruction}`,datasetId:dataset.id,submit:false};
}
