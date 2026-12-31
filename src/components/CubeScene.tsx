'use client';

import { Canvas, useFrame } from '@react-three/fiber';
import { Float, MeshTransmissionMaterial, OrbitControls } from '@react-three/drei';
import { useRef } from 'react';
import type { Mesh } from 'three';

function Prism() {
  const mesh = useRef<Mesh>(null);

  useFrame((_, delta) => {
    if (!mesh.current) return;
    mesh.current.rotation.x += delta * 0.18;
    mesh.current.rotation.y += delta * 0.34;
  });

  return (
    <Float speed={1.2} rotationIntensity={0.35} floatIntensity={0.8}>
      <mesh ref={mesh} rotation={[0.2, 0.35, 0]}>
        <boxGeometry args={[1.9, 1.9, 1.9]} />
        <MeshTransmissionMaterial
          backside
          samples={4}
          thickness={0.28}
          chromaticAberration={0.08}
          anisotropy={0.25}
          distortion={0.08}
          distortionScale={0.18}
          temporalDistortion={0.12}
          transmission={0.92}
          roughness={0.12}
          color="#8b5cf6"
          emissive="#24135f"
          emissiveIntensity={0.28}
        />
      </mesh>
    </Float>
  );
}

export default function CubeScene() {
  return (
    <Canvas camera={{ position: [0, 0, 5.6], fov: 32 }} dpr={[1, 2]} gl={{ antialias: true, alpha: true }}>
      <ambientLight intensity={1.4} />
      <pointLight position={[3, 3, 4]} intensity={8} color="#7c3aed" />
      <pointLight position={[-3, -1, 3]} intensity={7} color="#06b6d4" />
      <pointLight position={[0, -3, -2]} intensity={5} color="#ec4899" />
      <Prism />
      <OrbitControls enableZoom={false} enablePan={false} autoRotate autoRotateSpeed={0.55} />
    </Canvas>
  );
}
