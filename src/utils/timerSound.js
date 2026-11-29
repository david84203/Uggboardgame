// 計時器提示音（棋鐘、數位沙漏共用）
function tone({ type, freq, gain, dur }) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  } catch (e) {
    console.warn('Audio play failed', e);
  }
}

// 嗶嗶聲；isLong = 時間到的長音
export const playBeep = (isLong = false) =>
  tone(isLong
    ? { type: 'square', freq: 500, gain: 0.3, dur: 1.0 }
    : { type: 'sine', freq: 880, gain: 0.12, dur: 0.2 });

// 滴答聲
export const playTick = () => tone({ type: 'sine', freq: 1100, gain: 0.18, dur: 0.07 });
