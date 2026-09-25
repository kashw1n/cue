/**
 * Scroll engine. Keeps a *target* position that velocity integrates into and
 * jumps / wheel input write to, and a displayed position that eases toward the
 * target. Velocity itself eases toward the desired speed, so starts and stops
 * accelerate smoothly instead of jumping.
 *
 * The rAF loop only runs while something is moving, so a paused prompter costs
 * no CPU.
 */

export interface EngineHooks {
  /** Desired velocity right now, in px/s (0 when paused / silent / hovered). */
  desiredVelocity(): number;
  /** Largest valid scroll position. */
  maxPos(): number;
  /** Render the displayed position. */
  render(pos: number): void;
  /** Called when the end of the script is reached while moving forward. */
  onEnd(): void;
}

// Time constants (seconds) for the exponential easing.
const TAU_ACCEL = 0.45;
const TAU_DECEL = 0.3;
const TAU_POS = 0.09;

export class Engine {
  pos = 0;
  target = 0;
  vel = 0;
  private raf = 0;
  private last = 0;

  constructor(private hooks: EngineHooks) {}

  /** Ensure the loop is running (call after any input changes). */
  wake() {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  /** Move to an absolute position with a smooth glide. */
  glideTo(pos: number) {
    this.target = this.clamp(pos);
    this.wake();
  }

  /** Nudge by a delta (wheel / trackpad). */
  nudge(delta: number) {
    this.target = this.clamp(this.target + delta);
    this.wake();
  }

  /** Jump instantly (used when re-rendering keeps the reading position). */
  set(pos: number) {
    this.pos = this.target = this.clamp(pos);
    this.hooks.render(this.pos);
  }

  stopMotion() {
    this.vel = 0;
    this.wake();
  }

  private clamp(p: number) {
    return Math.min(Math.max(0, p), Math.max(0, this.hooks.maxPos()));
  }

  private tick = (now: number) => {
    // Cap dt so a stalled frame never causes a big leap.
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;

    const desired = this.hooks.desiredVelocity();
    const tau = Math.abs(desired) > Math.abs(this.vel) ? TAU_ACCEL : TAU_DECEL;
    this.vel += (desired - this.vel) * (1 - Math.exp(-dt / tau));
    if (Math.abs(this.vel) < 0.05 && desired === 0) this.vel = 0;

    if (this.vel !== 0) {
      const max = this.hooks.maxPos();
      this.target = Math.min(this.target + this.vel * dt, max);
      if (this.target >= max && this.vel > 0) {
        this.vel = 0;
        this.hooks.onEnd();
      }
    }

    this.pos += (this.target - this.pos) * (1 - Math.exp(-dt / TAU_POS));
    if (Math.abs(this.target - this.pos) < 0.05) this.pos = this.target;
    this.hooks.render(this.pos);

    const idle = this.vel === 0 && desired === 0 && this.pos === this.target;
    this.raf = idle ? 0 : requestAnimationFrame(this.tick);
  };
}
