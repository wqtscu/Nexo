"""Off-screen OpenGL sequences. All times are measured from the cut."""
from pathlib import Path

import moderngl as gl
import skia

HERE = Path(__file__).parent

TRIANGLE = """#version 330 core
out vec2 uv;
void main() {
    uv = vec2((gl_VertexID<<1)&2,gl_VertexID&2);
    gl_Position=vec4(uv*2.-1.,0.,1.);
}
"""

POINT = """#version 330 core
in vec4 tint;
out vec4 color;
void main() {
    vec2 d = gl_PointCoord*2.-1.;
    color = vec4(tint.rgb * tint.a * exp(-3.8*dot(d,d)),1.);
}
"""

FINISH = """#version 330 core
uniform sampler2D scene;
uniform int glow;
in vec2 uv;
out vec4 color;
void main() {
    vec2 st = vec2(uv.x, 1.-uv.y);
    vec3 rgb = textureLod(scene,st,0.).rgb;
    if (glow == 1) {
        rgb += textureLod(scene,st,3.).rgb*.50 + textureLod(scene,st,6.).rgb*.91;
        rgb = pow(1.-exp(-rgb*2.),vec3(.74)) + vec3(.009,.018,.033);
        rgb += .002*fract(52.982*sin(dot(gl_FragCoord.xy,vec2(.13,.89))));
    }
    color = vec4(rgb,1.);
}
"""


class Optics:
    def __init__(self, size):
        self.size = size
        self.ctx = ctx = gl.create_standalone_context(require=330)
        self.layer = ctx.texture(size, 4, dtype='f2')
        self.raw = ctx.framebuffer([self.layer])
        self.layer.repeat_x = self.layer.repeat_y = False
        self.output = ctx.simple_framebuffer(size, components=4)
        self.data = bytearray(size[0] * size[1] * 4)

        def pipeline(vert, frag):
            program = ctx.program(vertex_shader=vert, fragment_shader=frag)
            return ctx.vertex_array(program, [])

        self.cell = pipeline(TRIANGLE, (HERE / 'cell.frag').read_text('utf-8-sig'))
        self.cell.program['size'] = size
        self.stars = pipeline((HERE / 'memory.vert').read_text('utf-8'), POINT)
        self.stars.program['width'] = size[0]
        self.post = pipeline(TRIANGLE, FINISH)

    def draw(self, canvas, gpu, t, effect):
        self.ctx.enable_only(0)
        self.ctx.scissor = None
        self.raw.use()
        glow = effect != 'cell'
        if glow:
            self.raw.clear()
            self.ctx.enable_only(gl.BLEND | gl.PROGRAM_POINT_SIZE)
            self.ctx.blend_func = gl.ONE, gl.ONE
            self.stars.program['time'] = t
            self.stars.program['outro'] = float(effect == 'end')
            self.stars.render(mode=gl.POINTS, vertices=235000)
            self.ctx.disable(gl.BLEND | gl.PROGRAM_POINT_SIZE)
            self.layer.build_mipmaps(max_level=6)
        else:
            self.cell.program['time'] = t
            self.cell.render(vertices=3)
        self.output.use()
        self.layer.use()
        self.post.program['glow'] = int(glow)
        self.post.render(vertices=3)
        self.output.read_into(self.data, components=4)
        gpu.resetContext()
        frame = skia.Image.frombytes(self.data, self.size, skia.kRGBA_8888_ColorType,
                                     skia.kOpaque_AlphaType, copy=False)
        canvas.save()
        canvas.resetMatrix()
        canvas.drawImage(frame, 0, 0)
        canvas.restore()
