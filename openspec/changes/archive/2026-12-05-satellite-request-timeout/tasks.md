## Tasks

- [x] Add `REQUEST_TIMEOUT_MS` constant (60s) to `mcp-satellite-host.js`
- [x] Wrap `transport.handleRequest` in a timeout in the `handle` function
- [x] Reduce `callTool` timeout from 600000 to `REQUEST_TIMEOUT_MS`
- [x] Add timeout race on `listTools()` in the `ListToolsRequestSchema` handler
- [x] Add test: hung satellite times out within 60s (not forever)
- [x] Run existing satellite host tests — all pass
- [ ] Validate --strict
- [ ] Archive change