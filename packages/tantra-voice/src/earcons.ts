/** Short tones, so the user knows what Tantra is doing with their eyes on the timeline. */
let context: AudioContext | undefined;

function tone(frequency: number, ms = 80, gain = 0.05): void {
  try {
    context ??= new AudioContext();
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    oscillator.frequency.value = frequency;
    volume.gain.value = gain;
    volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + ms / 1000);
    oscillator.connect(volume).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + ms / 1000);
  } catch {
    // Audio not allowed yet (no user gesture) or not available: stay silent.
  }
}

export interface Earcons {
  listen(): void;
  sent(): void;
  done(): void;
  error(): void;
}

export const earcons: Earcons = {
  listen: () => tone(880),
  sent: () => tone(660),
  done: () => {
    tone(740, 70);
    setTimeout(() => tone(988, 90), 80);
  },
  error: () => tone(220, 160, 0.06),
};

/** For tests and for users who turn the tones off. */
export const silentEarcons: Earcons = { listen() {}, sent() {}, done() {}, error() {} };
