import { LiveCall } from "./rtc.js";

const el = (id) => document.getElementById(id);
const post = (data) => window.chrome.webview.postMessage(data);
const status = (text) => {
  el("status").textContent = text;
};
const phase = () => document.body.dataset.phase;
const errors = {
  missing: "В настройках Dot Bridge укажи отдельный ключ GPT-Live API key.",
  401: "Ключ GPT-Live не принят. Проверь его в настройках Dot Bridge.",
  403: "Для ключа нужен доступ к Live API с правом записи.",
  404: "Проверь доступ проекта к GPT-Live и модели gpt-live-1.1.",
  429: "Достигнут лимит API. Проверь квоту и баланс проекта.",
  network: "Не удалось подключиться к GPT-Live. Проверь сеть.",
  ticket: "Не удалось подготовить голосовое соединение.",
  expired: "Время подключения истекло. Закрой окно и попробуй снова.",
  access: "Ответ больше недоступен. Проверь доступ к треду в BB.",
  mic: "Микрофон недоступен. Проверь разрешения и устройство ввода в Windows.",
  session: "GPT-Live отклонил запрос во время звонка.",
  lost: "Соединение прервано. Микрофон выключен.",
  audio: "Не удалось включить звук. Проверь устройство вывода.",
  timeout: "Соединение не установлено. Проверь сеть и разрешения микрофона.",
};
let demo = false,
  initialized = false,
  startedAt,
  ringTimer,
  waitTimer,
  ticker,
  autoClose;
let call,
  muted = false,
  ended = false,
  lastSpeaker,
  lastText,
  lastEnd,
  latestUser = "",
  sending = false;

function clearTimers() {
  clearTimeout(ringTimer);
  clearTimeout(waitTimer);
  clearInterval(ticker);
  clearTimeout(autoClose);
}
function finish() {
  if (phase() === "error" && !ended) return;
  clearTimers();
  if (startedAt) post({ type: "ended" });
  post({ type: "exit" });
}
function end() {
  if (ended) return;
  ended = true;
  clearTimers();
  status("Завершение…");
  el("end").disabled = true;
  if (call && !call.closed) call.close();
  else finish();
}
function fail(code) {
  if (ended || phase() === "error") return;
  clearTimers();
  document.body.dataset.phase = "error";
  el("label").textContent = "Звонок недоступен";
  status(
    errors[code] ??
      "Ошибка GPT-Live. Проверь доступ к Live API и настройки проекта.",
  );
  for (const id of ["chat", "form", "answer", "mic", "task", "clock"])
    el(id).hidden = true;
  el("end").querySelector("b").textContent = "Закрыть";
  post({ type: "failed" });
  call?.close();
  autoClose = setTimeout(end, 30000);
}
function bubble(role, text) {
  const p = document.createElement("p");
  p.className = role;
  p.textContent = text;
  el("chat").append(p);
  el("chat").scrollTop = el("chat").scrollHeight;
  return p;
}
function caption(role, delta, start, stop) {
  if (phase() !== "live" || ended) return;
  if (lastSpeaker !== role || start - lastEnd > 1800 || !lastText) {
    lastText = bubble(role, "");
    lastSpeaker = role;
  }
  lastText.textContent += delta;
  if (role === "user") {
    latestUser = lastText.textContent;
    if (!el("form").hidden && !el("draft").dataset.edited && !sending)
      el("draft").value = latestUser.slice(0, 4000);
  }
  lastEnd = stop;
  el("chat").scrollTop = el("chat").scrollHeight;
}
function clock() {
  const seconds = Math.floor((Date.now() - startedAt) / 1000);
  el("clock").textContent = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
function micState() {
  el("mic").setAttribute("aria-pressed", String(muted));
  el("mic").querySelector("b").textContent = muted
    ? "Вкл. микр."
    : "Выкл. микр.";
  status(
    demo
      ? "Демо · Без микрофона и API"
      : muted
        ? "Микрофон выключен"
        : "Микрофон включён",
  );
}
function connected() {
  if (ended || phase() !== "connecting") return;
  clearTimeout(waitTimer);
  document.body.dataset.phase = "live";
  el("label").textContent = "Разговор по треду";
  for (const id of ["chat", "clock", "mic"]) el(id).hidden = false;
  el("task").hidden = !demo && !call.context.sending;
  startedAt = Date.now();
  ticker = setInterval(clock, 1000);
  micState();
  post({ type: "started" });
  if (demo) {
    caption(
      "assistant",
      "Сборка BB Pets для Windows готова. Агент проверил установку и собрал архив. Осталось опубликовать релиз.",
      0,
      100,
    );
    const example = document.createElement("button");
    example.textContent = "Что именно проверили?  ↗";
    example.className = "example";
    example.onclick = () => {
      example.remove();
      caption("user", "Что именно проверили?", 120, 180);
      caption(
        "assistant",
        "Запуск питомца, показ уведомления и переход из него в нужный тред. Все проверки прошли.",
        200,
        350,
      );
    };
    el("chat").append(example);
  }
}
function init(data) {
  if (initialized) return;
  initialized = true;
  demo = data.preview;
  el("badge").textContent = demo ? "ДЕМО" : "GPT-Live";
  el("topic").textContent = data.title;
  el("topic").title = data.title;
  el("ref").textContent = demo ? "Без микрофона и API" : data.threadId;
  if (!demo && !data.configured) {
    fail("missing");
    return;
  }
  el("answer").disabled = false;
  ringTimer = setTimeout(end, 30000);
  if (demo) {
    status("Проверка окна · Без звонка");
    return;
  }
  status("Подготовка связи · Микрофон выключен");
  call = new LiveCall({
    post,
    caption,
    connected,
    error: fail,
    finished: finish,
    play: (stream) => {
      el("audio").srcObject = stream;
      el("audio")
        .play()
        .catch(() => {
          if (!ended) fail("audio");
        });
    },
    silence: () => {
      el("audio").pause();
      el("audio").srcObject = null;
    },
  });
  call.prepare().catch(() => fail("network"));
}
function answer() {
  if (ended || phase() !== "ring" || !initialized) return;
  clearTimeout(ringTimer);
  document.body.dataset.phase = "connecting";
  el("answer").hidden = true;
  el("end").querySelector("b").textContent = "Завершить";
  el("label").textContent = "Устанавливаем связь";
  status("Подключение…");
  post({ type: "answer" });
  if (demo) {
    waitTimer = setTimeout(connected, 450);
    return;
  }
  waitTimer = setTimeout(() => fail("timeout"), 30000);
}
function edit(open) {
  el("chat").hidden = open;
  el("form").hidden = !open;
  el("task").disabled = open;
  if (open) {
    delete el("draft").dataset.edited;
    el("draft").value = latestUser.slice(0, 4000);
    el("draft").focus();
    el("draft").select();
  }
}
el("draft").oninput = () => {
  el("draft").dataset.edited = "true";
};
function taskResult(ok) {
  sending = false;
  el("send").disabled = el("cancel").disabled = false;
  edit(false);
  lastText = null;
  const summary = demo
    ? "Демо · Задача не отправлена"
    : ok
      ? "Поручение отправлено в этот тред"
      : "Отправка не подтверждена. Проверь тред в BB.";
  bubble("note", summary);
  call?.update("thinking", summary);
}
el("form").onsubmit = (e) => {
  e.preventDefault();
  const text = el("draft").value.trim();
  if (!text || sending || phase() !== "live" || ended) return;
  if (demo) {
    taskResult(true);
    return;
  }
  sending = true;
  el("send").disabled = el("cancel").disabled = true;
  post({ type: "task", text });
};
el("answer").onclick = answer;
el("close").onclick = el("end").onclick = end;
el("task").onclick = () => edit(true);
el("cancel").onclick = () => edit(false);
el("mic").onclick = () => {
  if (phase() !== "live" || ended) return;
  muted = demo ? !muted : call.toggleMute();
  micState();
};
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!el("form").hidden && !sending) edit(false);
  else end();
});
window.chrome.webview.addEventListener("message", async ({ data }) => {
  if (ended || phase() === "error") return;
  if (data.type === "init") init(data);
  else if (data.type === "error") fail(data.code);
  else if (data.type === "task-result") taskResult(data.ok);
  else if (call && data.type === "ticket") {
    call.ticket = data;
    if (phase() === "ring") status("Связь подготовлена · Микрофон выключен");
    await call.activate();
  } else if (call && data.type === "context" && phase() === "connecting") {
    call.context = data;
    await call.activate();
  }
});
post({ type: "ready" });
