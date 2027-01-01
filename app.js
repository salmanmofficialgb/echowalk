(() => {
  function initApp() {
    const video = document.getElementById("video");
    const canvas = document.getElementById("overlay");
    const ctx = canvas ? canvas.getContext("2d") : null;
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
    let lastCloseAlertTime = 0;
    let lastAlertKey = "";
    let userName = "";
    let greetingDone = false;
    let welcomeSpoken = false;
    let askingName = false;
    let preferredVoice = null;
    let latestConfirmed = [];

    const CONFIDENCE_THRESHOLD = 0.65;
    const GLOBAL_COOLDOWN_MS = 2800;
    const SAME_SCENE_COOLDOWN_MS = 5000;
    const CONFIRM_FRAMES_REQUIRED = 5;
    const SPEAK_TIMEOUT_MS = 9000;
    const VOWEL_START = /^[aeiou]/i;

    const frameStreak = new Map();
    const lastProximityByLabel = new Map();
    const lastSpokenTierByLabel = new Map();
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    function setStatus(text, cls) {
      if (!statusBadge) return;
      statusBadge.textContent = text;
      statusBadge.className = `badge ${cls || ""}`.trim();
    }

    function setAlert(text) {
      if (alertBox) alertBox.textContent = text;
    }

    function syncMuteButton() {
      if (!muteBtn) return;
      muteBtn.textContent = voiceEnabled ? "Voice: ON" : "Voice: OFF";
      muteBtn.setAttribute("aria-pressed", String(!voiceEnabled));
    }

    function clearSpeakState() {
      isSpeaking = false;
      if (speakSafetyTimer) {
        clearTimeout(speakSafetyTimer);
        speakSafetyTimer = null;
      }
    }

    window.addEventListener("error", (event) => {
      setStatus("Error", "error");
      setAlert(`Script error: ${event.message || "check console"}`);
    });

    window.addEventListener("unhandledrejection", (event) => {
      const reason = event.reason?.message || String(event.reason || "unknown error");
      setStatus("Error", "error");
      setAlert(`Error: ${reason}`);
    });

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

    function primeSpeech() {
      if (!("speechSynthesis" in window)) return;
      try {
        window.speechSynthesis.resume();
      } catch (_) {}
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

      primeSpeech();

      if (isSpeaking && !window.speechSynthesis.speaking) {
        clearSpeakState();
      }

      if (!force && (isSpeaking || window.speechSynthesis.speaking)) {
        if (onEndCallback) onEndCallback();
        return;
      }

      const enqueue = () => {
        isSpeaking = true;
        let finished = false;
        let started = false;

        const finish = () => {
          if (finished) return;
          finished = true;
          clearSpeakState();
          if (onEndCallback) onEndCallback();
        };

        const estimatedMs = Math.max(SPEAK_TIMEOUT_MS, text.length * 100 + 2500);
        speakSafetyTimer = setTimeout(finish, estimatedMs);

        const utter = new SpeechSynthesisUtterance(text);
        if (preferredVoice) utter.voice = preferredVoice;
        utter.lang = preferredVoice?.lang || "en-US";
        utter.rate = 1.0;
        utter.pitch = 1.0;
        utter.volume = 1.0;

        utter.onstart = () => {
          started = true;
        };
        utter.onend = finish;
        utter.onerror = finish;

        try {
          window.speechSynthesis.speak(utter);
          window.speechSynthesis.resume();
        } catch (_) {
          finish();
          return;
        }

        // Fallback if a browser drops the utterance before onstart fires
        setTimeout(() => {
          if (!started && !finished && !window.speechSynthesis.speaking) {
            const retry = new SpeechSynthesisUtterance(text);
            if (preferredVoice) retry.voice = preferredVoice;
            retry.lang = preferredVoice?.lang || "en-US";
            retry.onend = finish;
            retry.onerror = finish;
            try {
              window.speechSynthesis.speak(retry);
            } catch (_) {
              finish();
            }
          }
        }, 350);
      };

      if (force && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
        clearSpeakState();
        window.speechSynthesis.cancel();
        setTimeout(enqueue, 80);
      } else {
        clearSpeakState();
        enqueue();
      }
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

    function describeAhead() {
      if (!latestConfirmed.length) {
        const clearMsg = `Looks clear ahead${userName ? `, ${userName}` : ""}.`;
        setAlert(clearMsg);
        speak(clearMsg, true);
        return;
      }

      const summary = joinItemsNaturally(latestConfirmed.slice(0, 3));
      setAlert(summary);
      speak(summary, true);
    }

    function listenForCommand() {
      if (!welcomeSpoken) return;
      setAlert("Listening... ask what's ahead, or say pause/resume.");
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
        .replace(/["'“”‘’.,!?…]+/g, " ")
        .replace(/^(my name is|i am|im|i'm|it's|its|call me|it is|this is)\s+/i, "")
        .replace(/[^a-zA-Z\s-]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    function completeWelcome(name) {
      const cleaned = cleanSpokenName(name);
      if (!cleaned || greetingDone) return;
      userName = cleaned;
      greetingDone = true;
      askingName = false;
      stopRecognition();
      if (namePromptRow) namePromptRow.classList.add("hidden");

      const welcomeMsg = `Hey ${userName}, good to have you with me. I've got your back on the walk.`;
      setAlert(welcomeMsg);
      speak(welcomeMsg, true, () => {
        welcomeSpoken = true;
        if (running && !rafId) {
          detectLoop();
        }
      });
    }

    function listenForName() {
      if (greetingDone || !running) return;
      const started = startRecognition({
        onResult: (transcript) => {
          const cleaned = cleanSpokenName(transcript);
          if (cleaned) {
            completeWelcome(cleaned);
          } else if (!greetingDone) {
            setAlert("Didn't catch your name—say it again or type it below.");
          }
        },
        onError: () => {
          if (!greetingDone) {
            setAlert("Mic didn't catch that—say your name or type it below.");
          }
        }
      });

      if (!started && !greetingDone) {
        setAlert("Voice input isn't supported here—please type your name below.");
      }
    }

    function askForName() {
      if (greetingDone || askingName) return;
      askingName = true;
      const question = "What's your name?";
      setAlert(`${question} (Say your name or type below)`);
      if (namePromptRow) namePromptRow.classList.remove("hidden");

      speak(question, true, () => {
        if (greetingDone || !running) return;
        listenForName();
      });
    }

    function getZone(bbox, width) {
      const centerX = bbox[0] + bbox[2] / 2;
      const ratio = centerX / width;
      if (ratio < 0.35) return "on your left";
      if (ratio > 0.65) return "on your right";
      return "ahead";
    }

    function getProximity(bbox, width, height) {
      const areaRatio = (bbox[2] * bbox[3]) / Math.max(1, width * height);
      if (areaRatio > 0.25) return { label: "very close", priority: 3 };
      if (areaRatio > 0.10) return { label: "close", priority: 2 };
      return { label: "ahead", priority: 1 };
    }

    function syncCanvasSize() {
      if (!canvas || !video) return;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.round(rect.width || video.videoWidth || 640));
      const targetH = Math.max(1, Math.round(rect.height || video.videoHeight || 480));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    }

    async function detectLoop() {
      if (!running || !model || !video || !canvas || !ctx) return;

      try {
        const predictions = await model.detect(video);
        if (!running || !model) return;

        syncCanvasSize();
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const srcW = video.videoWidth || canvas.width;
        const srcH = video.videoHeight || canvas.height;
        const scale = Math.max(canvas.width / Math.max(1, srcW), canvas.height / Math.max(1, srcH));
        const offsetX = (canvas.width - srcW * scale) / 2;
        const offsetY = (canvas.height - srcH * scale) / 2;

        const seenThisFrame = new Set();
        const confirmed = [];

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
          const prox = getProximity([x, y, w, h], canvas.width, canvas.height);

          const boxColor =
            prox.priority === 3 ? "#ef4444" :
            prox.priority === 2 ? "#eab308" :
            "#22c55e";

          ctx.strokeStyle = boxColor;
          ctx.lineWidth = 3;
          ctx.strokeRect(x, y, w, h);

          ctx.fillStyle = boxColor;
          ctx.font = "bold 16px sans-serif";
          const pct = Math.round(pred.score * 100);
          ctx.fillText(`${label} ${pct}%`, x, Math.max(18, y - 6));

          confirmed.push({ label, zone, prox, score: pred.score });
        }

        for (const [label, count] of frameStreak.entries()) {
          if (!seenThisFrame.has(label)) {
            const next = Math.max(0, count - 1);
            frameStreak.set(label, next);
            if (next === 0) {
              lastProximityByLabel.delete(label);
              lastSpokenTierByLabel.delete(label);
            }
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
          const top = confirmed[0];
          const noun = top.label.toLowerCase();
          const sceneItems = confirmed.slice(0, 3);
          const sceneMsg = joinItemsNaturally(sceneItems);
          const sceneKey = sceneItems.map(i => i.label).sort().join("|");
          const now = Date.now();

          if (welcomeSpoken) {
            const spokenTier = lastSpokenTierByLabel.get(top.label) || 0;

            if (top.prox.priority === 3 && spokenTier < 3) {
              const veryCloseMsg = `you're getting very close to the ${noun}`;
              setAlert(veryCloseMsg);
              speak(veryCloseMsg, true);
              lastSpokenTierByLabel.set(top.label, 3);
              lastProximityByLabel.set(top.label, 3);
              lastCloseAlertTime = now;
              lastAlertTime = now;
              lastAlertKey = `very-close:${noun}`;
            } else if (top.prox.priority === 2 && spokenTier < 2) {
              const closeMsg = `you are getting close to the ${noun}`;
              setAlert(closeMsg);
              speak(closeMsg, true);
              lastSpokenTierByLabel.set(top.label, 2);
              lastProximityByLabel.set(top.label, 2);
              lastCloseAlertTime = now;
              lastAlertTime = now;
              lastAlertKey = `close:${noun}`;
            } else if (
              top.prox.priority === 1 &&
              (sceneKey !== lastAlertKey
                ? now - lastAlertTime > GLOBAL_COOLDOWN_MS
                : now - lastAlertTime > SAME_SCENE_COOLDOWN_MS)
            ) {
              setAlert(sceneMsg);
              speak(sceneMsg, false);
              lastAlertTime = now;
              lastAlertKey = sceneKey;
            }
          }
        } else {
          latestConfirmed = [];
          if (welcomeSpoken) {
            setAlert(`Clear ahead${userName ? `, ${userName}` : ""}`);
          }
        }
      } catch (err) {
        console.error(err);
        setStatus("Error", "error");
        setAlert(`Detection error: ${err.message}`);
        running = false;
        if (startBtn) startBtn.disabled = false;
        return;
      }

      rafId = requestAnimationFrame(detectLoop);
    }

    saveNameBtn?.addEventListener("click", () => {
      if (nameInput) completeWelcome(nameInput.value);
    });

    nameInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        completeWelcome(nameInput.value);
      }
    });

    testVoiceBtn?.addEventListener("click", () => {
      const testMsg = "Hey, I'm ready whenever you start walking.";
      speak(testMsg, true);
      setAlert(testMsg);
    });

    muteBtn?.addEventListener("click", () => {
      voiceEnabled = !voiceEnabled;
      syncMuteButton();
      if (!voiceEnabled && "speechSynthesis" in window) {
        clearSpeakState();
        window.speechSynthesis.cancel();
      } else if (voiceEnabled) {
        speak("Voice alerts are back on.", true);
      }
    });

    askBtn?.addEventListener("click", () => {
      listenForCommand();
    });

    startBtn?.addEventListener("click", async () => {
      pickBestVoice();
      primeSpeech();
      if (running) return;
      startBtn.disabled = true;
      setStatus("Loading AI...", "loading");
      setAlert("Loading AI model (mobilenet_v2)...");

      try {
        if (typeof cocoSsd === "undefined") {
          throw new Error("cocoSsd did not load. Check tfjs and coco-ssd script tags.");
        }
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Camera API unavailable. Use HTTPS or localhost.");
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false
        });
        video.srcObject = stream;
        await video.play();
        syncCanvasSize();

        model = await cocoSsd.load({ base: "mobilenet_v2" });

        running = true;
        welcomeSpoken = false;
        greetingDone = false;
        askingName = false;
        rafId = null;
        setStatus("Active", "active");
        askForName();
      } catch (err) {
        console.error(err);
        running = false;
        if (rafId) cancelAnimationFrame(rafId);
        setStatus("Error", "error");
        setAlert(`Error: ${err.message}`);
        startBtn.disabled = false;
      }
    });

    syncMuteButton();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp, { once: true });
  } else {
    initApp();
  }
})();
