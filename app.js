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
let voiceEnabled = true;
let lastSpokenText = "";
let lastSpokenTime = 0;
let userName = "";
let greetingDone = false;
let preferredVoice = null;
let latestConfirmed = [];

const CONFIDENCE_THRESHOLD = 0.65;
const SPEAK_COOLDOWN_MS = 3500;
const CONFIRM_FRAMES_REQUIRED = 2;

const frameStreak = new Map();
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

const naturalTemplates = {
  person: [
    "There's someone {zone}.",
    "Heads up, a person is {zone}."
  ],
  car: [
    "Watch out, a car is {zone}.",
    "Car spotted {zone}."
  ],
  bus: ["Bus {zone}."],
  truck: ["Large truck {zone}."],
  motorcycle: ["Motorbike {zone}."],
  bicycle: ["Cyclist {zone}."],
  chair: ["Chair {zone}."],
  couch: ["Couch {zone}."],
  "dining table": ["Table {zone}."],
  bench: ["Bench {zone}."],
  dog: ["Dog {zone}."],
  backpack: ["Backpack {zone}."],
  handbag: ["Bag {zone}."],
  "traffic light": ["Traffic light {zone}."],
  "stop sign": ["Stop sign {zone}."],
  "fire hydrant": ["Fire hydrant {zone}."],
  upstair: ["Heads up, stairs going up {zone}."],
  downstair: ["Careful, stairs going down {zone}."],
  pothole: ["Watch your step, pothole {zone}."],
  Door: ["Door {zone}."],
  footpath: ["Footpath {zone}."]
};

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
  if (preferredVoice) utter.voice = preferredVoice;
  utter.lang = preferredVoice?.lang || "en-US";
  utter.rate = 1.02;
  utter.pitch = 1.0;
  utter.volume = 1.0;

  if (onEndCallback) {
    utter.onend = onEndCallback;
    utter.onerror = onEndCallback;
  }
  window.speechSynthesis.speak(utter);
}

function formatNaturalAlert(item) {
  const zoneText = item.prox.priority === 3
    ? `very close, ${item.zone}`
    : item.prox.priority === 2
      ? `nearby, ${item.zone}`
      : item.zone;

  const list = naturalTemplates[item.label];
  if (list && list.length > 0) {
    const template = list[Math.floor(Math.random() * list.length)];
    return template.replace("{zone}", zoneText);
  }
  return `${item.label} ${zoneText}.`;
}

function describeAhead() {
  if (!latestConfirmed.length) {
    const clearMsg = `Looks clear ahead${userName ? `, ${userName}` : ""}.`;
    alertBox.textContent = clearMsg;
    speak(clearMsg, true);
    return;
  }

  const topItems = latestConfirmed.slice(0, 3).map(item => formatNaturalAlert(item));
  const summary = topItems.join(" ");
  alertBox.textContent = summary;
  speak(summary, true);
}

function listenForCommand() {
  if (!SpeechRec) {
    describeAhead();
    return;
  }

  try {
    const recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    alertBox.textContent = "Listening... ask what's ahead, or say pause/resume.";

    recognition.onresult = (event) => {
      const said = (event.results[0][0].transcript || "").toLowerCase().trim();
      if (said.includes("what") && said.includes("ahead")) {
        describeAhead();
      } else if (said.includes("pause") || said.includes("mute") || said.includes("quiet")) {
        voiceEnabled = false;
        muteBtn.textContent = "Voice: OFF";
        speak("Okay, pausing alerts.", true);
      } else if (said.includes("resume") || said.includes("unmute") || said.includes("start talking")) {
        voiceEnabled = true;
        muteBtn.textContent = "Voice: ON";
        speak("Alerts are back on.", true);
      } else {
        describeAhead();
      }
    };

    recognition.onerror = () => {
      describeAhead();
    };

    recognition.start();
  } catch (_) {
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
  const testMsg = "Hey, I'm ready whenever you start walking.";
  speak(testMsg, true);
  alertBox.textContent = testMsg;
});

muteBtn.addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;
  muteBtn.textContent = voiceEnabled ? "Voice: ON" : "Voice: OFF";
  if (!voiceEnabled && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  } else if (voiceEnabled) {
    speak("Voice alerts are back on.", true);
  }
});

askBtn.addEventListener("click", () => {
  listenForCommand();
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

    latestConfirmed = confirmed;
    const msg = formatNaturalAlert(confirmed[0]);
    if (greetingDone) {
      alertBox.textContent = msg;
      speak(msg, false);
    }
  } else {
    latestConfirmed = [];
    if (greetingDone) {
      alertBox.textContent = `Clear ahead${userName ? `, ${userName}` : ""}`;
    }
  }

  requestAnimationFrame(detectLoop);
}
