## MODIFIED Requirements

### Requirement: 语音走固定协议经服务端转发

The platform SHALL expose `POST /api/voice/transcriptions`（multipart `file`）and `POST /api/voice/speech`（JSON `{input}`）and forward them to the 词元 audio lane using the OpenAI-compatible audio protocol only（`/v1/audio/transcriptions`, `/v1/audio/speech`）. The platform SHALL NOT model or configure upstream voice channels（Doubao, Tencent, SiliconFlow…）— channel selection lives on the 词元 side. The forwarding credential SHALL never be delivered to the browser. Uploads over 25 MB SHALL be rejected with 413 before forwarding. The transcriptions endpoint SHALL accept an optional request to return **segments carrying speaker labels**, and SHALL answer with the plain `{text}` shape when that request is absent — the default response MUST remain byte-identical to the pre-change contract.

The forwarded audio SHALL be a **complete, self-describing file** in a container the lane accepts. Measured against the production lane on 2026-11-15, the accepted set is WAV/PCM, MP3, and non-fragmented MP4/AAC; the rejected set is WebM/Matroska, OGG, and fragmented MP4（`empty_moov`）. Because the lane removes the audio account from rotation for roughly a minute after a rejected-content response — degrading transcription for **every** caller, not just the one who uploaded — the platform SHALL recognise a container in the rejected set and answer `415 unsupported_audio_container`（naming the accepted formats）**without** making an upstream request. A blank `asrModel` SHALL continue to omit the model field, which the lane accepts.

#### Scenario: 转写转发并回文本

- **WHEN** an authenticated user posts an audio file to `/api/voice/transcriptions` without asking for segments
- **THEN** the platform forwards it as multipart to the 词元 ASR endpoint with the configured model（omitted when blank）and returns `{text}` from the upstream JSON, exactly as before

#### Scenario: 转写请求分段时透传说话人标签

- **WHEN** the caller asks for segments and the upstream returns segmented output with speaker labels
- **THEN** the response carries the ordered segments（每段含起止偏移与说话人标识）alongside the whole text, and no label is invented where the upstream supplied none

#### Scenario: 上游无分段能力

- **WHEN** the caller asks for segments but the upstream answers with a single plain text
- **THEN** the platform returns the text successfully with one segment whose speaker is「未知」, and never fails the request over the missing labels

#### Scenario: 合成转发并回音频

- **WHEN** an authenticated user posts `{input}` to `/api/voice/speech`
- **THEN** the platform forwards `{input, model?, voice?, response_format}` to the 词元 TTS endpoint and streams back the upstream audio bytes with the upstream content type

#### Scenario: 超限上传在转发前拒绝

- **WHEN** the uploaded file exceeds 25 MB
- **THEN** the platform answers 413 and makes no upstream request

#### Scenario: 车道拒收的容器不打上游

- **WHEN** the uploaded bytes are a WebM/Matroska, OGG, or fragmented-MP4 container
- **THEN** the platform answers `415 unsupported_audio_container` naming the accepted formats, and makes **no** upstream request — so the shared audio account is not taken out of rotation and other callers keep transcribing

#### Scenario: 空 model 是规格内行为

- **WHEN** `asrModel` is blank and the caller posts a WAV file
- **THEN** the request is forwarded without a `model` field and the lane transcribes it normally（2026-11-15 实测：`{"text":"这是会议测试，请记录这一路。"}`）

### Requirement: Composer 语音输入走专用路径

The composer SHALL offer a microphone control that records with `MediaRecorder`（start on click, stop on second click）and a dedicated audio-file entry（`accept="audio/*"`）, both sending the audio to `/api/voice/transcriptions` and inserting the returned text into the composer input without auto-sending. The audio path SHALL NOT use the document attachment path. The composer SHALL show the states recording / transcribing / error, tolerate multi-second transcription, and when the error response carries `connect` render a 去连接 action. When voice is unavailable（disabled or no key）the voice entries SHALL NOT render; when the browser lacks `MediaRecorder` only the microphone SHALL hide.

The microphone take SHALL be a container the lane accepts — the browser's streaming containers（WebM/Opus, Ogg/Opus, fragmented MP4）SHALL NOT be what gets uploaded, since the lane rejects all three. The file entry continues to forward whatever the user picks, subject to the same container gate.

#### Scenario: 录音转写插入输入框

- **WHEN** the user clicks the microphone, speaks, and clicks again
- **THEN** the composer shows transcribing, then the transcript appears appended in the input（space-joined to existing text）and the input is focused; nothing is sent

#### Scenario: 录音产物是被接受的容器

- **WHEN** the microphone take is uploaded
- **THEN** its bytes form a complete WAV container（16 kHz mono PCM）that the lane accepts, not a WebM/Ogg/fragmented-MP4 stream — so the same take transcribes on Chrome and Firefox, not only on browsers that happen to produce MP4/AAC

#### Scenario: 音频文件转写

- **WHEN** the user picks an audio file through the voice file entry
- **THEN** the file goes to `/api/voice/transcriptions`（not to the documents upload）and the text is inserted as above

#### Scenario: 不可用时无入口

- **WHEN** `/api/config` reports `voice.enabled: false` or status reports not available
- **THEN** neither the microphone nor the voice file entry renders

#### Scenario: 转写失败如实显示

- **WHEN** the transcription request fails
- **THEN** the composer shows a sanitized error state and, if the response carries `connect`, a 去连接 action to that panel
