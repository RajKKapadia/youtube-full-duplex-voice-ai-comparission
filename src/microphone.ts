// Runs on the browser audio thread. The AudioContext resamples the mic to the model's rate.
declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Microphone extends AudioWorkletProcessor {
  private silence = new Float32Array(128);
  private frame = new Int16Array(sampleRate / 50); // 20 ms of mono PCM
  private offset = 0;

  process(inputs: Float32Array[][]) {
    const samples = inputs[0]?.[0] ?? this.silence;
    for (const sample of samples) {
      this.frame[this.offset++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame.buffer);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
export {};
