import AVFoundation
import Foundation

/// Created and stopped on the host's audio queue. The tap must never wait for recognition.
public final class DictationMicrophone {
    private let engine = AVAudioEngine()

    public init(
        push: @escaping @Sendable (Data) -> Void,
        meter: @escaping @Sendable (Float, Float) -> Void,
        fail: @escaping @Sendable () -> Void
    ) throws {
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0,
              let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: format, to: pcm) else {
            throw DictationError.interrupted
        }
        node.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * 0.08), format: format) { buffer, _ in
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * pcm.sampleRate / format.sampleRate)) + 64
            guard let output = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: capacity) else {
                fail()
                return
            }
            var sent = false
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, status in
                status.pointee = sent ? .noDataNow : .haveData
                if sent { return nil }
                sent = true
                return buffer
            }
            guard status != .error, let samples = output.int16ChannelData?[0] else {
                fail()
                return
            }
            let count = Int(output.frameLength)
            guard count > 0 else { return }
            let block = Data(bytes: samples, count: count * MemoryLayout<Int16>.size)
            push(block)
            var sum: Float = 0
            var peak: Float = 0
            for index in 0..<count {
                let amplitude = abs(Float(samples[index])) / 32768
                sum += amplitude * amplitude
                peak = max(peak, amplitude)
            }
            let power = 10 * log10(max(1e-16, sum / Float(count)))
            let peakPower = 20 * log10(max(1e-8, peak))
            meter(power, peakPower)
        }
        try engine.start()
    }

    public func stop() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
    }
}
