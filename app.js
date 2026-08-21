// =====================================================================
// English Level Quest — App Engine
// Two modes: Homework (individual) & Classroom (projector)
// No external dependencies — sounds and confetti are self-contained.
// =====================================================================

/* ---------------------------------------------------------------------
   CONFIG
--------------------------------------------------------------------- */
const HOMEWORK_TIME_PER_Q = 30; // seconds
const HOMEWORK_QUESTION_COUNT = 20; // random questions drawn per homework attempt
const CLASSROOM_TIMER_DEFAULT = 15; // seconds
const LEVEL_LABELS = { B1: "Pre-Intermediate", B2: "Upper-Intermediate", C1: "Advanced", C2: "Proficiency" };
const LAST_POSITIONS_KEY = "elq_last_positions"; // localStorage key: remembers last slot of the correct answer per question

const BADGES = {
  streak3: { id: "streak3", label: "🔥 On a Roll" },
  streak5: { id: "streak5", label: "⚡ Unstoppable" },
  streak8: { id: "streak8", label: "👑 Legendary" },
  speedster: { id: "speedster", label: "🚀 Lightning Fast" },
  perfect: { id: "perfect", label: "💯 Perfect Score" },
  finisher: { id: "finisher", label: "🎯 Test Completed" },
};

/* ---------------------------------------------------------------------
   STATE
--------------------------------------------------------------------- */
const state = {
  mode: null,
  level: null,
  questions: [],
  currentIndex: 0,
  score: 0,
  streak: 0,
  maxStreak: 0,
  xp: 0,
  speedyCount: 0,
  studentName: "",
  studentClass: "",
  studentSchool: "",
  answered: false,
  badges: new Set(),
  answerLog: [],
  timerInterval: null,
  timeLeft: HOMEWORK_TIME_PER_Q,
  // classroom
  teams: [],
  questionCount: 15,
  teamCount: 2,
  crTimerInterval: null,
  crTimeLeft: 0,
  crRevealed: false,
  crActiveTeamIdx: null,
  crTeamAnswers: {},
};

window.appState = state; // exposed for debugging in the browser console

/* ---------------------------------------------------------------------
   UTILITIES
--------------------------------------------------------------------- */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Small deterministic string hash — used to build a stable per-question key
// without needing to add id fields to the question bank.
function hashKey(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return h.toString(36);
}

function getLastPositions() {
  try {
    return JSON.parse(localStorage.getItem(LAST_POSITIONS_KEY) || "{}");
  } catch (e) {
    return {};
  }
}

function saveLastPositions(map) {
  try {
    localStorage.setItem(LAST_POSITIONS_KEY, JSON.stringify(map));
  } catch (e) {
    /* localStorage unavailable — anti-repeat just won't persist, no big deal */
  }
}

// Shuffles a question's options, avoiding placing the correct answer in the
// same slot it occupied the last time this exact question was shown — this
// stops students from memorizing "the answer is always bottom-left".
function shuffleOptionsNoRepeat(q, levelKey) {
  const key = hashKey(`${levelKey || ""}|${q.question}`);
  const positions = getLastPositions();
  const lastIndex = positions[key];

  let shuffled;
  let correctIndex;
  let attempts = 0;
  do {
    shuffled = shuffle(q.options);
    correctIndex = shuffled.indexOf(q.answer);
    attempts++;
  } while (lastIndex !== undefined && correctIndex === lastIndex && attempts < 8);

  positions[key] = correctIndex;
  saveLastPositions(positions);
  return shuffled;
}

const ALL_SCREENS = [
  "hub-screen",
  "home-setup-screen",
  "home-quiz-screen",
  "home-results-screen",
  "class-setup-screen",
  "class-stage-screen",
  "class-final-screen",
];

function showScreen(id) {
  ALL_SCREENS.forEach((s) => {
    const el = document.getElementById(s);
    if (el) el.classList.toggle("hidden", s !== id);
  });
  const brandBar = document.getElementById("brand-bar");
  const dark = id === "class-stage-screen" || id === "class-final-screen";
  brandBar.classList.toggle("hidden", dark);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* ---------------------------------------------------------------------
   SOUND ENGINE (Web Audio API — no external files)
--------------------------------------------------------------------- */
let audioCtx = null;
function getCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  return audioCtx;
}

function playTone(freq, duration, type, delay, gainVal) {
  const ctx = getCtx();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type || "sine";
  osc.frequency.value = freq;
  const startAt = ctx.currentTime + (delay || 0);
  gain.gain.setValueAtTime(0, startAt);
  gain.gain.linearRampToValueAtTime(gainVal || 0.18, startAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.001, startAt + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.02);
}

function soundCorrect() {
  playTone(523.25, 0.12, "triangle", 0);
  playTone(659.25, 0.12, "triangle", 0.1);
  playTone(783.99, 0.18, "triangle", 0.2);
}
function soundWrong() {
  playTone(220, 0.22, "sawtooth", 0, 0.12);
  playTone(174.6, 0.28, "sawtooth", 0.08, 0.12);
}
function soundTick() {
  playTone(880, 0.05, "square", 0, 0.06);
}
function soundBuzzer() {
  playTone(150, 0.4, "sawtooth", 0, 0.15);
}
function soundCheer() {
  [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playTone(f, 0.2, "triangle", i * 0.09));
}

/* ---------------------------------------------------------------------
   CONFETTI (self-contained canvas animation)
--------------------------------------------------------------------- */
const confettiCanvas = document.getElementById("confetti-canvas");
const cctx = confettiCanvas.getContext("2d");
let confettiParticles = [];
let confettiRAF = null;

function resizeConfetti() {
  confettiCanvas.width = window.innerWidth;
  confettiCanvas.height = window.innerHeight;
}
window.addEventListener("resize", resizeConfetti);
resizeConfetti();

const CONFETTI_COLORS = ["#6C5CE7", "#00B894", "#FDA429", "#FF6B6B", "#2E9CDB"];

function confettiBurst(count, originYRatio) {
  const n = count || 60;
  for (let i = 0; i < n; i++) {
    confettiParticles.push({
      x: Math.random() * confettiCanvas.width,
      y: -20 - Math.random() * (confettiCanvas.height * (originYRatio || 0.3)),
      vx: (Math.random() - 0.5) * 3,
      vy: 2 + Math.random() * 3,
      size: 5 + Math.random() * 6,
      color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
      rot: Math.random() * 360,
      vrot: (Math.random() - 0.5) * 10,
      life: 0,
    });
  }
  if (!confettiRAF) runConfetti();
}

function runConfetti() {
  cctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
  confettiParticles.forEach((p) => {
    p.x += p.vx;
    p.y += p.vy;
    p.vy += 0.04;
    p.rot += p.vrot;
    p.life++;
    cctx.save();
    cctx.translate(p.x, p.y);
    cctx.rotate((p.rot * Math.PI) / 180);
    cctx.fillStyle = p.color;
    cctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
    cctx.restore();
  });
  confettiParticles = confettiParticles.filter((p) => p.y < confettiCanvas.height + 40 && p.life < 400);
  if (confettiParticles.length > 0) {
    confettiRAF = requestAnimationFrame(runConfetti);
  } else {
    cctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    confettiRAF = null;
  }
}

/* =====================================================================
   HUB
===================================================================== */
document.querySelectorAll(".mode-card").forEach((card) => {
  card.addEventListener("click", () => {
    const mode = card.dataset.mode;
    if (mode === "homework") {
      resetHomeworkSetupUI();
      showScreen("home-setup-screen");
    } else {
      buildTeamInputs();
      showScreen("class-setup-screen");
    }
  });
});

document.querySelectorAll("[data-back='hub']").forEach((el) => {
  el.addEventListener("click", () => showScreen("hub-screen"));
});

/* =====================================================================
   HOMEWORK MODE — setup
===================================================================== */
const studentNameInput = document.getElementById("student-name");
const studentClassInput = document.getElementById("student-class");
const studentSchoolInput = document.getElementById("student-school");
const homeStartBtn = document.getElementById("home-start-btn");
let homeSelectedLevel = null;

function resetHomeworkSetupUI() {
  homeSelectedLevel = null;
  studentNameInput.value = state.studentName || "";
  studentClassInput.value = state.studentClass || "";
  studentSchoolInput.value = state.studentSchool || "";
  document.querySelectorAll("#home-level-selection .level-btn").forEach((b) => b.classList.remove("selected"));
  updateHomeStartEnabled();
}

function updateHomeStartEnabled() {
  homeStartBtn.disabled = !(
    homeSelectedLevel &&
    studentNameInput.value.trim().length > 0 &&
    studentClassInput.value.trim().length > 0 &&
    studentSchoolInput.value.trim().length > 0
  );
}

studentNameInput.addEventListener("input", updateHomeStartEnabled);
studentClassInput.addEventListener("input", updateHomeStartEnabled);
studentSchoolInput.addEventListener("input", updateHomeStartEnabled);

document.querySelectorAll("#home-level-selection .level-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#home-level-selection .level-btn").forEach((b) => b.classList.remove("selected"));
    btn.classList.add("selected");
    homeSelectedLevel = btn.dataset.level;
    updateHomeStartEnabled();
  });
});

homeStartBtn.addEventListener("click", () => {
  state.mode = "homework";
  state.level = homeSelectedLevel;
  state.studentName = studentNameInput.value.trim();
  state.studentClass = studentClassInput.value.trim();
  state.studentSchool = studentSchoolInput.value.trim();
  state.questions = shuffle(quizData[state.level]).slice(0, HOMEWORK_QUESTION_COUNT);
  state.currentIndex = 0;
  state.score = 0;
  state.streak = 0;
  state.maxStreak = 0;
  state.xp = 0;
  state.speedyCount = 0;
  state.badges = new Set();
  state.answerLog = [];
  showScreen("home-quiz-screen");
  renderHomeworkQuestion();
});

/* =====================================================================
   HOMEWORK MODE — quiz
===================================================================== */
const hqCurrent = document.getElementById("hq-current");
const hqTotal = document.getElementById("hq-total");
const hqXp = document.getElementById("hq-xp");
const hqStreak = document.getElementById("hq-streak");
const hqProgressFill = document.getElementById("hq-progress-fill");
const hqTimerFill = document.getElementById("hq-timer-fill");
const hqTimerNum = document.getElementById("hq-timer-num");
const hqTopic = document.getElementById("hq-topic");
const hqQuestionText = document.getElementById("hq-question-text");
const hqOptionsContainer = document.getElementById("hq-options-container");
const hqFeedback = document.getElementById("hq-feedback");
const hqFeedbackMessage = document.getElementById("hq-feedback-message");
const hqExplanationText = document.getElementById("hq-explanation-text");
const hqNextBtn = document.getElementById("hq-next-btn");

function renderHomeworkQuestion() {
  const q = state.questions[state.currentIndex];
  state.answered = false;
  hqFeedback.classList.add("hidden");
  hqNextBtn.disabled = true;

  hqCurrent.textContent = state.currentIndex + 1;
  hqTotal.textContent = state.questions.length;
  hqXp.textContent = state.xp;
  hqStreak.textContent = state.streak;
  hqProgressFill.style.width = ((state.currentIndex) / state.questions.length) * 100 + "%";

  hqTopic.textContent = q.topic || "";
  hqQuestionText.textContent = q.question;

  hqOptionsContainer.innerHTML = "";
  shuffleOptionsNoRepeat(q, state.level).forEach((opt) => {
    const btn = document.createElement("button");
    btn.className = "option-btn";
    btn.textContent = opt;
    btn.addEventListener("click", () => handleHomeworkAnswer(btn, opt, q));
    hqOptionsContainer.appendChild(btn);
  });

  startHomeworkTimer();
}

function startHomeworkTimer() {
  clearInterval(state.timerInterval);
  state.timeLeft = HOMEWORK_TIME_PER_Q;
  updateTimerDisplay();
  state.timerInterval = setInterval(() => {
    state.timeLeft--;
    updateTimerDisplay();
    if (state.timeLeft <= 5 && state.timeLeft > 0) soundTick();
    if (state.timeLeft <= 0) {
      clearInterval(state.timerInterval);
      handleHomeworkTimeout();
    }
  }, 1000);
}

function updateTimerDisplay() {
  const pct = Math.max(0, (state.timeLeft / HOMEWORK_TIME_PER_Q) * 100);
  hqTimerFill.style.width = pct + "%";
  hqTimerFill.classList.toggle("low", state.timeLeft <= 7);
  hqTimerNum.textContent = Math.max(0, state.timeLeft);
}

function handleHomeworkTimeout() {
  if (state.answered) return;
  state.answered = true;
  const q = state.questions[state.currentIndex];
  state.streak = 0;
  [...hqOptionsContainer.children].forEach((b) => {
    b.disabled = true;
    if (b.textContent === q.answer) b.classList.add("reveal-correct");
  });
  soundWrong();
  showFeedback(false, "⏰ Time's up!", q.explanation);
  hqNextBtn.disabled = false;
  hqStreak.textContent = state.streak;

  state.answerLog.push({
    number: state.currentIndex + 1,
    question: q.question,
    topic: q.topic || "",
    studentAnswer: null,
    correctAnswer: q.answer,
    isCorrect: false,
    explanation: q.explanation,
  });
}

function handleHomeworkAnswer(button, selected, q) {
  if (state.answered) return;
  state.answered = true;
  clearInterval(state.timerInterval);

  const isCorrect = selected === q.answer;
  [...hqOptionsContainer.children].forEach((b) => (b.disabled = true));

  if (isCorrect) {
    state.score++;
    state.streak++;
    state.maxStreak = Math.max(state.maxStreak, state.streak);
    const speedBonus = Math.max(0, Math.round(state.timeLeft / 3));
    state.xp += 10 + speedBonus;
    if (state.timeLeft >= HOMEWORK_TIME_PER_Q - 5) state.speedyCount++;
    button.classList.add("correct");
    soundCorrect();
    confettiBurst(state.streak >= 5 ? 90 : 40, 0.15);
    checkStreakBadges();
    showFeedback(true, pickPraise(), q.explanation);
  } else {
    state.streak = 0;
    state.xp += 2;
    button.classList.add("incorrect");
    [...hqOptionsContainer.children].forEach((b) => {
      if (b.textContent === q.answer) b.classList.add("reveal-correct");
    });
    soundWrong();
    showFeedback(false, "Not quite — but that's how you learn! 💪", q.explanation);
  }

  hqXp.textContent = state.xp;
  hqStreak.textContent = state.streak;
  hqNextBtn.disabled = false;

  state.answerLog.push({
    number: state.currentIndex + 1,
    question: q.question,
    topic: q.topic || "",
    studentAnswer: selected,
    correctAnswer: q.answer,
    isCorrect,
    explanation: q.explanation,
  });
}

function pickPraise() {
  const options = ["Correct! 🎉", "Exactly! 👏", "Well done! ✨", "Perfect! 🌟", "Great job! 🔥"];
  return options[Math.floor(Math.random() * options.length)];
}

function checkStreakBadges() {
  if (state.streak === 3) awardBadge("streak3");
  if (state.streak === 5) awardBadge("streak5");
  if (state.streak === 8) awardBadge("streak8");
  if (state.speedyCount === 5) awardBadge("speedster");
}

function awardBadge(id) {
  if (!state.badges.has(id)) {
    state.badges.add(id);
  }
}

function showFeedback(correct, title, explanation) {
  hqFeedback.classList.remove("hidden");
  hqFeedback.classList.toggle("wrong", !correct);
  hqFeedbackMessage.textContent = title;
  hqExplanationText.innerHTML = explanation.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

hqNextBtn.addEventListener("click", () => {
  state.currentIndex++;
  if (state.currentIndex < state.questions.length) {
    renderHomeworkQuestion();
  } else {
    clearInterval(state.timerInterval);
    finishHomework();
  }
});

/* =====================================================================
   HOMEWORK MODE — results
===================================================================== */
function finishHomework() {
  if (state.score === state.questions.length) awardBadge("perfect");
  awardBadge("finisher");

  const total = state.questions.length;
  const pct = Math.round((state.score / total) * 100);

  document.getElementById("hr-level").textContent = `${state.level} (${LEVEL_LABELS[state.level]})`;
  document.getElementById("hr-name").textContent = state.studentName;
  document.getElementById("hr-class").textContent = state.studentClass;
  document.getElementById("hr-school").textContent = state.studentSchool;
  document.getElementById("hr-date").textContent = new Date().toLocaleString("en-GB");
  document.getElementById("hr-percentage").textContent = pct + "%";
  document.getElementById("hr-fraction").textContent = `${state.score} / ${total}`;
  document.getElementById("hr-ring").style.setProperty("--pct", pct);

  const badgesRow = document.getElementById("hr-badges");
  badgesRow.innerHTML = "";
  state.badges.forEach((id) => {
    const chip = document.createElement("span");
    chip.className = "badge-chip";
    chip.textContent = BADGES[id].label;
    badgesRow.appendChild(chip);
  });

  const encEl = document.getElementById("hr-encouragement");
  if (pct === 100) {
    encEl.textContent = "Perfect score! You're ready for the next level! 🏆";
    confettiBurst(140, 0.4);
    soundCheer();
  } else if (pct >= 75) {
    encEl.textContent = "Great result! Practice your weak points a little more and you'll be all set. 🌟";
    confettiBurst(70, 0.25);
  } else if (pct >= 50) {
    encEl.textContent = "Good start! Re-read the explanations above before your test. 💪";
  } else {
    encEl.textContent = "Don't get discouraged — every mistake brings you closer to progress. Let's keep practicing! 📚";
  }

  renderAnswerReview();
  showScreen("home-results-screen");
}

function renderAnswerReview() {
  const list = document.getElementById("hr-review-list");
  list.innerHTML = "";
  state.answerLog.forEach((entry) => {
    const item = document.createElement("div");
    item.className = "review-item " + (entry.isCorrect ? "correct" : "incorrect");

    const yourAnswerText = entry.studentAnswer === null ? "— (no answer, time ran out)" : entry.studentAnswer;
    const explanationHtml = entry.explanation.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

    item.innerHTML = `
      <div class="review-item-head">
        <span class="review-q-num">Q${entry.number}</span>
        <span class="review-verdict">${entry.isCorrect ? "✅ Correct" : "❌ Incorrect"}</span>
      </div>
      <p class="review-question">${entry.question}</p>
      <div class="review-answer-row">Your answer: <strong>${yourAnswerText}</strong></div>
      ${entry.isCorrect ? "" : `<div class="review-answer-row">Correct answer: <strong>${entry.correctAnswer}</strong></div>`}
      <div class="review-explanation">${explanationHtml}</div>
    `;
    list.appendChild(item);
  });
}

document.getElementById("hr-print-btn").addEventListener("click", () => window.print());

document.getElementById("hr-restart-btn").addEventListener("click", () => {
  resetHomeworkSetupUI();
  showScreen("home-setup-screen");
});

/* =====================================================================
   CLASSROOM MODE — setup
===================================================================== */
let classSelectedLevel = null;

document.querySelectorAll("#class-level-selection .level-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#class-level-selection .level-btn").forEach((b) => b.classList.remove("selected"));
    btn.classList.add("selected");
    classSelectedLevel = btn.dataset.level;
  });
});

const qcountNum = document.getElementById("qcount-num");
document.getElementById("qcount-minus").addEventListener("click", () => {
  state.questionCount = Math.max(5, state.questionCount - 5);
  qcountNum.textContent = state.questionCount;
});
document.getElementById("qcount-plus").addEventListener("click", () => {
  state.questionCount = Math.min(40, state.questionCount + 5);
  qcountNum.textContent = state.questionCount;
});

const teamCountNum = document.getElementById("team-count-num");
document.getElementById("team-minus").addEventListener("click", () => {
  state.teamCount = Math.max(1, state.teamCount - 1);
  teamCountNum.textContent = state.teamCount;
  buildTeamInputs();
});
document.getElementById("team-plus").addEventListener("click", () => {
  state.teamCount = Math.min(6, state.teamCount + 1);
  teamCountNum.textContent = state.teamCount;
  buildTeamInputs();
});

function buildTeamInputs() {
  const wrap = document.getElementById("team-name-inputs");
  const existing = [...wrap.querySelectorAll("input")].map((i) => i.value);
  wrap.innerHTML = "";
  for (let i = 0; i < state.teamCount; i++) {
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 24;
    input.placeholder = `Team ${i + 1}`;
    input.value = existing[i] || "";
    wrap.appendChild(input);
  }
}
buildTeamInputs();

document.getElementById("class-start-btn").addEventListener("click", () => {
  if (!classSelectedLevel) {
    alert("Please choose a level first!");
    return;
  }
  state.mode = "classroom";
  state.level = classSelectedLevel;
  state.questions = shuffle(quizData[state.level]).slice(0, state.questionCount);
  state.currentIndex = 0;
  state.crRevealed = false;

  const inputs = [...document.querySelectorAll("#team-name-inputs input")];
  state.teams = inputs.map((inp, i) => ({
    name: inp.value.trim() || `Team ${i + 1}`,
    score: 0,
  }));

  showScreen("class-stage-screen");
  renderClassroomQuestion();
  renderScoreboard();
});

/* =====================================================================
   CLASSROOM MODE — presentation
===================================================================== */
const crProgress = document.getElementById("cr-progress");
const crTopic = document.getElementById("cr-topic");
const crQuestionText = document.getElementById("cr-question-text");
const crOptionsContainer = document.getElementById("cr-options-container");
const crTimerNum = document.getElementById("cr-timer-num");
const crTimerBtn = document.getElementById("cr-timer-btn");
const crRevealBtn = document.getElementById("cr-reveal-btn");
const crNextBtn = document.getElementById("cr-next-btn");
const LETTERS = ["a", "b", "c", "d"];

function renderClassroomQuestion() {
  clearInterval(state.crTimerInterval);
  state.crTimeLeft = 0;
  crTimerNum.textContent = "—";
  crTimerNum.classList.remove("low");
  crTimerBtn.textContent = `⏱️ Start timer (${CLASSROOM_TIMER_DEFAULT}s)`;
  state.crRevealed = false;
  state.crActiveTeamIdx = null;
  state.crTeamAnswers = {};

  const q = state.questions[state.currentIndex];
  crProgress.textContent = `Question ${state.currentIndex + 1} / ${state.questions.length}`;
  crTopic.textContent = q.topic || "";
  crQuestionText.textContent = q.question;

  const shuffled = shuffle(q.options);
  crOptionsContainer.innerHTML = "";
  crOptionsContainer.classList.remove("locked");
  shuffled.forEach((opt, i) => {
    const btn = document.createElement("div");
    btn.className = `cr-option ${LETTERS[i]}`;
    btn.innerHTML = `<span class="cr-letter">${LETTERS[i].toUpperCase()}</span><span>${opt}</span><div class="cr-option-tags" data-tags></div>`;
    btn.dataset.correct = opt === q.answer ? "1" : "0";
    btn.dataset.option = opt;
    btn.dataset.letter = LETTERS[i];
    btn.addEventListener("click", () => handleOptionPick(opt, LETTERS[i]));
    crOptionsContainer.appendChild(btn);
  });

  crNextBtn.textContent = state.currentIndex === state.questions.length - 1 ? "See final leaderboard 🏁" : "Next question →";
  renderTeamPicker();
}

/* ---------------------------------------------------------------------
   CLASSROOM MODE — team picker & answer recording
--------------------------------------------------------------------- */
function selectAnsweringTeam(idx) {
  if (state.crRevealed) return;
  state.crActiveTeamIdx = idx;
  renderTeamPicker();
}

function handleOptionPick(opt, letter) {
  if (state.crRevealed) return;
  if (state.crActiveTeamIdx === null) return; // must pick a team first
  state.crTeamAnswers[state.crActiveTeamIdx] = { option: opt, letter };
  soundTick();
  // auto-advance to next unanswered team, if any, to speed up the flow
  const nextIdx = state.teams.findIndex((_, i) => state.crTeamAnswers[i] === undefined);
  state.crActiveTeamIdx = nextIdx !== -1 ? nextIdx : null;
  renderTeamPicker();
}

function renderTeamPicker() {
  const wrap = document.getElementById("cr-team-picker");
  if (!wrap) return;
  wrap.innerHTML = "";
  state.teams.forEach((team, idx) => {
    const chip = document.createElement("button");
    const hasAnswer = state.crTeamAnswers[idx] !== undefined;
    let cls = "cr-team-chip";
    if (idx === state.crActiveTeamIdx) cls += " active";
    if (hasAnswer) cls += " answered";
    if (state.crRevealed && hasAnswer) {
      cls += state.crTeamAnswers[idx].option === state.questions[state.currentIndex].answer ? " correct" : " wrong";
    }
    chip.className = cls;
    const statusIcon = state.crRevealed && hasAnswer
      ? (state.crTeamAnswers[idx].option === state.questions[state.currentIndex].answer ? "✅" : "❌")
      : (hasAnswer ? "✓" : "");
    chip.innerHTML = `<span>${team.name}</span>${statusIcon ? `<span class="cr-chip-status">${statusIcon}</span>` : ""}`;
    chip.addEventListener("click", () => selectAnsweringTeam(idx));
    wrap.appendChild(chip);
  });
}

function renderOptionTags() {
  [...crOptionsContainer.children].forEach((el) => {
    const tagsWrap = el.querySelector("[data-tags]");
    if (!tagsWrap) return;
    tagsWrap.innerHTML = "";
    state.teams.forEach((team, idx) => {
      const rec = state.crTeamAnswers[idx];
      if (rec && rec.option === el.dataset.option) {
        const tag = document.createElement("span");
        tag.className = "cr-pick-tag";
        tag.textContent = team.name;
        tagsWrap.appendChild(tag);
      }
    });
  });
}

crTimerBtn.addEventListener("click", () => {
  if (state.crTimerInterval) {
    clearInterval(state.crTimerInterval);
    state.crTimerInterval = null;
    crTimerNum.textContent = "—";
    crTimerBtn.textContent = `⏱️ Start timer (${CLASSROOM_TIMER_DEFAULT}s)`;
    return;
  }
  state.crTimeLeft = CLASSROOM_TIMER_DEFAULT;
  crTimerNum.textContent = state.crTimeLeft;
  crTimerBtn.textContent = "⏹️ Stop timer";
  state.crTimerInterval = setInterval(() => {
    state.crTimeLeft--;
    crTimerNum.textContent = state.crTimeLeft;
    crTimerNum.classList.toggle("low", state.crTimeLeft <= 5);
    if (state.crTimeLeft <= 3 && state.crTimeLeft > 0) soundTick();
    if (state.crTimeLeft <= 0) {
      clearInterval(state.crTimerInterval);
      state.crTimerInterval = null;
      soundBuzzer();
      crTimerBtn.textContent = `⏱️ Start timer (${CLASSROOM_TIMER_DEFAULT}s)`;
    }
  }, 1000);
});

function revealClassroomAnswer() {
  if (state.crRevealed) return;
  state.crRevealed = true;
  clearInterval(state.crTimerInterval);
  state.crTimerInterval = null;
  crTimerBtn.textContent = `⏱️ Start timer (${CLASSROOM_TIMER_DEFAULT}s)`;
  crTimerNum.textContent = "—";
  crTimerNum.classList.remove("low");
  crOptionsContainer.classList.add("locked");

  const q = state.questions[state.currentIndex];
  [...crOptionsContainer.children].forEach((el) => {
    if (el.dataset.correct === "1") {
      el.classList.add("reveal-correct");
    } else {
      el.classList.add("dim");
    }
  });

  // Auto-score: every team whose recorded pick matches the correct answer gets +1
  state.teams.forEach((team, idx) => {
    const rec = state.crTeamAnswers[idx];
    if (rec && rec.option === q.answer) {
      team.score += 1;
    }
  });

  renderOptionTags();
  renderTeamPicker();
  renderScoreboard();
  soundCheer();
  confettiBurst(50, 0.1);
}
crRevealBtn.addEventListener("click", revealClassroomAnswer);

crNextBtn.addEventListener("click", () => {
  // Safety net: if the teacher forgets to press "Reveal answer" and jumps
  // straight to "Next question", reveal (and auto-score) this question first
  // instead of silently skipping it. The teacher presses Next again to advance.
  if (!state.crRevealed) {
    revealClassroomAnswer();
    return;
  }
  state.currentIndex++;
  if (state.currentIndex < state.questions.length) {
    renderClassroomQuestion();
  } else {
    showClassroomFinal();
  }
});

function renderScoreboard() {
  const wrap = document.getElementById("cr-scoreboard");
  wrap.innerHTML = "";
  const maxScore = Math.max(...state.teams.map((t) => t.score), 0);
  state.teams.forEach((team) => {
    const card = document.createElement("div");
    card.className = "cr-team-card" + (team.score === maxScore && maxScore > 0 ? " leading" : "");
    card.innerHTML = `
      <div class="cr-team-name">${team.name}</div>
      <div class="cr-team-score">${team.score}</div>`;
    wrap.appendChild(card);
  });
}

/* =====================================================================
   CLASSROOM MODE — final podium
===================================================================== */
function showClassroomFinal() {
  const podium = document.getElementById("cr-podium");
  podium.innerHTML = "";
  const ranked = state.teams.slice().sort((a, b) => b.score - a.score);
  ranked.forEach((team, i) => {
    const card = document.createElement("div");
    card.className = "cr-podium-card" + (i === 0 ? " first" : "");
    const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `#${i + 1}`;
    card.innerHTML = `<div class="cr-podium-rank">${medal}</div><div class="cr-podium-name">${team.name}</div><div class="cr-podium-score">${team.score} pts.</div>`;
    podium.appendChild(card);
  });
  soundCheer();
  confettiBurst(160, 0.5);
  showScreen("class-final-screen");
}

document.getElementById("cr-restart-btn").addEventListener("click", () => {
  buildTeamInputs();
  showScreen("class-setup-screen");
});
document.getElementById("cr-hub-btn").addEventListener("click", () => showScreen("hub-screen"));

/* ---------------------------------------------------------------------
   Keyboard shortcuts for classroom presentation
--------------------------------------------------------------------- */
document.addEventListener("keydown", (e) => {
  const stageVisible = !document.getElementById("class-stage-screen").classList.contains("hidden");
  if (!stageVisible) return;
  if (e.code === "Space") {
    e.preventDefault();
    if (!state.crRevealed) {
      revealClassroomAnswer();
    } else {
      crNextBtn.click();
    }
  } else if (e.code === "ArrowRight") {
    crNextBtn.click();
  }
});

/* ---------------------------------------------------------------------
   Init
--------------------------------------------------------------------- */
showScreen("hub-screen");
