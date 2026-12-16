import { HOME, ISLANDS, distance, landmarkAt, shoreTarget, type GameState, type Point } from './simulation';
import { shoreRadius } from './shoreline';

const SIZE = 160;
const CENTER = SIZE / 2;
const RADIUS = 72;
type Project = (point: Point) => { x: number; y: number };

function projection(origin: Point, x: number, y: number, scale: number): Project {
  return p => ({ x: x + (p.x - origin.x) * scale, y: y + (p.z - origin.z) * scale });
}

function parchment(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const paper = ctx.createRadialGradient(width * .45, height * .42, 0, width / 2, height / 2, width * .56);
  paper.addColorStop(0, '#fff0c1');
  paper.addColorStop(.68, '#efd19a');
  paper.addColorStop(1, '#b47840');
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#79572f42';
  ctx.lineWidth = .7;
  for (let i = 0; i < 16; i++) {
    ctx.beginPath(); ctx.moveTo(width / 2, height / 2);
    ctx.lineTo(width / 2 + width * Math.cos(i * Math.PI / 8), height / 2 + width * Math.sin(i * Math.PI / 8));
    ctx.stroke();
  }
}

function rose(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  for (let i = 0; i < 8; i++) {
    const tip = i % 2 ? size * .6 : size;
    for (const side of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(side * size * .14, -size * .14);
      ctx.lineTo(0, -tip); ctx.closePath();
      ctx.fillStyle = side < 0 ? '#714325' : '#ffedbb'; ctx.fill();
      ctx.strokeStyle = '#663b20'; ctx.lineWidth = .8; ctx.stroke();
    }
    ctx.rotate(Math.PI / 4);
  }
  ctx.restore();
}

export class Minimap {
  private readonly context: CanvasRenderingContext2D;
  private readonly coasts = ISLANDS.map(island => Array.from({ length: 96 }, (_, i) => {
    const angle = i / 96 * Math.PI * 2;
    const radius = shoreRadius(island, angle);
    return { x: island.x + Math.cos(angle) * radius, z: island.z + Math.sin(angle) * radius };
  }));
  private lastDraw = -Infinity;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly caption: HTMLElement) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot draw the coastal minimap');
    this.context = context;
  }

  private geography(ctx: CanvasRenderingContext2D, project: Project, from: Point, legs: Point[]): void {
    ctx.save();
    ctx.lineJoin = 'round';
    for (const coast of this.coasts) {
      ctx.beginPath();
      for (const point of coast) {
        const p = project(point);
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.strokeStyle = '#56878766'; ctx.lineWidth = 9; ctx.stroke();
      ctx.strokeStyle = '#fff0be'; ctx.lineWidth = 6; ctx.stroke();
      ctx.strokeStyle = '#5c4027'; ctx.lineWidth = 2.6; ctx.stroke();
      ctx.fillStyle = '#75905c'; ctx.fill();
      ctx.save(); ctx.clip();
      const center = project(coast[0]);
      ctx.strokeStyle = '#304d357d'; ctx.lineWidth = .9;
      ctx.beginPath();
      for (let i = -140; i < 140; i += 5) {
        ctx.moveTo(center.x + i, center.y - 62); ctx.lineTo(center.x + i - 62, center.y + 62);
      }
      ctx.stroke(); ctx.restore();
    }
    const start = project(from);
    ctx.beginPath(); ctx.moveTo(start.x, start.y);
    for (const leg of legs) {
      const p = project(leg);
      ctx.lineTo(p.x, p.y);
    }
    ctx.strokeStyle = '#fff3c7'; ctx.lineWidth = 3.5; ctx.stroke();
    ctx.setLineDash([5, 3]); ctx.lineWidth = 2.3; ctx.strokeStyle = '#9e3220'; ctx.stroke();
    ctx.setLineDash([]);
    legs.forEach((leg, i) => {
      const p = project(leg);
      ctx.beginPath();
      if (i === legs.length - 1) {
        ctx.moveTo(p.x - 4, p.y - 4); ctx.lineTo(p.x + 4, p.y + 4);
        ctx.moveTo(p.x + 4, p.y - 4); ctx.lineTo(p.x - 4, p.y + 4);
      } else {
        ctx.arc(p.x, p.y, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = '#fff0be'; ctx.fill();
      }
      ctx.stroke();
    });
    ctx.restore();
  }

  drawChart(map: HTMLCanvasElement, state: GameState, legs: Point[]): void {
    const ctx = map.getContext('2d');
    if (!ctx) throw new Error('Cannot draw the chart');
    const project = projection({ x: 0, z: -105 }, 320, 190, 1.05);
    parchment(ctx, 640, 380);
    ctx.strokeStyle = '#78512e'; ctx.strokeRect(8, 8, 624, 364);
    ctx.strokeRect(12, 12, 616, 356);
    rose(ctx, 87, 278, 47);
    ctx.fillStyle = '#49321c'; ctx.font = 'bold 22px Georgia'; ctx.textAlign = 'center';
    ctx.fillText('N', 87, 223);
    this.geography(ctx, project, state.boat, legs);
    for (const island of ISLANDS) {
      const p = project(island);
      ctx.textAlign = island.x < 0 ? 'right' : 'left';
      ctx.fillText(island.name, p.x + (island.x < 0 ? -32 : 32), p.y + 6);
      if (state.found.includes(island.id)) {
        ctx.textAlign = 'center'; ctx.fillText('✦', p.x, p.y + 6);
      }
    }
    const h = project(HOME);
    ctx.textAlign = 'right'; ctx.fillText('Harbor', h.x - 18, h.y + 6);
    ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
    const p = project(state.boat);
    ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#a03220'; ctx.fill(); ctx.strokeStyle = '#fff4c5'; ctx.lineWidth = 2; ctx.stroke();
  }

  update(state: GameState, heading: number, time: number, legs: Point[]): void {
    if (time - this.lastDraw < .1 && time >= this.lastDraw) return;
    this.lastDraw = time;
    const ctx = this.context;
    const range = state.mode === 'land' ? 45 : 95;
    const scale = RADIUS / range;
    const project = projection(state.position, CENTER, CENTER, scale);
    ctx.setTransform(this.canvas.width / SIZE, 0, 0, this.canvas.height / SIZE, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.save();
    ctx.beginPath(); ctx.arc(CENTER, CENTER, RADIUS, 0, Math.PI * 2); ctx.clip();
    parchment(ctx, SIZE, SIZE);
    ctx.strokeStyle = '#80502138'; ctx.lineWidth = .6;
    const step = state.mode === 'land' ? 20 : 50;
    for (let x = Math.floor((state.position.x - range) / step) * step; x < state.position.x + range; x += step) {
      const p = project({ x, z: state.position.z });
      ctx.beginPath(); ctx.moveTo(p.x, 0); ctx.lineTo(p.x, SIZE); ctx.stroke();
    }
    for (let z = Math.floor((state.position.z - range) / step) * step; z < state.position.z + range; z += step) {
      const p = project({ x: state.position.x, z });
      ctx.beginPath(); ctx.moveTo(0, p.y); ctx.lineTo(SIZE, p.y); ctx.stroke();
    }
    ctx.globalAlpha = .36; rose(ctx, CENTER, CENTER, 50); ctx.globalAlpha = 1;
    this.geography(ctx, project, state.position, legs);
    ctx.restore();

    const marker = (point: Point, label: string, color: string) => {
      const p = project(point);
      let dx = p.x - CENTER, dy = p.y - CENTER;
      const length = Math.hypot(dx, dy);
      const outside = length > RADIUS - 13;
      if (outside) { dx *= (RADIUS - 13) / length; dy *= (RADIUS - 13) / length; }
      const x = CENTER + dx, y = CENTER + dy;
      ctx.fillStyle = '#243e39'; ctx.strokeStyle = color; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = color; ctx.font = 'bold 11px Georgia';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, x, y);
      if (outside) {
        const angle = Math.atan2(dy, dx);
        ctx.save(); ctx.translate(CENTER + Math.cos(angle) * 70, CENTER + Math.sin(angle) * 70);
        ctx.fillStyle = '#513018';
        ctx.rotate(angle); ctx.beginPath(); ctx.moveTo(2, 0); ctx.lineTo(-2, -2.5);
        ctx.lineTo(-2, 2.5); ctx.closePath(); ctx.fill(); ctx.restore();
      }
    };
    const nearby = [...ISLANDS].sort((a, b) => distance(a, state.position) - distance(b, state.position));
    const nearest = nearby[0];
    for (const island of nearby.slice(0, 2)) {
      if (distance(island, state.position) > range * .75) marker(island, island.name[0], '#d2e7bc');
    }
    marker(HOME, 'H', '#f4d293');
    if (state.mode === 'land') marker(state.boat, 'B', '#f4d293');
    const showLandmark = state.mode === 'land' && !state.landmarkReached && shoreTarget(state, nearest);
    if (showLandmark) marker(landmarkAt(nearest), '★', '#ffdb83');

    ctx.save(); ctx.translate(CENTER, CENTER); ctx.rotate(heading);
    ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(7, 8); ctx.lineTo(0, 5); ctx.lineTo(-7, 8);
    ctx.closePath(); ctx.fillStyle = '#ac311d'; ctx.fill();
    ctx.strokeStyle = '#fff6ce'; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
    ctx.save(); ctx.translate(CENTER, CENTER);
    ctx.strokeStyle = '#f5cf82'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(0, 0, 76, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#543216'; ctx.lineWidth = 1;
    for (let i = 0; i < 64; i++) {
      ctx.beginPath(); ctx.moveTo(0, -72); ctx.lineTo(0, i % 4 ? -69 : -66); ctx.stroke();
      ctx.rotate(Math.PI / 32);
    }
    ctx.restore();
    ctx.fillStyle = '#fff1cb'; ctx.font = 'bold 13px Georgia';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = '#4d2e18'; ctx.lineWidth = 3; ctx.strokeText('N', CENTER, 9); ctx.fillText('N', CENTER, 9);
    const scaleLength = step * scale;
    ctx.strokeStyle = '#432615'; ctx.lineWidth = 1.5; ctx.beginPath();
    ctx.moveTo(26, 110); ctx.lineTo(26 + scaleLength, 110); ctx.stroke();
    ctx.font = 'bold 10px Georgia'; ctx.fillStyle = '#432615'; ctx.fillText(`${step} m`, 26 + scaleLength / 2, 118);
    this.caption.textContent = showLandmark ? '★ Landmark · B Boat' : state.mode === 'land' ? 'B Boat · H Harbor' :
      distance(state.position, HOME) <= 16 ? 'At harbor · H' : nearest.name;
    this.canvas.dataset.mode = state.mode;
    this.canvas.dataset.heading = String(heading);
    this.canvas.dataset.position = `${state.position.x},${state.position.z}`;
  }
}
