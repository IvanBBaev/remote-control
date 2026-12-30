# Dictation in the native app (V3-A10)

The composer has a microphone button that turns speech into text in the message field.
Recognition runs on the phone only (`requiresOnDeviceRecognition`); a phone without the
on-device model for English gets a message instead of a server fallback. Dictation only
fills the field. Sending is still a separate tap with its own Face ID or Touch ID check.

The native app has no field for starting a session yet, so the message field is the only
place with the button. In the web app, use the microphone of the phone's own keyboard.

**Status: automated checks only. The steps below have not been run on an iPhone.**

## Automated

- `tools/dictation-source.test.ts` holds the Swift source to on-device recognition, to its
  three imports and to no network API.
- `apps/mobile/src/adapters/dictation.test.ts` covers start, stop, cancel and every failure.
- `apps/mobile/src/core/dictation.test.ts` covers how dictated words join typed ones.
- The `native-ios` workflow compiles the module.

## On an iPhone

1. Open a session with nothing pending and tap the microphone. Accept both permission
   prompts. The button turns red and the field shows the words while you speak.
2. Pause for a few seconds, then continue. The words from before the pause stay, once.
3. Tap stop. The text stays in the field and nothing is sent. Edit it and tap Send; the
   identity check appears before the agent receives it.
4. Turn on airplane mode and dictate again. It works the same.
5. While dictating, in turn: type in the field, leave the screen, switch apps, receive an
   approval request. Each one stops listening and the orange microphone indicator goes away.
6. Remove the microphone permission in Settings and tap the button. A message points to
   Settings.
