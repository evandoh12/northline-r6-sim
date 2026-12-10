import {setupUsb} from './usb.js?v=1';
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export async function start() {
  const data = await fetch('./model.json').then(r => r.json());
  const canvas = document.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({canvas, antialias:true, alpha:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const themeToggle = document.querySelector('#dark');
  try { themeToggle.checked = localStorage.getItem('r6-dark') !== 'false'; } catch {}
  document.body.classList.toggle('dark', themeToggle.checked);
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 5000);
  camera.up.set(0,0,1);
  const orbit = new OrbitControls(camera, canvas);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x78939b, 2));
  const key = new THREE.DirectionalLight(0xffffff, 3);
  key.position.set(250,-400,650);
  scene.add(key);
  const nodes = new Map(), axes = [];
  const radians = THREE.MathUtils.degToRad;
  for (const n of data.nodes) {
    const group = new THREE.Group();
    group.position.fromArray(n.position);
    group.rotation.set(...n.rotation.map(radians));
    (nodes.get(n.parent) || scene).add(group);
    nodes.set(n.id, group);
    if (n.joint != null) axes[n.joint] = {group, factor:n.factor ?? 1, offset:n.offset ?? 0};
  }
  const loader = new STLLoader();
  const requested = new URLSearchParams(location.search).get('part');
  const printIds = Object.keys(data.parts).filter(id => data.parts[id].includes('print-parts'));
  if (printIds.includes(requested)) {
    const label = id => id.split('_MG996R')[0].replaceAll('_', ' ');
    document.querySelector('.caption h1').textContent = label(requested);
    document.querySelector('.caption p').textContent = 'Drag to rotate · Scroll to zoom';
    document.querySelector('aside:last-child').hidden = true;
    document.querySelector('main').style.gridTemplateColumns = '190px minmax(0,1fr)';
    document.querySelector('aside small').textContent = 'Choose a part to inspect it in 3D.';
    const assembly = document.querySelector('#assembly');
    assembly.disabled = false;
    assembly.textContent = 'View full assembly';
    assembly.onclick = () => location.assign('./');
    for (const id of printIds) {
      const button = document.createElement('button');
      button.textContent = label(id);
      button.setAttribute('aria-pressed', String(id === requested));
      button.onclick = () => location.assign('?part=' + encodeURIComponent(id));
      document.querySelector('#parts').append(button);
    }
    document.querySelector('#display').hidden = true;
    document.querySelector('#status').textContent = 'Part inspection';
    const geometry = await loader.loadAsync(data.parts[requested]).catch(error => {
      document.querySelector('.caption p').textContent = 'Could not load this part. Refresh to retry.';
      throw error;
    });
    geometry.center();
    geometry.computeBoundingSphere();
    scene.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
      color:0xff6925, side:THREE.DoubleSide
    })));
    function fitPart() {
      const {width, height} = canvas.parentElement.getBoundingClientRect();
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const half = radians(camera.fov / 2);
      const angle = Math.min(half, Math.atan(Math.tan(half) * camera.aspect));
      orbit.target.set(0, 0, 0);
      camera.position.set(1, -1.6, 0.85).normalize()
        .multiplyScalar(geometry.boundingSphere.radius * 1.35 / Math.sin(angle));
      orbit.update();
      renderer.render(scene, camera);
    }
    orbit.addEventListener('change', () => renderer.render(scene, camera));
    document.querySelector('#fit').onclick = fitPart;
    new ResizeObserver(fitPart).observe(canvas.parentElement);
    fitPart();
    return;
  }
  const meshes = new Map(await Promise.all(Object.entries(data.parts).map(async ([id,url]) =>
    [id, await loader.loadAsync(url)])));
  const printed = [], hardware = [], pieces = [];
  for (const i of data.instances) {
    const color = data.parts[i.part].includes('print-parts') ? 0xff6925 : 0x424e62;
    const mesh = new THREE.Mesh(meshes.get(i.part), new THREE.MeshStandardMaterial({color,side:THREE.DoubleSide}));
    mesh.position.fromArray(i.position);
    mesh.rotation.set(...i.rotation.map(radians));
    nodes.get(i.node).add(mesh);
    pieces.push({mesh, part:i.part, node:i.node, home:mesh.position.clone()});
    if (data.parts[i.part].includes("print-parts")) {
      printed.push(mesh);
      const button = document.createElement("button");
      button.textContent = i.part.split("_MG996R")[0].replaceAll("_"," ");
      button.setAttribute("aria-pressed","false");
      button.onclick = () => {
        const select = button.getAttribute("aria-pressed") !== "true";
        document.querySelectorAll("#parts button").forEach(b=>b.setAttribute("aria-pressed","false"));
        printed.forEach(p=>p.material.color.setHex(0xff6925));
        button.setAttribute("aria-pressed",String(select));
        if(select) mesh.material.color.setHex(0x28cbef);
      };
      document.querySelector("#parts").append(button);
    } else hardware.push(mesh);
  }
  // The R3 jaw tips meet 11.409534 degrees past the mesh's neutral pose.
  const closedAngle = -11.409534;
  const maxOpening = data.limits[5][1];
  axes[5].offset = closedAngle;
  axes[5].factor = (maxOpening - closedAngle) / maxOpening;
  const names = ['Base','Shoulder','Elbow','Wrist pitch','Wrist roll','Gripper'];
  let playing = false;
  let phase = 0;
  let lastFrame;
  let blend = 0;
  const pose = [...data.home];
  let initialPose = [...pose];

  function animateDemo(now) {
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    phase = (phase + dt / 14) % 1;
    blend = Math.min(1, blend + dt / 1.5);
    const cycle = phase * Math.PI * 2;
    const sweep = Math.sin(cycle);
    const reach = Math.pow(sweep, 4);
    const grip = THREE.MathUtils.smoothstep(-Math.cos(cycle), -0.24, 0.24);
    const target = [
      -48 * sweep,
      -35 + 30 * reach,
      48 - 32 * reach,
      12 * Math.sin(2 * cycle) - 10 * reach,
      30 * Math.sin(cycle - 0.45),
      52 * (1 - grip)
    ];
    const weight = THREE.MathUtils.smootherstep(blend, 0, 1);
    controls.forEach((set, j) => set(THREE.MathUtils.lerp(initialPose[j], target[j], weight)));
  }
  const demo = document.querySelector('#demo');
  function stop() { blend = 0; playing = false; demo.textContent = 'Play demo'; }
  let usb;
  const controls = names.map((name,j) => {
    const label = document.createElement('label'), value = document.createElement('output');
    const slider = document.createElement('input');
    slider.type = 'range';
    [slider.min,slider.max] = data.limits[j];
    slider.setAttribute('aria-label',name);
    const ends = document.createElement("span");
    ends.className = "ends";
    for(const bound of data.limits[j]) {
      const mark = document.createElement("span");
      mark.textContent = bound + "\u00b0";
      ends.append(mark);
    }
    label.append(name,value,slider,ends);
    document.querySelector('#joints').append(label);
    function set(angle) {
      pose[j] = Number(angle);
      slider.value = Math.round(angle);
      const [min, max] = data.limits[j];
      slider.style.setProperty('--level', ((slider.value - min) * 100 / (max - min)) + '%');
      value.textContent = usb?.live && usb.selected(j) ? usb.angleFor(j) + '° USB' : slider.value + '°';
      const axis = axes[j];
      axis.group.rotation.z = radians(pose[j]*axis.factor + axis.offset);
    }
    slider.oninput = () => {
      const next = slider.value;
      if (replaying && usb.live) return usb.stop();
      stopReplay();
      stop();
      set(next);
      usb.queue(j);
    };
    set(data.home[j]);
    return set;
  });
  const record = document.querySelector('#record');
  const replay = document.querySelector('#replay');
  const loop = document.querySelector('#loop');
  const message = document.querySelector('#motionStatus');
  const storageKey = 'northline-r6-motion-v1';
  const limit = 120000;
  let frames = [];
  let recording = null;
  let replaying = false;
  let started = 0;
  let cursor = 0;
  let saved = false;

  function seconds(ms) {
    return (ms / 1000).toFixed(1) + ' s';
  }

  function showRecording() {
    replay.disabled = !frames.length;
    if (frames.length) {
      message.textContent = seconds(frames.at(-1).time) +
        (saved ? ' saved in this browser.' : ' available in this tab.');
    }
  }

  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(stored) && stored.length >= 2 && stored[0].time === 0 &&
        stored.every((frame, i) => Number.isFinite(frame.time) && frame.time <= limit &&
          (!i || frame.time > stored[i - 1].time) && Array.isArray(frame.pose) &&
          frame.pose.length === 6 && frame.pose.every((angle, j) =>
            Number.isFinite(angle) && angle >= data.limits[j][0] && angle <= data.limits[j][1]))) {
      frames = stored;
      saved = true;
      showRecording();
    }
  } catch { /* Storage can be unavailable in private browsing. */ }

  function finishRecording() {
    if (!recording) return;
    const time = Math.min(limit, performance.now() - started);
    if (time > recording.at(-1).time) recording.push({time, pose:[...pose]});
    const moved = recording.some(frame => frame.pose.some((angle,j) => angle !== recording[0].pose[j]));
    if (moved) {
      frames = recording;
      saved = false;
      try {
        localStorage.setItem(storageKey, JSON.stringify(frames));
        saved = true;
      } catch { /* Replay still works in memory. */ }
    }
    recording = null;
    record.textContent = 'Record';
    record.setAttribute('aria-pressed', 'false');
    showRecording();
    if (!moved) message.textContent = frames.length ? 'No movement. Previous recording kept.' : 'Move a slider while recording.';
  }

  function stopReplay() {
    if (!replaying) return;
    replaying = false;
    replay.textContent = 'Replay';
    showRecording();
  }

  record.onclick = () => {
    if (recording) return finishRecording();
    if (usb.live && replaying) return usb.stop();
    stopReplay();
    recording = [{time:0, pose:[...pose]}];
    started = performance.now();
    record.textContent = 'Stop';
    record.setAttribute('aria-pressed', 'true');
    replay.disabled = true;
  };

  replay.onclick = () => {
    if (replaying) return usb.live ? usb.stop() : stopReplay();
    if (!frames.length || recording) return;
    stop();
    cursor = 0;
    if (usb.live && !confirm('Move selected servos through this recording' + (loop.checked ? ' repeatedly' : '') + '?')) return;
    started = performance.now();
    replaying = true;
    replay.textContent = 'Stop replay';
    controls.forEach((set,j) => { if (!usb.live || usb.selected(j)) set(frames[0].pose[j]); });
    if (usb.live) usb.replay();
  };

  function updateMotion(now) {
    let time = Math.max(0, now - started);
    if (recording) {
      if (time >= limit) return finishRecording();
      const last = recording.at(-1);
      if (time - last.time >= 16 && pose.some((angle,j) => angle !== last.pose[j])) {
        // Hold the previous position through pauses between slider movements.
        if (time - last.time > 40) recording.push({time:time-16, pose:last.pose});
        recording.push({time, pose:[...pose]});
      }
      message.textContent = 'Recording ' + seconds(time) + ' / 120 s';
    }
    if (!replaying) return;
    const duration = frames.at(-1).time;
    if (time >= duration && loop.checked) {
      time %= duration;
      started = now - time;
      cursor = 0;
    }
    time = Math.min(time, duration);
    while (cursor < frames.length - 2 && frames[cursor + 1].time <= time) cursor++;
    const from = frames[cursor], to = frames[cursor + 1];
    const fraction = (time - from.time) / (to.time - from.time);
    controls.forEach((set,j) => {
      if (!usb.live || usb.selected(j)) set(THREE.MathUtils.lerp(from.pose[j], to.pose[j], fraction));
    });
    if (usb.live) usb.replay();
    message.textContent = seconds(time) + ' / ' + seconds(duration);
    if (time >= duration) stopReplay();
  }

  const box = new THREE.Box3().setFromObject(nodes.get(data.nodes[0].id));
  box.getCenter(orbit.target);
  const grid = new THREE.GridHelper(800, 32, 0xb7c4cb, 0xd8dfe2);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = box.min.z - 1;
  scene.add(grid);
  const radius = box.getSize(new THREE.Vector3()).length()/2;
  camera.position.copy(orbit.target).add(new THREE.Vector3(1,-1.6,0.85).normalize().multiplyScalar(radius*3.8));
  orbit.update();
  const viewDirection = camera.position.clone().sub(orbit.target).normalize();
  orbit.saveState();
  document.querySelector("#fit").onclick = () => orbit.reset();
  document.querySelector("#hardware").onchange = e => hardware.forEach(m=>m.visible=e.target.checked);
  document.querySelector("#grid").onchange = e => grid.visible=e.target.checked;
  document.querySelector("#transparent").onchange = e => printed.forEach(m=>{
    m.material.transparent=e.target.checked;
    m.material.opacity=e.target.checked ? 0.32 : 1;
    m.material.depthWrite=!e.target.checked;
    m.material.needsUpdate=true;
  });
  document.querySelector('#home').onclick = () => {stopReplay(); stop(); controls.forEach((set,j)=>set(data.home[j]));};
  demo.onclick = () => {
    stopReplay();
    if (playing) {
      playing = false;
      demo.textContent = 'Resume demo';
      return;
    }
    if (!blend) initialPose = [...pose];
    playing = true;
    lastFrame = performance.now();
    demo.textContent = 'Pause demo';
  };
  function resize() {
    const {width,height} = canvas.parentElement.getBoundingClientRect();
    renderer.setSize(width,height,false);
    camera.aspect = width/height;
    camera.updateProjectionMatrix();
    orbit.position0.copy(orbit.target0).addScaledVector(viewDirection, radius * 3.6 / Math.min(1, camera.aspect));
    if (!canvas.dataset.sized) {
      orbit.reset();
      canvas.dataset.sized = 'true';
    }
  }
  resize();
  new ResizeObserver(resize).observe(canvas.parentElement);
  document.querySelector('fieldset').disabled = false;
  document.querySelector('#status').textContent = 'Ready · 6 joints';
  const dark = themeToggle;
  function theme() {
    document.body.classList.toggle('dark', dark.checked);
    grid.material.transparent = dark.checked;
    grid.material.opacity = dark.checked ? 0.11 : 1;
  }
  dark.onchange = () => {
    theme();
    try { localStorage.setItem('r6-dark', dark.checked); } catch {}
  };
  theme();
  const assembly = document.querySelector('#assembly');
  const caption = document.querySelector('.caption p');
  const subtitle = caption.textContent;
  const stages = pieces.filter(p => printed.includes(p.mesh));
  let tour;
  function spread(amount) {
    for (const p of pieces) p.mesh.position.copy(p.home).addScaledVector(p.offset, amount(p.stage));
  }
  function endTour() {
    spread(() => 0);
    controls.forEach((set,j) => set(tour.pose[j]));
    hardware.forEach(m => m.visible = document.querySelector('#hardware').checked);
    camera.position.copy(tour.camera);
    orbit.target.copy(tour.target);
    orbit.update();
    document.querySelector('fieldset').disabled = false;
    document.querySelector('#hardware').disabled = false;
    document.querySelector('#fit').disabled = false;
    assembly.textContent = 'Show Assembly';
    caption.textContent = subtitle;
    tour = null;
    document.querySelector("#usbButton").disabled = false;
  }
  assembly.disabled = false;
  assembly.onclick = () => {
    if (usb.live) return;
    if (tour) return endTour();
    document.querySelector("#usbButton").disabled = true;
    finishRecording();
    stopReplay();
    stop();
    tour = {start:performance.now(), camera:camera.position.clone(), target:orbit.target.clone(),
      pose:[...pose]};
    controls.forEach((set,j) => set(data.home[j]));
    hardware.forEach(m => m.visible = true);
    for (const p of pieces) {
      p.stage = stages.findIndex(s => s.node === p.node);
      const side = printed.includes(p.mesh) ? 0 : p.part.includes('horn') ? -65 : 65;
      p.offset = new THREE.Vector3(side,0,p.stage*55)
        .applyQuaternion(p.mesh.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    }
    spread(() => 1);
    const sphere = new THREE.Box3().setFromObject(nodes.get(data.nodes[0].id)).getBoundingSphere(new THREE.Sphere());
    const half = radians(camera.fov/2);
    const angle = Math.min(half,Math.atan(Math.tan(half)*camera.aspect));
    orbit.target.copy(sphere.center);
    camera.position.copy(tour.camera).sub(tour.target).normalize().multiplyScalar(sphere.radius*1.1/Math.sin(angle)).add(sphere.center);
    orbit.update();
    spread(() => 0);
    document.querySelector('fieldset').disabled = true;
    document.querySelector('#hardware').disabled = true;
    document.querySelector('#fit').disabled = true;
    assembly.textContent = 'Exit assembly';
  };
  usb = setupUsb({
    names, limits:data.limits, pose,
    halt() { stop(); stopReplay(); finishRecording(); },
    refresh() {
      controls.forEach((set,j) => set(pose[j]));
      caption.textContent = usb?.live ? 'Scaled preview · No position feedback' : subtitle;
    }
  });
  const mode = new URLSearchParams(location.search).get('mode');
  if (mode === 'demo') demo.click();
  if (mode === 'assembly') assembly.click();
  renderer.setAnimationLoop(now => {
    if (tour) {
      const elapsed = (now-tour.start)/1000;
      const step = (elapsed-2.7)/1.4;
      const smooth = x => THREE.MathUtils.smoothstep(x,0,1);
      spread(stage => smooth(elapsed/1.4)*(1-smooth(step-stage)));
      caption.textContent = step < 0 ? 'Exploded view' : step >= stages.length ? 'Assembly complete'
        : (Math.floor(step)+1)+' / '+stages.length+' · '+stages[Math.floor(step)].part.split('_MG996R')[0].replaceAll('_',' ');
      if (step > stages.length+1) endTour();
    }
    if (playing) animateDemo(now);
    updateMotion(now);
    renderer.render(scene,camera);
  });
}



