import Foundation

@main @MainActor struct VoiceCaptureLifecycleTests {
    static func main() async throws {
        try await deniedPermission()
        try await navigateDuringPermission()
        try await navigateDuringPreparation()
        try await recordAndStop()
        try await cancelRecording()
        try await cancelTranscriptionAndRetry()
    }

    private static func deniedPermission() async throws {
        let bridge = FakeBridge()
        let voice = VoiceInput(requestAccess: { false }, record: bridge.record)
        voice.start(call: bridge.call, receive: bridge.receive)
        try await waitUntil("permission resolution") { voice.stage == .idle }
        try require(voice.issue.contains("隐私与安全性") && bridge.calls.isEmpty, "Permission refusal explains where to enable the microphone and creates no recording")
    }

    private static func navigateDuringPermission() async throws {
        var pending: CheckedContinuation<Bool, Never>?
        let bridge = FakeBridge()
        let voice = VoiceInput(requestAccess: { await withCheckedContinuation { pending = $0 } }, record: bridge.record)
        voice.start(call: bridge.call, receive: bridge.receive)
        try await waitUntil("waiting for microphone authorization") { pending != nil }
        voice.cancel()
        pending?.resume(returning: true)
        try await waitUntil("discarded permission request") { voice.stage == .idle }
        try require(bridge.calls.isEmpty && bridge.starts == 0 && voice.issue.isEmpty, "A late permission grant cannot start recording after navigation")
    }

    private static func navigateDuringPreparation() async throws {
        let bridge = FakeBridge(pauseBegin: true)
        let voice = VoiceInput(requestAccess: { true }, record: bridge.record)
        voice.start(call: bridge.call, receive: bridge.receive)
        try await waitUntil("pending voice token") { bridge.begin != nil }
        voice.cancel()
        voice.start(call: bridge.call, receive: bridge.receive)
        bridge.begin?.resume(returning: FakeBridge.take)
        try await waitUntil("discarded preparation") { voice.stage == .idle }
        try require(bridge.calls == [.begin, .cancel] && bridge.starts == 0 && bridge.received.isEmpty && voice.issue.isEmpty,
                    "Navigation releases a late recording token without opening the microphone")
    }

    private static func recordAndStop() async throws {
        let bridge = FakeBridge(pauseFinish: true)
        let voice = VoiceInput(requestAccess: { true }, record: bridge.record)
        voice.start(call: bridge.call, receive: bridge.receive)
        try await waitUntil("active recording") { voice.stage == .recording }
        voice.stop()
        try require(bridge.stops == 1 && voice.stage == .transcribing, "Stop closes the recorder and shows local transcription progress")
        voice.stop()
        try await waitUntil("pending transcription") { bridge.finish != nil }
        bridge.finish?.resume(returning: ["text": "示例样品在升温后变色"])
        try await waitUntil("finished transcription") { voice.stage == .idle }
        try require(bridge.calls == [.begin, .transcribe] && bridge.received == ["示例样品在升温后变色"],
                    "A completed take returns editable text exactly once")
    }

    private static func cancelRecording() async throws {
        let bridge = FakeBridge()
        let voice = VoiceInput(requestAccess: { true }, record: bridge.record)
        voice.start(call: bridge.call, receive: bridge.receive)
        try await waitUntil("recording to be cancelled") { voice.stage == .recording }
        voice.cancel()
        try await waitUntil("discard call") { bridge.calls.count == 2 }
        try require(voice.stage == .idle && bridge.stops == 1 && bridge.calls == [.begin, .cancel] && bridge.received.isEmpty,
                    "Cancel stops the recorder and discards the take")
    }

    private static func cancelTranscriptionAndRetry() async throws {
        let bridge = FakeBridge(pauseFinish: true)
        let voice = VoiceInput(requestAccess: { true }, record: bridge.record)
        voice.start(call: bridge.call, receive: bridge.receive)
        try await waitUntil("recording before transcription") { voice.stage == .recording }
        voice.stop()
        try await waitUntil("in-flight voice transcript") { bridge.finish != nil }
        voice.cancel()
        try await waitUntil("cancellation reached the local core") { bridge.calls == [.begin, .transcribe, .cancel] }
        try require(voice.stage == .idle, "Cancelling a transcription immediately releases the input control")
        let retry = FakeBridge(token: "retry-token")
        voice.start(call: retry.call, receive: retry.receive)
        try await waitUntil("replacement recording") { voice.stage == .recording }
        bridge.finish?.resume(returning: ["text": "原聊天的转写结果"])
        try await Task.sleep(for: .milliseconds(20))
        try require(voice.stage == .recording && bridge.received.isEmpty && voice.issue.isEmpty,
                    "A late cancelled transcript cannot insert text or reset a newer recording")
        voice.cancel()
        try await waitUntil("replacement take discarded") { retry.calls == [.begin, .cancel] }
    }

    private static func waitUntil(_ description: String, _ predicate: () -> Bool) async throws {
        for _ in 0..<150 {
            if predicate() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        throw NSError(domain: "VoiceCaptureLifecycle", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out waiting for \(description)"])
    }

    private static func require(_ passed: Bool, _ description: String) throws {
        guard passed else { throw NSError(domain: "VoiceCaptureLifecycle", code: 2, userInfo: [NSLocalizedDescriptionKey: description]) }
        print("PASS \(description)")
    }

    @MainActor private final class FakeBridge {
        enum Request { case begin, cancel, transcribe }
        static let take: [String: Any] = ["token": "test-token", "path": "/unused-voice-fixture.m4a"]
        var begin: CheckedContinuation<[String: Any], Never>?
        var finish: CheckedContinuation<[String: Any], Never>?
        var calls: [Request] = []
        var starts = 0
        var stops = 0
        var received: [String] = []
        let pauseBegin: Bool
        let pauseFinish: Bool
        let token: String

        init(pauseBegin: Bool = false, pauseFinish: Bool = false, token: String = "test-token") {
            self.pauseBegin = pauseBegin
            self.pauseFinish = pauseFinish
            self.token = token
        }

        func call(_ method: String, _ args: [String: Any]) async throws -> [String: Any] {
            if method == "voiceBegin" {
                calls.append(.begin)
                if pauseBegin { return await withCheckedContinuation { begin = $0 } }
                return ["token": token, "path": "/unused-voice-fixture.m4a"]
            }
            try require(method == "voiceFinish" && args.string("token") == token, "Voice finishes the token returned by the bridge")
            if args["cancel"] as? Bool == true {
                calls.append(.cancel)
                return [:]
            }
            calls.append(.transcribe)
            if pauseFinish { return await withCheckedContinuation { finish = $0 } }
            return ["text": "测试"]
        }

        func record(_ url: URL) -> VoiceInput.StopRecording {
            starts += 1
            return { self.stops += 1 }
        }

        func receive(_ text: String) { received.append(text) }
    }
}
