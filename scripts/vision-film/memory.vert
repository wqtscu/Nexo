#version 330 core
// A ribbon of samples unfurls, rotates into a deep tunnel, then widens into an orbit.
uniform float time;
uniform float width;
uniform float outro;
out vec4 tint;

float hash(uint x) {
    x ^= x >> 16;
    x *= 0x7feb352du;
    x ^= x >> 15;
    x *= 0x846ca68bu;
    x ^= x >> 16;
    return float(x) * (1./4294967296.);
}

mat2 rot(float a) {
    return mat2(cos(a),sin(a),-sin(a),cos(a));
}

void main() {
    uint id = uint(gl_VertexID);
    float u = hash(id*11u);
    float v = hash(id*11u + 1u);
    float r = hash(id*11u + 2u);
    float k = hash(id*11u + 3u);
    float f = hash(id*11u + 4u);
    float line = floor(v*88.)/88.;
    float a = line*6.2831853;
    float fuzz = (r-.5) * (.01+.23*pow(k,10.));
    float t = time;
    float spiral = smoothstep(1.6,4.2,t)*(1.-smoothstep(7.1,9.6,t));
    float amber = smoothstep(4.,8.,t);
    float seed = smoothstep(0.,1.92,t);
    float visibility = 1.;
    vec3 p;
    if (outro < .5) {
        float x = u*7.6 - 3.8;
        float phase = x*1.75 - t*1.04;
        float amp = .3+.36*cos(x*1.07-.26*t);
        float y = sin(phase+a*.76)*amp + .26*sin(x*1.3 + .72*t) + fuzz;
        float z = cos(phase+a)*.76 + .31*sin(.81*x+.44*t) + fuzz*2.;
        p = vec3(x,y,z+3.35);
        p.xy = rot(-.24+.36*sin(t*.67))*p.xy;
        float depth = fract(u-.065*t-.86*smoothstep(1.8,9.2,t));
        float phi = a+depth*4.8-.52*t;
        float radius = 1.44+.24*sin(3.*a+depth*8.+t) + .2*sin(7.*a+t) + 1.5*fuzz;
        vec3 wheel = vec3(cos(phi)*radius,sin(phi)*radius,depth*11.+.15);
        wheel.xy += vec2(.51*sin(depth*7.+t),.35*cos(depth*6.-t)) * depth;
        // Hide wrapping particles as they pass the near and far planes.
        visibility *= mix(1.,smoothstep(.0,.065,depth)*(1.-smoothstep(.83,1.,depth)),spiral);
        p = mix(p,wheel,spiral);
        p.xy *= .006+.994*seed;
        visibility *= smoothstep(.0,.76,t)*(.025+.975*seed);
    } else {
        float phi = u*6.2831853;
        float radius = 1.49+.15*cos(3.*phi+a+t*.8) + .17*sin(2.*phi+t*.35+a*.4) + fuzz;
        p = vec3(radius*cos(phi)*1.5,radius*sin(phi),sin(2.*phi+t*.63+a*.67)*.48);
        p.xy = rot(.11*cos(t*.87))*p.xy;
        p.z += 2.26+1.96*smoothstep(.04,4.5,t);
        visibility *= 1.-smoothstep(4.4,7.7,t);
        amber = .4+.4*cos(2.*phi-t*.63);
    }
    float coc = min(18.,abs(1./p.z-.275)*42.);
    float diameter = min(58.,(2.+4.*pow(f,9.))/p.z*2.7 + coc);
    float strength = (.075+.46*f*f) * 6. / (5.+coc*coc);
    vec3 aqua = mix(vec3(.028,.35,.8), vec3(.25,1.,.86),.5+.5*cos(a+2.*u));
    vec3 gold = mix(vec3(1.,.37,.12),vec3(1.,.88,.62),v);
    vec3 spectrum = mix(aqua,gold,amber*smoothstep(.15,.85,v));
    tint = vec4(spectrum, visibility*strength*(.74+.26*sin(u*28.+time*1.9)));
    gl_Position = vec4(p.x*1.68,p.y*2.987,0.,p.z);
    gl_PointSize = max(1.,diameter*width/1920.);
}
