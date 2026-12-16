export function hasTouchControls(): boolean {
  return matchMedia('(any-pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
}

export class TouchControls {
  x = 0;
  y = 0;
  private pointer: PointerEvent | null = null;
  private holdTimer = 0;
  private manual = false;
  private readonly thumb: HTMLElement;

  constructor(private readonly stick: HTMLButtonElement, private readonly enabled: () => boolean,
    private readonly toggle: () => void, private readonly stop: () => boolean) {
    const thumb = stick.querySelector<HTMLElement>('.stick-thumb');
    if (!thumb) throw new Error('Missing touch control thumb');
    this.thumb = thumb;
    stick.addEventListener('pointerdown', event => {
      if (!this.enabled() || this.pointer || event.button !== 0) return;
      event.preventDefault();
      // Brake on contact, even if the player rests a finger on Stop.
      if (this.stop()) return;
      this.pointer = event;
      stick.setPointerCapture(event.pointerId);
      const rect = stick.getBoundingClientRect();
      if (Math.hypot(event.clientX - rect.x - rect.width / 2, event.clientY - rect.y - rect.height / 2) > 14)
        this.holdTimer = window.setTimeout(() => this.move(event), 300);
    });
    stick.addEventListener('pointermove', event => {
      if (event.pointerId !== this.pointer?.pointerId) return;
      if (this.manual || Math.hypot(event.clientX - this.pointer.clientX, event.clientY - this.pointer.clientY) > 10)
        this.move(event);
    });
    stick.addEventListener('pointerup', event => {
      if (event.pointerId !== this.pointer?.pointerId) return;
      const tap = !this.manual;
      this.reset();
      if (tap && this.enabled()) this.toggle();
    });
    stick.addEventListener('click', event => {
      if (event.detail === 0 && this.enabled()) this.toggle();
    });
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      stick.addEventListener(type, event => {
        if (event.pointerId === this.pointer?.pointerId) this.reset();
      });
    }
  }

  private move(event: PointerEvent): void {
    if (!this.manual) {
      window.clearTimeout(this.holdTimer);
      this.manual = true;
      this.stick.classList.add('manual');
    }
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
    // Taper the minor axis near cardinal directions without a jump at the edge.
    const axis = (value: number, other: number) => {
      const slack = .1 * Math.abs(other);
      return Math.sign(value) * Math.max(0, Math.abs(value) - slack) / (1 - slack);
    };
    this.x = axis(x, y);
    this.y = axis(y, x);
    this.thumb.style.transform = `translate(calc(-50% + ${x * radius}px), calc(-50% + ${y * radius}px))`;
  }

  reset(): void {
    window.clearTimeout(this.holdTimer);
    this.manual = false;
    this.stick.classList.remove('manual');
    const pointer = this.pointer?.pointerId;
    this.pointer = null;
    if (pointer !== undefined && this.stick.hasPointerCapture(pointer)) this.stick.releasePointerCapture(pointer);
    this.x = 0;
    this.y = 0;
    this.thumb.style.transform = 'translate(-50%, -50%)';
  }
}
