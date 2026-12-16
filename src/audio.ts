export class SeaAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private muted = false;

  async start(): Promise<void> {
    if (!this.context) {
      const context = new AudioContext();
      const master = context.createGain();
      const buffer = context.createBuffer(1, context.sampleRate * 4, context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      const sea = context.createBufferSource();
      sea.buffer = buffer;
      sea.loop = true;
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 370;
      const gain = context.createGain();
      gain.gain.value = 0.12;
      const tide = context.createOscillator();
      const swell = context.createGain();
      tide.frequency.value = 0.11;
      swell.gain.value = 0.045;
      tide.connect(swell).connect(gain.gain);
      sea.connect(filter).connect(gain).connect(master).connect(context.destination);
      sea.start();
      tide.start();
      this.context = context;
      this.master = master;
      this.setMuted(this.muted);
    }
    if (this.context.state !== 'running') await this.context.resume();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.context) this.master.gain.setTargetAtTime(muted ? 0 : 1, this.context.currentTime, 0.1);
  }

  sound(frequency: number): void {
    if (!this.context || !this.master || this.muted) return;
    const now = this.context.currentTime;
    const osc = this.context.createOscillator();
    const gain = this.context.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(frequency, now);
    osc.frequency.exponentialRampToValueAtTime(frequency * 0.65, now + 0.25);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
    osc.connect(gain).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.36);
  }
}
