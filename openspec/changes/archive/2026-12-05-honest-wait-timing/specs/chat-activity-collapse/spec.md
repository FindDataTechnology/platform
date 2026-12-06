## MODIFIED Requirements

### Requirement: Collapsed header summarizes activity in plain language

The collapsed group header SHALL NOT display tool names, file paths, or other machine identifiers. While the turn is streaming it SHALL show live progress as a step count; after the turn ends it SHALL show a final summary that includes the user's real wait from sending the message to the first content arriving, plus the thinking duration (when measurable client-side) and the executed step count. When the non-activity wait is material (one second or more longer than the activity duration), the summary SHALL present waiting and thinking as two segments; when it is not, a single activity segment SHALL suffice so fast turns do not render as stopwatches. Every placeholder in the rendered summary SHALL be filled with its value in the active locale — no interpolation placeholder SHALL be displayed to the user.

#### Scenario: Live header during streaming
- **WHEN** the third tool call is running in a streaming turn
- **THEN** the collapsed header SHALL indicate that step 3 is in progress

#### Scenario: Final header after completion
- **WHEN** a turn that had 2 seconds of thinking and 5 non-text steps completes
- **THEN** the collapsed header SHALL state the thinking duration and the step count, with every placeholder filled, and without any tool name

#### Scenario: Real wait is shown, not only the activity window
- **WHEN** the first content arrives 18 seconds after the user sent the message, of which 2 seconds were thinking
- **THEN** the collapsed header SHALL state both the wait (about 16 seconds) and the thinking (2 seconds), not the thinking alone

#### Scenario: Fast turn stays a single segment
- **WHEN** the first content arrives less than 1 second after sending and 1 second was thinking
- **THEN** the collapsed header SHALL state only the thinking duration and step count, without a separate waiting segment

#### Scenario: Expanded group hides the summary duplication
- **WHEN** the user expands a group
- **THEN** the header SHALL remain as the group's title bar and inner blocks SHALL render below it