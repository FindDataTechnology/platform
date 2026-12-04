## ADDED Requirements

### Requirement: Upstream death after headers fails the client promptly

When a cell's response connection dies after the response headers have been sent but before the body completes, the gateway SHALL terminate the client connection promptly instead of leaving it open. The gateway SHALL NOT impose a total-duration cap on a streaming response that is still delivering data; it MAY apply a configurable idle timeout (`GATEWAY_PROXY_IDLE_TIMEOUT_MS`, default disabled) that closes only a stream which has produced no data for the configured interval.

#### Scenario: cell killed mid-body closes the client

- **WHEN** a cell sends response headers and part of the body, then its connection is destroyed before the body completes
- **THEN** the gateway terminates the client's response promptly rather than leaving it to hang until the client's own timeout
- **AND** the bytes already delivered are the bytes the client received

#### Scenario: a normal long stream is not truncated

- **WHEN** a cell streams a response body over time and ends it normally
- **THEN** the client receives the complete body and a normal completion

#### Scenario: idle timeout closes only a silent stream

- **WHEN** `GATEWAY_PROXY_IDLE_TIMEOUT_MS` is set and a cell sends response headers then no further data for the configured interval
- **THEN** the gateway closes the client's stream
- **AND** a stream that keeps delivering data is never closed by this timeout
