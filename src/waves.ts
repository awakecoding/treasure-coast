import { ISLANDS } from './simulation';

const WAVES = [
  { x: .13, z: .22, speed: 1.58, amplitude: .50, phase: .7, sharpness: .23 },
  { x: -.29, z: .16, speed: 1.80, amplitude: .24, phase: 2.1, sharpness: .18 },
  { x: .38, z: .47, speed: 2.43, amplitude: .13, phase: 4.2, sharpness: .22 },
  { x: .70, z: .38, speed: 2.80, amplitude: .075, phase: 1.4, sharpness: .20 },
  { x: -.64, z: .74, speed: 3.10, amplitude: .04, phase: 3.5, sharpness: .15 },
  { x: .58, z: .90, speed: 3.24, amplitude: .025, phase: 5.2, sharpness: .12 },
] as const;

function attenuation(x: number, z: number): number {
  const distance = Math.min(...ISLANDS.map(island => Math.hypot(x - island.x, z - island.z)));
  const t = Math.max(0, Math.min(1, (distance - 17) / 12));
  const storm = Math.max(0, Math.min(1, (-z - 145) / 45));
  return (.35 + .65 * t * t * (3 - 2 * t)) * (1 + .42 * storm * storm * (3 - 2 * storm));
}

export function waveHeight(x: number, z: number, time: number): number {
  let height = 0;
  for (const wave of WAVES) {
    const phase = x * wave.x + z * wave.z - time * wave.speed + wave.phase;
    height += wave.amplitude * (Math.sin(phase) - wave.sharpness * Math.cos(2 * phase));
  }
  return attenuation(x, z) * height;
}

const number = (value: number) => value.toFixed(5);
export const waveGlsl = `
  vec3 waveSurface(vec2 p) {
    float d=10000.; vec2 nearest=vec2(0.);
    for(int i=0;i<8;i++) {
      float candidate=length(p-uCenters[i]);
      if(candidate<d){d=candidate;nearest=uCenters[i];}
    }
    float t=clamp((d-17.)/12.,0.,1.);
    float attenuation=.35+.65*t*t*(3.-2.*t);
    vec2 attenuationSlope=.65*6.*t*(1.-t)/12.*(p-nearest)/max(d,.001);
    float storm=clamp((-p.y-145.)/45.,0.,1.);
    float swell=1.+.42*storm*storm*(3.-2.*storm);
    attenuationSlope*=swell;
    attenuationSlope.y-=attenuation*.42*6.*storm*(1.-storm)/45.;
    attenuation*=swell;
    vec3 surface=vec3(0.);
    ${WAVES.map((wave, i) => `
      float phase${i}=dot(p,vec2(${number(wave.x)},${number(wave.z)}))-uTime*${number(wave.speed)}+${number(wave.phase)};
      surface.x+=${number(wave.amplitude)}*(sin(phase${i})-${number(wave.sharpness)}*cos(2.*phase${i}));
      surface.yz+=${number(wave.amplitude)}*(cos(phase${i})+${number(wave.sharpness * 2)}*sin(2.*phase${i}))*vec2(${number(wave.x)},${number(wave.z)});
    `).join('')}
    return vec3(surface.x*attenuation,surface.yz*attenuation+surface.x*attenuationSlope);
  }
`;
