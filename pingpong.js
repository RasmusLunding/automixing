function scheduleQuietSwitch(timing, gain, time) {
  // A change during fade-out can use the same zero-gain switch point.
  if (time < timing.switchAt) return timing.switchAt;
  const fade = 0.004;
  const level = Math.min(1, (time - timing.switchAt) / fade);
  gain.cancelScheduledValues(time);
  gain.setValueAtTime(level, time);
  timing.switchAt = time + fade;
  gain.linearRampToValueAtTime(0, timing.switchAt);
  gain.linearRampToValueAtTime(1, timing.switchAt + fade);
  return timing.switchAt;
}

function bindFeedbackDelayControls(player, controls, index) {
  const group = controls.querySelector('.feedback-delay');
  const enabled = group.querySelector('.feedback-delay-enabled');
  const button = group.querySelector('.feedback-delay-toggle');
  const panel = group.querySelector('.feedback-delay-controls');
  const delay = group.querySelector('.feedback-time');
  const feedback = group.querySelector('.feedback-amount');
  const cutoff = group.querySelector('.feedback-cutoff');
  const wet = group.querySelector('.feedback-wet');
  const pingPong = group.querySelector('.feedback-pingpong');
  const ranges = [[delay, 'PingPong Delay time', ' ms'], [feedback, 'Feedback amount', '%'],
    [cutoff, 'Feedback lowpass cutoff', ' Hz'], [wet, 'PingPong Delay wet mix', '%']];
  panel.id = 'feedback-delay-controls-' + (index + 1);
  group.setAttribute('aria-label', 'PingPong Delay ' + player.name);
  enabled.setAttribute('aria-label', 'Enable PingPong Delay ' + player.name);
  button.setAttribute('aria-label', 'PingPong Delay settings ' + player.name);
  button.setAttribute('aria-controls', panel.id);
  pingPong.setAttribute('aria-label', 'PingPong Delay Ping-pong ' + player.name);

  function updateControls(event) {
    for (const [control, , unit] of ranges) {
      const display = control.value + unit;
      control.parentElement.querySelector('.slider-value').value = display;
      control.setAttribute('aria-valuetext', display);
    }
    if (event?.target === delay && event.type === 'input') return;
    player.feedbackSettings = {
      enabled: enabled.checked, seconds: Number(delay.value) / 1000, amount: Number(feedback.value) / 100,
      cutoff: Number(cutoff.value), wet: Number(wet.value) / 100, pingPong: pingPong.checked
    };
    if (player.feedbackDelay) updateFeedbackDelay(player);
  }

  for (const [control, label, unit] of ranges) {
    const field = control.parentElement.querySelector('.slider-value');
    field.setAttribute('aria-label', label + ' value ' + player.name);
    field.onchange = () => {
      const match = field.value.trim().match(/^(\d+(?:[.,]\d+)?)\s*(ms|khz|hz|%)?$/i);
      if (match) {
        const suffix = (match[2] || unit.trim()).toLowerCase();
        if (suffix === unit.trim().toLowerCase() || (control === cutoff && suffix === 'khz')) {
          control.value = Number(match[1].replace(',', '.')) * (suffix === 'khz' ? 1000 : 1);
        }
      }
      updateControls();
    };
    field.onkeydown = event => { if (event.key === 'Enter') field.blur(); };
    control.ondblclick = () => { control.value = control.defaultValue; updateControls(); };
    control.setAttribute('aria-label', label + ' ' + player.name);
    control.addEventListener('input', updateControls);
  }
  for (const control of [enabled, delay, pingPong]) control.addEventListener('change', updateControls);
  updateControls();
}

function prepareFeedbackDelay(player, input, destinations) {
  player.feedbackDelay = { input, destinations, path: null };
  if (player.feedbackSettings.enabled) updateFeedbackDelay(player);
}

function makeFeedbackPath(effect, seconds) {
  const dry = context.createGain();
  const mix = context.createGain();
  const stereoIn = context.createGain();
  stereoIn.channelCount = 2;
  stereoIn.channelCountMode = 'explicit';
  stereoIn.gain.value = 0;
  const pingIn = context.createGain();
  pingIn.channelCount = 1;
  pingIn.channelCountMode = 'explicit';
  pingIn.gain.value = 0;
  const leftRight = context.createChannelSplitter(2);
  const merge = context.createChannelMerger(2);
  const gate = context.createGain();
  const repeats = context.createChannelSplitter(2);
  const wet = context.createGain();
  wet.gain.value = 0;
  effect.input.connect(dry).connect(mix);
  effect.input.connect(stereoIn).connect(leftRight);
  effect.input.connect(pingIn);
  merge.connect(gate).connect(wet).connect(mix);
  gate.connect(repeats);
  const channels = [0, 1].map(index => {
    const delay = context.createDelay(2);
    delay.delayTime.value = seconds;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = -3;
    const same = context.createGain();
    const other = context.createGain();
    same.gain.value = 0;
    other.gain.value = 0;
    leftRight.connect(delay, index);
    delay.connect(merge, 0, index);
    repeats.connect(filter, index);
    filter.connect(same).connect(delay);
    filter.connect(other);
    return { delay, filter, same, other };
  });
  // Feed the first ping to the left, then let the feedback cross to the other side.
  pingIn.connect(channels[0].delay);
  channels.forEach(({ other }, index) => other.connect(channels[1 - index].delay));
  for (const destination of effect.destinations) {
    effect.input.disconnect(destination);
    mix.connect(destination);
  }
  return { dry, stereoIn, pingIn, channels, wet, gate, seconds, switchAt: -Infinity, timer: null,
    nodes: [dry, mix, stereoIn, pingIn, leftRight, merge, gate, repeats, wet,
      ...channels.flatMap(({ delay, filter, same, other }) => [delay, filter, same, other])] };
}

function disconnectFeedbackPath(effect, restoreBypass = false) {
  const path = effect.path;
  if (!path) return;
  clearTimeout(path.timer);
  effect.input.disconnect(path.dry);
  effect.input.disconnect(path.stereoIn);
  effect.input.disconnect(path.pingIn);
  for (const node of path.nodes) node.disconnect();
  effect.path = null;
  if (restoreBypass) {
    for (const destination of effect.destinations) effect.input.connect(destination);
  }
}

function releaseFeedbackDelay(player) {
  const effect = player.feedbackDelay;
  if (!effect) return;
  disconnectFeedbackPath(effect);
  player.feedbackDelay = null;
}

function updateFeedbackDelay(player) {
  const effect = player.feedbackDelay;
  const settings = player.feedbackSettings;
  const time = context.currentTime;
  if (!settings.enabled) {
    const path = effect.path;
    if (path && path.timer === null) {
      path.dry.gain.setTargetAtTime(1, time, 0.015);
      path.wet.gain.setTargetAtTime(0, time, 0.015);
      path.timer = setTimeout(() => disconnectFeedbackPath(effect, true), 100);
    }
    return;
  }

  const fresh = !effect.path;
  const path = effect.path ??= makeFeedbackPath(effect, settings.seconds);
  clearTimeout(path.timer);
  path.timer = null;
  path.dry.gain.setTargetAtTime(1 - settings.wet, time, 0.015);
  if (path.seconds !== settings.seconds) {
    const switchAt = scheduleQuietSwitch(path, path.gate.gain, time);
    for (const { delay } of path.channels) {
      delay.delayTime.cancelScheduledValues(switchAt);
      delay.delayTime.setValueAtTime(settings.seconds, switchAt);
    }
    path.seconds = settings.seconds;
  }
  const set = (parameter, value) => {
    if (fresh) parameter.value = value;
    else parameter.setTargetAtTime(value, time, 0.015);
  };
  const cutoff = Math.min(settings.cutoff, context.sampleRate / 2);
  set(path.stereoIn.gain, Number(!settings.pingPong));
  set(path.pingIn.gain, Number(settings.pingPong));
  for (const { filter, same, other } of path.channels) {
    set(filter.frequency, cutoff);
    set(same.gain, settings.pingPong ? 0 : settings.amount);
    set(other.gain, settings.pingPong ? settings.amount : 0);
  }
  path.wet.gain.setTargetAtTime(settings.wet, time, 0.015);
}

