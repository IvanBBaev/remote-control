import AVFoundation
import ExpoModulesCore
import Speech

/// Speech to text for the composer (V3-A10). Recognition never leaves the phone: when the
/// on-device model is missing, dictation is unavailable rather than sent to a server.
/// All state is touched on the main queue, where the recognizer also calls back.
public class DictationModule: Module {
  private var engine = AVAudioEngine()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var interruption: NSObjectProtocol?
  /// Grows with every start and end, so callbacks of an earlier run are ignored.
  private var run = 0

  public func definition() -> ModuleDefinition {
    Name("Dictation")
    Events("onText", "onEnd")

    /// Resolves to "started", "denied", "unavailable" or "cancelled".
    AsyncFunction("start") { (locale: String, promise: Promise) in
      self.finish(notify: false)
      let current = self.run
      SFSpeechRecognizer.requestAuthorization { status in
        guard status == .authorized else { return promise.resolve("denied") }
        AVAudioApplication.requestRecordPermission { granted in
          guard granted else { return promise.resolve("denied") }
          DispatchQueue.main.async {
            guard current == self.run else { return promise.resolve("cancelled") }
            do {
              promise.resolve(try self.begin(locale: locale) ? "started" : "unavailable")
            } catch {
              self.finish(notify: false)
              promise.resolve("unavailable")
            }
          }
        }
      }
    }.runOnQueue(.main)

    /// Stops listening; the last words still arrive, followed by `onEnd`.
    AsyncFunction("stop") { self.stopListening() }.runOnQueue(.main)

    /// Stops listening and drops whatever was not delivered yet.
    AsyncFunction("cancel") { self.finish(notify: false) }.runOnQueue(.main)

    OnAppEntersBackground { DispatchQueue.main.async { self.finish(notify: true) } }
    OnDestroy { DispatchQueue.main.async { self.finish(notify: false) } }
  }

  private func begin(locale: String) throws -> Bool {
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)),
      recognizer.supportsOnDeviceRecognition, recognizer.isAvailable
    else { return false }

    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    self.request = request

    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .measurement, options: .duckOthers)
    try session.setActive(true)

    // A new engine reads the current input route.
    engine = AVAudioEngine()
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    // Installing a tap with an empty format raises an exception Swift cannot catch.
    guard format.sampleRate > 0, format.channelCount > 0 else {
      finish(notify: false)
      return false
    }
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
      request.append(buffer)
    }
    engine.prepare()
    try engine.start()

    let current = run
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      guard let self, current == self.run else { return }
      if let result {
        self.sendEvent("onText", [
          "text": result.bestTranscription.formattedString,
          "closed": result.speechRecognitionMetadata != nil,
        ])
      }
      if error != nil || result?.isFinal == true { self.finish(notify: true) }
    }
    // A phone call or another app took the microphone.
    interruption = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.stopListening() }
    return true
  }

  private func stopListening() {
    guard let request else {
      // Still waiting for a permission prompt: the pending start must not begin.
      finish(notify: false)
      return
    }
    releaseMicrophone()
    request.endAudio()
  }

  private func releaseMicrophone() {
    guard request != nil else { return }
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func finish(notify: Bool) {
    let wasRunning = request != nil
    run += 1
    releaseMicrophone()
    if let interruption { NotificationCenter.default.removeObserver(interruption) }
    interruption = nil
    task?.cancel()
    task = nil
    request = nil
    if notify && wasRunning { sendEvent("onEnd", [:]) }
  }
}
