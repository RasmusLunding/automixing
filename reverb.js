const roomImpulses = new Map();

function bindReverbControls(player, controls, index) {
  const group = controls.querySelector('.reverb');
  group.setAttribute('aria-label', 'Reverb ' + player.name);
  const enabled = group.querySelector('.reverb-enabled');
  const button = group.querySelector('.reverb-settings-toggle');
  const panel = group.querySelector('.reverb-controls');
  panel.id = 'reverb-controls-' + (index + 1);
  button.setAttribute('aria-controls', panel.id);
  button.setAttribute('aria-label', 'Reverb settings ' + player.name);
  const room = group.querySelector('.reverb-room');
  const preDelay = group.querySelector('.reverb-pre-delay');
  const damping = group.querySelector('.reverb-damping');
  const maxWet = group.querySelector('.reverb-max-wet');
  for (const [control, label] of [[enabled, 'Enable reverb'], [room, 'Reverb room'],
    [preDelay, 'Reverb pre-delay'], [damping, 'Reverb damping'], [maxWet, 'Reverb max wet']]) {
    control.setAttribute('aria-label', label + ' ' + player.name);
  }

  function updateControls() {
    for (const [control, unit] of [[preDelay, ' ms'], [damping, '%'], [maxWet, '%']]) {
      const display = control.value + unit;
      control.parentElement.querySelector('.slider-value').value = display;
      control.setAttribute('aria-valuetext', display);
    }
    player.reverbSettings = {
      enabled: enabled.checked,
      duration: Number(room.value),
      preDelay: Number(preDelay.value) / 1000,
      damping: Number(damping.value) / 100,
      maxWet: Number(maxWet.value) / 100
    };
    if (player.reverb) updateReverb(player, gains[index], context.currentTime);
  }

  for (const control of [enabled, room]) control.addEventListener('change', updateControls);
  for (const control of [preDelay, damping, maxWet]) {
    const field = control.parentElement.querySelector('.slider-value');
    const unit = control === preDelay ? 'ms' : '%';
    field.setAttribute('aria-label', control.getAttribute('aria-label') + ' value');
    field.onchange = () => {
      const match = field.value.trim().match(/^(\d+(?:[.,]\d+)?)\s*(ms|%)?$/i);
      if (match && (!match[2] || match[2].toLowerCase() === unit)) control.value = Number(match[1].replace(',', '.'));
      updateControls();
    };
    field.onkeydown = event => { if (event.key === 'Enter') field.blur(); };
    control.ondblclick = () => { control.value = control.defaultValue; updateControls(); };
    control.addEventListener('input', updateControls);
  }
  updateControls();
}

function makeRoomImpulse(duration) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(2, Math.ceil(rate * duration), rate);
  const rise = rate * 0.018;
  const decay = Math.exp(-7 / buffer.length);
  const smoothing = 1 - Math.exp(-2 * Math.PI * 3200 / rate);
  let seed = 1234567;
  const reflections = [[.007, .019, .035], [.011, .024, .040]];
  for (let channel = 0; channel < 2; channel++) {
    const samples = buffer.getChannelData(channel);
    let envelope = 1;
    let filtered = 0;
    for (let i = 0; i < samples.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 0x80000000 - 1;
      filtered += smoothing * (noise - filtered);
      samples[i] = filtered * envelope * Math.min(1, i / rise);
      envelope *= decay;
    }
    reflections[channel].forEach((time, index) => {
      samples[Math.round(time * rate)] += 0.7 * 0.65 ** index;
    });
  }
  return buffer;
}

function dampingFrequency(damping) {
  const nyquist = context.sampleRate / 2;
  return nyquist * (Math.min(500, nyquist) / nyquist) ** damping;
}

function connectReverb(player, input, weight) {
  const settings = player.reverbSettings;
  const dry = context.createGain();
  const wet = context.createGain();
  const mix = context.createGain();
  const preDelay = context.createDelay(0.15);
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = -3;
  filter.frequency.value = dampingFrequency(settings.damping);
  preDelay.delayTime.value = settings.preDelay;
  input.connect(dry).connect(mix);
  input.connect(preDelay);
  filter.connect(wet).connect(mix);
  const amount = settings.enabled ? (1 - weight) * settings.maxWet : 0;
  dry.gain.value = 1 - amount;
  wet.gain.value = amount;
  player.reverb = { dry, wet, mix, preDelay, filter, amount, currentRoom: null, rooms: new Set(),
    preDelaySeconds: settings.preDelay, damping: settings.damping, bypassTimer: null };
  updateReverb(player, weight, context.currentTime);
  return mix;
}

function releaseReverb(player) {
  const effect = player.reverb;
  if (!effect) return;
  clearTimeout(effect.bypassTimer);
  for (const room of effect.rooms) disconnectRoom(effect, room);
  effect.mix.disconnect();
  player.reverb = null;
}

function disconnectRoom(effect, room) {
  clearTimeout(room.timer);
  effect.preDelay.disconnect(room.node);
  room.node.disconnect();
  room.gain.disconnect();
  effect.rooms.delete(room);
}

function selectReverbRoom(effect, duration, time) {
  if (effect.currentRoom?.duration === duration) return;
  if (!roomImpulses.has(duration)) roomImpulses.set(duration, makeRoomImpulse(duration));
  const node = context.createConvolver();
  const gain = context.createGain();
  node.buffer = roomImpulses.get(duration);
  const previous = effect.currentRoom;
  gain.gain.value = previous ? 0 : 1;
  effect.preDelay.connect(node).connect(gain).connect(effect.filter);
  const room = { node, gain, duration, timer: null };
  effect.rooms.add(room);
  effect.currentRoom = room;
  if (previous) {
    previous.gain.gain.setTargetAtTime(0, time, 0.03);
    gain.gain.setTargetAtTime(1, time, 0.03);
    previous.timer = setTimeout(() => disconnectRoom(effect, previous), 180);
  }
}

function updateReverb(player, weight, time) {
  const effect = player.reverb;
  const settings = player.reverbSettings;
  if (settings.preDelay !== effect.preDelaySeconds) {
    effect.preDelay.delayTime.setTargetAtTime(settings.preDelay, time, 0.02);
    effect.preDelaySeconds = settings.preDelay;
  }
  if (settings.damping !== effect.damping) {
    effect.filter.frequency.setTargetAtTime(dampingFrequency(settings.damping), time, 0.02);
    effect.damping = settings.damping;
  }
  if (settings.enabled) {
    clearTimeout(effect.bypassTimer);
    effect.bypassTimer = null;
    selectReverbRoom(effect, settings.duration, time);
  } else if (effect.currentRoom && effect.bypassTimer === null) {
    effect.bypassTimer = setTimeout(() => {
      for (const room of effect.rooms) disconnectRoom(effect, room);
      effect.currentRoom = null;
      effect.bypassTimer = null;
    }, 120);
  }

  const amount = settings.enabled ? (1 - weight) * settings.maxWet : 0;
  if (amount === effect.amount) return;
  effect.dry.gain.setTargetAtTime(1 - amount, time, 0.02);
  effect.wet.gain.setTargetAtTime(amount, time, 0.02);
  effect.amount = amount;
}

