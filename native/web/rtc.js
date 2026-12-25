export function reportChunks(topic, report) {
  const text = JSON.stringify({ topic, report });
  const chunks = [];
  let chunk = "",
    bytes = 0;
  const encoder = new TextEncoder();
  for (const point of text) {
    const size = encoder.encode(point).length;
    if (bytes + size > 450) {
      chunks.push(chunk);
      chunk = "";
      bytes = 0;
    }
    chunk += point;
    bytes += size;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export class LiveCall {
  constructor(ui) {
    this.ui = ui;
    this.sequence = 0;
    this.closed = false;
    this.closing = false;
    this.connected = false;
    this.muted = false;
  }

  async prepare() {
    const pc = new RTCPeerConnection();
    this.pc = pc;
    this.sender = pc.addTransceiver("audio", { direction: "sendrecv" }).sender;
    this.dc = pc.createDataChannel("oai-events");
    this.dc.onmessage = (e) => this.receive(e.data);
    this.dc.onclose = () => {
      if (this.pc === pc && !this.closing) this.ui.error("lost");
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc || this.closing) return;
      if (pc.connectionState === "failed") this.ui.error("lost");
      if (pc.connectionState === "disconnected") {
        clearTimeout(this.disconnected);
        this.disconnected = setTimeout(() => {
          if (
            !this.closing &&
            this.pc === pc &&
            pc.connectionState === "disconnected"
          )
            this.ui.error("lost");
        }, 5000);
      }
    };
    pc.ontrack = ({ track }) => {
      if (this.closing || this.pc !== pc || !this.context) {
        track.stop();
        return;
      }
      this.ui.play(new MediaStream([track]));
    };
    await pc.setLocalDescription(await pc.createOffer());
    if (this.closing) return;
    if (pc.iceGatheringState !== "complete") {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pc.onicegatheringstatechange = null;
          reject(new Error("ICE"));
        }, 10000);
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState !== "complete" && !this.closing) return;
          clearTimeout(timer);
          pc.onicegatheringstatechange = null;
          resolve();
        };
        pc.onicegatheringstatechange();
      });
    }
    if (!this.closing)
      this.ui.post({ type: "offer", sdp: pc.localDescription.sdp });
  }

  async activate() {
    if (this.closing || this.activating || !this.context || !this.ticket)
      return;
    this.activating = true;
    if (this.ticket.expiresAt <= Date.now() + 1500) {
      this.ui.error("expired");
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch {
      if (!this.closing) this.ui.error("mic");
      return;
    }
    if (this.closing) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.track = stream.getAudioTracks()[0];
    this.track.onended = () => {
      if (!this.closing) this.ui.error("mic");
    };
    try {
      await this.sender.replaceTrack(this.track);
      if (this.closing) return;
      if (this.ticket.expiresAt <= Date.now()) {
        this.ui.error("expired");
        return;
      }
      await this.pc.setRemoteDescription({
        type: "answer",
        sdp: this.ticket.sdp,
      });
    } catch {
      if (!this.closing) this.ui.error("network");
    }
  }

  update(kind, content, id = null) {
    if (!this.connected || this.closing || this.dc.readyState !== "open")
      return;
    this.dc.send(
      JSON.stringify({
        type: "session." + kind + ".append",
        event_id: "bb_" + ++this.sequence,
        delegation_id: id,
        content,
      }),
    );
  }

  receive(data) {
    if (this.closed) return;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event.type === "session.closed") {
      this.finish();
      return;
    }
    if (this.closing) return;
    if (event.type === "session.started" && this.context && !this.connected) {
      this.connected = true;
      this.ui.connected();
      const { topic, report, sending } = this.context;
      const chunks = reportChunks(topic, report);
      for (const [index, chunk] of chunks.entries())
        this.update(
          "thinking",
          "BB " + (index + 1) + "/" + chunks.length + " " + chunk,
        );
      this.update(
        "instructions",
        "Теперь сразу начни говорить по-русски. Назови тему треда, перескажи главный результат BB одним-двумя предложениями и остановись, чтобы выслушать собеседника. Не читай технические метки. " +
          (sending
            ? "Для поручения пользователь может нажать «В тред» и подтвердить текст."
            : "Отправка поручений выключена."),
      );
    } else if (
      event.type === "session.input_transcript.delta" ||
      event.type === "session.output_transcript.delta"
    ) {
      if (typeof event.delta === "string" && event.delta)
        this.ui.caption(
          event.type.includes("input_") ? "user" : "assistant",
          event.delta,
          event.start_ms,
          event.end_ms,
        );
    } else if (
      event.type === "session.delegation.created" &&
      event.delegation?.target === "client"
    ) {
      this.update(
        "commentary",
        this.context.sending
          ? "Дополнительные действия доступны только через кнопку «В тред» с подтверждением. Ничего не отправлено."
          : "Доступен только текущий отчёт. Отправка задач выключена.",
        event.delegation.id,
      );
    } else if (event.type === "error" || event.type === "session.error")
      this.ui.error("session");
  }

  toggleMute() {
    if (!this.track || this.closing) return;
    this.muted = !this.muted;
    this.track.enabled = !this.muted;
    return this.muted;
  }

  close() {
    if (this.closing) return;
    this.closing = true;
    this.track?.stop();
    this.ui.silence();
    if (this.connected && this.dc?.readyState === "open") {
      this.closeTimer = setTimeout(() => this.finish(), 2500);
      try {
        this.dc.send(JSON.stringify({ type: "session.close" }));
        return;
      } catch {}
    }
    this.finish();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    this.closing = true;
    clearTimeout(this.disconnected);
    clearTimeout(this.closeTimer);
    this.track?.stop();
    this.dc?.close();
    this.pc?.close();
    this.context = undefined;
    this.ticket = undefined;
    this.ui.silence();
    this.ui.finished();
  }
}
