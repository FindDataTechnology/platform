# Spec Delta

## MODIFIED Requirements

### Requirement: voice 配置块后台可配

The deployment SHALL hold a `voice` configuration block `{enabled, asrModel, ttsModel, ttsVoice, ttsFormat}` resolved as stored deployment config, then the `VOICE_CONFIG` environment seed, then defaults（`enabled: true`, blank models/voice meaning upstream defaults, `ttsFormat: "mp3"`）. Administrators SHALL write it via `PUT /api/config/voice`（partial merge; blank string resets a field）with validation（booleans, strings ≤120 chars, `ttsFormat` in the supported set）. When `ttsModel` and `ttsVoice` are both present they SHALL be accepted only as a pair that names an entry of the voice catalog, and a value outside it SHALL be rejected with the selectable range named; a blank pair SHALL keep meaning "the upstream default". Any client SHALL read `GET /api/voice/status` → `{available, reason, config}` where `available = enabled && key resolvable`, and the boot config SHALL carry `voice: {enabled, ttsFormat}`. No credential SHALL appear in either read.

#### Scenario: 存储优先于环境种子

- **WHEN** `VOICE_CONFIG` sets `asrModel: "a"` and the stored config sets `asrModel: "b"`
- **THEN** the resolved config uses `"b"`

#### Scenario: 坏配置降级而非出错

- **WHEN** the stored `voice` JSON is unparseable or fails validation
- **THEN** resolution falls through to the environment seed（or defaults）with a warning, and the read endpoints still answer 200

#### Scenario: 非管理员不能写

- **WHEN** auth is on and a non-administrator PUTs `/api/config/voice`
- **THEN** the response is 403 and nothing is stored

#### Scenario: 状态读不含密钥

- **WHEN** any authenticated user reads `/api/voice/status`
- **THEN** the body carries `available`, `reason` and the config fields, and no key material

#### Scenario: 成对音色必须命中目录

- **WHEN** an administrator sets `ttsModel` to a value whose `ttsVoice` is not its catalog partner, or sets a voice absent from the catalog
- **THEN** the write is rejected, the reason names the selectable entries, and the stored config is unchanged

#### Scenario: 留空仍表示上游默认

- **WHEN** the administrator resets both `ttsModel` and `ttsVoice` to blank strings
- **THEN** the write succeeds and the resolved config carries blank values, which the speech path forwards as "no model/voice" exactly as before

## ADDED Requirements

### Requirement: 合成请求可带逐次音色覆盖

`POST /api/voice/speech` SHALL accept an optional per-request `{model?, voice?}` override so a caller presenting a specific seat or post synthesises in that entry's voice. An override SHALL be accepted only when it names a catalog entry and SHALL otherwise answer a structured error rather than fall back silently. An absent override SHALL use the deployment block unchanged. The response SHALL report which voice produced the audio.

#### Scenario: 覆盖生效并回显

- **WHEN** a caller posts `{input, model, voice}` naming a catalog entry while the deployment block names a different one
- **THEN** the upstream request carries the caller's pair, and the response names that voice as the one used

#### Scenario: 无覆盖沿用部署块

- **WHEN** a caller posts `{input}` alone
- **THEN** the deployment block's pair is used, and the behaviour is byte-identical to before this change

#### Scenario: 覆盖值不在目录则拒绝

- **WHEN** a caller posts a `voice` absent from the catalog
- **THEN** the request is refused with a structured error naming the selectable range, and no upstream request is made
