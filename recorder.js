function stereoWav(parts, bytes, rate) {
  const header = new DataView(new ArrayBuffer(44));
  function tag(offset, text) {
    for (let i = 0; i < text.length; i++) header.setUint8(offset + i, text.charCodeAt(i));
  }
  tag(0, 'RIFF');
  header.setUint32(4, bytes + 36, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 6, true);
  header.setUint16(32, 6, true);
  header.setUint16(34, 24, true);
  tag(36, 'data');
  header.setUint32(40, bytes, true);
  return new Blob([header, ...parts], {type: 'audio/wav'});
}

function setupRecorder(getMaster) {
  const button = document.getElementById('record-toggle');
  const clock = document.getElementById('record-time');
  const save = document.getElementById('record-save');
  const message = document.getElementById('record-message');
  let ready = false, busy = false, node = null, moduleLoaded = false;
  let take;
  save.onclick = async event => {
    if (!window.showSaveFilePicker) return;
    event.preventDefault();
    const recording = take;
    message.textContent = '';
    try {
      const file = await window.showSaveFilePicker({
        id: 'automixing-recordings',
        suggestedName: save.download,
        types: [{description: 'WAV audio', accept: {'audio/wav': ['.wav']}}]
      });
      const writer = await file.createWritable();
      await writer.write(recording);
      await writer.close();
    } catch (error) {
      if (error.name !== 'AbortError') message.textContent = 'Could not save WAV: ' + error.message;
    }
  };
  function refresh() {
    button.disabled = busy || (!node && !ready);
    button.textContent = node ? 'Stop' : 'Record';
    button.classList.toggle('recording', Boolean(node));
  }
  button.onclick = async () => {
    busy = true;
    refresh();
    if (node) {
      node.port.postMessage('stop');
      return;
    }
    const master = getMaster();
    const context = master.context;
    const parts = [];
    let bytes = 0;
    function finish(error) {
      if (node) {
        master.disconnect(node);
        node.disconnect();
        node.port.close();
        node = null;
      }
      if (bytes) {
        take = stereoWav(parts, bytes, context.sampleRate);
        const url = URL.createObjectURL(take);
        if (save.href) URL.revokeObjectURL(save.href);
        save.href = url;
        save.download = 'Automixing-' + new Date().toISOString().replace(/[:.]/g, '-') + '.wav';
        save.hidden = false;
      }
      parts.length = 0;
      message.textContent = error || '';
      busy = false;
      refresh();
    }
    try {
      await context.resume();
      if (!moduleLoaded) {
        await context.audioWorklet.addModule('./recorder-worklet.js?v=pcm24');
        moduleLoaded = true;
      }
      node = new AudioWorkletNode(context, 'automixing-stereo-recorder', {
        channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [1]
      });
      node.port.onmessage = ({data}) => {
        if (data === 'stopped') return finish();
        if (bytes + data.byteLength > 0xffffffff - 36) return finish('WAV size limit reached. Save this take.');
        parts.push(new Blob([data]));
        bytes += data.byteLength;
        const seconds = Math.floor(bytes / (6 * context.sampleRate));
        const elapsed = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        if (clock.value !== elapsed) clock.value = elapsed;
      };
      node.onprocessorerror = () => finish('Recording interrupted.');
      master.connect(node);
      node.connect(context.destination);
      clock.value = '0:00';
      message.textContent = '';
      busy = false;
      refresh();
    } catch (error) {
      finish('Recorder could not start: ' + error.message);
    }
  };
  return {setReady(value) {
    ready = value;
    refresh();
  }};
}
