export class AudioSession {
  private context: AudioContext;
  private stream?: MediaStream;
  private mic?: AudioWorkletNode;
  private playing = new Set<AudioBufferSourceNode>();
  private next = 0;
  private closed = false;

  constructor(inputRate: number, private continuous = false) {
    this.context = new AudioContext({ sampleRate: inputRate });
  }

  async start(send: (pcm: ArrayBuffer) => void, ended: () => void) {
    await this.context.resume();
    await this.context.audioWorklet.addModule("/microphone.js");
    if (this.closed) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    if (this.closed) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    const mic = new AudioWorkletNode(this.context, "microphone", { numberOfOutputs: 0 });
    this.mic = mic;
    mic.port.onmessage = event => send(event.data);
    mic.onprocessorerror = ended;
    stream.getAudioTracks()[0]!.onended = ended;
    this.context.createMediaStreamSource(stream).connect(mic);
  }

  mute(muted: boolean) {
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted;
  }

  play(pcm: ArrayBuffer, rate: number) {
    if (this.closed || !pcm.byteLength) return;
    // Duplex audio has no interruption event. Discard stale playback after a network stall.
    if (this.continuous && this.next - this.context.currentTime > 0.5) this.interrupt();
    const samples = new Int16Array(pcm);
    const buffer = this.context.createBuffer(1, samples.length, rate);
    const output = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) output[i] = samples[i]! / 32768;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.onended = () => this.playing.delete(source);
    this.playing.add(source);
    this.next = Math.max(this.context.currentTime, this.next);
    source.start(this.next);
    this.next += buffer.duration;
  }

  interrupt() {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.next = 0;
  }

  close() {
    this.closed = true;
    this.interrupt();
    this.mic?.port.close();
    this.mic?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    void this.context.close();
  }
}
