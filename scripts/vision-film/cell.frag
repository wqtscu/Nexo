#version 330 core

// A cutaway button cell. All dimensions in units of the case radius.
uniform vec2 size;
uniform float time;
out vec4 fragColor;

const int steel=0, oxide=1, copper=2, paper=3, carbon=4, gasket=5;
const int count=11;
struct Disc {
    float z, radius, halfH, bevel, hole;
    int finish;
};
Disc d[count];
float light, sweep, opening;

float bell(float x) { return exp(-x*x); }
float strip(float x, float w, float f) { return 1.-smoothstep(w,w+f,abs(x)); }
mat2 rot(float a) { return mat2(cos(a),sin(a),-sin(a),cos(a)); }
float noiseAt(vec2 p) {
    vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
    q+=dot(q,q.yzx+33.33);
    return fract((q.x+q.y)*q.z);
}

void cell() {
    float h=opening;
    // Positive can, coated foil, separator, negative electrode, spacer,
    // seal, and negative can. The stepped wall shares the positive cap's lift.
    d[0]=Disc(.116+h*1.205,1.,.057,.036,0.,steel);
    d[1]=Disc(.043+h*.74,.874,.015,.010,0.,oxide);
    d[2]=Disc(.029+h*.74,.873,.003,.002,0.,steel);
    d[3]=Disc(.020+h*.36,.94,.006,.004,0.,paper);
    d[4]=Disc(-.003+h*.006,.877,.016,.009,0.,carbon);
    d[5]=Disc(-.024+h*.006,.88,.005,.003,0.,copper);
    d[6]=Disc(-.047-h*.324,.89,.018,.009,0.,copper);
    d[7]=Disc(-.075-h*.684,.956,.010,.007,.825,gasket);
    d[8]=Disc(-.100-h*1.10,.99,.023,.015,.934,gasket);
    d[9]=Disc(-.142-h*1.10,.983,.038,.030,0.,steel);
    d[10]=Disc(-.004+h*1.205,1.,.067,.010,.956,steel);
}

// Intersect the axial slab and circular profile independently. Only the
// narrow rounded shoulder needs an iterative correction to the entry point.
bool hitDisc(vec3 eye, vec3 ray, vec2 circle, Disc m, inout float best, out vec3 p, out vec3 n) {
    float q=circle.x*circle.x-(circle.y-m.radius*m.radius);
    if(q<=0.) return false;
    vec2 r=(-circle.x+vec2(-1.,1.)*sqrt(q))/length(ray.xy);
    vec2 b=(m.z-eye.z+vec2(m.halfH,-m.halfH))/ray.z;
    float t=max(r.x,b.x), end=min(r.y,b.y);
    if(t>end || t>=best) return false;
    if(m.hole>0. && length(eye.xy+t*ray.xy)<m.hole) {
        float inside=circle.x*circle.x-(circle.y-m.hole*m.hole);
        t=(-circle.x+sqrt(max(0.,inside)))/length(ray.xy);
        if(t>end || t>=best) return false;
    }
    for(int j=0;j<4;j++) {
        p=eye+t*ray;
        float rho=length(p.xy);
        float border=max(rho-m.radius,m.hole>0. ? m.hole-rho : -2.);
        vec2 delta=max(vec2(border,abs(p.z-m.z)-m.halfH)+m.bevel,0.);
        float l=max(1e-7,length(delta));
        float side=m.hole>0. && 2.*rho<m.radius+m.hole ? -1. : 1.;
        n=vec3(side*delta.x*p.xy/max(1e-7,rho),delta.y*sign(p.z-m.z))/l;
        float err=l-m.bevel;
        if(err<.00001) { best=t; return true; }
        t+=err/max(.00001,-dot(n,ray));
        if(t>end || t>=best) return false;
    }
    return false;
}

// Long vertical studio strips in the turned edges. A tilted bank of
// overhead softboxes moves through the reflection on the broad faces.
vec3 studio(vec3 r) {
    vec2 turn=rot(.36*sin(time*1.36+.6)+.65*(1.-smoothstep(0.,2.,time)))*r.xy;
    float x=turn.x+.12*r.z;
    float wall=.03+.22*light+.05*bell(.5+3.*r.y);
    wall+=.92*strip(x+.86,.036,.026)+.29*strip(x+.70,.013,.14)
          +.86*strip(x-.40,.1,.32)+.95*strip(x-.65,.016,.012)
          +.59*strip(x+.45,.01,.023)+.24*bell((x+.25)*10.)
          +.69*strip(x-1.03,.045,.05);
    vec3 led=vec3(.06,.65,.69)*(.84*bell((x-.81)*18.)+.53*bell((x+.62)*15.));
    float a=r.x-.82*(r.z-.5)+sweep;
    float key=.045+.26*light+.86*bell((a+.08)*8.2)+.16*bell((a-.2)*12.)
             +.55*strip(a-.31,.01,.08)+.12*strip(a+.255,.03,.17);
    vec3 back=vec3(.88,.94,1.)*key+vec3(.04,.12,.13)*bell((a-.10)*12.);
    vec3 side=vec3(.87,.92,1.)*wall*(.78+.22*sin(r.y*3.))+led;
    float top=smoothstep(.04,.36,r.z)*(1.-smoothstep(-.75,-.40,r.y));
    vec3 col=mix(side,back,top);
    col+=vec3(.75,.85,.95)*strip(r.z-.83,.065,.09);
    col+=vec3(.025,.17,.19)*strip(r.z+.18,.008,.045);
    return col;
}

float groove(float x, float width) { return (x/width)*bell(x/width); }
float shadeFrom(Disc above, vec3 p, vec3 dir, float softness) {
    float dist=(above.z-above.halfH-p.z)/max(.001,dir.z);
    vec2 spot=p.xy+dist*dir.xy;
    return smoothstep(-softness,softness,above.radius-length(spot));
}

vec3 surface(int i, vec3 p, vec3 n, vec3 ray) {
    Disc m=d[i];
    float rho=length(p.xy);
    vec2 radial=p.xy/max(rho,.00001);
    float grain=noiseAt(floor(p.xy*630.+(p.z-m.z)*171.))-.5;
    float fine=noiseAt(floor(p.xy*1300.+(p.z-m.z)*731.))-.5;
    float top=smoothstep(.98,.999,n.z);
    float rim=0.;
    if(m.finish==steel || m.finish==copper) {
        float line=rho-m.radius;
        rim=.19*groove(line+.092,.012)-.092*groove(line+.112,.006)
            +.31*groove(line+.067,.008)+.04*groove(line+.127,.003);
        if(i==0) {
            // Embossed positive terminal
            vec2 a=rot(.65+.13*time)*p.xy;
            vec2 aa=abs(a);
            vec2 axis=aa.x<aa.y ? vec2(1.,0.) : vec2(0.,1.);
            float plus=max(min(aa.x,aa.y)-.018,max(aa.x,aa.y)-.114);
            if(max(aa.x,aa.y)>.096) axis=1.-axis;
            rim+=.04*groove(rho-.83,.003);
            n.xy+=top*rot(-.65-.13*time)*(sign(a)*axis)*.18*bell(plus/.006);
        }
        n.xy+=top*radial*(rim+.011*(grain+fine));
        n=normalize(n);
    }
    vec3 reflected=reflect(ray,n);
    float edge=pow(1.-clamp(-dot(ray,n),0.,1.),4.);
    vec3 env=studio(reflected);
    float shadow=0., occlusion=0., fill=0.;
    if(i!=0 && i!=count-1) {
        Disc above=d[i==9 ? 6 : i-1];
        shadow=shadeFrom(above,p,normalize(vec3(-.85,-.38,.75)),.21);
        fill=shadeFrom(above,p,vec3(.23,.51,.9),.36);
        occlusion=shadeFrom(above,p,reflected,.109)*smoothstep(.01,.3,reflected.z);
    }
    float sun=clamp(dot(n,normalize(vec3(-.85,-.38,.75))),0.,1.);
    vec3 c;
    if(m.finish==paper) {
        c=mix(vec3(.96,.96,.91),vec3(.45,.63,.67),.86*shadow)*(.79+.19*sun)
          +.08*env+.035*(fine+grain);
    } else if(m.finish==carbon || m.finish==oxide) {
        float fleck=smoothstep(.45,.51,grain*.8+fine*.32+.08);
        float g=.175+.128*grain+.179*fine+fleck*.21;
        vec3 base=m.finish==carbon ? vec3(1.12,1.02,.97) : vec3(.82,.95,1.);
        c=base*g*(.67+.65*sun-.49*shadow)+(.051+.19*edge)*env;
        c+=vec3(.062,.081,.094)*pow(rho/m.radius,12.)*(.24+sun);
    } else if(m.finish==gasket) {
        c=vec3(.01,.32,.30)*(.49+.55*sun+.16*light)+env*vec3(.24,.54,.52)+edge*.22;
        c*=1.-.48*shadow;
    } else {
        vec3 base=m.finish==copper ? vec3(1.,.65,.40) : vec3(.93,.955,.98);
        float brush=.009*sin(1200.*rho)+.009*sin(354.*rho)+.009*sin(1731.*rho);
        float spoke=pow(abs(dot(radial,normalize(vec2(.46,.88)))),7.);
        float haze=(.058+.104*spoke+.055*sun+brush)*top;
        c=base*(env*(.86+.14*edge)+haze+.03*(grain+fine)+.024*light);
        if(m.finish==copper) c+=vec3(.28,.14,.086);
        c*=1.-.57*occlusion;
        c*=1.-.19*shadow;
    }
    return c*(1.-.27*fill)+edge*vec3(.035,.08,.1);
}

vec3 render(vec2 uv,float height,float center,float roll,float elevation,vec3 focus,vec2 lens) {
    vec2 screen=rot(roll)*((uv-vec2(center,.5))*vec2(size.x/size.y,1.));
    vec3 view=vec3(0.,cos(elevation),sin(elevation));
    vec3 up=vec3(0.,-view.z,view.y);
    vec3 eye=focus+view*height*2.53;
    vec3 ray=normalize(screen.x*vec3(1.,0.,0.)+screen.y*up-view*2.53);
    float dist=dot(eye-vec3(.04,.76,.08),view);
    vec3 aperture=vec3(lens.x,0.,0.)+up*lens.y;
    eye+=aperture;
    ray=normalize(ray*dist-aperture);
    vec2 circle=vec2(dot(eye.xy,normalize(ray.xy)),dot(eye.xy,eye.xy));
    vec2 bg=uv-vec2(.76,.47);
    vec3 c=mix(vec3(.011,.018,.028)+vec3(.006,.058,.082)*exp(-12.*dot(bg,bg)),
               vec3(.981,.983,.99)-vec3(.24,.20,.18)*exp(-8.*dot(bg,bg)),light);
    vec3 pos, normal;
    int hit=-1;
    float best=1000.;
    // Find the first visible layer, then depth-test the protruding case wall.
    for(int i=0;i<count-1;i++) {
        if(hitDisc(eye,ray,circle,d[i],best,pos,normal)) {
            hit=i;
            break;
        }
    }
    vec3 wallPos, wallNormal;
    if(hit!=0 && hitDisc(eye,ray,circle,d[count-1],best,wallPos,wallNormal)) {
        pos=wallPos;
        normal=wallNormal;
        hit=count-1;
    }
    if(hit!=-1) c=surface(hit,pos,normal,ray);
    return c;
}

void main() {
    // Seconds 0..8 are the dark reveal, 8..12 the white reassembly shot.
    light=step(8.,time);
    float t=time-light*8.;
    float pull=smoothstep(-.11,3.85,t);
    float release=smoothstep(2.72,5.78,t);
    float center=.7;
    float roll=mix(-.49,.47,pull)-.112*release+.026*t+.116*smoothstep(5.5,8.66,t);
    float elevation=.245+.45*pull-.402*release+.065*sin(t*1.63);
    float height=.41+1.91*pull+1.51*release-.06*smoothstep(5.9,8.,t);
    vec3 focus=vec3(mix(.31,0.,pull),mix(.78,0.,pull),mix(.11,0.,pull));
    opening=release;
    sweep=.172*sin(t*1.62)-.065-.17*smoothstep(5.1,7.8,t);
    if(light>.5) {
        opening=1.-smoothstep(.4,3.94,t);
        center=.92-.2*smoothstep(.08,3.95,t);
        roll=-.64+.085*t;
        elevation=.25+.36*smoothstep(.6,4.,t);
        height=1.84+.79*smoothstep(.1,3.75,t);
        focus=vec3(.08,.0,.35-.092*t);
        sweep=-.21+.09*t;
    }
    cell();
    // Four rotated subpixels with a small aperture for the opening rack focus.
    vec3 sum=vec3(0.);
    vec2 offset=vec2(.125,.375);
    float coc=.011*(1.-smoothstep(.1,1.65,t))*(1.-light);
    for(int k=0;k<4;k++){
        vec2 pixel=gl_FragCoord.xy+offset;
        vec2 lens=vec2(noiseAt(pixel),noiseAt(pixel+13.))-.5;
        sum+=render(pixel/size,height,center,roll,elevation,focus,coc*lens);
        offset=vec2(-offset.y,offset.x);
    }
    vec3 rgb=sum*.25;
    rgb*=mix(.50+.50*smoothstep(0.,.96,t),1.,light);
    // Spilled light near the moving edge in the macro shot.
    vec2 glow=gl_FragCoord.xy/size-vec2(.64-.39*smoothstep(.0,1.67,t),.48-.16*t);
    glow.x*=size.x/size.y;
    rgb+=vec3(.058,.125,.137)*exp(-12.*dot(glow,glow))*bell((time-.78)*2.1);
    fragColor=vec4(rgb+(noiseAt(gl_FragCoord.xy)-.5)*.006,1.);
}
