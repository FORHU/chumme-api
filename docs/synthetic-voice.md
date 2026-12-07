# Synthetic voice comments

Signed-in users can open **Create AI voice comment** in a sports match room after choosing
a team, or use the AI voice tools in a community discussion. Enter text, select a voice and language, optionally upload an
ambience recording, and generate a preview. Posting requires a separate action
and uses the user's own account. Each comment displays **AI-generated**.

## Configuration

Choose `SYNTHETIC_VOICE_PROVIDER=google` (default) or
`SYNTHETIC_VOICE_PROVIDER=gemini` on the API server. Changing provider requires
restarting the API process. Credentials stay on the server.

### Gemini Developer API

Set `GEMINI_API_KEY` and use `GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts`
(default), or `gemini-3.8-flash-tts`. These are the supported Gemini adapters;
legacy preview-model protocols are not used. The generator uses the Interactions
API with the transcript separated from style instructions and `store: false`.
WAV output is normalized and converted to the same MP3 format used by Cloud TTS.

The voice picker reads Gemini's paginated **prebuilt** voice catalog, with a
six-hour cache and coalesced catalog requests. It does not expose private custom
or replicated voices. The live catalog check on 2026-12-07 returned 2,150 voices
across 53 language codes, including `fil-PH`; this is an observed catalog, not a
fixed guarantee. English and Filipino speech generation were tested successfully.

Background noise uses the existing audio mixer for either provider. The app can
upload an ambience recording, adjust its level (0–0.3), and preview the result.
The foreground speech stays prominent and the background loops only until speech
ends. Changing the provider does not remove AI labels or generation metadata.

### Google Cloud Text-to-Speech

Enable Google Cloud Text-to-Speech and billing in the project. Configure
`GOOGLE_TTS_API_KEY` on the API server with a key restricted to that service, or
provide Google Application Default Credentials authorized to use the API.
Never put the key in the Flutter app. Translation and Google login keys are
independent of this setting.

Cloud TTS voices come from Google's live `voices.list` catalog, cached for six hours. The
feature does not assume a fixed voice count. Some voice families or languages
may require access enabled on the Google project.

## API

Both endpoints require authentication and are available to all user roles.

- `GET /api/v1/synthetic-voice/voices` returns the current voice catalog.
- `POST /api/v1/synthetic-voice/generate` accepts `text`, `voiceName`,
  `languageCode`, optional `ambienceFileId`, and `ambienceLevel` (0–0.3).
  It returns `fileId`, a playback URL, duration, waveform and AI disclosure.
  It generates a draft only; it does not publish a message.

Generation is limited to ten requests per minute per user. Text is
limited to 400 characters. Measured speech is limited to 7 seconds for members
and 30 seconds for ADMIN, SUPER_ADMIN and DEVELOPER accounts; overlong speech
is rejected, rather than cut off. Ambience is an uploaded audio file of at most
10 MB, fetched from our storage, normalized and looped beneath the speech.
The mixed clip ends with the speech. Each user supplies their own ambience recording;
the server checks the storage key belongs to that user before reading it.

The generated File record stores provider, voice, language, generator account,
mix settings and the AI label in `metaData.syntheticVoice`. Sports and community
voice bubbles recognize this metadata; signed community message serialization
also carries `isSynthetic`. File metadata is retained on ordinary file updates.
MP3 metadata includes a disclosure too. These markers disclose audio produced by
this feature; they are not a general detector for externally generated audio.

No new database migration is required. Existing S3 and FFmpeg/FFprobe deployment
configuration is used. Live Google synthesis requires configured credentials;
automated tests stub the speech providers and storage and exercise the audio mixer locally.

The Gemini integration check passed 41 backend voice/media tests and 9 Flutter
voice tests, plus TypeScript and Dart analysis. English and Filipino samples
with quiet crowd ambience were generated locally using the configured key.

## Generating audio for seeding

Create a JSON array of 1–100 comments with unique `id`, `text`, `voiceName`, and
`languageCode` fields. Optional `ambiencePath` resolves relative to the manifest;
`ambienceLevel` defaults to 0.12. The supplied
`prisma/seed-assets/voice-scripts.example.json` uses the existing crowd recording.

```sh
npm run voice:generate:seeds -- --manifest prisma/seed-assets/voice-scripts.example.json --output ../output/synthetic-voice/seeds
```

This command makes paid Gemini synthesis requests for the explicitly listed
comments and writes local MP3s plus `<filename>.mp3.json` provenance sidecars.
It validates the batch first and skips unchanged successful outputs on reruns.
Generated speech must fit seven seconds; overlong speech is rejected, never cut
mid-word. The command does not upload files or insert database messages.

After reviewing the audio, place each MP3 **and its sidecar** in the voice assets
folder used by the normal chat seeder. `prepareVoiceClips` copies the disclosure
into `File.metaData.syntheticVoice`, including when a clip was uploaded before
its sidecar was added. A malformed disclosure fails rather than silently seeding
unmarked AI audio. Existing file metadata and waveforms are preserved. These
seeded AI clips remain excluded from member voice participation goals/ranking.

Generation can run while the database is unavailable. Uploading and inserting
messages still require working object storage and database access. Local preview
files under `output/synthetic-voice/gemini-preview` have not been inserted into
communities by this integration check.

References: [Google voices API](https://docs.cloud.google.com/text-to-speech/docs/reference/rest/v1/voices/list)
and [synthesis API](https://docs.cloud.google.com/text-to-speech/docs/reference/rest/v1/text/synthesize).
Gemini: [official speech generation guide](https://aistudio.google.com/docs/speech-generation).
