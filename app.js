const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const statusBadge = document.getElementById("statusBadge");
const alertBox = document.getElementById("alertBox");
const startBtn = document.getElementById("startBtn");
const testVoiceBtn = document.getElementById("testVoiceBtn");
const muteBtn = document.getElementById("muteBtn");

let model = null;
let running = false;
let voiceEnabled = true;
let lastSpokenText = "";
let lastSpokenTime = 0;

// Higher confidence threshold cuts random false "person" detections
const CONFIDENCE_THRESHOLD = 0.65;
const SPEAK_COOLDOWN_MS = 3000;
const CONFIRM_FRAMES_REQUIRED = 2; // Object must appear in 2 consecutive frames

const frameStreak = new Map();

function setStatus(text, cls) {
  statusBadge.textContent = text;
  statusBadge.className = `badge ${cls || ""}`;
}

function speak(text, force = false) {
  if (!voiceEnabled && !force) return;
  if (!("speechSynthesis" in window)) return;

  const now = Date.now();
  if (!force && text === lastSpokenText && now - lastSpokenTime < SPEAK_COOLDOWN_MS) {
    return;
  }

  lastSpokenText = text;
  lastSpokenTime = now;

  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "en-US";
  utter.rate = 1.0;
  utter.volume = 1.0;
  window.speechSynthesis.speak(utter);
}

// Instant iOS unlock test button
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
  // CRITICAL iOS FIX: Unlock speechSynthesis synchronously INSIDE the tap handler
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

    // Upgraded from lite_mobilenet_v2 -> mobilenet_v2 for better stability
    model = await cocoSsd.load({ base: "mobilenet_v2" });

    running = true;
    setStatus("Active", "active");
    alertBox.textContent = "Scanning surroundings...";
    speak("EchoWalk active.", true);
    detectLoop();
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

    // Draw box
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

  // Decay streak for objects that vanished
  for (const [label] of frameStreak.entries()) {
    if (!seenThisFrame.has(label)) {
      frameStreak.set(label, 0);
    }
  }

  if (confirmed.length > 0) {
    // Prioritize closest, then center-path objects
    confirmed.sort((a, b) => {
      if (b.prox.priority !== a.prox.priority) return b.prox.priority - a.prox.priority;
      const aCenter = a.zone === "ahead" ? 1 : 0;
      const bCenter = b.zone === "ahead" ? 1 : 0;
      if (bCenter !== aCenter) return bCenter - aCenter;
      return b.score - a.score;
    });

    const top = confirmed[0];
    const msg = `${top.label} ${top.prox.label} ${top.zone}`;
    alertBox.textContent = msg;
    speak(msg, false);
  } else {
    alertBox.textContent = "Clear ahead";
  }

  requestAnimationFrame(detectLoop);
}
