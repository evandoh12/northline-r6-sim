export function setupUsb({names, limits, pose, halt, refresh}) {
  const get = id => document.getElementById(id);
  const panel = get('usbPanel');
  const status = get('status');
  const connect = get('connectUsb');
  const enable = get('enableLive');
  const release = get('releaseUsb');
  const sliders = [...document.querySelectorAll('#joints input')];
  const channels = names.map((name, j) => {
    const row = get('channels').insertRow();
    row.innerHTML = '<td><label><input type="checkbox"> ' + name + '</label></td>' +
      '<td><input type="number" min="80" max="100" value="80" required aria-label="' + name + ' minimum"></td>' +
      '<td><input type="number" min="80" max="100" value="100" required aria-label="' + name + ' maximum"></td>' +
      '<td><input type="checkbox" aria-label="Reverse ' + name + '"></td>';
    const [selected, low, high, reverse] = row.querySelectorAll('input');
    return {selected, low, high, reverse, j};
  });
  let session;
  let live = false;
  let waiting = false;
  let pending = new Map();
  let timer;
  let lastSent = [];
  let feedback = 'Simulation';
  const message = text => get('usbMessage').textContent = text;

  function render() {
    status.textContent = live ? feedback : session?.ready ? 'USB · Simulation' : 'Simulation';
    document.body.classList.toggle('live', live);
    get('usbStop').hidden = !live;
    get('usbButton').textContent = live ? 'USB settings' : 'USB control';
    connect.textContent = session ? 'Disconnect' : 'Connect USB';
    connect.disabled = !navigator.serial || waiting;
    release.disabled = !session?.ready || waiting;
    enable.disabled = !session?.ready || waiting;
    get('calibration').disabled = live || waiting;
    get('demo').disabled = get('home').disabled = live;
    sliders.forEach((slider,j) => slider.disabled = live && !channels[j].selected.checked);
    refresh();
  }

  function stop() {
    clearTimeout(timer);
    pending.clear();
    lastSent = [];
    if (live) {
      live = false;
      halt();
      message('Simulation active. No further moves queued. Servos may still hold.');
    }
    render();
  }

  async function disconnect(reason) {
    const current = session;
    if (!current) return;
    session = null;
    waiting = true;
    stop();
    clearTimeout(current.timeout);
    message(reason);
    try {
      await current.reader.cancel().catch(() => {});
      current.reader.releaseLock();
      current.writer.releaseLock();
      await current.port.close();
    } catch { message(reason + ' Check the USB connection.'); }
    waiting = false;
    render();
    if (!panel.open) status.textContent = reason;
  }

  function send(command) {
    const current = session;
    current.expected = command === 'RELEASE' ? 'OK released' : 'OK ' + command;
    current.timeout = setTimeout(() => {
      if (session === current) disconnect('Arduino response timed out');
    }, 1200);
    current.writer.write(new TextEncoder().encode(command + '\n')).catch(() => {
      if (session === current) disconnect('USB write failed');
    });
  }

  function pump() {
    if (!session?.ready || session.expected || !live || !pending.size) return;
    const [j, angle] = pending.entries().next().value;
    pending.delete(j);
    lastSent[j] = angle;
    send('SET ' + (j + 1) + ' ' + angle);
  }

  function receive(current, line) {
    if (!line || session !== current) return;
    if (line === 'Ready' && !current.ready) {
      clearTimeout(current.timeout);
      current.ready = true;
      message('Arduino ready. Select joints and check the limits before enabling live control.');
      render();
      return;
    }
    if (line !== current.expected) {
      disconnect('Unexpected Arduino response. Live control off.');
      return;
    }
    clearTimeout(current.timeout);
    current.expected = null;
    if (line === 'OK released') {
      message('Arduino confirmed release of all servos.');
      render();
    } else if (live) {
      const [, , joint, angle] = line.split(' ');
      feedback = 'Live · ' + names[joint - 1] + ' ' + angle + '°';
      status.textContent = feedback;
      timer = setTimeout(pump, 8);
    }
  }

  async function read(current) {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (session === current) {
        const {value, done} = await current.reader.read();
        if (done) break;
        const lines = (buffer + decoder.decode(value, {stream:true})).split('\n');
        buffer = lines.pop();
        if (buffer.length > 128) break;
        for (const line of lines) receive(current, line.trim());
      }
    } catch { /* A removed USB cable ends the read loop. */ }
    if (session === current) disconnect('USB disconnected');
  }

  connect.onclick = async () => {
    if (session) return disconnect('USB disconnected');
    waiting = true;
    render();
    let port;
    try {
      port = await navigator.serial.requestPort();
      await port.open({baudRate:115200});
      session = {port, reader:port.readable.getReader(), writer:port.writable.getWriter()};
      message('Waiting for Ready. Press Arduino reset if needed.');
      session.timeout = setTimeout(() => disconnect('No Ready signal. Check sketch and reconnect.'), 15000);
      read(session);
    } catch (error) {
      if (port?.readable) await port.close().catch(() => {});
      message(error.name === 'NotFoundError' ? 'No port selected.' : error.message);
    } finally {
      waiting = false;
      render();
    }
  };

  enable.onclick = () => {
    if (!session?.ready || session.expected) return message('Wait for the Arduino response.');
    const active = channels.filter(c => c.selected.checked);
    if (!active.length) return message('Select at least one joint.');
    for (const c of active) {
      if (!c.low.checkValidity() || !c.high.checkValidity() || c.low.valueAsNumber >= c.high.valueAsNumber)
        return message('Use increasing whole numbers from 80 to 100 for ' + names[c.j] + '.');
    }
    halt();
    live = true;
    feedback = 'Live · Move a selected joint';
    render();
    panel.close();
  };
  release.onclick = () => {
    if (!session?.ready || session.expected) return message('Wait for the Arduino response.');
    if (!confirm('Support the arm first. Release holding torque on all six servos?')) return;
    stop();
    send('RELEASE');
    message('Waiting for release confirmation…');
  };
  get('usbButton').hidden = false;
  get('usbButton').onclick = () => {
    if (live) stop();
    panel.showModal();
  };
  get('dismissUsb').onclick = () => panel.close();
  get('usbStop').onclick = stop;
  document.addEventListener('visibilitychange', () => { if (document.hidden && live) stop(); });
  window.addEventListener('pagehide', () => { if (session) disconnect('USB disconnected'); });
  document.addEventListener('keydown', e => { if (live && e.key === 'Escape') stop(); });
  message(navigator.serial ? 'Simulation active. Connecting sends no movement commands.' :
    'Open this page in desktop Chrome or Edge to use Web Serial.');
  render();

  function angleFor(j) {
    const c = channels[j];
    const [min,max] = limits[j];
    const fraction = (pose[j] - min) / (max - min);
    const low = c.low.valueAsNumber, high = c.high.valueAsNumber;
    return Math.round(low + (high - low) * (c.reverse.checked ? 1 - fraction : fraction));
  }
  function queue(j) {
    if (!live || !channels[j].selected.checked) return;
    const angle = angleFor(j);
    if (!Number.isInteger(angle) || angle < 80 || angle > 100) return stop();
    if (angle === lastSent[j]) pending.delete(j);
    else pending.set(j, angle);
    pump();
  }
  return {get live() {return live;}, queue, stop, angleFor,
    selected: j => channels[j].selected.checked,
    replay: () => channels.forEach(c => queue(c.j))};
}
