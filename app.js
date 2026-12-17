const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const statusBadge = document.getElementById("statusBadge");
const alertBox = document.getElementById("alertBox");
const startBtn = document.getElementById("startBtn");
const testVoiceBtn = document.getElementById("testVoiceBtn");
const muteBtn = document.getElementById("muteBtn");
const namePromptRow = document.getElementById("namePromptRow");
const nameInput = document.getElementById("nameInput");
const saveNameBtn = document.getElementById("saveNameBtn");

let model = null;
let running = false;
let voiceEnabled = true;
let lastSpokenText = "";
let lastSpokenTime = 0;
let userName = "";
let greetingDone = false;

const CONFIDENCE_THRESHOLD = 0.65;
const SPEAK_COOLDOWN_MS = 3000;
const CONFIRM_FRAMES_REQUIRED = 2;

const frameStreak = new Map();

function setStatus(text, cls) {
  statusBadge.textContent = text;
  statusBadge.className = `badge ${cls || ""}`;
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

  const now = Date.now();
  if (!force && text === lastSpokenText && now - lastSpokenTime < SPEAK_COOLDOWN_MS) {
    if (onEndCallback) onEndCallback();
    return;
  }

  lastSpokenText = text;
  lastSpokenTime = now;

  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "en-US";
  utter.rate = 1.0;
  utter.volume = 1.0;
  if (onEndCallback) {
    utter.onend = onEndCallback;
    utter.onerror = onEndCallback;
  }
  window.speechSynthesis.speak(utter);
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
  namePromptRow.classList.add("hidden");

  const welcomeMsg = `Hello ${userName}, welcome to Echo Walk.`;
  alertBox.textContent = welcomeMsg;
  speak(welcomeMsg, true);
}

function askForName() {
  if (greetingDone) return;
  const question = "Hello, what's your name?";
  alertBox.textContent = `${question} (Say your name or type below)`;
  namePromptRow.classList.remove("hidden");

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  speak(question, true, () => {
    if (!SpeechRec) return;

    try {
      const recognition = new SpeechRec();
      recognition.lang = "en-US";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript || "";
        completeWelcome(transcript);
      };

      recognition.onerror = () => {
        alertBox.textContent = "Didn't catch that—type your name below or tap Start again.";
      };

      recognition.start();
    } catch (e) {
      console.warn("SpeechRecognition unavailable:", e);
    }
  });
}

saveNameBtn.addEventListener("click", () => {
  completeWelcome(nameInput.value);
});

testVoiceBtn.addEventListener("click", () => {
  speak("EchoWalk voice test working.", true);
  alertBox.textContent = "Playing voice test...";
});

muteBtn.addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;
  muteBtn.textContent = voiceEnabled ? "Voice: ON" : "Voice: OFF";
  if (!voiceEnabled && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
});

function getZone(bbox, width) {
  const centerX = bbox[0] + bbox[2] / 2;
  const ratio = centerX / width;
  if (ratio < 0.35) return "on your left";
  if (ratio > 0.65) return "on your right";
  return "ahead";
}

function getProximity(bbox, width, height) {
  const areaRatio = (bbox[2] * bbox[3]) / (width * height);
  if (areaRatio > 0.25) return { label: "very close", priority: 3 };
  if (areaRatio > 0.10) return { label: "nearby", priority: 2 };
  return { label: "ahead", priority: 1 };
}

startBtn.addEventListener("click", async () => {
  // Unlock speechSynthesis synchronously inside the tap handler
  speak("Starting EchoWalk.", true);

  if (running) return;
  startBtn.disabled = true;
  setStatus("Loading AI...", "loading");
  alertBox.textContent = "Loading stronger AI model (mobilenet_v2)...";

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    video.srcObject = stream;
    await video.play();

    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;

    model = await cocoSsd.load({ base: "mobilenet_v2" });

    running = true;
    setStatus("Active", "active");
    detectLoop();
    askForName();
  } catch (err) {
    console.error(err);
    setStatus("Error", "error");
    alertBox.textContent = `Error: ${err.message}`;
    startBtn.disabled = false;
  }
});

async function detectLoop() {
  if (!running || !model) return;

  const predictions = await model.detect(video);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const seenThisFrame = new Set();
  const confirmed = [];

  for (const pred of predictions) {
    if (pred.score < CONFIDENCE_THRESHOLD) continue;

    const label = pred.class;
    seenThisFrame.add(label);
    const count = (frameStreak.get(label) || 0) + 1;
    frameStreak.set(label, count);

    if (count < CONFIRM_FRAMES_REQUIRED) continue;

    const [x, y, w, h] = pred.bbox;
    const zone = getZone(pred.bbox, canvas.width);
    const prox = getProximity(pred.bbox, canvas.width, canvas.height);

    ctx.strokeStyle = prox.priority === 3 ? "#ef4444" : "#22c55e";
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);

    ctx.fillStyle = prox.priority === 3 ? "#ef4444" : "#22c55e";
    ctx.font = "bold 16px sans-serif";
    const pct = Math.round(pred.score * 100);
    ctx.fillText(`${label} ${pct}%`, x, Math.max(18, y - 6));

    confirmed.push({
      label,
      zone,
      prox,
      score: pred.score
    });
  }

  for (const [label] of frameStreak.entries()) {
    if (!seenThisFrame.has(label)) {
      frameStreak.set(label, 0);
    }
  }

  if (confirmed.length > 0) {
    confirmed.sort((a, b) => {
      if (b.prox.priority !== a.prox.priority) return b.prox.priority - a.prox.priority;
      const aCenter = a.zone === "ahead" ? 1 : 0;
      const bCenter = b.zone === "ahead" ? 1 : 0;
      if (bCenter !== aCenter) return bCenter - aCenter;
      return b.score - a.score;
    });

    const top = confirmed[0];
    const msg = `${top.label} ${top.prox.label} ${top.zone}`;
    if (greetingDone) {
      alertBox.textContent = msg;
      speak(msg, false);
    }
  } else if (greetingDone) {
    alertBox.textContent = `Clear ahead${userName ? `, ${userName}` : ""}`;
  }

  requestAnimationFrame(detectLoop);
}
