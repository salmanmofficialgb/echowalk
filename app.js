const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const statusBadge = document.getElementById("statusBadge");
const alertBox = document.getElementById("alertBox");
const startBtn = document.getElementById("startBtn");
const testVoiceBtn = document.getElementById("testVoiceBtn");
const muteBtn = document.getElementById("muteBtn");
const askBtn = document.getElementById("askBtn");
const namePromptRow = document.getElementById("namePromptRow");
const nameInput = document.getElementById("nameInput");
const saveNameBtn = document.getElementById("saveNameBtn");

let model = null;
let running = false;
let rafId = null;
let voiceEnabled = true;
let isSpeaking = false;
let speakSafetyTimer = null;
let activeRecognition = null;
let lastAlertTime = 0;
let lastReallyCloseTime = 0;
let lastAlertKey = "";
let userName = "";
let greetingDone = false;
let preferredVoice = null;
let latestConfirmed = [];

const CONFIDENCE_THRESHOLD = 0.65;
const GLOBAL_COOLDOWN_MS = 2800;
const SAME_SCENE_COOLDOWN_MS = 5000;
const APPROACHING_COOLDOWN_MS = 2400;
const REALLY_CLOSE_COOLDOWN_MS = 2200;
const CONFIRM_FRAMES_REQUIRED = 4;
const SPEAK_TIMEOUT_MS = 8000;
const VOWEL_START = /^[aeiou]/i;

// Approximate real-world heights (meters) for pinhole distance estimates.
const KNOWN_HEIGHT_M = {
  person: 1.7,
  chair: 0.85,
  couch: 0.9,
  bed: 0.65,
  "dining table": 0.75,
  car: 1.5,
  motorcycle: 1.1,
  bus: 3.1,
  truck: 3.2,
  bicycle: 1.05,
  backpack: 0.45,
  "potted plant": 0.55,
  door: 2.0
};

const frameStreak = new Map();
const trackingByLabel = new Map(); // { meters, fillRatio, priority, lastSeen }
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

function pickBestVoice() {
  if (!("speechSynthesis" in window)) return;
  const voices = window.speechSynthesis.getVoices();
  preferredVoice =
    voices.find(v => /natural|neural|google.*english|samantha|daniel|karen/i.test(v.name)) ||
    voices.find(v => v.lang && v.lang.startsWith("en-")) ||
    voices[0] ||
    null;
}

if ("speechSynthesis" in window) {
  window.speechSynthesis.onvoiceschanged = pickBestVoice;
  pickBestVoice();
}

function setStatus(text, cls) {
  statusBadge.textContent = text;
  statusBadge.className = `badge ${cls || ""}`;
}

function vibratePhone(pattern) {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(pattern);
    } catch (_) {}
  }
}

function clearSpeakState() {
  isSpeaking = false;
  if (speakSafetyTimer) {
    clearTimeout(speakSafetyTimer);
    speakSafetyTimer = null;
  }
}

function syncMuteButton() {
  muteBtn.textContent = voiceEnabled ? "Voice: ON" : "Voice: OFF";
  muteBtn.setAttribute("aria-pressed", String(!voiceEnabled));
}

function speak(text, force = false, onEndCallback = null) {
  if (!voiceEnabled && !force) {
    if (onEndCallback) onEndCallback();
    return;
  }
  if (!("speechSynthesis" in window)) {
    if (onEndCallback) onEndCallback();
    return;
  }

  if (isSpeaking && !window.speechSynthesis.speaking) {
    clearSpeakState();
  }

  if (!force && (isSpeaking || window.speechSynthesis.speaking)) {
    if (onEndCallback) onEndCallback();
    return;
  }

  if (force) {
    window.speechSynthesis.cancel();
    clearSpeakState();
  }

  isSpeaking = true;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearSpeakState();
    if (onEndCallback) onEndCallback();
  };

  speakSafetyTimer = setTimeout(finish, SPEAK_TIMEOUT_MS);

  const utter = new SpeechSynthesisUtterance(text);
  if (preferredVoice) utter.voice = preferredVoice;
  utter.lang = preferredVoice?.lang || "en-US";
  utter.rate = 1.04;
  utter.pitch = 1.0;
  utter.volume = 1.0;

  utter.onend = finish;
  utter.onerror = finish;

  window.speechSynthesis.speak(utter);
}

function stopRecognition() {
  if (!activeRecognition) return;
  const current = activeRecognition;
  activeRecognition = null;
  try {
    current.abort();
  } catch (_) {}
}

function startRecognition(handlers) {
  if (!SpeechRec) return false;
  stopRecognition();

  try {
    const recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    activeRecognition = recognition;

    recognition.onresult = (event) => {
      if (activeRecognition === recognition) activeRecognition = null;
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      handlers.onResult?.(transcript);
    };

    recognition.onerror = (event) => {
      if (activeRecognition === recognition) activeRecognition = null;
      handlers.onError?.(event);
    };

    recognition.onend = () => {
      if (activeRecognition === recognition) activeRecognition = null;
    };

    recognition.start();
    return true;
  } catch (err) {
    activeRecognition = null;
    handlers.onError?.(err);
    return false;
  }
}

function formatItemNoun(label) {
  const clean = label.toLowerCase().trim();
  const article = VOWEL_START.test(clean) ? "an" : "a";
  return `${article} ${clean}`;
}

function formatDistancePhrase(item) {
  if (item.meters != null) {
    const rounded = item.meters < 1 ? item.meters.toFixed(1) : (Math.round(item.meters * 2) / 2).toFixed(1);
    const unit = Number(rounded) === 1 ? "meter" : "meters";
    return `about ${rounded} ${unit} ${item.zone}`;
  }
  return item.zone;
}

function joinItemsNaturally(items) {
  const uniqueItems = [];
  const seen = new Set();

  for (const item of items) {
    if (!seen.has(item.label)) {
      seen.add(item.label);
      uniqueItems.push(item);
    }
  }

  if (!uniqueItems.length) return "Looks clear ahead.";

  const first = uniqueItems[0];
  const firstText = `${formatItemNoun(first.label)} ${formatDistancePhrase(first)}`;

  if (uniqueItems.length === 1) {
    return `I see ${firstText}.`;
  }
  if (uniqueItems.length === 2) {
    return `I see ${firstText} and ${formatItemNoun(uniqueItems[1].label)}.`;
  }

  const rest = uniqueItems.slice(1, -1).map(i => formatItemNoun(i.label)).join(", ");
  const last = formatItemNoun(uniqueItems[uniqueItems.length - 1].label);
  return `I see ${firstText}${rest ? `, ${rest}` : ""}, and ${last}.`;
}

function describeAhead() {
  if (!latestConfirmed.length) {
    const clearMsg = `Looks clear ahead${userName ? `, ${userName}` : ""}.`;
    alertBox.textContent = clearMsg;
    speak(clearMsg, true);
    return;
  }

  const summary = joinItemsNaturally(latestConfirmed.slice(0, 3));
  alertBox.textContent = summary;
  speak(summary, true);
}

function listenForCommand() {
  alertBox.textContent = "Listening... ask what's ahead, or say pause/resume.";
  const started = startRecognition({
    onResult: (transcript) => {
      const said = transcript.toLowerCase().trim();
      if (said.includes("pause") || said.includes("mute") || said.includes("quiet")) {
        voiceEnabled = false;
        syncMuteButton();
        speak("Okay, pausing alerts.", true);
      } else if (said.includes("resume") || said.includes("unmute") || said.includes("start talking")) {
        voiceEnabled = true;
        syncMuteButton();
        speak("Alerts are back on.", true);
      } else {
        describeAhead();
      }
    },
    onError: () => describeAhead()
  });

  if (!started) {
    describeAhead();
  }
}

function cleanSpokenName(raw) {
  return raw
    .replace(/^(my name is|i am|im|i'm|it's|its|call me)\s+/i, "")
    .replace(/[^a-zA-Z\s'-]/g, "")
    .trim();
}

function completeWelcome(name) {
  const cleaned = cleanSpokenName(name);
  if (!cleaned || greetingDone) return;
  userName = cleaned;
  greetingDone = true;
  stopRecognition();
  namePromptRow.classList.add("hidden");

  const welcomeMsg = `Hey ${userName}, good to have you with me. I've got your back on the walk.`;
  alertBox.textContent = welcomeMsg;
  speak(welcomeMsg, true);
}

function askForName() {
  if (greetingDone) return;
  const question = "Hey there, what should I call you?";
  alertBox.textContent = `${question} (Say your name or type below)`;
  namePromptRow.classList.remove("hidden");

  speak(question, true, () => {
    if (greetingDone || !running) return;
    startRecognition({
      onResult: (transcript) => completeWelcome(transcript),
      onError: () => {
        if (!greetingDone) {
          alertBox.textContent = "Didn't catch that—type your name below or tap Start again.";
        }
      }
    });
  });
}

saveNameBtn.addEventListener("click", () => completeWelcome(nameInput.value));
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    completeWelcome(nameInput.value);
  }
});

testVoiceBtn.addEventListener("click", () => {
  const testMsg = "Hey, I'm ready whenever you start walking.";
  vibratePhone([100]);
  speak(testMsg, true);
  alertBox.textContent = testMsg;
});

muteBtn.addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;
  syncMuteButton();
  if (!voiceEnabled && "speechSynthesis" in window) {
    clearSpeakState();
    window.speechSynthesis.cancel();
  } else if (voiceEnabled) {
    speak("Voice alerts are back on.", true);
  }
});

askBtn.addEventListener("click", () => listenForCommand());

function getCoverTransform(srcW, srcH, dstW, dstH) {
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const offsetX = (dstW - drawW) / 2;
  const offsetY = (dstH - drawH) / 2;
  return { scale, offsetX, offsetY };
}

function getZone(bbox, frameWidth) {
  const centerX = bbox[0] + bbox[2] / 2;
  const ratio = centerX / frameWidth;
  if (ratio < 0.35) return "on your left";
  if (ratio > 0.65) return "on your right";
  return "ahead";
}

function estimateMetrics(bbox, frameWidth, frameHeight, label) {
  const [, , w, h] = bbox;
  const areaRatio = (w * h) / Math.max(1, frameWidth * frameHeight);
  const spanRatio = Math.max(w / Math.max(1, frameWidth), h / Math.max(1, frameHeight));
  const fillsScreen = areaRatio >= 0.55 || spanRatio >= 0.85;

  const knownHeight = KNOWN_HEIGHT_M[label.toLowerCase()];
  let meters = null;
  if (knownHeight && h > 12) {
    // Rough mobile focal-length proxy; calibrate per device for tighter accuracy.
    const focalPx = frameHeight * 0.9;
    meters = Math.max(0.3, Math.min(15, (knownHeight * focalPx) / h));
  }

  let priority = 1;
  if (fillsScreen || (meters != null && meters <= 1.0) || areaRatio >= 0.3) {
    priority = 3;
  } else if ((meters != null && meters <= 2.5) || areaRatio >= 0.14) {
    priority = 2;
  }

  return { areaRatio, fillsScreen, meters, priority };
}

function syncCanvasSize() {
  const rect = canvas.getBoundingClientRect();
  const targetW = Math.max(1, Math.round(rect.width || video.videoWidth || 640));
  const targetH = Math.max(1, Math.round(rect.height || video.videoHeight || 480));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
}

startBtn.addEventListener("click", async () => {
  pickBestVoice();
  speak("Starting EchoWalk.", true);

  if (running) return;
  startBtn.disabled = true;
  setStatus("Loading AI...", "loading");
  alertBox.textContent = "Loading AI model (mobilenet_v2)...";

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    video.srcObject = stream;
    await video.play();
    syncCanvasSize();

    model = await cocoSsd.load({ base: "mobilenet_v2" });

    running = true;
    setStatus("Active", "active");
    detectLoop();
    askForName();
  } catch (err) {
    setStatus("Error", "error");
    alertBox.textContent = `Error: ${err.message}`;
    startBtn.disabled = false;
  }
});

async function detectLoop() {
  if (!running || !model) return;

  const predictions = await model.detect(video);
  if (!running || !model) return;

  syncCanvasSize();
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const srcW = video.videoWidth || canvas.width;
  const srcH = video.videoHeight || canvas.height;
  const { scale, offsetX, offsetY } = getCoverTransform(srcW, srcH, canvas.width, canvas.height);

  const seenThisFrame = new Set();
  const confirmed = [];
  const now = Date.now();

  for (const pred of predictions) {
    if (pred.score < CONFIDENCE_THRESHOLD) continue;

    const label = pred.class;
    seenThisFrame.add(label);
    const count = (frameStreak.get(label) || 0) + 1;
    frameStreak.set(label, count);

    if (count < CONFIRM_FRAMES_REQUIRED) continue;

    const [bx, by, bw, bh] = pred.bbox;
    const x = bx * scale + offsetX;
    const y = by * scale + offsetY;
    const w = bw * scale;
    const h = bh * scale;

    const zone = getZone([x, y, w, h], canvas.width);
    const metrics = estimateMetrics([x, y, w, h], canvas.width, canvas.height, label);

    const prev = trackingByLabel.get(label);
    const smoothedMeters =
      metrics.meters == null
        ? null
        : prev?.meters != null
        ? prev.meters * 0.65 + metrics.meters * 0.35
        : metrics.meters;
    const smoothedFill =
      prev?.fillRatio != null
        ? prev.fillRatio * 0.65 + metrics.areaRatio * 0.35
        : metrics.areaRatio;

    const approaching =
      (prev?.meters != null && smoothedMeters != null && prev.meters - smoothedMeters >= 0.45) ||
      (prev?.fillRatio != null && smoothedFill - prev.fillRatio >= 0.12);

    trackingByLabel.set(label, {
      meters: smoothedMeters,
      fillRatio: smoothedFill,
      priority: metrics.priority,
      lastSeen: now
    });

    const strokeColor = metrics.fillsScreen || metrics.priority === 3 ? "#ef4444" : "#22c55e";
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);

    ctx.fillStyle = strokeColor;
    ctx.font = "bold 16px sans-serif";
    const distLabel = smoothedMeters != null ? ` ~${smoothedMeters.toFixed(1)}m` : "";
    ctx.fillText(`${label}${distLabel}`, x, Math.max(18, y - 6));

    confirmed.push({
      label,
      zone,
      meters: smoothedMeters,
      fillsScreen: metrics.fillsScreen,
      approaching,
      priority: metrics.priority,
      score: pred.score
    });
  }

  for (const [label, count] of frameStreak.entries()) {
    if (!seenThisFrame.has(label)) {
      const next = Math.max(0, count - 1);
      frameStreak.set(label, next);
      if (next === 0) trackingByLabel.delete(label);
    }
  }

  if (confirmed.length > 0) {
    confirmed.sort((a, b) => {
      if (b.fillsScreen !== a.fillsScreen) return Number(b.fillsScreen) - Number(a.fillsScreen);
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.score - a.score;
    });

    latestConfirmed = confirmed;
    const top = confirmed[0];
    const approachingItem = confirmed.find(i => i.approaching);
    const sceneItems = confirmed.slice(0, 3);
    const sceneMsg = joinItemsNaturally(sceneItems);
    const sceneKey = sceneItems.map(i => i.label).sort().join("|");

    if (greetingDone) {
      if (top.fillsScreen && now - lastReallyCloseTime > REALLY_CLOSE_COOLDOWN_MS) {
        const msg = `Getting really close to the ${top.label.toLowerCase()} ${top.zone}.`;
        alertBox.textContent = msg;
        vibratePhone([220, 80, 220, 80, 360]);
        speak(msg, true);
        lastReallyCloseTime = now;
        lastAlertTime = now;
        lastAlertKey = `close:${top.label}`;
      } else if (approachingItem && now - lastAlertTime > APPROACHING_COOLDOWN_MS) {
        const distPart =
          approachingItem.meters != null
            ? `, about ${approachingItem.meters.toFixed(1)} meters`
            : "";
        const msg = `You are getting closer to the ${approachingItem.label.toLowerCase()}${distPart}.`;
        alertBox.textContent = msg;
        vibratePhone([110]);
        speak(msg, approachingItem.priority === 3);
        lastAlertTime = now;
        lastAlertKey = `approach:${approachingItem.label}`;
      } else if (
        sceneKey !== lastAlertKey
          ? now - lastAlertTime > GLOBAL_COOLDOWN_MS
          : now - lastAlertTime > SAME_SCENE_COOLDOWN_MS
      ) {
        alertBox.textContent = sceneMsg;
        speak(sceneMsg, false);
        lastAlertTime = now;
        lastAlertKey = sceneKey;
      }
    }
  } else {
    latestConfirmed = [];
    if (greetingDone) {
      alertBox.textContent = `Clear ahead${userName ? `, ${userName}` : ""}`;
    }
  }

  rafId = requestAnimationFrame(detectLoop);
}

syncMuteButton();
