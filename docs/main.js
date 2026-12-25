// Landing-page demo: clones the hero screen into the screen-recording comparison,
// and animates every prompter replica the way Cue's voice mode behaves —
// scrolls while "speaking", eases to a stop in pauses.
(() => {
  const hero = document.querySelector("#hero-laptop .screen");
  if (!hero) return;

  // --- comparison clones ---
  for (const slot of document.querySelectorAll(".mini[data-clone]")) {
    const clone = hero.cloneNode(true);
    if (slot.dataset.clone === "without") {
      clone.querySelector(".prompter")?.remove();
      const badge = document.createElement("div");
      badge.className = "share-badge";
      badge.textContent = "● Recording screen";
      clone.append(badge);
    }
    slot.append(clone);
  }

  const texts = [...document.querySelectorAll(".p-text")];
  const speakers = [...document.querySelectorAll(".viewfinder.you")];
  const bars = [...document.querySelectorAll(".viewfinder.you .mic b")];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) return;

  // Talk / pause pattern (ms), like someone reading naturally.
  const pattern = [2600, 900, 3200, 1100, 2200, 800, 3000, 1300];
  const TAU_ACCEL = 0.45;
  const TAU_DECEL = 0.3;

  let pos = 0; // in units of the first replica's font size (em), so all sizes stay in sync
  let vel = 0;
  let phase = 0;
  let phaseLeft = pattern[0];
  let last = performance.now();
  let fade = 1;

  const speedEm = 0.62; // em per second while speaking (~0.46 lines/s)

  function travelEm() {
    const t = texts[0];
    const fs = parseFloat(getComputedStyle(t).fontSize) || 16;
    return Math.max(0, (t.scrollHeight - fs * 3) / fs);
  }

  function tick(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    phaseLeft -= dt * 1000;
    if (phaseLeft <= 0) {
      phase = (phase + 1) % pattern.length;
      phaseLeft = pattern[phase];
    }
    const speaking = phase % 2 === 0;
    const target = speaking ? speedEm : 0;
    const tau = target > vel ? TAU_ACCEL : TAU_DECEL;
    vel += (target - vel) * (1 - Math.exp(-dt / tau));
    pos += vel * dt;

    // Loop: at the end, fade out, jump to the top, fade in.
    const end = travelEm();
    if (pos >= end) fade = Math.max(0, fade - dt * 2.5);
    if (fade === 0) {
      pos = 0;
      vel = 0;
      phase = 0;
      phaseLeft = pattern[0];
    }
    if (pos < end && fade < 1) fade = Math.min(1, fade + dt * 2.5);

    for (const t of texts) {
      t.style.transform = `translateY(${(-pos).toFixed(3)}em)`;
      t.style.opacity = fade.toFixed(3);
    }
    for (const s of speakers) s.classList.toggle("speaking", speaking);
    bars.forEach((b, i) => {
      const h = speaking ? 30 + Math.abs(Math.sin(now / (90 + i * 37))) * 70 : 18;
      b.style.height = `${h.toFixed(0)}%`;
    });

    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
