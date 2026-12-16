export function hasTouchControls(): boolean {
  return matchMedia('(any-pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
}

export class TouchControls {
  x = 0;
  y = 0;
  private pointer: PointerEvent | null = null;
  private needsCenter = false;
  private readonly thumb: HTMLElement;

  constructor(private readonly zone: HTMLElement, private readonly stick: HTMLElement,
    private readonly enabled: () => boolean, private readonly cruise: () => void) {
    const thumb = stick.querySelector<HTMLElement>('.stick-thumb');
    if (!thumb) throw new Error('Missing touch control thumb');
    this.thumb = thumb;
    zone.addEventListener('pointerdown', event => {
      if (!this.enabled() || this.pointer || event.button !== 0) return;
      event.preventDefault();
      this.pointer = event;
      zone.setPointerCapture(event.pointerId);
      const rect = zone.getBoundingClientRect();
      stick.style.left = `${event.clientX - rect.left}px`;
      stick.style.top = `${event.clientY - rect.top}px`;
      stick.classList.add('manual');
    });
    zone.addEventListener('pointermove', event => {
      if (event.pointerId === this.pointer?.pointerId) this.move(event, this.pointer);
    });
    zone.addEventListener('pointerup', event => {
      if (event.pointerId !== this.pointer?.pointerId) return;
      const lock = !this.needsCenter && this.inLock(event, this.pointer);
      this.reset();
      if (lock && this.enabled()) this.cruise();
    });
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      zone.addEventListener(type, event => {
        if (event.pointerId === this.pointer?.pointerId) this.reset();
      });
    }
  }

  private inLock(event: PointerEvent, origin: PointerEvent): boolean {
    return this.zone.classList.contains('at-sea') &&
      origin.clientY - event.clientY >= 80 && Math.abs(event.clientX - origin.clientX) <= 38;
  }

  private move(event: PointerEvent, origin: PointerEvent): void {
    const radius = this.stick.offsetWidth * .36;
    if (this.needsCenter) {
      if (Math.hypot(event.clientX - origin.clientX, event.clientY - origin.clientY) > radius * .35) return;
      this.needsCenter = false;
      this.stick.classList.remove('waiting');
      return;
    }
    const lock = this.inLock(event, origin);
    this.stick.classList.toggle('armed', lock);
    let x = lock ? 0 : (event.clientX - origin.clientX) / radius;
    let y = (event.clientY - origin.clientY) / radius;
    const magnitude = Math.hypot(x, y);
    if (magnitude > 1) { x /= magnitude; y /= magnitude; }
    const strength = Math.hypot(x, y);
    if (strength < .16) { x = 0; y = 0; }
    else {
      const adjusted = (strength - .16) / .84;
      x = x / strength * adjusted;
      y = y / strength * adjusted;
    }
    // Taper the minor axis near cardinal directions without a jump at the edge.
    const axis = (value: number, other: number) => {
      const slack = .1 * Math.abs(other);
      return Math.sign(value) * Math.max(0, Math.abs(value) - slack) / (1 - slack);
    };
    this.x = axis(x, y);
    this.y = axis(y, x);
    this.thumb.style.transform = `translate(calc(-50% + ${x * radius}px), calc(-50% + ${y * radius}px))`;
  }

  centerAfterCrossing(): void {
    this.needsCenter = !!this.pointer && (this.x !== 0 || this.y !== 0);
    this.stick.classList.toggle('waiting', this.needsCenter);
    this.stick.classList.remove('armed');
    this.x = this.y = 0;
    this.thumb.style.transform = 'translate(-50%, -50%)';
  }

  reset(): void {
    this.needsCenter = false;
    this.stick.classList.remove('manual', 'armed', 'waiting');
    this.stick.style.removeProperty('left');
    this.stick.style.removeProperty('top');
    const pointer = this.pointer?.pointerId;
    this.pointer = null;
    if (pointer !== undefined && this.zone.hasPointerCapture(pointer)) this.zone.releasePointerCapture(pointer);
    this.x = 0;
    this.y = 0;
    this.thumb.style.transform = 'translate(-50%, -50%)';
  }
}
