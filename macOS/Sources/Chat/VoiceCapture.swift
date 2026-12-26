import AVFoundation
import Combine
import Foundation

@MainActor final class VoiceInput: ObservableObject {
    enum Stage {
        case idle, requestingPermission, preparing, recording, transcribing
    }

    typealias Call = (String, [String: Any]) async throws -> [String: Any]
    typealias StopRecording = () -> Void

    private struct Take {
        let token: String
        let stop: StopRecording
        let call: Call
        let receive: (String) -> Void
    }

    private enum CaptureError: LocalizedError {
        case permission, couldNotStart, noSpeech

        var errorDescription: String? {
            switch self {
            case .permission: return "请在系统设置的「隐私与安全性 → 麦克风」中允许 Nexo 使用麦克风。"
            case .couldNotStart: return "未能开始录音，请检查麦克风连接后重试。"
            case .noSpeech: return "这段录音没有识别到文字，可以重新录入。"
            }
        }
    }

    @Published private(set) var stage = Stage.idle
    @Published private(set) var issue = ""
    private let requestAccess: () async -> Bool
    private let record: (URL) throws -> StopRecording
    private var take: Take?
    private var transcription: Take?
    private var limit: Task<Void, Never>?
    private var discarded = false

    init(
        requestAccess: @escaping () async -> Bool = { await AVCaptureDevice.requestAccess(for: .audio) },
        record: ((URL) throws -> StopRecording)? = nil
    ) {
        self.requestAccess = requestAccess
        self.record = record ?? Self.recordAudio
    }

    func start(call: @escaping Call, receive: @escaping (String) -> Void) {
        guard stage == .idle else { return }
        discarded = false
        issue = ""
        stage = .requestingPermission
        Task { [self] in
            defer { if stage != .recording { stage = .idle } }
            do {
                guard !discarded else { return }
                let allowed = await requestAccess()
                guard !discarded else { return }
                guard allowed else { throw CaptureError.permission }

                stage = .preparing
                // Wait for the token even after navigation so the core can release it.
                let item = try await call("voiceBegin", [:])
                let token = item.string("token")
                do {
                    guard !discarded else { throw CancellationError() }
                    let stop = try record(URL(fileURLWithPath: item.string("path")))
                    take = Take(token: token, stop: stop, call: call, receive: receive)
                    stage = .recording
                    limit = Task { [weak self] in
                        do { try await Task.sleep(for: .seconds(180)) }
                        catch { return }
                        self?.stop()
                    }
                } catch {
                    await release(token, call: call)
                    throw error
                }
            } catch {
                if !discarded { issue = error.localizedDescription }
            }
        }
    }

    func stop() {
        guard let take = endRecording() else { return }
        transcription = take
        stage = .transcribing
        Task {
            guard transcription?.token == take.token else { return }
            defer {
                if transcription?.token == take.token {
                    transcription = nil
                    stage = .idle
                }
            }
            do {
                let result = try await take.call("voiceFinish", ["token": take.token])
                guard transcription?.token == take.token else { return }
                let text = result.string("text")
                guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    throw CaptureError.noSpeech
                }
                take.receive(text)
            } catch {
                if transcription?.token == take.token { issue = error.localizedDescription }
            }
        }
    }

    func cancel() {
        discarded = true
        issue = ""
        guard let take = endRecording() ?? transcription else { return }
        transcription = nil
        stage = .idle
        Task { await release(take.token, call: take.call) }
    }

    private func endRecording() -> Take? {
        guard let take else { return nil }
        self.take = nil
        limit?.cancel()
        limit = nil
        take.stop()
        return take
    }

    private func release(_ token: String, call: Call) async {
        _ = try? await call("voiceFinish", ["token": token, "cancel": true])
    }

    private static func recordAudio(at url: URL) throws -> StopRecording {
        let recorder = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 16000,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
        ])
        guard recorder.record() else { throw CaptureError.couldNotStart }
        return { recorder.stop() }
    }
}
