export function hasTouchControls(): boolean {
  return matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}

export class TouchControls {
  x = 0;
  y = 0;
  private pointer: number | null = null;
  private readonly thumb: HTMLElement;

  constructor(private readonly stick: HTMLElement, private readonly enabled: () => boolean) {
    const thumb = stick.querySelector<HTMLElement>('.stick-thumb');
    if (!thumb) throw new Error('Missing touch control thumb');
    this.thumb = thumb;
    stick.addEventListener('pointerdown', event => {
      if (!this.enabled() || this.pointer !== null) return;
      event.preventDefault();
      this.pointer = event.pointerId;
      stick.setPointerCapture(event.pointerId);
      this.move(event);
    });
    stick.addEventListener('pointermove', event => {
      if (event.pointerId === this.pointer) this.move(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      stick.addEventListener(type, event => {
        if (event.pointerId === this.pointer) this.reset();
      });
    }
  }

  private move(event: PointerEvent): void {
    const rect = this.stick.getBoundingClientRect();
    const radius = Math.min(rect.width, rect.height) * .36;
    let x = (event.clientX - (rect.left + rect.width / 2)) / radius;
    let y = (event.clientY - (rect.top + rect.height / 2)) / radius;
    const magnitude = Math.hypot(x, y);
    if (magnitude > 1) { x /= magnitude; y /= magnitude; }
    const strength = Math.hypot(x, y);
    if (strength < .16) { x = 0; y = 0; }
    else {
      const adjusted = (strength - .16) / .84;
      x = x / strength * adjusted;
      y = y / strength * adjusted;
    }
    this.x = x;
    this.y = y;
    this.thumb.style.transform = `translate(calc(-50% + ${x * radius}px), calc(-50% + ${y * radius}px))`;
  }

  reset(): void {
    const pointer = this.pointer;
    this.pointer = null;
    if (pointer !== null && this.stick.hasPointerCapture(pointer)) this.stick.releasePointerCapture(pointer);
    this.x = 0;
    this.y = 0;
    this.thumb.style.transform = 'translate(-50%, -50%)';
  }
}
