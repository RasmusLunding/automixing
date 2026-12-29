const signalsmithUrl = './SignalsmithStretch-1.3.2.js';
let signalsmithModule;

function makeStretchBuffers(buffer) {
  // Signalsmith reads forward. Store separate forward and reversed regions,
  // with silence between them so the analysis window never sees the other region.
  // Allow for a 180 ms window plus a 90 ms hop at the minimum overlap.
  const pad = Math.ceil(buffer.sampleRate * 0.27);
  const span = buffer.length + pad * 2;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => {
    const source = buffer.getChannelData(index);
    const data = new Float32Array(span * 2);
    data.set(source, pad);
    for (let i = 0; i < source.length; i++) data[span + pad + i] = source[source.length - 1 - i];
    return data;
  });
  return { channels, forward: pad / buffer.sampleRate, reverse: (span + pad) / buffer.sampleRate };
}

function configureSignalsmith(node, { blockMs, overlap }) {
  return node.configure({ blockMs, intervalMs: blockMs / overlap, splitComputation: true });
}

async function makeSignalsmithNode(context, buffer, settings) {
  signalsmithModule ??= import(signalsmithUrl).catch(error => {
    signalsmithModule = undefined;
    throw error;
  });
  const { default: createStretch } = await signalsmithModule;
  const node = await createStretch(context, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [buffer.numberOfChannels]
  });
  try {
    const { channels, forward, reverse } = makeStretchBuffers(buffer);
    await configureSignalsmith(node, settings);
    await node.addBuffers(channels, channels.map(channel => channel.buffer));
    return { node, forward, reverse };
  } catch (error) {
    node.port.close();
    throw error;
  }
}

function advanceTransport(transport, now, duration) {
  const position = transport.position + (now - transport.time) * transport.rate;
  if (transport.loop && duration) return ((position % duration) + duration) % duration;
  return Math.max(0, Math.min(duration, position));
}

function scheduleSignalsmith(stretch, transport, duration, semitones = 0) {
  const { time, position, rate, loop } = transport;
  const reverse = rate < 0;
  const start = reverse ? stretch.reverse : stretch.forward;
  return stretch.node.schedule({
    active: rate !== 0,
    input: start + (reverse ? duration - position : position),
    output: time,
    outputTime: time,
    rate: Math.abs(rate),
    semitones,
    loopStart: start,
    loopEnd: loop ? start + duration : start
  });
}

function stopSignalsmith(stretch, time) {
  return stretch.node.schedule({ active: false, output: time, outputTime: time });
}
