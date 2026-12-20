<!-- Filed as https://github.com/perminder-klair/subwave/issues/2675 -->

## Test corrections: choose the voice (a persona, or an engine and voice) to hear the sample in

**Version:** 1.38.0.

### Today

Moods → Speech → **Test corrections** speaks the sample with the station's default voice. `MoodsPanel.tsx` resolves it from `tts.defaultEngine` (Piper here) through `defaultEngineVoice`, and the card says so ("with the station's default voice").

On this station the DJ persona (Gigi) speaks with **Kokoro** through her persona's voice setting, while the default engine is Piper. So the test can't preview how the DJ will actually say a correction, and the two engines differ most in exactly what corrections are for:

- **Pronunciation:** a respelling that fixes Piper may not fix Kokoro (and vice versa).
- **Cadence:** Kokoro pauses at commas and dashes; Piper barely does (only between sentences). Rewriting "Gigi 'La Divina' Castro" as "Jee-jee, La Divina, Castro" sounds unchanged in the test but different on air.

### Request

A voice picker on the Test corrections card:

- **Personas** first (each persona's own engine and voice, as they'd speak on air), defaulting to the persona on air now.
- Optionally **any engine and voice** below that.

The preview path already takes `engine`, `voice`, `cloudProvider`, `cloudModel`, `speed` and `lang`; this is a choice of which values to pass.

### Why

Corrections are written for the voice listeners hear. Testing them in a different engine means saving, waiting for the DJ to say the word on air, and adjusting by ear.

Related: #1669 (pronunciation lexicon). Whatever form corrections take, they need testing in the voice that will say them.
