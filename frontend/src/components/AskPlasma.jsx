import React, { useEffect, useRef, useState } from 'react';
import * as T from 'three';
import { fragmentShader } from './askPlasmaShader';
import { neural } from './askPlasmaNeural';

// Visual-only port of ask-build.cjs + v7.js. No preview server, sensors,
// microphone, speech recognition, camera, desktop bridge or model calls.
const shader = fragmentShader
  .replace('varying vec2 uvScreen;', 'varying vec2 uvScreen; uniform float cornerRadius;')
  .replace('abs(x)-.875', 'abs(x)-(.925-cornerRadius)')
  .replace('smoothstep(.015,.05,length(edge))', 'smoothstep(cornerRadius-.035,cornerRadius,length(edge))')
  .replace('uniform vec3 motion;', 'uniform vec3 motion; uniform float weights[8],clock,travel,tapTime;')
  .replace('vec3 h=plasmaExtent', `
    float tap=mod(tapTime,3.35);
    float knock=exp(-pow(abs(tap-.25)*13.,2.))+.83*exp(-pow(abs(tap-.61)*13.,2.));
    float syllable=mix(pow(.5+.5*sin(clock*14.+1.6*sin(clock*4.)),2.)*smoothstep(-.7,.1,sin(clock*3.3)),audioLevel,micMix);
    float breathSlow=sin(clock*1.0472);
    pulse+=weights[0]*breathSlow*.32+weights[4]*knock*.94+weights[5]*(syllable*.9-.11);
    vec3 h=plasmaExtent`)
  .replace('vec2 hit=box', `
    h*=1.+.043*weights[0]*breathSlow-.1*weights[4]*knock;
    h.y*=1.+weights[5]*(.21*syllable-.05);
    h.xz*=1.+weights[5]*(.105*syllable-.025);
    vec2 hit=box`)
  .replace('float radius=length(x);', `
    float radius=length(x);
    vec2 uv=vec2(dot(x,viewSide),dot(x,viewUp));
    float radial=length(uv);
    float inbound=sin(radial*13.+clock*5.2);
    float outbound=sin(radial*10.-clock*12.);
    float lane=tanh(5.*sin(uv.y*8.));
    float pass=cos(6.*uv.x-sign(lane)*clock*6.);
    x*=1.+weights[1]*.125*inbound+weights[4]*knock*.18-weights[5]*(.16*syllable*outbound+.19*syllable);
    x+=viewUp*.055*weights[0]*breathSlow;
    x-=viewSide*weights[3]*.46*sin(clock*3.8)*lane;`)
  .replace('float alpha=1.', `
    density*=1.+weights[1]*.69*inbound+weights[5]*.73*syllable*outbound+weights[3]*(.37*pass-.72*(1.-abs(lane)));
    float alpha=1.`);

const speeds = [.13,.45,1,.52,0,.45,.033,1.45];
const states = { ready:0, listening:1, thinking:2, speaking:5, idle:6 };

export default function AskPlasma({ active, phase, audioLevel, children }) {
  const host = useRef(null);
  const canvas = useRef(null);
  const input = useRef({ active, phase, audioLevel });
  input.current = { active, phase, audioLevel };
  const redraw = useRef(null);
  useEffect(() => { redraw.current?.(); }, [phase]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!active) return;
    const target = canvas.current, area = host.current;
    let renderer, scene, lattice, observer, media, failed = false, reportedReady = false;
    let dispose = () => {};
    const unavailable = () => { failed = true; setReady(false); renderer?.setAnimationLoop(null); };
    const onLost = event => { event.preventDefault(); unavailable(); };
    try {
      renderer = new T.WebGLRenderer({ canvas: target, alpha: false, antialias: false });
      renderer.debug.onShaderError = unavailable;
      target.addEventListener('webglcontextlost', onLost);
      scene = new T.Scene();
      const camera = new T.Camera();
      let seed = 1789;
      lattice = new T.Data3DTexture(Uint8Array.from({length:32**3*4}, () => {
        seed = (Math.imul(seed,1664525)+1013904223)>>>0; return seed>>>24;
      }),32,32,32);
      lattice.format = T.RGBAFormat;
      lattice.minFilter = lattice.magFilter = T.LinearFilter;
      lattice.wrapS = lattice.wrapT = lattice.wrapR = T.RepeatWrapping;
      lattice.needsUpdate = true;
      const eye = new T.Vector3(3.45,2.26,3.02);
      const forward = eye.clone().normalize().negate();
      const side = forward.clone().cross(new T.Vector3(0,1,0)).normalize();
      // Begin as a rounded plasma volume, then converge on the Ask cuboid.
      // Keep the same mesh and clock through navigation and voice changes.
      const u = { cornerRadius:.62, faceHeight:0, audioLevel:0, micMix:1,
        cursor:new T.Vector2(),origin:new T.Vector2(),age:10,force:0,
        drive:.5,shadow:1,baseY:-1.3,field:lattice,eyePosition:eye,
        viewForward:forward,viewSide:side,viewUp:side.clone().cross(forward),
        plasmaCenter:new T.Vector3(),plasmaExtent:new T.Vector3(.79,.84,.79),
        motion:new T.Vector3(),time:5.1,aspect:1,fieldOfView:.343,charge:.7,
        plasmaTurn:0,weights:new Float32Array([0,0,0,0,0,0,1,0]),clock:0,travel:0,tapTime:0 };
      const uniforms = Object.fromEntries(Object.entries(u).map(([k,value])=>[k,{value}]));
      const mesh = new T.Mesh(new T.PlaneGeometry(2,2), new T.ShaderMaterial({
        uniforms, fragmentShader:shader,
        vertexShader:'varying vec2 uvScreen;void main(){uvScreen=uv;gl_Position=vec4(position,1.);}'
      }));
      mesh.frustumCulled = false;
      scene.add(mesh);
      const nodes = neural(scene, renderer, uniforms, shader);
      media = window.matchMedia('(prefers-reduced-motion: reduce)');
      const draw = dt => {
        if (failed) return;
        const current = input.current;
        const index = states[current.phase] ?? 6;
        const weights = u.weights;
        const blend = media.matches ? 1 : 1-Math.exp(-dt*3.5);
        let speed = 0;
        for(let i=0;i<8;i++){weights[i]=T.MathUtils.lerp(weights[i],Number(i===index),blend);speed+=speeds[i]*weights[i];}
        uniforms.audioLevel.value = Math.max(0, Math.min(1, Number(current.audioLevel)||0));
        const drive = uniforms.drive.value = .5 + .32*uniforms.audioLevel.value;
        const flow = dt*(.36+1.28*drive+.45*uniforms.audioLevel.value);
        uniforms.charge.value=.43+.54*drive-.23*weights[6];
        uniforms.time.value+=flow*speed;
        uniforms.clock.value+=flow;
        uniforms.tapTime.value+=flow;
        u.motion.y=weights[2];
        uniforms.plasmaTurn.value=.064*Math.sin(uniforms.time.value*.81);
        const radius = index === 0 ? .62 : index === 1 ? .24 : index === 2 ? .19 : index === 5 ? .29 : .46;
        uniforms.cornerRadius.value=T.MathUtils.lerp(uniforms.cornerRadius.value,radius,blend);
        nodes(dt);
        renderer.render(scene,camera);
        if(!failed && !reportedReady) { reportedReady = true; setReady(true); }
      };
      let last = 0;
      const frame = ms => {
        if (document.hidden || (last && ms-last < (input.current.phase==='ready'?40:25))) return;
        const dt=last ? Math.min(.1,(ms-last)/1000):0; last=ms; draw(dt); };
      const resize = () => {
        const w=area.clientWidth,h=area.clientHeight;
        if(!w||!h||failed)return;
        // Bound fill cost; the prototype's original raymarch uses many samples.
        renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5,Math.sqrt(560000/(w*h))));
        renderer.setSize(w,h,false);
        uniforms.aspect.value=w/h;
        uniforms.fieldOfView.value=.343*Math.max(1,w/h);
        draw(0);
      };
      const motion = () => { last=0; renderer.setAnimationLoop(media.matches ? null : frame); if(media.matches) draw(0); };
      observer = new ResizeObserver(resize); observer.observe(area);
      media.addEventListener('change',motion);
      dispose = () => { media.removeEventListener('change',motion); };
      redraw.current = () => { if (media.matches) draw(0); };
      resize(); motion();
    } catch { unavailable(); }
    return () => {
      redraw.current = null;
      target.removeEventListener('webglcontextlost',onLost);
      observer?.disconnect(); dispose();
      renderer?.setAnimationLoop(null);
      scene?.traverse(object => { object.geometry?.dispose(); object.material?.dispose(); });
      lattice?.dispose(); renderer?.dispose();
      setReady(false);
    };
  }, [active]);

  return (
    <div ref={host} className={'cq-ask-visual'+(active && ready?' cq-ask-active':'')} aria-hidden="true">
      <div className="cq-ask-wave">{children}</div>
      <canvas ref={canvas} className="cq-ask-plasma" />
      <style>{`
        .cq-ask-visual,.cq-ask-wave,.cq-ask-plasma{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
        .cq-ask-wave,.cq-ask-plasma{transition:opacity .85s ease,transform 1.1s cubic-bezier(.16,1,.3,1)}
        .cq-ask-plasma{opacity:0;transform:scale(.68);object-fit:contain}
        .cq-ask-active .cq-ask-wave{opacity:0;transform:scale(.76)}
        .cq-ask-active .cq-ask-plasma{opacity:1;transform:scale(1)}
        @media(prefers-reduced-motion:reduce){.cq-ask-wave,.cq-ask-plasma{transition:none;transform:none}}
      `}</style>
    </div>
  );
}
