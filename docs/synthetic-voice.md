# Synthetic voice comments

Signed-in users can open **Create AI voice comment** in a sports match room after choosing
a team. Enter text, select a Google voice and language, optionally upload an
ambience recording, and generate a preview. Posting requires a separate action
and uses the user's own account. Each comment displays **AI-generated**.

## Configuration

Enable Google Cloud Text-to-Speech and billing in the project. Configure
`GOOGLE_TTS_API_KEY` on the API server with a key restricted to that service, or
provide Google Application Default Credentials authorized to use the API.
Never put the key in the Flutter app. Translation and Google login keys are
independent of this setting.

Voices come from Google's live `voices.list` catalog, cached for six hours. The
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
automated tests stub Google and storage and exercise the audio mixer locally.

References: [Google voices API](https://docs.cloud.google.com/text-to-speech/docs/reference/rest/v1/voices/list)
and [synthesis API](https://docs.cloud.google.com/text-to-speech/docs/reference/rest/v1/text/synthesize).
