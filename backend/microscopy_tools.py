"""Deterministic microscopy operations. Candidate maxima are not element labels.
Image coordinates are global pixel centers (x right, y down). ROI is half-open.
No analysis array is resampled. Only overview raster may be display-decimated.
"""
import math,re
import numpy as np

IMAGE_DEFAULT={'operation':'image','denoise':'none','strength':1.,'threshold':'otsu','polarity':'bright','min_area_px':20,'exclude_border':True,'roi':None,'pixel_size':None,'unit':'nm','calibration_source':None,'view':'comparison','overlay_color':'#D95F46','contour_width':.8,'scale_bar':None,'bins':20,'colormap':'viridis','fft_window':'hann','fft_remove_mean':True,'atom_min_distance_px':8,'atom_threshold_rel':.15,'atom_fit_radius_px':3,'atom_max_count':500,'atom_color_by':'uniform','profile_line':None,'profile_width_px':1}
DISPLAY_KEYS={'view','overlay_color','contour_width','scale_bar','colormap','atom_color_by'}
OPERATIONS=('image','denoise','segment','fft','crop','zoom','atoms','pseudocolor','profile')
MAX_ANALYSIS_PIXELS=4194304
MAX_SOURCE_PIXELS=16777216

def number(value,name,lo,hi,integer=False):
    if type(value) not in (int,float) or not math.isfinite(value) or not lo<=value<=hi or integer and type(value) is not int:
        raise ValueError(f'{name} 必须是 {lo}–{hi} 的有限'+('整数' if integer else '数值'))

def validate_image(m):
    if m['operation'] not in OPERATIONS:raise ValueError('不支持的显微操作；可使用图像、降噪、分割、裁剪、局部放大、FFT、候选原子列、伪彩或线剖面')
    if m['denoise'] not in ('none','median','nl_means') or m['view'] not in ('comparison','processed','overlay') or m['polarity'] not in ('bright','dark'):raise ValueError('未知图像方法或显示模式')
    for k,lo,hi,integer in [('strength',.1,3,False),('min_area_px',1,1e7,True),('contour_width',.1,5,False),('bins',2,100,True),('atom_min_distance_px',2,128,True),('atom_threshold_rel',.001,1,False),('atom_fit_radius_px',2,20,True),('atom_max_count',1,2000,True),('profile_width_px',1,101,True)]:number(m[k],k,lo,hi,integer)
    for k in ('exclude_border','fft_remove_mean'):
        if type(m[k]) is not bool:raise ValueError(k+' 必须为布尔值')
    if m['threshold']!='otsu':number(m['threshold'],'归一化阈值',0,1)
    if not isinstance(m['overlay_color'],str) or not re.fullmatch('#[0-9a-fA-F]{6}',m['overlay_color']):raise ValueError('轮廓颜色需 #RRGGBB')
    if m['roi'] is not None:
        if not isinstance(m['roi'],list) or len(m['roi'])!=4 or any(type(x) is not int or x<0 for x in m['roi']):raise ValueError('ROI 为原图像素 [x0,y0,x1,y1] 非负整数，右下边界不包含')
        if m['roi'][0]>=m['roi'][2] or m['roi'][1]>=m['roi'][3]:raise ValueError('ROI 范围需递增')
    if m['operation'] in ('crop','zoom') and m['roi'] is None:raise ValueError('裁剪/局部放大需要明确 ROI [x0,y0,x1,y1]，不会猜测区域')
    if m['pixel_size'] is not None:
        number(m['pixel_size'],'每像素长度',1e-9,1e9)
        if not isinstance(m['calibration_source'],str) or not m['calibration_source'].strip():raise ValueError('像素尺寸必须有用户或元数据提供的标定依据')
    if m['unit'] not in ('nm','um','mm','angstrom'):raise ValueError('像素尺寸单位支持 nm/um/mm/angstrom')
    if m['scale_bar'] is not None:number(m['scale_bar'],'标尺长度',1e-9,1e12)
    if m['colormap'] not in ('gray','viridis','magma','inferno','cividis','turbo'):raise ValueError('未知强度色图')
    if m['fft_window'] not in ('hann','none'):raise ValueError('FFT 窗函数支持 hann/none')
    if m['atom_color_by'] not in ('uniform','intensity'):raise ValueError('候选原子列仅支持统一颜色或原始峰强度着色，不自动判断元素')
    if m['profile_line'] is not None:
        if not isinstance(m['profile_line'],list) or len(m['profile_line'])!=4:raise ValueError('线剖面需要全图像素端点 [x0,y0,x1,y1]')
        for x in m['profile_line']:number(x,'线剖面坐标',0,1e7)
        if m['profile_line'][:2]==m['profile_line'][2:]:raise ValueError('线剖面端点不可相同')
    if m['operation']=='profile' and m['profile_line'] is None:raise ValueError('线剖面需要指定两个端点，不自动选择位置')
    return m

def read_gray(file):
    from PIL import Image
    with Image.open(file) as im:
        if getattr(im,'n_frames',1)!=1:raise ValueError('多帧 TIFF 需要显式选择帧；当前不自动取第一帧')
        if im.width*im.height>MAX_SOURCE_PIXELS:raise ValueError('原图超过 1677 万像素安全上限；请先无损裁剪独立文件，本次未读取或降采样测量')
        if im.mode in ('P','PA') or 'transparency' in im.info:
            raise ValueError('索引色或透明图像不能直接用于强度测量')
        a=np.array(im)
    if a.ndim==3:
        if a.shape[2] not in (3,4) or not np.all(a[:,:,0]==a[:,:,1]) or not np.all(a[:,:,1]==a[:,:,2]):raise ValueError('定量分析需灰度原始图；伪彩图不能自动当作强度')
        if a.shape[2]==4 and np.any(a[:,:,3]!=np.iinfo(a.dtype).max):raise ValueError('透明图像不能直接用于强度测量')
        a=a[:,:,0]
    if a.ndim!=2 or not np.isfinite(a).all() or min(a.shape)<16:raise ValueError('需要有限数值的二维灰度图像，最小 16×16 像素')
    return a

def locate_candidates(image,m,roi,raw):
    from skimage.feature import peak_local_max
    from scipy.ndimage import gaussian_filter
    from scipy.optimize import least_squares
    signal=image if m['polarity']=='bright' else 1-image
    search=gaussian_filter(signal,.7)
    r=m['atom_fit_radius_px'];coords=peak_local_max(search,min_distance=m['atom_min_distance_px'],threshold_abs=float(search.min()+np.ptp(search)*m['atom_threshold_rel']),exclude_border=r,num_peaks=m['atom_max_count']+1,p_norm=2)
    if len(coords)>m['atom_max_count']:raise ValueError('原子列候选数量超过上限；请缩小 ROI、提高阈值或最小间距，不自动丢弃弱峰')
    rows=[]
    for i,(y,x) in enumerate(sorted(coords.tolist()),1):
        patch=signal[y-r:y+r+1,x-r:x+r+1];yy,xx=np.mgrid[-r:r+1,-r:r+1];base=float(np.percentile(patch,10));amp=float(patch.max()-base)
        def residual(p):
            height,xc,yc,sx,sy,b=p
            return (height*np.exp(-.5*((xx-xc)**2/sx**2+(yy-yc)**2/sy**2))+b-patch).ravel()
        fit=least_squares(residual,[max(amp,1e-6),0,0,max(.8,r/2),max(.8,r/2),base],bounds=([0,-1.5,-1.5,.4,.4,-1],[2,1.5,1.5,r*1.5,r*1.5,1]),max_nfev=150)
        p=fit.x;rmse=float(np.sqrt(np.mean(fit.fun**2)));fit_ok=bool(fit.success and not np.any(fit.active_mask) and rmse<=max(.12,p[0]*.4))
        row={'candidate':i,'centroid_x_px':float(x+roi[0]+(p[1] if fit_ok else 0)),'centroid_y_px':float(y+roi[1]+(p[2] if fit_ok else 0)),'fit_ok':fit_ok,'amplitude_normalized':float(p[0]) if fit_ok else float(amp),'sigma_x_px':float(p[3]) if fit_ok else None,'sigma_y_px':float(p[4]) if fit_ok else None,'fit_rmse_normalized':rmse,'peak_raw_intensity':float(raw[y,x]),'method':'bounded axis-aligned 2D Gaussian + constant background' if fit_ok else 'integer local maximum; fit rejected','element':'unassigned'}
        rows.append(row)
    return rows

def compute_image(file,m,meta,read_image=None):
    from skimage import filters,restoration,measure,segmentation,morphology
    from scipy.ndimage import map_coordinates
    m={**IMAGE_DEFAULT,**m};validate_image(m)
    a=(read_image or read_gray)(file);h,w=a.shape;roi=m['roi'] or [0,0,w,h]
    if roi[2]>w or roi[3]>h:raise ValueError('ROI 超出原图')
    if min(roi[2]-roi[0],roi[3]-roi[1])<8:raise ValueError('ROI 最小边长为 8 像素')
    if (roi[2]-roi[0])*(roi[3]-roi[1])>MAX_ANALYSIS_PIXELS:raise ValueError('分析区域超过 419 万像素；请指定更小 ROI。原图概览可显示，但定量分析不会降采样')
    raw=a[roi[1]:roi[3],roi[0]:roi[2]].astype(float);lo,hi=float(raw.min()),float(raw.max())
    if hi<=lo:raise ValueError('选定图像区域没有强度变化')
    norm=(raw-lo)/(hi-lo);processed=norm.copy();denoise=m['denoise'];warnings=[]
    if m['operation']=='denoise' and denoise=='none':raise ValueError('请指定 median 或 nl_means 降噪方法')
    if denoise=='median':processed=filters.median(norm,morphology.disk(max(1,round(m['strength']))))
    if denoise=='nl_means':
        noise=float(restoration.estimate_sigma(norm,channel_axis=None));processed=restoration.denoise_nl_means(norm,h=max(noise,.00001)*m['strength'],sigma=noise,patch_size=5,patch_distance=6,fast_mode=True,preserve_range=True,channel_axis=None)
    scale=m['pixel_size'] or meta.get('calibration',{}).get('pixel_size');unit=m['unit'] if m['pixel_size'] else meta.get('calibration',{}).get('unit','px')
    if scale is not None:
        number(scale,'元数据像素标定',1e-9,1e9)
        if unit not in ('nm','um','mm','angstrom'):raise ValueError('元数据像素标定单位无效')
        if not m['pixel_size'] and not meta.get('calibration',{}).get('source'):raise ValueError('元数据像素标定缺少 source 依据')
    else:unit='px';scale=1.;warnings.append('缺少像素尺寸标定；长度/面积为 px/px²，频率为 cycles/px，不推测 nm。')
    if m['scale_bar'] is not None and unit=='px':raise ValueError('添加物理标尺需要像素尺寸与标定依据')
    rows=[];atoms=[];contours=[];profile=[];mask=np.zeros(norm.shape,dtype=bool);threshold=None;fft=None;fft_meta=None
    if m['operation']=='segment':
        threshold=float(filters.threshold_otsu(processed)) if m['threshold']=='otsu' else m['threshold'];mask=processed>threshold if m['polarity']=='bright' else processed<threshold
        labels=measure.label(mask);sizes=np.bincount(labels.ravel());keep=sizes>=m['min_area_px'];keep[0]=False;labels=measure.label(keep[labels])
        if m['exclude_border']:labels=segmentation.clear_border(labels)
        labels=measure.label(labels>0);mask=labels>0
        if labels.max()>2000:raise ValueError('分割区域超过 2000，请提高最小面积或选择 ROI')
        for reg in measure.regionprops(labels,intensity_image=raw):
            rows.append({'region':reg.label,'area_px':int(reg.area),'area':float(reg.area*scale**2),'equivalent_diameter':float(reg.equivalent_diameter_area*scale),'centroid_x_px':float(reg.centroid[1]+roi[0]),'centroid_y_px':float(reg.centroid[0]+roi[1]),'mean_raw_intensity':float(reg.intensity_mean),'unit':unit})
            y0,x0,_,_=reg.bbox
            for contour in measure.find_contours(np.pad(reg.image.astype(float),1),.5):contours.append({'region':int(reg.label),'xy':[[float(x-1+x0),float(y-1+y0)] for y,x in contour]})
        warnings.append('阈值分割仅表示亮/暗二维区域；接触颗粒可能合并，标尺或纹理可能误检；不代表三维孔隙率。')
    if m['operation']=='atoms':
        rows=locate_candidates(processed,m,roi,raw);atoms=rows
        warnings.append('候选原子列由局部极值和有界二维高斯拟合获得。彩色标记表示候选/强度，不是元素识别、原子种类、占位率或应变。拟合失败保留整数位置并明确标记；必须目视核对和验证。')
        if any(not r['fit_ok'] for r in rows):warnings.append('部分候选局部高斯拟合未通过；表中 fit_ok=false，不可当作亚像素定位。')
    if m['operation']=='fft':
        signal=processed-processed.mean() if m['fft_remove_mean'] else processed.copy();window=np.outer(np.hanning(norm.shape[0]),np.hanning(norm.shape[1])) if m['fft_window']=='hann' else np.ones(norm.shape)
        magnitude=np.abs(np.fft.fftshift(np.fft.fft2(signal*window)));fft=np.log1p(magnitude)
        fx=np.fft.fftshift(np.fft.fftfreq(norm.shape[1],d=scale));fy=np.fft.fftshift(np.fft.fftfreq(norm.shape[0],d=scale));dx=1/(norm.shape[1]*scale);dy=1/(norm.shape[0]*scale)
        fft_meta={'extent':[float(fx[0]-dx/2),float(fx[-1]+dx/2),float(fy[0]-dy/2),float(fy[-1]+dy/2)],'frequency_unit':'cycles/'+unit,'sample_spacing':scale,'window':m['fft_window'],'remove_mean':m['fft_remove_mean'],'display':'log1p(abs(fftshift(fft2(windowed normalized intensity))))','normalization':'unnormalized forward DFT','frequency_bin_x':dx,'frequency_bin_y':dy,'spatial_y_direction':'down; positive fy is increasing row index','shape_yx':list(norm.shape)}
        warnings.append('FFT 为处理强度的离散频谱幅值，记录去均值、窗口及频率采样；不自动指认晶面、元素、原子位置或应变。')
    if m['operation']=='profile':
        x0,y0,x1,y1=m['profile_line'];length=math.hypot(x1-x0,y1-y0);n=math.ceil(length)+1;distance=np.linspace(0,length,n);xx=np.linspace(x0,x1,n);yy=np.linspace(y0,y1,n);offsets=np.arange(m['profile_width_px'])-(m['profile_width_px']-1)/2
        xs=xx[None,:]+offsets[:,None]*(-(y1-y0)/length);ys=yy[None,:]+offsets[:,None]*((x1-x0)/length)
        if xs.min()<roi[0] or xs.max()>roi[2]-1 or ys.min()<roi[1] or ys.max()>roi[3]-1:raise ValueError('线剖面和宽度必须完全位于 ROI 像素中心范围；不在边缘反射、补值或外推')
        vals=map_coordinates(raw,[ys-roi[1],xs-roi[0]],order=1,mode='nearest',prefilter=False).mean(axis=0)
        rows=[{'sample':i+1,'distance_px':float(d),'distance':float(d*scale),'x_px':float(x),'y_px':float(y),'raw_intensity':float(v),'unit':unit} for i,(d,x,y,v) in enumerate(zip(distance,xx,yy,vals))];profile=rows
        warnings.append('线剖面测量原始灰度，采用双线性插值，指定宽度内等距采样并求均值；端点包含，长度单位依赖显式标定。')
    if m['operation']=='pseudocolor':warnings.append('伪彩仅将灰度映射到颜色，不改变原始强度，不表示元素。')
    if denoise!='none':warnings.append('降噪可能改变边界与强度；原始数据保留，清晰度不等于真实性。')
    stride=max(1,math.ceil(math.sqrt(a.size/1048576)));full=(a[::stride,::stride].astype(np.float32)-lo)/(hi-lo)
    if stride>1:warnings.append(f'仅原图概览每 {stride} 像素显示一个样本；ROI 分析及局部图保持原始分辨率，未对定量数据降采样。')
    stats={'renderer_version':2,'method':'2D grayscale '+m['operation'],'n':len(rows),'image_width':raw.shape[1],'image_height':raw.shape[0],'source_width':w,'source_height':h,'overview_stride':stride,'overview_extent':[-stride/2,(full.shape[1]-.5)*stride,(full.shape[0]-.5)*stride,-stride/2],'roi':roi,'roi_convention':'[x0,y0,x1,y1), global pixel centers; y down','input_dtype':str(a.dtype),'raw_intensity_range':[lo,hi],'normalization':'ROI min/max; overview uses same limits','denoise':denoise,'threshold_normalized':threshold,'area_fraction':float(np.mean(mask)) if m['operation']=='segment' else None,'pixel_size':scale if unit!='px' else None,'unit':unit,'mean_equivalent_diameter':float(np.mean([r['equivalent_diameter'] for r in rows])) if rows and m['operation']=='segment' else None,'difference_rms':float(np.sqrt(np.mean((processed-norm)**2))),'inference_performed':False,'fft':fft_meta,'atom_detection_smoothing_sigma_px':.7 if m['operation']=='atoms' else None,'atom_fit_success_count':sum(r['fit_ok'] for r in atoms),'profile_line':m['profile_line'] if profile else None,'profile_width_px':m['profile_width_px'] if profile else None}
    points=[{'series':'Raw intensity profile','x':r['distance'],'y':r['raw_intensity'],'phase':'data','cell_id':'Profile'} for r in profile] if profile else [{'series':'Atom-column candidates' if atoms else 'Region centroids','x':r['centroid_x_px'],'y':r['centroid_y_px'],'phase':'data','cell_id':'Candidates' if atoms else 'Regions'} for r in rows]
    arrays={'raw':norm,'processed':processed,'fft':fft if fft is not None else np.zeros((0,0)),'full':full}
    return {'raw':norm,'processed':processed,'fft':fft,'full':full,'mask':mask,'contours':contours,'atoms':atoms,'profile':profile,'stats':stats,'arrays':arrays,'plot_points':points},rows,warnings,[stats]
