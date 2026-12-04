# Khmer avatar video speech

Khmer Content Plan and Video & Voice videos synthesize the exact Khmer script with Gemini TTS
(falling back to Edge Neural), upload that audio and a presenter portrait, then send both references to
`bytedance/seedance-2.0-mini` through OpenRouter for an audio-driven talking video.

- `voiceOverText` stores the exact Khmer sentence. Automatic Video & Voice and
  Content Plan narration now aim for 80-100 characters in the same eight-second clip.
- `voiceOverMode` is `edge-seedance` for new plan videos.
- `voiceGender` controls whether the portrait is an adult Cambodian man or woman.
- `motionPrompt` asks for one meaning-based gesture and rejects repeated waving,
  random pointing, oversized movements and slow delivery.
- Generated audio is transcribed after video generation. A mismatch blocks
  delivery and marks the item failed. A passing transcript is the automatic
  quality gate: Content Plan videos publish directly to the connected Telegram
  channel and finish as DONE without waiting for manual approval.
- Video & Voice also requires a manual quality check before publishing Khmer
  speech. Turning off voice-over removes the audio track from the result.

For short videos, Khmer narration tries Kiri first when its server key is
configured, then Gemini TTS. Standalone narration uses Gemini TTS. If the
natural voice is unavailable or fails verification, the fallback uses Microsoft
Edge neural voices without Azure credentials: male requests map to
`km-KH-PisethNeural` and female requests map
to `km-KH-SreymomNeural`. The portrait and audio are both sent through
`input_references`; mixing `frame_images` with `input_references` would switch
OpenRouter to image-to-video mode and can prevent the audio from driving lips.

Manual Video & AI Voice creation offers **News explainer** and **Conversational**
delivery. News explainer is the default for new manual requests and directs the
voice to speak in a composed, human Khmer news style with a moderate flow,
meaningful emphasis, short clause pauses, and settled endings. The chosen
style follows the narration through video generation and recovery. The gender
selector still controls the voice. This is a delivery direction; the app does
not upload or clone the speaker from a reference video.

Manual Video & Voice remains eight seconds. Automatic narration now asks for
more concrete spoken detail while keeping a natural pace. The server measures
the actual narration before paid generation; speech that exceeds the clip must
be revised instead of being cut off.
AI-written narration shorter than 7 measured seconds is expanded up to twice
before paid generation. The script opens with a relevant hook, gives a concrete
useful detail and closes with a next action when appropriate. If a fuller take
is slightly too long, the server tries a faster read of the same words. If no
clear fuller take fits, the video job fails
before the paid render instead of delivering a mostly silent clip.

For presenter videos, the generated narration is trimmed only at its silent
beginning and end before it is uploaded as the video model's audio reference.
The identical trimmed file is muxed into the delivered video. New generated
clips retain the full eight seconds even when the spoken line ends earlier.
The presenter prompt directs the mouth to stop when the narration ends while
natural scene movement continues. The Edge presenter rate is +12%
by default (+6% for standalone speech); an overlong read may be retried faster.
Missing reference audio or audio longer than eight seconds fails instead of
generating a different track. These controls reduce timing drift but cannot
guarantee frame-accurate lip shapes from the generative video model. Review a
newly generated clip with sound to confirm pronunciation and lip sync.

No live generation should run without explicit approval because the portrait,
Seedance video and transcription can each incur provider charges.
