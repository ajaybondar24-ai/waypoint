// LoadingScreen.js - Pre-game loading screen (warms up shaders, shadows, sky, LOD and textures)
// and Beat The Time Target + 3-2-1-GO countdown overlay.
import './loading-screen.css';

const TIPS = {
  'free-roam': 'Tip: Drag to look around, scroll to zoom, press R to reset your car.',
  'beat-time': 'Tip: Stay smooth on the asphalt — the outer verge slows you down.',
};

export class LoadingScreen {
  constructor(doc = document) {
    this.root = doc.createElement('div');
    this.root.className = 'wp-loading';
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-live', 'polite');
    this.root.innerHTML = `
      <div class="wp-loading-card">
        <div class="wp-loading-brand">
          <div class="wp-loading-logo">WAY<span>POINT</span></div>
          <span class="wp-loading-mode">FREE ROAM</span>
        </div>
        <div class="wp-loading-sub">Preparing drive…</div>
        <div class="wp-loading-track"><div class="wp-loading-bar"></div></div>
        <div class="wp-loading-meta">
          <span class="wp-loading-step">Initializing engine</span>
          <span class="wp-loading-pct">0%</span>
        </div>
        <p class="wp-loading-tip"></p>
      </div>`;
    doc.body.append(this.root);

    this.modeEl = this.root.querySelector('.wp-loading-mode');
    this.subEl = this.root.querySelector('.wp-loading-sub');
    this.barEl = this.root.querySelector('.wp-loading-bar');
    this.stepEl = this.root.querySelector('.wp-loading-step');
    this.pctEl = this.root.querySelector('.wp-loading-pct');
    this.tipEl = this.root.querySelector('.wp-loading-tip');

    this.countdown = doc.createElement('div');
    this.countdown.className = 'wp-countdown';
    this.countdown.setAttribute('aria-live', 'assertive');
    this.countdown.innerHTML = `
      <div class="wp-cd-target-wrap">
        <span class="wp-cd-target-label">TARGET TIME</span>
        <span class="wp-cd-target-value">02:30.000</span>
      </div>
      <div class="wp-cd-number">3</div>`;
    doc.body.append(this.countdown);

    this.cdTargetEl = this.countdown.querySelector('.wp-cd-target-value');
    this.cdNumberEl = this.countdown.querySelector('.wp-cd-number');
    this._countdownActive = false;
  }

  get isOpen() {
    return this.root.classList.contains('is-open');
  }

  get isCountdownOpen() {
    return this._countdownActive;
  }

  open(mode = 'free-roam', title = 'Preparing drive…') {
    const isRace = mode === 'beat-time';
    this.modeEl.textContent = isRace ? 'BEAT THE TIME' : 'FREE ROAM';
    this.subEl.textContent = title;
    this.tipEl.textContent = TIPS[isRace ? 'beat-time' : 'free-roam'];
    this.setProgress(0, 'Initializing engine…');
    this.root.classList.add('is-open');
  }

  setProgress(percent, label) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    this.barEl.style.width = `${pct}%`;
    this.pctEl.textContent = `${pct}%`;
    if (label) this.stepEl.textContent = label;
  }

  close() {
    this.root.classList.remove('is-open');
  }

  showCountdown(targetText, value) {
    this._countdownActive = true;
    this.cdTargetEl.textContent = targetText;
    const isGo = value === 'GO!';
    this.cdNumberEl.textContent = String(value);
    this.cdNumberEl.classList.toggle('is-go', isGo);
    this.cdNumberEl.classList.remove('is-pop');
    void this.cdNumberEl.offsetWidth; // restart pop animation cleanly
    this.cdNumberEl.classList.add('is-pop');
    this.countdown.classList.add('is-open');
  }

  hideCountdown() {
    this._countdownActive = false;
    this.countdown.classList.remove('is-open');
  }

  dispose() {
    this.root.remove();
    this.countdown.remove();
  }
}
