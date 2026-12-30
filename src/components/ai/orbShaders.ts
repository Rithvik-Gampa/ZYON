// Radius is one world unit. The extra 28% of the canvas carries scattered light.
const shared = /* glsl */ `
uniform float uTime;
uniform vec4 uScreen;  // cursor xy, size of one pixel in world units, quality
uniform vec4 uState;   // microphone energy, listening, thinking, speaking
uniform vec4 uMood;    // starting, muted, error, reconnecting
uniform vec4 uBands;   // low, low-mid, upper-mid, high

const float TAU = 6.28318530718;
const float SCALE = 0.72;
const vec3 BLUE = vec3(0.008, 0.100, 1.04);
const vec3 CYAN = vec3(0.05, 0.80, 1.52);
const vec3 IRIS = vec3(0.55, 0.041, 1.30);
const vec3 PEARL = vec3(0.83, 1.24, 1.50);

float sat(float f) { return clamp(f, 0.0, 1.0); }
float peak(float f) { return 1.0 / (1.0 + f * f); }
mat2 rotate(float a) {
    vec2 c = vec2(cos(a), sin(a));
    return mat2(c, -c.y, c.x);
}

float radius() {
    float breath = 0.006 * sin(1.03*uTime) + 0.002 * sin(1.57*uTime);
    return 0.996 + breath + 0.052*uState.x + uState.w * (0.019 + 0.009*sin(2.7*uTime));
}

vec2 center() {
    return vec2(0.003*sin(uTime*0.53), 0.009*sin(uTime*0.91)) + uScreen.xy*0.008;
}

vec3 tone(vec3 c) {
    c = mix(c, vec3(c.b*0.72, c.b*0.24+c.g*0.23, c.b*0.036+c.g*0.17), 0.85*uMood.z);
    return pow(1.0 - exp(-max(c,vec3(0.0)) * (1.0 - 0.49*uMood.y)),vec3(1.19,1.13,1.22));
}
`;

export const orbVertex = /* glsl */ `#version 300 es
out vec2 vPos;
void main() {
    // Oversized triangle, no vertex buffers, no seam through the core.
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
    vPos = p / 0.72;
    gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const orbFragment = /* glsl */ `#version 300 es
precision highp float;
${shared}
uniform sampler2D uNoise;
in vec2 vPos;
out vec4 outLight;

// Hermite-interpolated value noise. Each channel is an independent random field.
vec4 field(vec2 p) {
    vec2 f = fract(p);
    return textureLod(uNoise, (floor(p) + f*f*(3.0-2.0*f) + 0.5) / 256.0, 0.0)*2.0 - 1.0;
}

// Anisotropic plasma. Thread thickness is bounded in screen space to suppress
// scintillation as the sphere contracts into a small camera indicator.
vec3 plasma(vec3 q, float seed, float shade) {
    float t = uTime;
    vec2 drift = vec2(cos(0.34*t + seed), sin(0.29*t + 1.8*seed));
    vec2 p = q.xy;
    p = rotate(0.13 * sin(seed+0.26*t) * (1.0-dot(p,p)))*p;
    p.y += 0.205 * q.z;
    p.xy += 0.14 * sin(p.yx*vec2(2.1,3.2) + drift + vec2(1.4,seed));
    vec2 blur = field(p*1.8 + drift + seed*5.2).xy;
    vec2 warp = p + 0.216*blur;
    vec2 detail = field(warp*3.4 + 0.68*drift + seed*11.3).xy;
    warp += 0.046*detail;
    warp += 0.015 * field(warp*8.9 + drift + seed*11.3).xy;
    warp += 0.003*field(29.0*warp + t*0.61).xy;
    float h = warp.y + 0.105*sin(4.6*warp.x + 2.0*warp.y + seed - 0.35*t);
    h += uState.x*0.04*sin(6.5*p.x - 2.1*t);
    float w = 0.78 + 0.37*sin(3.0*warp.x + seed + 0.51*t) + 0.17*blur.x;
    float d = h / w;
    float along = warp.x*1.63 + q.z*0.55 - 0.36*t;
    float pixel = max(fwidth(d), uScreen.z*0.8);
    float detailWeight = 1.0 - smoothstep(0.006,0.021,pixel);
    vec4 silk = field(vec2(along, 23.0*d + seed*11.0));
    vec4 grain = field(vec2(3.1*along, 75.0*d - seed*8.2));
    float thread = 0.5 + 0.5*sin(278.0*d + silk.g*1.1);
    float fine = 0.10 + 0.62*max(silk.x,0.0) + 0.37*silk.z;
    fine += (0.48*grain.x + 0.32*pow(thread,5.0))*detailWeight;
    fine *= 0.72+0.28*detailWeight;
    float veil = peak(8.4*d) + 0.22*peak(4.0*d);
    float pulse = 0.5 + 0.5*sin(2.6*warp.x + seed + 0.83*t);
    float intensity = (0.94 + 0.98*pulse) * (0.80 + 0.31*detail.y);
    float hot = peak(d / (0.004+min(pixel,0.024)*0.7)) + 0.33*peak(59.0*(d - 0.071));
    hot *= (1.01 + silk.z*0.4 + 0.19*grain.w);
    float fire = pow(max(fine,0.0),2.4)*veil;
    // A second caustic peels away and rejoins the main fold.
    float fork = d - 0.11*sin(2.5*warp.x + 0.21*t + seed);
    fire += peak(fork/(0.006+min(pixel,0.023)))*sat(0.33+0.48*detail.y);
    fire += 0.19*peak(33.0*fork);
    vec3 chroma = mix(CYAN, IRIS, sat(shade + 0.59*q.x + 0.23*blur.x));
    vec3 color = (0.72*BLUE + 0.19*chroma) * veil;
    color += chroma * (2.2*hot + 1.8*fire + 0.63*peak(d*22.0));
    color += PEARL * (0.80*hot + 0.69*fire) * (0.6 + 0.5*pulse);
    vec2 vapor = vec2(along*0.68,d*2.5);
    vec4 cloud = field(vapor - seed);
    vec4 mist = field(vapor*2.4 + cloud.zy*0.7);
    float vaporLight = peak(2.8*(d+0.038*mist.z)) * (0.32 + cloud.z*0.50 + 0.37*mist.w);
    vec3 fog = (mix(BLUE, chroma, 0.29)+0.15*PEARL) * max(vaporLight*0.53,0.0);
    return color*intensity + fog;
}

void main() {
    vec2 uv = (vPos - center()) / radius();
    float raw = length(uv);
    vec2 dir = uv/max(raw,0.00001);
    float a = atan(dir.y, dir.x + 0.000001);
    float t = uTime;
    float breath = 0.57*sin(3.0*a+t) + 0.27*sin(5.0*a-0.83*t) + 0.16*sin(8.0*a+1.73*t);
    float ripple = dot(uBands, sin(vec4(4.0,7.0,13.0,19.0)*a - t*4.0));
    float r = raw / (1.0 + (0.003+0.014*uState.x)*breath + 0.005*ripple);
    float e = r - 1.0;
    float px = uScreen.z;
    float mask = 1.0 - smoothstep(-px, px, e);
    float f = clamp(0.46 + dir.x*0.46 - dir.y*0.25 + 0.22*breath,0.0,1.0);
    vec3 edge = mix(CYAN, IRIS, f * (1.0 - 0.56*uState.x));
    vec3 result = vec3(0.0);
    if (e < px) {
        vec2 p = dir * min(r, 1.0);
        vec3 n = vec3(p, sqrt(max(0.0,1.0-dot(p,p))));
        // Refraction shortens the rear image and wraps the current around both
        // sides of the curved boundary. Front and back fields move in parallax.
        vec3 ray = refract(vec3(0.0,0.0,-1.0),n,0.84);
        vec3 chord = -2.0*dot(n,ray)*ray;
        vec3 nearPos = n + chord * 0.10;
        vec3 farPos = n + chord * 0.83;
        vec3 mid = n + chord * 0.53;
        nearPos.xy += 0.047*uScreen.xy*nearPos.z;
        farPos.xy += 0.12*uScreen.xy*farPos.z;
        float spin = (0.16+uState.z*0.37) * sin(0.37*t + 2.5*r);
        nearPos.xy = rotate(-0.36 - spin)*nearPos.xy;
        farPos.xy = rotate(0.58 + 0.1*cos(t*0.4) + spin)*farPos.xy;
        float facing = n.z;
        float fresnel = pow(1.0-facing, 2.2);
        vec3 base = vec3(0.009,0.012,0.032) + BLUE*(0.01 + 0.16*fresnel);
        vec4 haze = field(2.3*mid.xy + 1.8*mid.z + vec2(t*0.11,-t*0.08));
        float core = peak(length(mid.xy - uScreen.xy*0.045 + 0.045*haze.zw) * 4.5);
        float outgoing = 0.5 + 0.5*cos(12.0*r - 3.7*t);
        base += mix(BLUE,IRIS,0.37+0.25*haze.x) * (0.072 + 0.07*haze.y) * (0.4+core);
        base += (CYAN + 0.35*PEARL)*core*(0.28 + uMood.x*0.7 + uState.w*outgoing*0.53);
        // Fade in a third, crossing current only above camera quality.
        vec3 back = plasma(farPos,3.4,0.93);
        vec3 front = plasma(nearPos,0.0,0.2);
        vec3 internal = base + 0.61*back + front;
        if (uScreen.w > 0.55) {
            vec3 deep = mid;
            deep.xy = rotate(-0.83 + 0.41*sin(t*0.25) + 0.6*spin)*deep.xy;
            deep.y -= 0.13;
            internal += smoothstep(0.55,0.91,uScreen.w)*0.14*plasma(deep,5.02,0.57)*(0.3+0.7*n.z);
        }
        internal *= (0.67+0.35*sat(n.z + 0.8*n.y));
        internal *= 0.84 + 0.43*sat(front.g + back.g);
        internal += mix(BLUE, CYAN, 0.38+0.36*haze.z) * core*0.62;
        internal += 0.12 * edge * pow(1.0 - facing,0.75);
        internal = mix(internal, vec3(internal.b*0.40, internal.g*0.54, internal.b) + IRIS*0.14, 0.73*uState.z);
        internal += CYAN * (0.06*uState.y + 0.44*uState.x)*(0.5 + 0.5*haze.z);
        internal.g += internal.b * (0.045*uState.y + 0.18*uState.x);
        internal *= 1.0 - 0.18*uMood.w;
        internal += uState.w*PEARL*0.19*(core+outgoing*sat(front.g+0.53));
        // Sky reflections collect toward the limb, brighter on the key side.
        float key = sat(dot(n,normalize(vec3(-0.64,0.72,0.31) + vec3(uScreen.xy*0.22,0.0))));
        float fill = sat(dot(n,vec3(0.82,-0.56,0.10)));
        internal += PEARL*(0.30*pow(key,45.0) + 1.54*pow(key,580.0));
        internal += edge*(0.84*pow(fill,32.0)+0.63*pow(key,9.0));
        result += internal*mask;
    }

    // Reflections in the skin, soft forward scatter and detached ion trails.
    float shine = 0.5 + 0.5*cos(2.0*a + 1.32 + 0.68*breath + 0.47*sin(0.55*t));
    float glow = exp(-abs(e)*14.0) * (0.13+0.58*shine);
    float rim = peak(e/(0.004+0.53*px));
    float thread = peak((e+0.024+0.013*breath)/(0.003+0.53*px));
    float orbit = peak((e - 0.032 - 0.026*sin(2.0*a + 0.51*t))/(0.002+0.68*px));
    float wave = pow(0.5 + 0.5*cos(e*51.0 - t*4.2 + breath*1.3),3.0);
    float rippleLight = max(0.0,e)*exp(-max(0.0,e)*16.0)*wave;
    float restore = uMood.w*pow(0.5 + 0.5*cos(a-t*1.5), 12.0);
    result += restore * (CYAN+PEARL) * (0.86*peak(e*22.0) + 0.43*peak((e+0.042)*42.0));
    result += (edge+0.45*BLUE)*glow;
    result += (edge + 0.56*PEARL) * (rim*(0.27+1.65*shine) + 0.28*thread*shine + 0.75*restore*rim);
    result += edge*(0.32*orbit*pow(shine,3.0) + (2.5+7.5*shine)*rippleLight*(uState.w + uState.x));
    result += BLUE * exp(-max(0.0,e)*6.8) * (1.0-mask) * (0.15+0.14*shine);
    float shell = 0.5+0.5*cos(2.0*a-1.9+0.56*sin(0.55*t));
    vec4 fog = field(dir*4.3 + 0.48*t);
    float fringe = e - 0.035 - 0.031*sin(3.0*a+0.7*t) - 0.021*fog.y;
    result += (BLUE+0.27*edge)*(0.06+0.30*shell)*peak(fringe*122.0);
    result += (edge+PEARL)*peak((e + 0.010 + 0.045*breath + 0.033*fog.x)*143.0)*pow(shell,5.0)*0.27;
    result += pow(shine,3.0)*glow*PEARL*0.18;
    vec3 rgb = tone(result) * (1.0 - smoothstep(1.17,1.365,length(vPos)));
    outLight = vec4(rgb, max(0.97*mask, max(max(rgb.x,rgb.y),rgb.z)));
}
`;

export const dustVertex = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${shared}
out vec3 vLight;

// Procedural points need no geometry upload or CPU simulation. Four independent
// stable hashes keep trajectories deterministic across resolution changes.
vec4 random4(uint i) {
    uvec4 n = uvec4(i)*uvec4(1597334677u,3812015801u,2798796415u,2654435761u);
    n = (n ^ (n >> 16u)) * 2246822519u;
    return vec4(n ^ (n >> 13u)) / 4294967295.0;
}

void main() {
    vec4 seed = random4(uint(gl_VertexID)+1u);
    float t = uTime;
    float r = pow(seed.x,0.43);
    float az = TAU*seed.y + t*(0.032+0.024*seed.w);
    float z = seed.z*2.0 - 1.0;
    float disk = sqrt(1.0-z*z);
    vec3 p = r*vec3(cos(az)*disk, sin(az)*disk, z);
    p.yz = rotate(0.11*t)*p.yz;
    p.xz = rotate(-0.06*t)*p.xz;
    if (gl_VertexID % 4 == 0) {
        // A sparse cluster of free particles in the surrounding atmosphere.
        p.xy = vec2(cos(az),sin(az)) * (0.86 + 0.39*seed.x);
    }
    p *= 1.0 - 0.39*uState.z + 0.10*uState.w*sin(t*2.3 - r*6.0);
    p.xy += 0.055*uScreen.xy*p.z;
    float depth = 0.5+0.5*p.z;
    float spark = pow(seed.w,9.0);
    float twinkle = 0.78 + 0.22*sin(t*1.7 + az*8.0);
    vec3 hue = mix(CYAN, IRIS, sat(0.42 + 0.55*p.x - 0.33*p.y));
    float size = (0.009+spark*0.015)*(0.72+0.88*depth);
    gl_PointSize = clamp(size/uScreen.z,1.7,10.0);
    float density = smoothstep(0.0,0.009,0.011-uScreen.z*0.54);
    float bright = (0.015 + 0.38*spark) * twinkle * (0.46 + depth);
    bright *= (1.0-smoothstep(1.01,1.27,length(p.xy))) * (0.35+0.65*density);
    hue = mix(hue,vec3(0.99,0.60,0.21),uMood.z);
    vLight = mix(hue,PEARL,0.62*spark)*bright * (1.0-0.63*uMood.y);
    gl_Position = vec4((p.xy*radius() + center())*SCALE, 0.0, 1.0);
}
`;

export const dustFragment = /* glsl */ `#version 300 es
precision highp float;
in vec3 vLight;
out vec4 outLight;
void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = dot(p,p);
    vec3 intensity = vLight*(exp(-d*24.0) + 1.17*exp(-d*95.0));
    outLight = vec4(intensity,max(max(intensity.x,intensity.y),intensity.z));
}
`;
