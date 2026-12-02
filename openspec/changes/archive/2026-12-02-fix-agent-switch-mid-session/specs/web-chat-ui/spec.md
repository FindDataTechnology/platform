# Spec Delta

## ADDED Requirements

### Requirement: In-session pack-role switching is refused visibly

When a conversation has at least one turn, an agent choice that requires recomposing the session's preset (today: any roster role carrying a `packId`) SHALL be presented as unavailable, and the UI MUST show the reason in the row itself. The control MUST NOT send a switch request that the runtime will reject without telling the user.

#### Scenario: Pack role in a started session

- **WHEN** the conversation already has turns and the user opens「与谁对话」
- **THEN** pack role rows are disabled and each shows「会话已开始，运行模式固定；新建对话可换。」(localized), while the picker still opens

#### Scenario: Pack role in a blank session

- **WHEN** the conversation has no turns
- **THEN** pack role rows remain selectable and apply as before

#### Scenario: Programmatic switch is guarded

- **WHEN** a pack role is chosen through any UI path in a started session
- **THEN** no `set_agent` request is sent, so the runtime never answers with an error the user cannot see
