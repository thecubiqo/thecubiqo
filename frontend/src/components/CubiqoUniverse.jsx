'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
import './universe.css';

const Plasma = dynamic(() => import('./AskPlasma'), { ssr: false });
const calm = { phase:'ready', audio:0, scale:1, light:false, engaged:false };

export function Brand({home=false}) {
  return <Link aria-label={home ? 'CubiQo home' : 'CubiQo app'} href={home ? '/' : '/app'} className="cq-brand">
    <svg width="34" height="36" viewBox="0 0 36 38" fill="none" aria-hidden="true">
      <path d="M18 2 33 10.5V27L18 36 3 27V10.5Z M3 10.5 18 19 33 10.5 M18 19V36" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
      <path d="M18 6 26 10.5 18 15 10 10.5Z" fill="#c7adff"/><circle cx="18" cy="19" r="3" fill="#ffcb7b"/>
    </svg>CubiQo
  </Link>;
}

export default function CubiqoUniverse({children}) {
  const path=usePathname();
  const app=path==='/app';
  const [mode,setMode]=useState(calm);
  const root=useRef(null);
  useEffect(()=>{
    const receive=e=>setMode(e.detail);
    window.addEventListener('cubiqo:phase',receive);
    return ()=>window.removeEventListener('cubiqo:phase',receive);
  },[]);
  useEffect(()=>{ if (!app) setMode(calm); root.current?.scrollTo(0,0); },[path,app]);
  if (!app && path!=='/') return children;
  const current=app ? mode : calm;
  return <div ref={root} className={'cq-space '+(app?'cq-room':'cq-intro')+(current.light?' cq-day':'')+(current.engaged?' cq-engaged':'')} data-phase={current.phase}>
    <div className="cq-stars" aria-hidden="true"/>
    <div className="cq-position" aria-hidden="true">
      <div className="cq-orbits"><i/><i/><i/></div>
      <div className="cq-volume" style={{'--zoom':current.scale}}>
        <Plasma active phase={current.phase} audioLevel={current.audio}>
          <div className="cq-gem"/>
        </Plasma>
      </div>
    </div>
    {children}
  </div>;
}
