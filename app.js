const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const toggleBtn = document.getElementById("toggleBtn");
const statusEl = document.getElementById("status");
const alertTextEl = document.getElementById("alertText");

let model = null;
let stream = null;
let running = false;
let lastSpokenAt = 0;
let lastPhrase = "";

const COOLDOWN_MS = 3500;
const IMPORTANT_CLASSES = new Set([
  "person",
  "bicycle",
  "car",
  "motorcycle",
  "bus",
  "truck",
  "chair",
  "bench",
  "couch",
  "bed",
  "dining table",
  "potted plant",
  "stop sign",
  "parking meter",
  "fire hydrant",
  "dog",
  "cat"
]);

function speak(message) {
  alertTextEl.textContent = message;
  const now = Date.now();
  if (message === lastPhrase && now - lastSpokenAt < COOLDOWN_MS) return;
  if (now - lastSpokenAt < 1800) return;

  lastPhrase = message;
  lastSpokenAt = now;

  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.rate = 1.05;
    window.speechSynthesis.speak(utterance);
  }
}

function getZone(bbox, frameWidth) {
  const [x, , width] = bbox;
  const centerX = x + width / 2;
  const ratio = centerX / frameWidth;
  if (ratio < 0.35) return "on your left";
  if (ratio > 0.65) return "on your right";
  return "ahead";
}

function getProximity(bbox, frameWidth, frameHeight) {
  const [, , width, height] = bbox;
  const areaRatio = (width * height) / (frameWidth * frameHeight);
  if (areaRatio > 0.25) return "very close";
  if (areaRatio > 0.08) return "nearby";
  return "ahead";
}

async function startCamera() {
  statusEl.textContent = "Starting camera...";
  const constraints = {
    audio: false,
    video: {
      facingMode: { ideal: "environment" },
      width: { ideal: 640 },
      height: { ideal: 480 }
    }
  };
  stream = await navigator.mediaDevices.getUserMedia(constraints);
  video.srcObject = stream;
  await new Promise((resolve) => {
    video.onloadedmetadata = resolve;
  });
  await video.play();

  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
}

function stopCamera() {
  running = false;
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  toggleBtn.textContent = "Start Camera & AI";
  toggleBtn.classList.remove("stop");
  statusEl.textContent = "Stopped";
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}

async function detectLoop() {
  if (!running || !model) return;

  if (video.readyState >= 2) {
    const predictions = await model.detect(video, 6, 0.52);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const filtered = predictions.filter((p) => IMPORTANT_CLASSES.has(p.class));

    let primaryAlert = null;
    let largestArea = 0;

    for (const pred of filtered) {
      const [x, y, w, h] = pred.bbox;
      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = 3;
      ctx.strokeRect(x, y, w, h);

      ctx.fillStyle = "#22c55e";
      ctx.font = "bold 15px sans-serif";
      ctx.fillText(`${pred.class} ${Math.round(pred.score * 100)}%`, x + 4, Math.max(18, y - 6));

      const area = w * h;
      if (area > largestArea) {
        largestArea = area;
        const zone = getZone(pred.bbox, canvas.width);
        const proximity = getProximity(pred.bbox, canvas.width, canvas.height);
        primaryAlert = `${pred.class}, ${proximity}, ${zone}`;
      }
    }

    if (primaryAlert) {
      speak(primaryAlert);
    } else {
      alertTextEl.textContent = "Path looks clear.";
    }
  }

  requestAnimationFrame(detectLoop);
}

toggleBtn.addEventListener("click", async () => {
  if (running) {
    stopCamera();
    return;
  }

  try {
    toggleBtn.disabled = true;
    if (!model) {
      statusEl.textContent = "Loading AI...";
      model = await cocoSsd.load({ base: "lite_mobilenet_v2" });
    }
    await startCamera();
    running = true;
    toggleBtn.textContent = "Stop";
    toggleBtn.classList.add("stop");
    statusEl.textContent = "Active";
    speak("EchoWalk active");
    detectLoop();
  } catch (err) {
    statusEl.textContent = "Error";
    alertTextEl.textContent = `Camera or AI error: ${err.message}`;
  } finally {
    toggleBtn.disabled = false;
  }
});
