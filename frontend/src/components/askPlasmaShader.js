export const fragmentShader=`
 varying vec2 uvScreen;
 uniform vec2 cursor,origin; uniform float audioLevel,micMix,age,force;
 vec2 pull; float localGlow,ripple;
 uniform float faceHeight,shadow,baseY,drive; uniform float time,charge,aspect,fieldOfView,plasmaTurn;
 uniform vec3 eyePosition,viewForward,viewSide,viewUp,plasmaCenter,plasmaExtent;
  vec2 box(vec3 p,vec3 d,vec3 halfExtent){
    vec3 dSafe=mix(d,vec3(.00001),lessThan(abs(d),vec3(.00001)));
    vec3 a=(-halfExtent-p)/dSafe,b=(halfExtent-p)/dSafe;
    vec3 lo=min(a,b),hi=max(a,b);
    return vec2(max(max(lo.x,lo.y),lo.z),min(min(hi.x,hi.y),hi.z));
  }
 uniform highp sampler3D field;
 uniform vec3 motion;


 vec4 noiseAt(vec3 p){
   vec3 f=fract(p);
   return texture(field,(floor(p)+f*f*(3.-2.*f)+.5)/32.)-.5;
 }
  // Turbulent fuel rising from the sides and upper surface.
  vec3 flames(vec3 p,vec3 ray,float stopAt){
    vec2 bounds=box(p-vec3(0.,.83,0.),ray,vec3(1.36,1.7,1.36));
    float end=min(bounds.y,stopAt);
    vec3 glow=vec3(0.);
    float start=bounds.x+.006;float visibility=1.;
    for(int i=0;i<340;i++){
      float d=start+float(i)*.013;
      if(d>end)break;
      vec3 q=p+ray*d;
      float y=max(0.,q.y-.75);
      float lift=clock*1.48;
      vec3 uv=q*vec3(2.7,1.24,2.7)-vec3(0.,lift,0.);
      vec3 curl=noiseAt(uv+vec3(.17*clock,0.,0.)).xyz;
      q.xz+=curl.xz*(.18+.42*y)+y*.11*sin(4.*q.y-3.*clock);
      float side=max(abs(q.x),abs(q.z));
      float plume=max(0.,side-.65+.21*y);
      float fuel=1.-smoothstep(.02,.51,plume);
      vec3 ribbon=noiseAt(q*vec3(5.1,1.52,5.1)+curl*1.32-vec3(0.,lift*1.47,0.)).xyz;
      float lace=noiseAt(uv*4.+ribbon*1.6).y;
      float heat=fuel*.78+.78*ribbon.x+.42*curl.z+.27*lace-.43-.48*y+.08*audioLevel;
      float fade=smoothstep(-.76,.4,q.y)*(1.-smoothstep(1.95,2.45,q.y));
      float flame=smoothstep(.14,.52,heat)*fade;
      float filament=exp(-abs(heat-.19)*51.)*fade*fuel;
      float thread=exp(-abs(ribbon.y+.13*lace)*48.)*flame;
      glow+=visibility*(vec3(.36,.024,1.34)*flame*.038+vec3(.95,.08,1.1)*filament*.135+vec3(.9,.55,1.)*thread*.48+
            vec3(1.,.56,1.)*pow(flame,4.)*.14);
      visibility*=exp(-.095*flame);
    }
    return glow*vec3(.68,.49,.92)*(1.-smoothstep(.76,.995,uvScreen.y*2.-1.));
  }
  vec4 plasma(vec3 eye,vec3 ray,float limit){
    vec3 p=eye-plasmaCenter;
    float turn=plasmaTurn;
    mat2 r=mat2(cos(turn),sin(turn),-sin(turn),cos(turn));
    p.xz=r*p.xz;
    ray.xz=r*ray.xz;
    // Slow breath, double beat, then an uneven syllable envelope.
    float breath=sin(time*2.65);
    float focus=pow(.5+.5*cos(time*6.2),6.)+.64*pow(.5+.5*cos(time*6.2-1.74),6.);
    float voice=(.5+.5*sin(time*15.+.85*sin(time*5.1)))*(.68+.32*sin(time*4.7));
    float pulse=dot(motion,vec3(.32*breath,.62*focus-.11,1.05*voice-.27));
    vec3 h=plasmaExtent*(1.+.061*pulse);
    vec2 hit=box(p,ray,h);
    float begin=max(hit.x,0.),end=min(hit.y,limit);
    vec3 fire=vec3(0.);
    if(weights[7]>.001)fire=weights[7]*flames(p,ray,end>begin?begin+.055:limit);
    if(end<=begin)return vec4(fire,0.);

    // Slow, irregular blooms confined to filament ridges in the moving volume.
    float flare=pow(.5+.5*sin(clock*1.16+.77*sin(clock*.73)),5.);
    float stepSize=.0068;
    float offset=.5;
    float t=time*.16;
    vec3 sum=vec3(0.);
    float trans=1.;
    vec3 threads=vec3(0.);
    vec2 prev=vec2(0.);
    for(int i=0;i<530;i++){
      float sampleAt=begin+(float(i)+offset)*stepSize;
      if(sampleAt>=end || trans<.005) break;
      vec3 x=(p+ray*sampleAt)*.925/h;
     // Soft face lighting computed in volume space before flow distortion.
     vec3 weightsXYZ=pow(abs(x),vec3(12.));
     vec3 normal=normalize(sign(x)*weightsXYZ+vec3(.000001));
     float key=dot(normal,normalize(vec3(-.44,.85,.39)));
     float depth=sampleAt-begin;
     vec3 light=mix(vec3(.59,.47,.86),vec3(1.16,1.1,1.06),smoothstep(-.65,.94,key));
     light*=.68+.32*exp(-depth*3.5);
     vec3 edge=max(abs(x)-.875,0.);
     float mask=1.-smoothstep(.015,.05,length(edge));
     x+=.91*(pull.x*viewSide+pull.y*viewUp);
     x*=1.+.105*ripple-.10*audioLevel;
     x.y+=.064*audioLevel*sin(10.*x.y-clock*10.);
     float radius=length(x);
     // Inward listening waves, twisting currents, and rising speech bands.
     float intake=motion.x*sin(7.*radius+time*3.3);
     float swirl=motion.y*.55*sin(time*2.15+2.4*x.y);
     float wave=motion.z*sin(8.*x.y-time*8.5);
     x*=1.+.052*intake;
     x.xz=mat2(cos(swirl),sin(swirl),-sin(swirl),cos(swirl))*x.xz;
     x.y+=.055*wave-.095*motion.z*voice;
     x.y-=weights[7]*(.1*sin(5.*x.y-clock*6.)+.14*sin(clock*3.+x.x*5.));
     vec3 warp=noiseAt(x*1.65+vec3(t,-t*.75,.35*t)).xyz;
     vec4 v=noiseAt(x*5.25+warp*(.65+.46*drive)+vec3(-.38*t,-t,t*.43)+7.);
     vec3 fine=noiseAt(x*12.5+v.xyz*.78+warp*1.6+vec3(-t,.6*t,t)).xyz;
     v.xy+=fine.xy*(.046+.078*drive);
     float dist=dot(v.xy,v.xy);
     // Integrate narrow folds across each ray segment, including zero crossings.
     vec2 fold=v.xy+vec2(.092*fine.z,.13*fine.x-.07*warp.z);
     if(i==0)prev=fold;
     vec2 delta=fold-prev;
     vec2 span=max(abs(delta),vec2(.0002));
     vec2 center=(fold+prev)*.5;
     vec2 lo=(center-.5*span)*75., hi=(center+.5*span)*75.;
     vec2 ridge=(hi*inversesqrt(1.+hi*hi)-lo*inversesqrt(1.+lo*lo))/(75.*span);
     prev=fold;
     float filament=dot(ridge,exp(-abs(v.yx)*4.));
     float crest=smoothstep(-.19,.35,fine.z+warp.y*.46+.14*sin(clock*2.4-6.*x.y));
     float density=(.133+exp(-dist*68.)+.31*filament)*(.45+.63*v.z)*mask;
     vec3 tint=mix(vec3(.20,.39,1.),vec3(.98,.20,.94),smoothstep(-.32,.35,v.w+warp.z*.52));
     if(i==6){
       // Fine streams travel along the warped outer folds of the same volume.
       vec3 detail=noiseAt(x*22.+fine*1.65+v.xyz*2.+warp*3.-vec3(t,t*2.,0.)).xyz;
       float strand=fold.x+.38*fold.y+.052*detail.x;
       float vein=abs(strand);
       float thread=abs(strand-.048-.038*fine.y);
       float strands=exp(-vein*145.)+.49*exp(-thread*210.)+.24*exp(-abs(strand+.039)*196.);
       float flow=exp(-vein*19.);
       float gate=(.15+.68*crest)*(.43+.44*v.z)*mask;
       threads=light*gate*(tint*(.61*flow+.17*exp(-abs(fold.y)*28.))+
          mix(vec3(.54,.62,1.),vec3(1.,.52,.91),detail.y+.5)*strands*(1.35+flare));
     }
     float alpha=1.-exp(-density*stepSize*46.);
     sum+=trans*alpha*light*tint*(.15+1.12*density+.25*filament);
     sum+=trans*alpha*filament*(.18+.71*crest)*vec3(.65,.55,.9);
     trans*=1.-alpha;
   }


    vec3 energy=sum*sum*vec3(2.1,1.42,3.3)*(1.+charge)*(1.+pulse);
    energy+=threads;
    energy*=1.+.82*localGlow+.4*ripple+.38*audioLevel;
    return vec4(energy+fire,1.);
  }
  void main(){
    vec2 q=(uvScreen-.5)*2.;q.y-=.085;
    // Offset just the camera ray so the floor stays fixed.
    vec2 scale=vec2(1.,1./aspect)*fieldOfView*length(eyePosition);
    vec2 delta=(uvScreen*2.-1.-cursor)*scale;
    float distanceToTap=length((uvScreen*2.-1.-origin)*scale);
    ripple=sin(15.*distanceToTap-24.*age)*exp(-9.*pow(abs(distanceToTap-1.62*age),2.)-age*1.55);
    localGlow=force*exp(-dot(delta,delta)*3.7);
    pull=delta*localGlow;
    float lift=sin(clock*1.19)*(1.-.61*weights[6]);
    float tap=mod(tapTime,3.35);
    float knock=exp(-pow(abs(tap-.25)*13.,2.))+.83*exp(-pow(abs(tap-.61)*13.,2.));
    float speech=pow(.5+.5*sin(clock*14.+1.6*sin(clock*4.)),2.)*smoothstep(-.7,.1,sin(clock*3.3));
    speech=mix(speech,audioLevel,micMix);
    float breath=sin(clock*1.0472);
    float twist=sin(time*2.15);
    float sweep=sin(clock*3.8);
    float incoming=sin(clock*5.2);
    float activity=weights[0]*.45*breath-weights[1]*.58*incoming+
      weights[2]*.48*twist+weights[3]*.36*sweep+weights[4]*knock+weights[5]*speech;
    float nearCube=force*exp(-.77*dot(cursor*scale,cursor*scale));
    activity+=.48*audioLevel+.32*nearCube;
    float height=faceHeight+.048*audioLevel+(.071+.064*drive)*lift+.023*weights[0]*breath+.014*weights[2]*twist+.018*weights[4]*knock;
    vec2 plane=vec2(q.x,q.y/aspect)*fieldOfView*length(eyePosition);
    vec3 ray=normalize(viewForward*length(eyePosition)+plane.x*viewSide+(plane.y-height)*viewUp);
    vec2 floorUV=plane-vec2(0.,baseY);
    float drift=nearCube*cursor.x*.54+.095*weights[3]*sweep+.054*weights[2]*twist;
    floorUV.x-=drift;
    float spread=1.+faceHeight*.28+(.09+.11*drive)*lift+.16*activity;
    vec2 halo=floorUV*vec2(.8/spread,3.65);
    float ground=exp(-dot(halo,halo));
    vec2 footprint=floorUV*vec2(1.42/spread,9.6/(1.+.22*lift+.11*activity));
    float shade=exp(-dot(footprint,footprint));
    vec2 glowCenter=plane-vec2(0.,faceHeight);
    float aura=exp(-1.03*dot(glowCenter,glowCenter))*smoothstep(0.,.27,1.-abs(q.y+.085));
    vec3 bg=vec3(.00034,.00032,.00072)+aura*vec3(.011,.0037,.034)*(1.+.14*activity);
    float spill=(1.+.53*activity-.19*lift)*(1.+.22*weights[1]*sin(abs(floorUV.x)*13.+clock*5.2));
    spill*=1.+weights[7]*(3.+sin(clock*6.));
    bg+=shadow*ground*spill*vec3(.005,.002,.014);
    bg*=1.-shadow*clamp(.88-.21*faceHeight-.115*lift+.065*activity,.62,.998)*shade;
    vec3 c=bg+plasma(eyePosition,ray,40.).rgb;
    c=1.-exp(-c*1.61);
    gl_FragColor=vec4(pow(max(c,vec3(0.)),vec3(1./2.2)),1.);
  }`;
