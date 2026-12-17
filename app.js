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
let isSpeaking = false;
let lastAlertTime = 0;
let lastAlertKey = "";
let userName = "";
let greetingDone = false;
let preferredVoice = null;
let latestConfirmed = [];

const CONFIDENCE_THRESHOLD = 0.65;
const GLOBAL_COOLDOWN_MS = 2800;
const SAME_SCENE_COOLDOWN_MS = 5000;
const CLOSER_COOLDOWN_MS = 2200;
const CONFIRM_FRAMES_REQUIRED = 5;
const VOWEL_START = /^[aeiou]/i;

const frameStreak = new Map();
const lastProximityByLabel = new Map();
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

function speak(text, force = false, onEndCallback = null) {
  if (!voiceEnabled && !force) {
    if (onEndCallback) onEndCallback();
    return;
  }
  if (!("speechSynthesis" in window)) {
    if (onEndCallback) onEndCallback();
    return;
  }

  if (!force && (isSpeaking || window.speechSynthesis.speaking)) {
    if (onEndCallback) onEndCallback();
    return;
  }

  if (force) {
    window.speechSynthesis.cancel();
  }

  isSpeaking = true;
  const utter = new SpeechSynthesisUtterance(text);
  if (preferredVoice) utter.voice = preferredVoice;
  utter.lang = preferredVoice?.lang || "en-US";
  utter.rate = 1.02;
  utter.pitch = 1.0;
  utter.volume = 1.0;

  utter.onend = () => {
    isSpeaking = false;
    if (onEndCallback) onEndCallback();
  };
  utter.onerror = () => {
    isSpeaking = false;
    if (onEndCallback) onEndCallback();
  };

  window.speechSynthesis.speak(utter);
}

function formatItemNoun(label) {
  const clean = label.toLowerCase().trim();
  const article = VOWEL_START.test(clean) ? "an" : "a";
  return `${article} ${clean}`;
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

  const nouns = uniqueItems.map(item => formatItemNoun(item.label));

  if (nouns.length === 1) {
    return `I see ${nouns[0]} ${uniqueItems[0].zone}.`;
  }
  if (nouns.length === 2) {
    return `I see ${nouns[0]} and ${nouns[1]}.`;
  }

  const allButLast = nouns.slice(0, -1).join(", ");
  const last = nouns[nouns.length - 1];
  return `I see ${allButLast}, and ${last}.`;
}

function getCloserMessage(confirmedList) {
  for (const item of confirmedList) {
    const prevPriority = lastProximityByLabel.get(item.label) || 0;
    lastProximityByLabel.set(item.label, item.prox.priority);

    if (item.prox.priority > prevPriority && prevPriority > 0) {
      const noun = item.label.toLowerCase();
      if (item.prox.priority === 3) {
        return `Getting very close to the ${noun}, ${item.zone}.`;
      }
      return `Getting closer to the ${noun}.`;
    }
  }
  return null;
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
    isSpeaking = false;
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

  for (const [label] of lastProximityByLabel.entries()) {
    if (!seenThisFrame.has(label)) {
      lastProximityByLabel.delete(label);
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
    const closerMsg = getCloserMessage(confirmed);
    const sceneItems = confirmed.slice(0, 3);
    const sceneMsg = joinItemsNaturally(sceneItems);
    const sceneKey = sceneItems.map(i => i.label).sort().join("|");
    const now = Date.now();

    if (greetingDone) {
      if (closerMsg && now - lastAlertTime > CLOSER_COOLDOWN_MS) {
        alertBox.textContent = closerMsg;
        speak(closerMsg, confirmed[0].prox.priority === 3);
        lastAlertTime = now;
        lastAlertKey = `closer:${sceneKey}`;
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

  requestAnimationFrame(detectLoop);
}
