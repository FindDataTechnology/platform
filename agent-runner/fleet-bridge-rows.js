// ── The bridge's MCP row shape, with no dependencies ─────────────────────────
//
// Lives in its own module so BOTH consumers can import it without dragging the
// satellite host (and the MCP SDK behind it) into every `manager.js` import:
// the composer builds rows through this, and `fleet-bridge.js` starts the host
// those rows point at. One shape, one place — a second inlined copy is how the
// row and the endpoint drift apart silently.
//
// Deliberately carries NO identity: one patch serves every home in the pack, so
// an env-borne member id here would sign other members' work. Identity arrives
// per turn as `turn_token`.
//
// `failOnStartupError: false` matches `mcpEntry()` in compose.js on purpose:
// visibility does NOT come from making composition fail (that would turn a
// crash of one loopback host into every home refusing to start). It comes from
// the boot-time probe + `<homeRoot>/.fleet-bridge-status.json`, plus the child
// returning the door's 401/503 verbatim at call time.

export const FLEET_BRIDGE_SERVERS = Object.freeze(["fleet", "fleet-architect"]);

export function fleetBridgeMcpRows(origin) {
  if (!origin) return [];
  return FLEET_BRIDGE_SERVERS.map((serverName) => ({
    id: `mcp-${serverName}`,
    name: "@deepseek-ai/dsh-mcp-client",
    config: {
      serverName,
      failOnStartupError: false,
      transport: "streamable-http",
      url: `${origin}/${serverName}/mcp`,
    },
  }));
}
