function bindDopplerControls(player, controls, index) {
  controls.querySelector('.doppler').setAttribute('aria-label', 'Doppler delay ' + player.name);
  const enabled = controls.querySelector('.doppler-enabled');
  const settingsButton = controls.querySelector('.doppler-settings-toggle');
  const preset = controls.querySelector('.doppler-preset');
  const panel = controls.querySelector('.doppler-controls');
  panel.id = 'doppler-controls-' + (index + 1);
  settingsButton.setAttribute('aria-controls', panel.id);
  settingsButton.setAttribute('aria-label', 'Doppler delay settings ' + player.name);
  preset.setAttribute('aria-label', 'Apply Doppler 25 ms preset ' + player.name);
  const min = controls.querySelector('.doppler-min');
  const max = controls.querySelector('.doppler-max');
  const pitch = controls.querySelector('.doppler-pitch');
  const wet = controls.querySelector('.doppler-wet');
  for (const [control, label] of [[enabled, 'Enable Doppler delay'], [min, 'Min delay'], [max, 'Max delay'],
    [pitch, 'Doppler pitch bend'], [wet, 'Doppler wet mix']]) {
    control.setAttribute('aria-label', label + ' ' + player.name);
  }

  function updateControls() {
    min.max = max.value;
    max.min = min.value;
    for (const [control, unit] of [[min, ' ms'], [max, ' ms'], [pitch, '%'], [wet, '%']]) {
      const display = control.value + unit;
      control.parentElement.querySelector('.slider-value').value = display;
      control.setAttribute('aria-valuetext', display);
    }
    player.dopplerSettings = {
      enabled: enabled.checked,
      minSeconds: Number(min.value) / 1000,
      maxSeconds: Number(max.value) / 1000,
      pitchScale: Number(pitch.value) / 100,
      wet: Number(wet.value) / 100
    };
    if (player.doppler) updateDoppler(player, gains[index], context.currentTime);
  }

  preset.addEventListener('click', () => {
    min.value = 0;
    max.min = min.value;
    max.value = 25;
    pitch.value = 25;
    wet.value = 50;
    updateControls();
  });
  enabled.addEventListener('change', updateControls);
  for (const control of [min, max, pitch, wet]) {
    const field = control.parentElement.querySelector('.slider-value');
    field.setAttribute('aria-label', control.getAttribute('aria-label') + ' value');
    field.onchange = () => {
      const unit = (control === min || control === max) ? 'ms' : '%';
      const text = field.value.trim().toLowerCase();
      const raw = text.endsWith(unit) ? text.slice(0, -unit.length).trim() : text;
      const value = Number(raw.replace(',', '.'));
      if (raw && Number.isFinite(value)) control.value = value;
      updateControls();
    };
    field.onkeydown = event => { if (event.key === 'Enter') field.blur(); };
    control.ondblclick = () => { control.value = control.defaultValue; updateControls(); };
    control.addEventListener('input', updateControls);
  }
  updateControls();
}

function dopplerDelayAt({ minSeconds, maxSeconds }, weight) {
  return minSeconds + (maxSeconds - minSeconds) * (1 - weight);
}

function connectDoppler(player, weight) {
  const dry = context.createGain();
  const delay = context.createDelay(1);
  const wet = context.createGain();
  const mix = context.createGain();
  const settings = player.dopplerSettings;
  const wetAmount = settings.enabled ? settings.wet : 0;
  const seconds = dopplerDelayAt(settings, weight);
  const movingSeconds = seconds * Math.min(settings.pitchScale, 1);
  const offsetSeconds = seconds - movingSeconds;
  dry.gain.value = 1 - wetAmount;
  wet.gain.value = wetAmount;
  delay.delayTime.value = movingSeconds;
  player.bus.connect(dry).connect(mix);
  // Only the moving delay bends pitch. Crossfade the remaining delay between fixed taps.
  const taps = [1, 0].map(level => {
    const fixed = context.createDelay(1);
    const gain = context.createGain();
    fixed.delayTime.value = offsetSeconds;
    gain.gain.value = level;
    player.bus.connect(fixed).connect(gain).connect(delay);
    return { fixed, gain };
  });
  const standard = context.createGain();
  delay.connect(standard).connect(wet).connect(mix);
  player.doppler = {
    dry, delay, wet, mix, standard, taps, wetAmount, enabled: settings.enabled, pitchScale: Math.min(settings.pitchScale, 1),
    from: movingSeconds, target: movingSeconds, start: 0, end: 0,
    tapIndex: 0, offsetFrom: offsetSeconds, offsetTarget: offsetSeconds,
    offsetGoal: offsetSeconds, offsetEnd: 0, offsetTimer: null
  };
  if (settings.enabled && settings.pitchScale > 1) updateDoppler(player, weight, context.currentTime);
  return mix;
}

function releaseDoppler(player) {
  const effect = player.doppler;
  if (!effect) return;
  clearTimeout(effect.offsetTimer);
  clearTimeout(effect.boost?.settleTimer);
  effect.mix.disconnect();
  player.doppler = null;
}

function setDopplerOffset(effect, seconds, time) {
  clearTimeout(effect.offsetTimer);
  effect.offsetTimer = null;
  effect.taps.forEach(({ fixed, gain }, index) => {
    gain.gain.cancelScheduledValues(time);
    gain.gain.setValueAtTime(index === 0 ? 1 : 0, time);
    fixed.delayTime.setValueAtTime(seconds, time);
  });
  Object.assign(effect, { tapIndex: 0, offsetFrom: seconds, offsetTarget: seconds, offsetGoal: seconds, offsetEnd: time });
}

function crossfadeDopplerOffset(effect, time) {
  effect.offsetTimer = null;
  if (effect.offsetGoal === effect.offsetTarget) return;
  if (context.state !== 'running') {
    setDopplerOffset(effect, effect.offsetGoal, time);
    return;
  }
  if (time < effect.offsetEnd) {
    effect.offsetTimer = setTimeout(() => crossfadeDopplerOffset(effect, context.currentTime),
      Math.ceil((effect.offsetEnd - time) * 1000));
    return;
  }
  const next = 1 - effect.tapIndex;
  const outgoing = effect.taps[effect.tapIndex].gain.gain;
  const incoming = effect.taps[next];
  const end = time + 0.03;
  incoming.fixed.delayTime.setValueAtTime(effect.offsetGoal, time);
  outgoing.setValueAtTime(1, time);
  outgoing.linearRampToValueAtTime(0, end);
  incoming.gain.gain.setValueAtTime(0, time);
  incoming.gain.gain.linearRampToValueAtTime(1, end);
  Object.assign(effect, { tapIndex: next, offsetFrom: effect.offsetTarget, offsetTarget: effect.offsetGoal, offsetEnd: end });
}

function moveDopplerHead(head, target, time, duration = 0) {
  const from = time >= head.end ? head.target
    : head.from + (head.target - head.from) * (time - head.start) / (head.end - head.start);
  const parameter = head.delay.delayTime;
  parameter.cancelScheduledValues(time);
  parameter.setValueAtTime(duration ? from : target, time);
  if (duration) parameter.linearRampToValueAtTime(target, time + duration);
  Object.assign(head, { from, target, start: time, end: time + duration });
}

function crossfadeDopplerHead(boost, seconds, time) {
  const next = 1 - boost.index;
  const incoming = boost.heads[next];
  const outgoing = boost.heads[boost.index];
  moveDopplerHead(incoming, seconds, time);
  outgoing.gain.gain.setValueAtTime(1, time);
  outgoing.gain.gain.linearRampToValueAtTime(0, time + 0.02);
  incoming.gain.gain.setValueAtTime(0, time);
  incoming.gain.gain.linearRampToValueAtTime(1, time + 0.02);
  boost.index = next;
  boost.fadeEnd = time + 0.02;
}

function updateBoostedDoppler(player, seconds, time) {
  const effect = player.doppler;
  if (!effect.boost) {
    const output = context.createGain();
    output.gain.value = 0;
    output.connect(effect.wet);
    const heads = [1, 0].map(level => {
      const delay = context.createDelay(2);
      const gain = context.createGain();
      delay.delayTime.value = seconds;
      gain.gain.value = level;
      player.bus.connect(delay).connect(gain).connect(output);
      return { delay, gain, from: seconds, target: seconds, start: time, end: time };
    });
    effect.boost = { output, heads, index: 0, seconds, fadeEnd: time, active: false };
  }

  const boost = effect.boost;
  if (!boost.active || context.state !== 'running') {
    clearTimeout(boost.settleTimer);
    boost.heads.forEach((head, index) => {
      head.gain.gain.cancelScheduledValues(time);
      head.gain.gain.setValueAtTime(index === 0 ? 1 : 0, time);
      moveDopplerHead(head, seconds, time);
    });
    Object.assign(boost, { active: true, index: 0, seconds, fadeEnd: time });
    effect.standard.gain.setTargetAtTime(0, time, 0.012);
    boost.output.gain.setTargetAtTime(1, time, 0.012);
    return;
  }

  const change = seconds - boost.seconds;
  if (!change) return;
  boost.seconds = seconds;
  const movement = change * player.dopplerSettings.pitchScale;
  const duration = Math.max(0.033, Math.abs(movement) / 0.9);
  for (const head of boost.heads) {
    moveDopplerHead(head, Math.max(0, Math.min(2, head.target + movement)), time, duration);
  }

  // Re-anchor a muted head as the stronger bend drifts away from the requested delay.
  if (time >= boost.fadeEnd && Math.abs(boost.heads[boost.index].target - seconds) > 0.012) {
    crossfadeDopplerHead(boost, seconds, time);
  }
  clearTimeout(boost.settleTimer);
  boost.settleTimer = setTimeout(() => {
    if (boost.active && context.state === 'running') {
      crossfadeDopplerHead(boost, boost.seconds, context.currentTime);
    }
  }, (duration + 0.03) * 1000);
}

function updateDoppler(player, weight, time) {
  const effect = player.doppler;
  const settings = player.dopplerSettings;
  const wetAmount = settings.enabled ? settings.wet : 0;
  if (wetAmount !== effect.wetAmount) {
    effect.dry.gain.setTargetAtTime(1 - wetAmount, time, 0.012);
    effect.wet.gain.setTargetAtTime(wetAmount, time, 0.012);
    effect.wetAmount = wetAmount;
  }
  if (effect.boost?.active && (!settings.enabled || settings.pitchScale <= 1)) {
    clearTimeout(effect.boost.settleTimer);
    effect.boost.active = false;
    effect.boost.output.gain.setTargetAtTime(0, time, 0.012);
    effect.standard.gain.setTargetAtTime(1, time, 0.012);
  }
  if (!settings.enabled || settings.pitchScale > 1) {
    clearTimeout(effect.offsetTimer);
    effect.offsetTimer = null;
    effect.enabled = false;
    if (settings.enabled) updateBoostedDoppler(player, dopplerDelayAt(settings, weight), time);
    return;
  }

  const seconds = dopplerDelayAt(settings, weight);
  const pitchScale = settings.pitchScale;
  const previousScale = effect.pitchScale;
  effect.pitchScale = pitchScale;
  const target = seconds * pitchScale;
  const offset = seconds - target;
  const delayTime = effect.delay.delayTime;
  if (!effect.enabled || context.state !== 'running') {
    delayTime.cancelScheduledValues(time);
    delayTime.setValueAtTime(target, time);
    setDopplerOffset(effect, offset, time);
    Object.assign(effect, { enabled: true, from: target, target, start: time, end: time });
    return;
  }

  effect.offsetGoal = offset;
  if (effect.offsetTimer === null) crossfadeDopplerOffset(effect, time);
  if (effect.target === target) return;
  delayTime.cancelScheduledValues(time);
  const from = time >= effect.end ? effect.target
    : effect.from + (effect.target - effect.from) * (time - effect.start) / (effect.end - effect.start);
  // Keep an abrupt jump of the dot from making the delay's read position stop or reverse.
  const maxSlew = 0.5 * Math.max(pitchScale, previousScale);
  const end = time + Math.max(0.033, Math.abs(target - from) / maxSlew);
  delayTime.setValueAtTime(from, time);
  delayTime.linearRampToValueAtTime(target, end);
  Object.assign(effect, { from, target, start: time, end });
}

