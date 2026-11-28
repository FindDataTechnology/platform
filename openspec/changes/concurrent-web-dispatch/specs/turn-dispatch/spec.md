# Spec Delta

## MODIFIED Requirements

### Requirement: Web prompts dispatch through a single arbiter enforcing one open turn

The server SHALL route every web-lane prompt (normal prompt and skill invocation alike, including remote-agent forks) through one dispatcher. No other web path SHALL hand a prompt to the runtime directly. Dispatch SHALL set the target session's in-flight guard synchronously before the first `await`. Under the **`queue`** policy (default) the dispatcher SHALL dispatch a prompt immediately only when the shared runtime has no open turn, and otherwise enqueue it — so at most one web turn is open. Under the **`concurrent`** policy — legal only when the pinned dsh matrix passes contract ⑨b (close-under-concurrency), signalled by `DSH_MATRIX_CLOSE_INTERLEAVE=1` — the dispatcher MAY dispatch regardless of other sessions' open turns, so more than one web turn MAY be open in the shared runtime at once.

#### Scenario: idle runtime dispatches immediately
- **WHEN** a client sends `prompt` for session B and no session has an open turn
- **THEN** the server SHALL dispatch it at once (user echo → `agent_start` follow as today)

#### Scenario: concurrent prompts from two connections never both enter the runtime
- **WHEN** the `queue` policy is active and two connections send prompts for sessions A and B in the same tick while the runtime is idle
- **THEN** exactly one SHALL be dispatched and the other SHALL be queued
- **AND** at no time SHALL two web turns be open in the shared runtime

#### Scenario: under the concurrent policy both prompts enter the runtime
- **WHEN** the `concurrent` policy is active (matrix passes ⑨b) and two connections send prompts for sessions A and B while the runtime is idle
- **THEN** both SHALL be dispatched
- **AND** both turns SHALL run and close in the shared runtime without either being queued

### Requirement: A prompt into a busy runtime is queued, never rejected for busyness and never dispatched concurrently

Under the **`queue`** policy, a prompt for a session with no in-flight or queued turn SHALL be accepted and queued when the runtime is busy; the server SHALL NOT reject it as "agent is still responding", and SHALL NOT dispatch it alongside the open turn. Queued prompts SHALL dispatch FIFO as the runtime becomes idle, and dispatch SHALL be triggered on every idle transition (a web turn closes, a non-web lane's turn closes, the runtime becomes ready after a restart) plus a bounded periodic check while non-empty. Under the **`concurrent`** policy (matrix passes contract ⑨b), a prompt SHALL be dispatched immediately even when another session's turn is open — there is no queue behind a busy runtime. The concurrent policy SHALL be refused (downgraded to `queue`) unless `DSH_MATRIX_CLOSE_INTERLEAVE=1` declares the matrix passed ⑨b.

#### Scenario: second session queues behind the first
- **WHEN** the `queue` policy is active, session A's turn is in flight, and a client sends a prompt for session B
- **THEN** the server SHALL queue B's prompt and report it as queued to B's viewers
- **AND** A's turn SHALL continue unaffected
- **AND** when A's turn closes, B's prompt SHALL dispatch without further client action

#### Scenario: FIFO across sessions
- **WHEN** the `queue` policy is active and prompts for sessions B then C are queued while A runs
- **THEN** B SHALL dispatch before C

#### Scenario: second session runs alongside the first under the concurrent policy
- **WHEN** the `concurrent` policy is active, session A's turn is in flight, and a client sends a prompt for session B
- **THEN** B's prompt SHALL dispatch immediately, not queued
- **AND** both turns SHALL proceed concurrently and each SHALL close on its own

#### Scenario: concurrent is refused on a matrix that has not passed ⑨b
- **WHEN** `TURN_DISPATCH=concurrent` is set but `DSH_MATRIX_CLOSE_INTERLEAVE` is not `1`
- **THEN** the dispatcher SHALL downgrade to the `queue` policy and log the reason
- **AND** behavior SHALL be exactly the queue policy
