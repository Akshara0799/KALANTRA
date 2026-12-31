// Short tones so the user always knows what Tantra is doing, even with eyes on the timeline.
let ctx = null;

function tone(freq, ms = 80, gain = 0.05) {
  try {
    ctx ||= new AudioContext();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = freq;
    g.gain.value = gain;
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + ms / 1000);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + ms / 1000);
  } catch {
    /* audio not allowed yet: stay silent */
  }
}

export const earcons = {
  listen: () => tone(880),
  sent: () => tone(660),
  done: () => { tone(740, 70); setTimeout(() => tone(988, 90), 80); },
  error: () => tone(220, 160, 0.06),
};
