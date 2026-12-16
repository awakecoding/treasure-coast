import { HOME, ISLANDS, distance, type GameState, type Point } from './simulation';
import { shoreRadius } from './shoreline';

const SIZE = 160;
const CENTER = SIZE / 2;
const RADIUS = 72;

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

  update(state: GameState, heading: number, time: number): void {
    if (time - this.lastDraw < .1 && time >= this.lastDraw) return;
    this.lastDraw = time;
    const ctx = this.context;
    const range = state.mode === 'land' ? 45 : 95;
    const scale = RADIUS / range;
    const project = (point: Point) => ({
      x: CENTER + (point.x - state.position.x) * scale,
      y: CENTER + (point.z - state.position.z) * scale,
    });
    ctx.setTransform(this.canvas.width / SIZE, 0, 0, this.canvas.height / SIZE, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.save();
    ctx.beginPath(); ctx.arc(CENTER, CENTER, RADIUS, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#143e46'; ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = '#bed9ce25'; ctx.lineWidth = .6;
    const step = state.mode === 'land' ? 20 : 50;
    for (let x = Math.floor((state.position.x - range) / step) * step; x < state.position.x + range; x += step) {
      const p = project({ x, z: state.position.z });
      ctx.beginPath(); ctx.moveTo(p.x, 0); ctx.lineTo(p.x, SIZE); ctx.stroke();
    }
    for (let z = Math.floor((state.position.z - range) / step) * step; z < state.position.z + range; z += step) {
      const p = project({ x: state.position.x, z });
      ctx.beginPath(); ctx.moveTo(0, p.y); ctx.lineTo(SIZE, p.y); ctx.stroke();
    }
    for (const coast of this.coasts) {
      ctx.beginPath();
      coast.forEach((point, index) => {
        const p = project(point);
        if (index) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.fillStyle = '#719b72'; ctx.fill();
      ctx.strokeStyle = '#efd2a0'; ctx.lineWidth = 3; ctx.stroke();
    }
    ctx.restore();

    const marker = (point: Point, label: string, color: string) => {
      const p = project(point);
      let dx = p.x - CENTER, dy = p.y - CENTER;
      const length = Math.hypot(dx, dy);
      const outside = length > RADIUS - 13;
      if (outside) { dx *= (RADIUS - 13) / length; dy *= (RADIUS - 13) / length; }
      const x = CENTER + dx, y = CENTER + dy;
      ctx.fillStyle = '#102f36'; ctx.strokeStyle = color; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = color; ctx.font = 'bold 9px "Segoe UI", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, x, y);
      if (outside) {
        const angle = Math.atan2(dy, dx);
        ctx.save(); ctx.translate(CENTER + Math.cos(angle) * 70, CENTER + Math.sin(angle) * 70);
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

    ctx.save(); ctx.translate(CENTER, CENTER); ctx.rotate(heading);
    ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6);
    ctx.closePath(); ctx.fillStyle = '#fff9e9'; ctx.fill();
    ctx.strokeStyle = '#18363d'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
    ctx.strokeStyle = '#d9d3b6aa'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(CENTER, CENTER, RADIUS, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#fff1cb'; ctx.font = 'bold 10px "Segoe UI", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('N', CENTER, 7);
    const scaleLength = step * scale;
    ctx.strokeStyle = '#fff1cb'; ctx.beginPath();
    ctx.moveTo(CENTER - scaleLength / 2, 137); ctx.lineTo(CENTER + scaleLength / 2, 137); ctx.stroke();
    ctx.font = '9px "Segoe UI", sans-serif'; ctx.fillText(`${step} m`, CENTER, 147);
    this.caption.textContent = state.mode === 'land' ? 'B Boat · H Harbor' :
      distance(state.position, HOME) <= 16 ? 'At harbor · H' : nearest.name;
    this.canvas.dataset.mode = state.mode;
    this.canvas.dataset.heading = String(heading);
    this.canvas.dataset.position = `${state.position.x},${state.position.z}`;
  }
}
