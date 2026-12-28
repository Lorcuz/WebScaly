import type { Settings } from "../shared/settings-core";
import { snapshot, releaseSnapshot } from "./source-frame";
import { pixelCrop, type Crop } from "./crop";

// Uniforms of the single-pass (WebGL1) and presentation (WebGL2 pass 2) programs.
const UNIFORMS = [
  "texel",
  "region",
  "strength",
  "denoise",
  "split",
  "compare",
  "bicubic",
  "vibrance",
  "contrast",
  "brightness",
  "preTexel",
  "outSize",
  "loupe",
] as const;
// Uniforms of the WebGL2 prefilter pass.
const PREFILTER_UNIFORMS = ["origin", "size", "denoise", "deband", "deblock"] as const;
type Uniform = (typeof UNIFORMS)[number] | (typeof PREFILTER_UNIFORMS)[number];

/** Colour grading and the loupe, shared by both fragment programs (GLSL ES 1.00 and 3.00 compatible). */
const GRADE = `
  vec3 grade(vec3 x){x+=brightness*.2;x=(x-.5)*(1.+contrast*.5)+.5;
    float l=dot(x,vec3(.2126,.7152,.0722)),c=max(x.r,max(x.g,x.b))-min(x.r,min(x.g,x.b));
    return clamp(mix(vec3(l),x,1.+vibrance*(1.-clamp(c,0.,1.))),0.,1.);}
  float cr(float x){x=abs(x);return x<1.?(1.5*x-2.5)*x*x+1.:x<2.?((-.5*x+2.5)*x-4.)*x+2.:0.;}`;
/**
 * Draws shade(uv), with the inspection loupe (loupe = centre x, centre y, radius as a fraction of the height,
 * zoom; zoom ≤ 1 = off) magnifying whole output pixels around its centre, like the WebGPU presentation pass.
 */
const LOUPE_MAIN = (out: string) => `
  void main(){
    if(loupe.w>1.){
      vec2 centre=loupe.xy*outSize,here=uv*outSize;float radius=loupe.z*outSize.y,d=distance(here,centre);
      if(d<radius){
        vec2 q=centre+(here-centre)/loupe.w;
        vec3 c=shade((floor(q)+.5)/outSize);
        if(d>radius-2.)c=vec3(1.);else if(d>radius-4.)c=vec3(0.);
        ${out}=vec4(c,1.);return;}}
    ${out}=vec4(shade(uv),1.);}`;

/**
 * GPU spatial enhancement for devices and browsers without WebGPU. No float targets or extensions.
 *
 * WebGL2 runs two passes, like the WebGPU pipeline: pass 1 cleans the source at its own resolution
 * (deblock, edge-aware denoise, deband) into an RGBA8 framebuffer texture; pass 2 scales it (Catmull-Rom when
 * enlarging), applies contrast-adaptive sharpening and colour, and draws the comparison split (whose original
 * side reads the untouched video) to the canvas. WebGL1 keeps one pass: Catmull-Rom, edge-aware denoise,
 * bounded sharpening, colour and the split.
 */
export class WebGLSpatial {
  readonly gl: WebGLRenderingContext | WebGL2RenderingContext;
  readonly backend: string;
  private program: WebGLProgram;
  private prefilter?: WebGLProgram;
  private input: WebGLTexture;
  private pre?: WebGLTexture;
  private framebuffer?: WebGLFramebuffer;
  private preSize: [number, number] = [0, 0];
  private vertices: WebGLBuffer;
  private shaders: WebGLShader[] = [];
  private settings: Settings;
  private loupeState: [number, number, number, number] = [0, 0, 0, 0];
  private locations = new Map<string, WebGLUniformLocation | null>();
  private preLocations = new Map<string, WebGLUniformLocation | null>();
  constructor(
    canvas: HTMLCanvasElement,
    settings: Settings,
    private crop?: Crop,
  ) {
    const options = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    };
    const gl =
      (canvas.getContext("webgl2", options) as WebGL2RenderingContext | null) ??
      (canvas.getContext("webgl", options) as WebGLRenderingContext | null);
    if (!gl)
      throw Object.assign(
        new Error("WebGPU and WebGL are unavailable. Enable Chrome graphics acceleration, then retry. Native playback continues."),
        { key: "error_no_graphics" },
      );
    this.gl = gl;
    this.settings = settings;
    // A context restored after a loss can still hold errors from before; start from a clean error state so
    // the first frame does not report someone else's error.
    for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++);
    const v2 =
      typeof WebGL2RenderingContext !== "undefined" &&
      gl instanceof WebGL2RenderingContext;
    this.backend = v2 ? "WebGL2" : "WebGL";
    const prefix = v2 ? "#version 300 es\n" : "";
    const vertex = `${prefix}${v2 ? "in" : "attribute"} vec2 position; ${v2 ? "out" : "varying"} vec2 uv;
      void main(){gl_Position=vec4(position,0.,1.);uv=vec2((position.x+1.)*.5,(1.-position.y)*.5);}`;
    const precision = gl.getShaderPrecisionFormat(
      gl.FRAGMENT_SHADER,
      gl.HIGH_FLOAT,
    )?.precision
      ? "highp"
      : "mediump";
    const compile = (type: number, code: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw Object.assign(new Error("Cannot allocate a WebGL shader."), { key: "error_webgl_shader" });
      this.shaders.push(shader);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(
          gl.getShaderInfoLog(shader) ?? "WebGL shader compilation failed.",
        );
      return shader;
    };
    const link = (program: WebGLProgram, fragment: string) => {
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
      gl.bindAttribLocation(program, 0, "position");
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(
          gl.getProgramInfoLog(program) ?? "WebGL program linking failed.",
        );
    };
    const program = gl.createProgram(),
      input = gl.createTexture(),
      vertices = gl.createBuffer();
    if (!program || !input || !vertices) {
      gl.deleteProgram(program);
      gl.deleteTexture(input);
      gl.deleteBuffer(vertices);
      throw Object.assign(new Error("Cannot allocate WebGL resources."), { key: "error_webgl_resources" });
    }
    this.program = program;
    this.input = input;
    this.vertices = vertices;
    try {
      link(program, v2 ? presentShader(precision) : singlePassShader(precision));
      if (v2) {
        const prefilter = gl.createProgram(),
          pre = gl.createTexture(),
          framebuffer = gl.createFramebuffer();
        // Assigned before the check so destroy() releases whichever of them was created.
        this.prefilter = prefilter ?? undefined;
        this.pre = pre ?? undefined;
        this.framebuffer = framebuffer ?? undefined;
        if (!prefilter || !pre || !framebuffer)
          throw Object.assign(new Error("Cannot allocate WebGL resources."), { key: "error_webgl_resources" });
        link(prefilter, prefilterShader(precision));
        gl.bindTexture(gl.TEXTURE_2D, pre);
        texture(gl);
        gl.useProgram(prefilter);
        gl.uniform1i(gl.getUniformLocation(prefilter, "image"), 0);
        for (const name of PREFILTER_UNIFORMS) this.preLocations.set(name, gl.getUniformLocation(prefilter, name));
      }
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 3, -1, -1, 3]),
        gl.STATIC_DRAW,
      );
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, input);
      texture(gl);
      gl.uniform1i(gl.getUniformLocation(program, "image"), 0);
      gl.uniform1i(gl.getUniformLocation(program, "prefiltered"), 1);
      for (const name of UNIFORMS)
        this.locations.set(name, gl.getUniformLocation(program, name));
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
  update(settings: Settings) {
    this.settings = settings;
  }
  /** Inspection loupe: centre (0–1), radius (fraction of the height), zoom (≤ 1 = off). Uniforms only. */
  loupe(x: number, y: number, radius: number, zoom: number) {
    this.loupeState = [x, y, radius, zoom];
  }
  /** True once the browser has taken the context away (driver reset, too many contexts, GPU process crash). */
  get lost() {
    return this.gl.isContextLost();
  }
  /**
   * Draws one frame; returns false without drawing when the context is lost (nothing to retry here).
   * `loupe` false leaves the loupe out (saved snapshots).
   */
  render(video: HTMLVideoElement, mediaTime: number, compare: boolean, loupe = true): boolean {
    if (this.gl.isContextLost()) return false;
    const gl = this.gl,
      s = this.settings,
      frame = snapshot(video, mediaTime);
    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.input);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        frame,
      );
      const region = pixelCrop(video.videoWidth, video.videoHeight, this.crop);
      if (this.prefilter) {
        // Pass 1: clean the crop region at source resolution into the framebuffer texture.
        if (this.preSize[0] !== region.width || this.preSize[1] !== region.height) {
          gl.bindTexture(gl.TEXTURE_2D, this.pre!);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, region.width, region.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer!);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pre!, 0);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost())
            throw new Error("WebGL framebuffer is incomplete.");
          this.preSize = [region.width, region.height];
          gl.bindTexture(gl.TEXTURE_2D, this.input);
        }
        const g2 = gl as WebGL2RenderingContext,
          at = (name: Uniform) => this.preLocations.get(name)!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer!);
        gl.viewport(0, 0, region.width, region.height);
        gl.useProgram(this.prefilter);
        g2.uniform2i(at("origin"), region.x, region.y);
        g2.uniform2i(at("size"), video.videoWidth, video.videoHeight);
        gl.uniform1f(at("denoise"), s.denoise);
        gl.uniform1f(at("deband"), s.deband);
        gl.uniform1f(at("deblock"), s.deblock);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.pre!);
        gl.activeTexture(gl.TEXTURE0);
      }
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(this.program);
      const at = (name: Uniform) => this.locations.get(name)!;
      gl.uniform2f(at("texel"), 1 / video.videoWidth, 1 / video.videoHeight);
      gl.uniform2f(at("preTexel"), 1 / region.width, 1 / region.height);
      gl.uniform2f(at("outSize"), gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.uniform4f(
        at("region"),
        region.x / video.videoWidth,
        region.y / video.videoHeight,
        region.width / video.videoWidth,
        region.height / video.videoHeight,
      );
      const l = loupe ? this.loupeState : [0, 0, 0, 0];
      gl.uniform4f(at("loupe"), l[0], l[1], l[2], l[3]);
      const upscaling = gl.drawingBufferHeight > region.height * 1.05;
      for (const [name, value] of [
        ["strength", s.strength],
        ["denoise", s.denoise],
        ["split", s.split],
        ["compare", compare ? 1 : 0],
        // WebGL2 enlarges with EASU at every level; WebGL1 keeps Catmull-Rom from Balanced up.
        ["bicubic", upscaling && (this.backend === "WebGL2" || s.quality !== "fast") ? 1 : 0],
        ["vibrance", s.vibrance],
        ["contrast", s.contrast],
        ["brightness", s.brightness],
      ] as const)
        gl.uniform1f(at(name), value);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (this.prefilter) {
        // Never leave the framebuffer texture bound to a sampler unit between frames.
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.activeTexture(gl.TEXTURE0);
      }
      const error = gl.getError();
      // The context can be lost between the check above and the draw; the lost event handles that.
      if (error === gl.CONTEXT_LOST_WEBGL || gl.isContextLost()) return false;
      if (error !== gl.NO_ERROR)
        throw new Error(`WebGL frame upload/render failed (${error}).`);
      return true;
    } finally {
      releaseSnapshot(frame);
    }
  }
  /**
   * Deletes every object this renderer created (programs, shaders, textures, the framebuffer and the vertex
   * buffer) and, with `release`, gives the context back to the browser at once (WEBGL_lose_context) instead
   * of waiting for garbage collection; Chrome keeps only 16 live contexts per page and loses the oldest. The
   * canvas is never reused for WebGL afterwards: every initialization starts on a fresh canvas. Objects of an
   * already lost context need no deletion.
   */
  destroy(release = true) {
    const gl = this.gl;
    if (!gl.isContextLost()) {
      gl.useProgram(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const unit of [gl.TEXTURE1, gl.TEXTURE0]) {
        gl.activeTexture(unit);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      gl.deleteProgram(this.program);
      if (this.prefilter) gl.deleteProgram(this.prefilter);
      gl.deleteTexture(this.input);
      if (this.pre) gl.deleteTexture(this.pre);
      if (this.framebuffer) gl.deleteFramebuffer(this.framebuffer);
      gl.deleteBuffer(this.vertices);
      this.shaders.forEach((s) => gl.deleteShader(s));
      if (release) gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    this.shaders = [];
    this.prefilter = undefined;
    this.pre = undefined;
    this.framebuffer = undefined;
  }
}
function texture(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
    gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
}
/** WebGL1: Catmull-Rom, edge-aware denoise, bounded sharpening, colour and the split in one pass. */
function singlePassShader(precision: string) {
  return `precision ${precision} float;
    varying vec2 uv;
    uniform sampler2D image; uniform vec2 texel,preTexel,outSize; uniform vec4 region,loupe;
    uniform float strength,denoise,split,compare,bicubic,vibrance,contrast,brightness;
    vec3 pixel(vec2 p){return texture2D(image,clamp(p,texel*.5,vec2(1.)-texel*.5)).rgb;}
    ${GRADE}
    vec3 cubic(vec2 p){
      vec2 pos=p/texel-.5,base=floor(pos),f=pos-base;vec3 sum=vec3(0.);float total=0.;
      for(int j=-1;j<=2;j++){float wy=cr(float(j)-f.y);
        for(int i=-1;i<=2;i++){float w=cr(float(i)-f.x)*wy;
          sum+=pixel((base+vec2(float(i),float(j))+.5)*texel)*w;total+=w;}}
      return clamp(sum/total,0.,1.);}
    vec3 shade(vec2 at){vec2 p=region.xy+at*region.zw;vec3 raw=pixel(p);
      if(compare>.5&&at.x<split)return raw;
      vec3 c=bicubic>.5?cubic(p):raw,n=pixel(p-vec2(0.,texel.y)),s=pixel(p+vec2(0.,texel.y)),e=pixel(p+vec2(texel.x,0.)),w=pixel(p-vec2(texel.x,0.));
      vec3 average=(n+s+e+w)*.25,lo=min(raw,min(min(n,s),min(e,w))),hi=max(raw,max(max(n,s),max(e,w)));
      vec3 range=hi-lo;float spread=max(max(range.r,range.g),range.b);
      vec3 base=mix(c,average,denoise*(1.-smoothstep(.01,.10,spread)));
      return grade(clamp(base+(base-average)*strength,lo,hi));}
    ${LOUPE_MAIN("gl_FragColor")}`;
}
/** WebGL2 pass 1: deblock, edge-aware denoise and deband at source resolution (ports of prefilter.wgsl). */
function prefilterShader(precision: string) {
  return `#version 300 es
    precision ${precision} float; precision highp int;
    in vec2 uv; out vec4 color;
    uniform sampler2D image; uniform ivec2 origin,size; uniform float denoise,deband,deblock;
    vec3 load(ivec2 p){return texelFetch(image,clamp(p,ivec2(0),size-1),0).rgb;}
    float peak(vec3 v){return max(v.r,max(v.g,v.b));}
    float hash(uvec2 p){uint h=p.x*1664525u+p.y*1013904223u+374761393u;
      h=(h^(h>>16u))*2246822519u;h=(h^(h>>13u))*3266489917u;h=h^(h>>16u);return float(h)/4294967295.;}
    vec3 boundary(vec3 p1,vec3 p0,vec3 q0,vec3 q1,float limit){
      vec3 jump=q0-p0;float rise=peak(abs(jump)),sides=max(peak(abs(p1-p0)),peak(abs(q1-q0)));
      float blocky=(1.-smoothstep(limit*.6,limit,rise))*smoothstep(sides*1.5,sides*2.5+.002,rise);
      return clamp((jump*4.+(p1-q1))*.125,vec3(-limit*.5),vec3(limit*.5))*blocky;}
    vec3 cleanBlocks(ivec2 p,vec3 c,float amount){
      vec3 w=load(p+ivec2(-1,0)),e=load(p+ivec2(1,0)),n=load(p+ivec2(0,-1)),s=load(p+ivec2(0,1));
      vec3 ww=load(p+ivec2(-2,0)),ee=load(p+ivec2(2,0)),nn=load(p+ivec2(0,-2)),ss=load(p+ivec2(0,2));
      float limit=mix(.03,.09,amount);
      vec3 x=c-boundary(ww,w,c,e,limit)+boundary(w,c,e,ee,limit);
      x=x-boundary(nn,n,c,s,limit)+boundary(n,c,s,ss,limit);
      vec3 lo=min(c,min(min(n,s),min(e,w))),hi=max(c,max(max(n,s),max(e,w)));
      float edge=smoothstep(.08,.25,peak(hi-lo));
      if(edge>0.){float sigma=mix(.02,.06,amount);vec3 sum=x;float weight=1.;
        for(int dy=-1;dy<=1;dy++)for(int dx=-1;dx<=1;dx++){if(dx==0&&dy==0)continue;
          vec3 q=load(p+ivec2(dx,dy));float k=1.-smoothstep(sigma*.5,sigma,peak(abs(q-c)));sum+=q*k;weight+=k;}
        x=mix(x,sum/weight,edge*amount);}
      return mix(c,x,min(1.,amount*1.5));}
    void main(){
      ivec2 local=ivec2(gl_FragCoord.xy),p=local+origin;uvec2 id=uvec2(local);
      vec3 c=load(p);
      if(deblock>0.)c=cleanBlocks(p,c,deblock);
      if(denoise>0.){vec3 n=load(p+ivec2(0,-1)),s=load(p+ivec2(0,1)),e=load(p+ivec2(1,0)),w=load(p+ivec2(-1,0));
        vec3 lo=min(c,min(min(n,s),min(e,w))),hi=max(c,max(max(n,s),max(e,w)));
        c=mix(c,(n+s+e+w)*.25,denoise*(1.-smoothstep(.01,.10,peak(hi-lo))));}
      if(deband>0.){float radius=mix(4.,16.,deband),threshold=mix(.006,.02,deband);
        float angle=hash(id)*6.2831853,reach=(.5+.5*hash(id.yx+uvec2(17u,5u)))*radius;
        ivec2 o=ivec2(round(vec2(cos(angle),sin(angle))*reach));
        vec3 a=load(p+o),b=load(p-o),d=load(p+ivec2(-o.y,o.x)),f=load(p+ivec2(o.y,-o.x));
        vec3 spread=max(max(abs(a-c),abs(b-c)),max(abs(d-c),abs(f-c)));
        if(all(lessThan(spread,vec3(threshold))))c=(a+b+d+f)*.25;
        float noise=hash(id*3u+uvec2(1u,2u))-hash(id*5u+uvec2(3u,7u));
        c+=vec3(noise*deband*1.5/255.);}
      color=vec4(clamp(c,0.,1.),1.);}`;
}
/**
 * WebGL2 pass 2 (Spatial Detail v2): EASU enlargement when enlarging (`bicubic` is the enlarging flag here), RCAS
 * sharpening, colour, split and loupe. EASU and RCAS are AMD FidelityFX Super Resolution 1.0 (GPUOpen-Effects/
 * FidelityFX-FSR, Copyright (c) 2021 Advanced Micro Devices, Inc., MIT License; see THIRD_PARTY_NOTICES.md), the
 * same ports as scale.wgsl and present.wgsl. WebGL has no intermediate display-size surface here (that would be a
 * third pass), so RCAS reads its four neighbours from the prefiltered picture one source texel away instead of one
 * output pixel away, as the contrast-adaptive sharpen this replaces did.
 */
function presentShader(precision: string) {
  return `#version 300 es
    precision ${precision} float;
    in vec2 uv; out vec4 color;
    uniform sampler2D image,prefiltered; uniform vec2 texel,preTexel,outSize; uniform vec4 region,loupe;
    uniform float strength,denoise,split,compare,bicubic,vibrance,contrast,brightness;
    vec3 raw(vec2 at){vec2 p=region.xy+at*region.zw;return texture(image,clamp(p,texel*.5,vec2(1.)-texel*.5)).rgb;}
    vec3 pre(vec2 p){return texture(prefiltered,clamp(p,preTexel*.5,vec2(1.)-preTexel*.5)).rgb;}
    vec3 ld(ivec2 p){return texelFetch(prefiltered,clamp(p,ivec2(0),textureSize(prefiltered,0)-1),0).rgb;}
    float lum(vec3 c){return c.b*.5+(c.r*.5+c.g);}
    ${GRADE}
    vec3 easuSet(float w,float lA,float lB,float lC,float lD,float lE){
      float dirX=lD-lB,lenX=clamp(abs(dirX)/max(max(abs(lD-lC),abs(lC-lB)),1e-9),0.,1.);lenX*=lenX;
      float dirY=lE-lA,lenY=clamp(abs(dirY)/max(max(abs(lE-lC),abs(lC-lA)),1e-9),0.,1.);lenY*=lenY;
      return vec3(dirX*w,dirY*w,(lenX+lenY)*w);}
    vec4 easuTap(vec2 off,vec2 dir,vec2 len,float lob,float clp,vec3 c){
      vec2 v=vec2(off.x*dir.x+off.y*dir.y,off.x*-dir.y+off.y*dir.x)*len;
      float d2=min(dot(v,v),clp),wB=.4*d2-1.,wA=lob*d2-1.;wB*=wB;wA*=wA;wB=1.5625*wB-.5625;
      float w=wB*wA;return vec4(c*w,w);}
    vec3 easu(vec2 at){
      vec2 pos=at/preTexel-.5,fp=floor(pos),pp=pos-fp;ivec2 o=ivec2(fp);
      vec3 b=ld(o+ivec2(0,-1)),c=ld(o+ivec2(1,-1)),e=ld(o+ivec2(-1,0)),f=ld(o),g=ld(o+ivec2(1,0)),h=ld(o+ivec2(2,0));
      vec3 i=ld(o+ivec2(-1,1)),j=ld(o+ivec2(0,1)),k=ld(o+ivec2(1,1)),l=ld(o+ivec2(2,1)),n=ld(o+ivec2(0,2)),q=ld(o+ivec2(1,2));
      float bL=lum(b),cL=lum(c),eL=lum(e),fL=lum(f),gL=lum(g),hL=lum(h),iL=lum(i),jL=lum(j),kL=lum(k),lL=lum(l),nL=lum(n),qL=lum(q);
      vec3 acc=easuSet((1.-pp.x)*(1.-pp.y),bL,eL,fL,gL,jL);
      acc+=easuSet(pp.x*(1.-pp.y),cL,fL,gL,hL,kL);
      acc+=easuSet((1.-pp.x)*pp.y,fL,iL,jL,kL,nL);
      acc+=easuSet(pp.x*pp.y,gL,jL,kL,lL,qL);
      vec2 dir=acc.xy;float len=acc.z,dirSq=dot(dir,dir),rsq=inversesqrt(max(dirSq,1e-12));
      if(dirSq<1./32768.){rsq=1.;dir.x=1.;}
      dir*=rsq;len*=.5;len*=len;
      float stretch=dot(dir,dir)/max(abs(dir.x),abs(dir.y));
      vec2 len2=vec2(1.+(stretch-1.)*len,1.-.5*len);
      float lob=.5+((.25-.04)-.5)*len,clp=1./lob;
      vec3 lo=min(min(f,g),min(j,k)),hi=max(max(f,g),max(j,k));
      vec4 sum=easuTap(vec2(0.,-1.)-pp,dir,len2,lob,clp,b);
      sum+=easuTap(vec2(1.,-1.)-pp,dir,len2,lob,clp,c);sum+=easuTap(vec2(-1.,1.)-pp,dir,len2,lob,clp,i);
      sum+=easuTap(vec2(0.,1.)-pp,dir,len2,lob,clp,j);sum+=easuTap(vec2(0.,0.)-pp,dir,len2,lob,clp,f);
      sum+=easuTap(vec2(-1.,0.)-pp,dir,len2,lob,clp,e);sum+=easuTap(vec2(1.,1.)-pp,dir,len2,lob,clp,k);
      sum+=easuTap(vec2(2.,1.)-pp,dir,len2,lob,clp,l);sum+=easuTap(vec2(2.,0.)-pp,dir,len2,lob,clp,h);
      sum+=easuTap(vec2(1.,0.)-pp,dir,len2,lob,clp,g);sum+=easuTap(vec2(1.,2.)-pp,dir,len2,lob,clp,q);
      sum+=easuTap(vec2(0.,2.)-pp,dir,len2,lob,clp,n);
      return min(hi,max(lo,sum.rgb/sum.w));}
    vec3 shade(vec2 at){
      if(compare>.5&&at.x<split)return raw(at);
      vec3 e=bicubic>.5?easu(at):pre(at);
      if(strength<=0.)return grade(e);
      // RCAS with its noise removal and the noise floor, as in present.wgsl.
      vec3 b=pre(at-vec2(0.,preTexel.y)),h=pre(at+vec2(0.,preTexel.y)),f=pre(at+vec2(preTexel.x,0.)),d=pre(at-vec2(preTexel.x,0.));
      vec3 mn4=min(min(b,d),min(f,h)),mx4=max(max(b,d),max(f,h));
      vec3 hitMin=min(mn4,e)/(4.*max(mx4,vec3(1e-4))),hitMax=(1.-max(mx4,e))/min(4.*mn4-4.,vec3(-1e-4)),lobes=max(-hitMin,hitMax);
      // Gain k = 6·s^1.4, lobe cap 6/28 = 0.2142857 (see present.wgsl).
      float k=6.*pow(clamp(strength,1e-4,1.),1.4),amount=k/(1.+k)*(7./6.);
      float lobe=max(-.2142857,min(max(lobes.r,max(lobes.g,lobes.b)),0.))*amount;
      float bL=lum(b),dL=lum(d),eL=lum(e),fL=lum(f),hL=lum(h);
      float nz=.25*(bL+dL+fL+hL)-eL,range=max(max(max(bL,dL),max(eL,fL)),hL)-min(min(min(bL,dL),min(eL,fL)),hL);
      nz=clamp(abs(nz)/max(range,1e-4),0.,1.);
      lobe*=(1.-.5*nz)*smoothstep(.011,.04,range);
      return grade(clamp((lobe*(b+d+f+h)+e)/(4.*lobe+1.),0.,1.));}
    ${LOUPE_MAIN("color")}`;
}
