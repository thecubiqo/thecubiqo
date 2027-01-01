import * as T from 'three'
// Paths are in the plasma's local coordinates. Each pair meets at the midpoint.
export function neural(scene,renderer,u,shader){
 const paths=[
 [[-.63,.66,.41],[.06,.75,.49],[.48,.58,.43],[.72,.26,.25],[.74,-.18,.04],[.69,-.51,-.23],[.51,-.7,-.46]],
 [[.25,.75,-.55],[.24,.76,-.05],[.03,.69,.44],[-.15,.32,.73],[-.29,-.08,.76],[-.28,-.46,.69],[-.05,-.74,.56]],
 [[-.64,-.21,.56],[-.32,-.24,.75],[.24,-.37,.74],[.55,-.27,.55],[.74,-.06,.14],[.72,.05,-.23],[.59,.25,-.59]],
 [[-.71,.27,-.07],[-.54,.36,-.48],[-.11,.52,-.7],[.41,.49,-.62],[.56,.13,-.42],[.32,-.49,-.16],[-.27,-.73,.12]]
 ].map(points=>new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p))))
 const uniforms={...u,px:{value:1},phase:{value:0},visibility:{value:1}}
 const vertex=`
 uniform float weights[8],clock,drive,aspect,fieldOfView,faceHeight,plasmaTurn,time,audioLevel,tapTime,micMix,px,phase,visibility;
 uniform vec3 viewForward,viewSide,viewUp;
 attribute vec3 meta;
 varying float strength;
 varying vec3 tint;
 void main(){
 ${shader.slice(shader.indexOf('float lift=sin(clock'),shader.indexOf('vec2 plane=')).replace(/float nearCube=.*?;/,'float nearCube=0.;')}
 vec3 pos=position;
 pos+=.033*sin(pos.yzx*5.+clock*.65+meta.x)*cos(pos.zxy*3.+meta.x);
 pos.y+=.06*weights[2]*sin(4.*pos.x+clock*2.);
 pos*=1.+.04*breath*weights[0]-.06*knock*weights[4];
 pos.y*=1.+weights[5]*(.21*speech-.05);
 float c=cos(plasmaTurn),s=sin(plasmaTurn);
 pos.xz=mat2(c,-s,s,c)*pos.xz;
 vec3 v=pos-eyePosition;
 float depth=dot(v,viewForward);
 vec2 screen=vec2(dot(v,viewSide),dot(v,viewUp))/depth;
 screen.y+=height/length(eyePosition);
 gl_Position=vec4(screen*vec2(1.,aspect)/fieldOfView+vec2(0.,.085),0.,1.);
 float front=smoothstep(-.52,.63,-dot(pos,viewForward));
 float gate=.5+.5*sin(clock*1.23+meta.x*2.9+meta.y*3.);
 float idle=.25+.75*gate*gate;
 float beat=.82*weights[0]+weights[1]*(.78+.35*incoming)+weights[2]*(1.+.26*twist)
 +weights[3]*(.45+1.1*pow(.5+.5*cos(clock*8.-meta.x*1.57),4.))
 +weights[4]*(.26+1.9*knock)+weights[5]*(.38+1.6*speech)+weights[6]*idle
 +weights[7]*(1.2+.48*sin(clock*7.+meta.x));
 strength=visibility*meta.z*(.12+.88*front)*beat;
 tint=meta.x<.5?vec3(1.,.48,.26):meta.x<1.5?vec3(.21,.76,1.):vec3(1.,.69,.54);
 gl_PointSize=clamp(px*1.55/(fieldOfView*depth),9.,64.);
 }`
 // Use a distinct uniform for the ray camera, independent of Three's camera.
 const material=(frag,points)=>new T.ShaderMaterial({uniforms,vertexShader:vertex.replace('uniform vec3 viewForward','uniform vec3 eyePosition,viewForward'),fragmentShader:'varying float strength; varying vec3 tint;void main(){'+frag+'}',transparent:true,depthWrite:false,depthTest:false,blending:points?T.NormalBlending:T.AdditiveBlending})
 const lineMat=material('gl_FragColor=vec4(tint,.34*strength);',false)
 const dotMat=material('float d=length(gl_PointCoord-.5);float a=(1.-smoothstep(.064,.113,d))*min(1.,strength*2.8)+.66*strength*exp(-d*d*34.);gl_FragColor=vec4(mix(vec3(1.,.51,.08),vec3(1.,.87,.39),1.-smoothstep(.04,.16,d)),min(a,1.));',true)
 function add(obj,order){obj.frustumCulled=false;obj.renderOrder=order;scene.add(obj)}
 const dots=new T.BufferGeometry(),pos=new T.BufferAttribute(new Float32Array(24),3),meta=pos.clone()
 dots.setAttribute('position',pos);dots.setAttribute('meta',meta)
 paths.forEach((curve,i)=>{
 const pts=curve.getPoints(160),geo=new T.BufferGeometry().setFromPoints(pts)
 geo.setAttribute('meta',new T.Float32BufferAttribute(pts.flatMap((p,j)=>[i,j/160,Math.min(1,j/15,(160-j)/15)]),3))
 add(new T.Line(geo,lineMat),1)
 })
 add(new T.Points(dots,dotMat),2)
 const phase=paths.map((_,i)=>.18+.21*i),point=new T.Vector3()
 return dt=>{
 const w=u.weights.value
 uniforms.visibility.value=1
 uniforms.px.value=renderer.domElement.width*.029
 paths.forEach((curve,i)=>{
 const rate=.14*w[0]-.58*w[1]+(.35+.055*i)*w[2]+.86*w[3]+.64*w[5]+.052*w[6]+1.16*w[7]
 phase[i]=(phase[i]+dt*rate*(1+.35*u.audioLevel.value)+1)%1
 for(let j=0;j<2;j++){
 const x=phase[i],f=j?.5+x*.5:.5-x*.5,k=2*i+j
 curve.getPoint(f,point);pos.setXYZ(k,point.x,point.y,point.z)
 meta.setXYZ(k,i,f,Math.max(w[4],Math.min(1,x*12,(1-x)*12)))
 }
 })
 pos.needsUpdate=meta.needsUpdate=true
 }
}
