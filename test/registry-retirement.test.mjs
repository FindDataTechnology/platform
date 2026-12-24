// Registry retirement ledger gate tests (openspec: registry-retirement-recon 1.2).
//
// The point of these tests is not coverage — it is that each of the five failure
// modes the change names goes RED on its own, so a green gate means the ledger was
// actually judged rather than merely read. The real ledger is exercised too: a
// validator that only passes fixtures would let the doc rot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DECOMMISSION_EVIDENCE_KEYS,
  DECOMMISSION_REQUIRED_GATES,
  GATE_KEYS,
  LEDGER_PATH,
  REQUIRED_FACES,
  buildFixture,
  checkLedgerText,
  extractLedgerJson,
  parseFaceTable,
  validateLedger,
} from '../scripts/check-registry-retirement.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER_ABS = join(ROOT, LEDGER_PATH);
const SCRIPT_ABS = join(ROOT, 'scripts/check-registry-retirement.mjs');

// The REAL ledger lives at docs/registry-retirement-ledger.md and names
// production nodes, so it is excluded from the public snapshot. Tests must
// still RUN there: readLedger() falls back to an inline fixture shaped like
// the real document (snapshot 23 shard 5 caught the missing-file red).
const LEDGER_FIXTURE = [
  '# registry 退役台账（snapshot fixture — 与真文档机器块同构）',
  '',
  '```json registry-retirement-ledger',
  "{\"schema\": \"registry-retirement-ledger/v1\", \"collected_at\": \"2026-12-11\", \"registry_source\": {\"repo\": \"FindDataTechnology/fd-mcp-registry\", \"commit\": \"ad118d4\", \"image_tag\": \"sha-ad118d4\", \"build_version\": \"fd-1.2.2\", \"modules_with_router\": 35, \"routes_total\": 279}, \"facts\": [{\"id\": \"F1\", \"claim\": \"\u56db pod Running\uff08registry/auth-server/mcpgw/mongodb\uff09\uff1b\u516c\u7f51 /health 200\", \"command\": \"kubectl --context cheap -n mcp-registry get pods -o wide; curl -s -o /dev/null -w '%{http_code}' https://mcp.finddatatech.cloud/health\", \"window\": \"\u5373\u65f6\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/evidence-commands-2026-12-11.md#f1\"}, {\"id\": \"F2\", \"claim\": \"mcpgw 24h POST /mcp = 3252\uff08notes 3306\uff09\uff1bregistry \u5bb9\u5668\u65e5\u5fd7\u4fdd\u7559\u7a97 ~1 \u5206\u949f\uff0c\u4e0d\u53ef\u7528\u4e8e 24h\", \"command\": \"kubectl -n mcp-registry logs deploy/mcpgw --since=24h --timestamps | grep -c '\\\"POST /mcp '\", \"window\": \"2026-12-10T23:23:39+08 \u2192 2026-12-11T23:23:21+08\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/evidence-commands-2026-12-11.md#f2\"}, {\"id\": \"F3\", \"claim\": \"fd-prod \u76f4\u5f15 mcp.finddatatech.cloud\uff1a14 Deployment + 2 CronJob + 11 ConfigMap = 27 \u5bf9\u8c61\uff1b\u53bb\u91cd URL \u8def\u5f84 26 \u6761\", \"command\": \"kubectl -n fd-prod get deploy,statefulset,daemonset,cronjob,configmap -o json | jq -r '.items[] | select((. | tostring) | test(\\\"mcp.finddatatech.cloud\\\")) | \\\"\\\\(.kind)/\\\\(.metadata.name)\\\"'\", \"window\": \"\u5373\u65f6\u5feb\u7167\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/evidence-commands-2026-12-11.md#f3\"}, {\"id\": \"F4\", \"claim\": \"registry \u6e90\u7801 35 \u4e2a\u542b APIRouter \u7684\u6a21\u5757\uff0c279 \u6761\u8def\u7531\uff08ad118d4\uff09\", \"command\": \"git -C fd-mcp-registry grep -l APIRouter ad118d4 -- registry/; git show ad118d4:registry/main.py | grep include_router\", \"window\": \"\u955c\u50cf sha-ad118d4\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/evidence-commands-2026-12-11.md#f4\"}, {\"id\": \"F6\", \"claim\": \"audit-ledger \u4e3b\u4f53\u662f facet \u63d2\u4ef6\u5bbf\u4e3b\u88c5/\u5378/\u542f\u505c\u4e8b\u4ef6\uff0c\u4e0d\u662f registry MCP \u8c03\u7528\u5ba1\u8ba1\", \"command\": \"sed -n '1,20p' packs/audit-ledger/facet-plugin/index.mjs\", \"window\": \"\u9759\u6001\", \"collected_at\": \"2026-12-11\", \"source\": \"packs/audit-ledger/facet-plugin/index.mjs:1-20\"}, {\"id\": \"F7\", \"claim\": \"\u76ee\u5f55\u8bfb\u9762\u7b49\u4ef7\u7269\u5df2\u843d\uff1b\u8fdc\u7a0b\u6761\u76ee 54/54 \u5b57\u6bb5\u5bf9\u62cd 0 \u5dee\u5f02\", \"command\": \"sed -n '35,36p' openspec/changes/archive/2026-12-11-decouple-local-from-registry/tasks.md\", \"window\": \"\u9759\u6001\uff08\u5f52\u6863\u8865\u8bc1\uff09\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/registry-parity-2026-12-11.md\"}, {\"id\": \"F8\", \"claim\": \"quota \u6267\u884c\u9762\u5728 auth-server /validate inline\uff08preflight_quota \u5728 /mcp-proxy \u8f6c\u53d1\u524d\uff09\", \"command\": \"git -C fd-mcp-registry show ad118d4:auth_server/preflight_quota.py | sed -n '1,30p'\", \"window\": \"\u9759\u6001\", \"collected_at\": \"2026-12-11\", \"source\": \"docs/registry-maintenance.md:145-160\"}, {\"id\": \"F9\", \"claim\": \"\u751f\u4ea7 registry \u662f <node-a> k8s \u6808\uff1b<node-b> compose \u65e0\u516c\u7f51\u6d41\u91cf\uff0c\u9000\u5f79\u53e6\u6848\", \"command\": \"grep -n '<node-b> compose \u6808' docs/registry-maintenance.md\", \"window\": \"\u9759\u6001\", \"collected_at\": \"2026-12-11\", \"source\": \"docs/registry-maintenance.md#15.36\"}, {\"id\": \"F10\", \"claim\": \"registry \u8fdb\u7a0b\u8ba1\u6570\u5668 28.4h\uff1a/internal/egress-token 16278\u3001/agents 17450\u3001/virtual-servers/{vs_path} 11457\u3001/skills 679\", \"command\": \"kubectl -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics | grep '^http_server_duration_milliseconds_count'\", \"window\": \"2026-12-10T18:55+08 \u2192 2026-12-11T23:25+08\uff0828.4h\uff0c\u975e 24h\uff09\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/evidence-commands-2026-12-11.md#f10\"}, {\"id\": \"F11\", \"claim\": \"FD_WIRE_QUOTA_GATE=true\uff1bFD_WIRE_QUOTA_SERVERS=fd-wire-cell-drillcust001,fd-wire-cell-pgauto001\uff1bFD_WIRE_QUOTA_URL=https://wire.finddatatech.cloud\", \"command\": \"kubectl -n mcp-registry get secret mcp-registry-env-auth -o jsonpath='{.data.FD_WIRE_QUOTA_GATE}' | base64 -d\", \"window\": \"\u5373\u65f6\u5feb\u7167\", \"collected_at\": \"2026-12-11\", \"source\": \"notes/evidence-commands-2026-12-11.md#f11\"}], \"faces\": [{\"id\": \"audit_ledger\", \"name\": \"audit-ledger\uff08\u5f62\u6001\u8bd5\u70b9\uff09\", \"rank\": 0, \"status\": \"pilot\", \"live_count\": {\"value\": 0, \"window\": \"\u65e0 registry HTTP \u9762\uff08\u63d2\u4ef6\u8bb0\u5bbf\u4e3b\u4e8b\u4ef6\uff09\", \"command\": \"n/a \u2014 \u89c1 F6\"}, \"consumers\": {\"count\": 1, \"locations\": [\"facet \u63d2\u4ef6\u5bbf\u4e3b\uff08packs/audit-ledger/facet-plugin\uff09\"]}, \"equivalence\": {\"form\": \"form_only\", \"detail\": \"\u63d2\u4ef6\u5f62\u5df2\u843d\uff0c\u4f46\u53ea\u8986\u76d6 facet \u5bbf\u4e3b\u88c5/\u5378/\u542f\u505c\uff1bregistry registry/audit/ \u7684 MCP \u8c03\u7528\u5ba1\u8ba1\u672a\u8986\u76d6 \u2192 \u4e0d\u8ba1\u5df2\u5b8c\u6210\u9762\uff08F6\uff09\"}, \"facts\": [\"F6\"], \"gates\": {\"equivalence\": false, \"consumers_cleared\": false, \"seven_day_zero\": false, \"data_export\": false, \"rollback\": false, \"capability_probe\": false}}, {\"id\": \"catalog_read\", \"name\": \"\u76ee\u5f55\u8bfb\u9762\uff08agents/skills/virtual-servers/packs intro\uff09\", \"rank\": 1, \"status\": \"pending\", \"live_count\": {\"value\": 33, \"window\": \"24h\uff08agents 13 + skills 2 + virtual-servers 16 + packs intro 2\uff09\", \"command\": \"kubectl -n mcp-registry logs deploy/registry --since=24h | grep -cE '\\\"(GET|POST) /api/(agents|skills|virtual-servers)|/agent/packs/'\"}, \"consumers\": {\"count\": 3, \"locations\": [\"facet registry-bridge\uff08REGISTRY_URL=https://mcp.finddatatech.cloud\uff09\", \"agent-runner-serving\uff08REGISTRY_URL\uff09\", \"\u5176\u4f59\u6d88\u8d39\u65b9\u5f85\u626b\uff08U4\uff09\"]}, \"equivalence\": {\"form\": \"plugin\", \"detail\": \"mcp-local + market-catalog \u5df2\u843d\uff1b\u8fdc\u7a0b\u6761\u76ee 3/3\u300118 \u952e \u00d7 3 = 54/54 \u5b57\u6bb5\u5bf9\u62cd 0 \u5dee\u5f02\uff08F7\uff09\u3002cutover \u524d\u9700\u5168\u91cf\u76ee\u5f55\u5bf9\u62cd\"}, \"facts\": [\"F2\", \"F3\", \"F7\"], \"gates\": {\"equivalence\": true, \"consumers_cleared\": false, \"seven_day_zero\": false, \"data_export\": false, \"rollback\": false, \"capability_probe\": false}}, {\"id\": \"a2a_discovery\", \"name\": \"a2a-discovery\uff08federation / ANS / well-known / ARD\uff09\", \"rank\": 2, \"status\": \"pending\", \"live_count\": {\"value\": 62, \"window\": \"24h\uff08federation \u65e5\u5fd7\u884c\uff1aGenerated 0 A2A agent location blocks / Listed 0 peers\uff09\", \"command\": \"kubectl -n mcp-registry logs deploy/registry --since=24h | grep -c 'A2A agent location blocks'\"}, \"consumers\": {\"count\": 0, \"locations\": [\"\u65e0\u5916\u90e8 peer\uff1b\u5165\u5411\u5f15\u7528\u4e0e\u914d\u7f6e\u5feb\u7167\u5f85\u590d\u6838\uff08U3\uff09\"]}, \"equivalence\": {\"form\": \"negative\", \"detail\": \"\u96f6\u4f7f\u7528\u65b9\u5411\uff1a0 peer / 0 location block\uff1b\u4e09\u8bc1\uff08\u5185\u90e8\u5b9a\u65f6\u5ba1\u8ba1\u30017 \u5929\u96f6\u3001\u6d88\u8d39\u65b9 0\uff09\u672a\u9f50 \u2192 \u505c\u5728 pending\"}, \"facts\": [\"F2\"], \"gates\": {\"equivalence\": false, \"consumers_cleared\": false, \"seven_day_zero\": false, \"data_export\": false, \"rollback\": false, \"capability_probe\": false}}, {\"id\": \"quota_mgmt\", \"name\": \"quota \u7ba1\u7406\u9762\uff08\u6267\u884c\u9762\u5206\u5217\uff09\", \"rank\": 3, \"status\": \"pending\", \"live_count\": {\"value\": 0, \"window\": \"24h\uff08quota/budget/usage/billing \u8def\u7531\uff1b\u662f\u5426\u5185\u90e8\u5b9a\u65f6\u672a\u77e5\uff09\", \"command\": \"kubectl -n mcp-registry logs deploy/registry --since=24h | grep -cE 'quota|budget|usage|billing'\"}, \"consumers\": {\"count\": 0, \"locations\": [\"registry \u4fa7\u65e0\u7ba1\u7406 API \u8c03\u7528\uff1b\u4e1a\u52a1\u914d\u989d\u5728 auth-server /validate \u4e0e wire \u8ba1\u8d39\u9762\"]}, \"equivalence\": {\"form\": \"pending\", \"detail\": \"\u7ba1\u7406\u9762\u96f6\u4f7f\u7528\u5f85\u4e09\u8bc1\uff1b\u6267\u884c\u9762 inline \u5728 auth-server /validate \u4e14\u5f53\u524d\u5f00\u542f\uff08F8+F11\uff09\uff0c\u4e0d\u5f97\u968f\u5bbf\u4e3b\u6d88\u5931\"}, \"facts\": [\"F2\", \"F8\", \"F11\"], \"execution_face\": {\"name\": \"auth-server /validate quota gate\uff08auth_server/preflight_quota.py\uff09\", \"host\": \"auth-server\", \"live_count\": \"FD_WIRE_QUOTA_GATE=true\uff1bFD_WIRE_QUOTA_SERVERS 2 \u4e2a cell\uff08F11\uff09\", \"migrated\": false, \"zero_use_proven\": false}, \"gates\": {\"equivalence\": false, \"consumers_cleared\": false, \"seven_day_zero\": false, \"data_export\": false, \"rollback\": false, \"capability_probe\": false}}, {\"id\": \"egress_auth\", \"name\": \"egress-auth\uff08egress-token / PAT \u6ce8\u5165\uff09\", \"rank\": 4, \"status\": \"blocked\", \"live_count\": {\"value\": 20, \"window\": \"24h\uff08notes \u8bbf\u95ee\u65e5\u5fd7\u53e3\u5f84\uff09\uff1b\u540c\u65e5\u8fdb\u7a0b\u8ba1\u6570\u5668 16278/28.4h\uff08F10\uff09\u2014\u2014\u4e24\u53e3\u5f84\u51b2\u7a81\u672a\u5b9a\u6848\", \"command\": \"kubectl -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics | grep 'internal/egress-token'\"}, \"consumers\": {\"count\": 1, \"locations\": [\"registry \u8fdb\u7a0b\u5185\uff08egress PAT \u6ce8\u5165\uff09\uff1b\u8c03\u7528\u65b9\u672a\u5b9a\u4f4d\uff08U1\uff09\"]}, \"equivalence\": {\"form\": \"pending\", \"detail\": \"\u89e6\u53d1\u8005\u5b9a\u4f4d\u540e\u51b3\u5b9a\u63d2\u4ef6\u6216\u96f6\u4f7f\u7528\uff1b\u8ba1\u6570\u5668\u6709\u91cf \u2192 \u5df2\u53ef\u6392\u9664\u300c\u96f6\u4f7f\u7528\u300d\u300220 vs 16278 \u7684\u5dee\u5fc5\u987b\u7531 2.1 \u5b9a\u6848\uff0c\u4e0d\u5f97\u636e 20 \u5199\u63d2\u4ef6\u9700\u6c42\"}, \"facts\": [\"F2\", \"F10\"], \"gates\": {\"equivalence\": false, \"consumers_cleared\": false, \"seven_day_zero\": false, \"data_export\": false, \"rollback\": false, \"capability_probe\": false}}, {\"id\": \"mcp_gateway\", \"name\": \"mcp-gateway\uff08POST /mcp + server \u6ce8\u518c + \u4ee3\u7406 + \u4f1a\u8bdd\uff09\", \"rank\": 5, \"status\": \"active\", \"live_count\": {\"value\": 3252, \"window\": \"24h\uff08mcpgw \u5bb9\u5668\u65e5\u5fd7 2026-12-10T23:23:39 \u2192 2026-12-11T23:23:21 +08\uff1bnotes 3306\uff09\", \"command\": \"kubectl -n mcp-registry logs deploy/mcpgw --since=24h | grep -c '\\\"POST /mcp '\"}, \"consumers\": {\"count\": 27, \"locations\": [\"Deployment/agent-runner-serving\", \"Deployment/facet-ops-mcp\", \"Deployment/fd-erp-ledger-mcp\", \"Deployment/fd-erp-ledger-mcp-shop-example\", \"Deployment/fd-info\", \"Deployment/fd-juchuang-api\", \"Deployment/fd-legal-search-mcp\", \"Deployment/fd-lex-api\", \"Deployment/fd-sentiment\", \"Deployment/fd-wire-api\", \"Deployment/fd-zhengxin-reference\", \"Deployment/fd-zhesi-reference\", \"Deployment/platform\", \"Deployment/platform-demo\", \"CronJob/capability-catalog-views-reader\", \"CronJob/registry-credential-renewal\", \"ConfigMap/agent-serving-probe-src\", \"ConfigMap/capability-catalog-views-probe-src\", \"ConfigMap/chain-probes-gate-src\", \"ConfigMap/domain-demo-readiness-src\", \"ConfigMap/edge-probe-src\", \"ConfigMap/edge-probe-state\", \"ConfigMap/fd-caas-content-chain-probe-src\", \"ConfigMap/infra-telemetry-ledger\", \"ConfigMap/line-manifests\", \"ConfigMap/platform-config\", \"ConfigMap/platform-mcp-config\"]}, \"equivalence\": {\"form\": \"plugin\", \"detail\": \"\u987b\u65b0\u5efa gateway \u63d2\u4ef6\uff0c\u9a8c\u6536\u542b MCP \u8c03\u7528\u5ba1\u8ba1\u4e0e /validate \u4f9d\u8d56\u6536\u53e3\uff1b27 \u4e2a\u6d88\u8d39\u65b9\u672a\u8fc1\u79fb\uff0c\u534f\u8bae\u517c\u5bb9\u8fc1\u79fb\u4fdd\u7559\u65e7 URL \u4e00\u4e2a\u89c2\u5bdf\u7a97\"}, \"facts\": [\"F2\", \"F3\", \"F4\"], \"gates\": {\"equivalence\": false, \"consumers_cleared\": false, \"seven_day_zero\": false, \"data_export\": false, \"rollback\": false, \"capability_probe\": false}}], \"routes\": [{\"module\": \"registry/api/agent_routes.py\", \"routes\": 18, \"prefix\": \"/api/agents\", \"face\": \"catalog_read\"}, {\"module\": \"registry/api/skill_routes.py\", \"routes\": 20, \"prefix\": \"/api/skills\", \"face\": \"catalog_read\"}, {\"module\": \"registry/api/virtual_server_routes.py\", \"routes\": 10, \"prefix\": \"/api/virtual-servers\", \"face\": \"catalog_read\"}, {\"module\": \"registry/api/search_routes.py\", \"routes\": 2, \"prefix\": \"/api/search\", \"face\": \"catalog_read\"}, {\"module\": \"registry/api/embeddings_admin_routes.py\", \"routes\": 4, \"prefix\": \"/api/admin/embeddings\", \"face\": \"catalog_read\"}, {\"module\": \"registry/api/federation_routes.py\", \"routes\": 16, \"prefix\": \"/api (federation)\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/federation_export_routes.py\", \"routes\": 4, \"prefix\": \"/api/federation\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/peer_management_routes.py\", \"routes\": 15, \"prefix\": \"/api/federation/peers\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/ans_routes.py\", \"routes\": 9, \"prefix\": \"/api (ANS)\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/wellknown_routes.py\", \"routes\": 6, \"prefix\": \"/.well-known + /ai-catalog.json\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/registry_routes.py\", \"routes\": 8, \"prefix\": \"/api/registry\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/ard_routes.py\", \"routes\": 2, \"prefix\": \"/api/ard\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/public_record_routes.py\", \"routes\": 3, \"prefix\": \"/api (public records)\", \"face\": \"a2a_discovery\"}, {\"module\": \"registry/api/rate_limit_routes.py\", \"routes\": 13, \"prefix\": \"/api/rate-limits\", \"face\": \"quota_mgmt\"}, {\"module\": \"registry/api/egress_auth_routes.py\", \"routes\": 13, \"prefix\": \"/api (egress-token)\", \"face\": \"egress_auth\"}, {\"module\": \"registry/api/egress_oauth_facade_routes.py\", \"routes\": 1, \"prefix\": \"(egress consent)\", \"face\": \"egress_auth\"}, {\"module\": \"registry/api/server_routes.py\", \"routes\": 55, \"prefix\": \"/api/servers\", \"face\": \"mcp_gateway\"}, {\"module\": \"registry/api/internal_routes.py\", \"routes\": 5, \"prefix\": \"/api/internal/sessions\", \"face\": \"mcp_gateway\"}, {\"module\": \"registry/audit/routes.py\", \"routes\": 6, \"prefix\": \"/api/audit\", \"face\": \"audit_ledger\"}, {\"module\": \"registry/api/export_routes.py\", \"routes\": 4, \"prefix\": \"/api/export\", \"face\": \"audit_ledger\"}], \"unattributed\": [{\"module\": \"registry/api/management_routes.py\", \"routes\": 10, \"reason\": \"IAM users/groups \u7ba1\u7406\u9762\uff0c\u5bbf\u4e3b\u662f auth-server/mongodb\", \"disposition\": \"\u968f\u5e95\u5ea7 Phase 6\"}, {\"module\": \"registry/api/config_routes.py\", \"routes\": 3, \"reason\": \"\u90e8\u7f72\u914d\u7f6e\u9762\", \"disposition\": \"\u968f\u5bbf\u4e3b\u6574\u4f53\u9000\u5f79\"}, {\"module\": \"registry/api/system_routes.py\", \"routes\": 4, \"reason\": \"\u7248\u672c/\u7edf\u8ba1\", \"disposition\": \"\u968f\u5bbf\u4e3b\u6574\u4f53\u9000\u5f79\"}, {\"module\": \"registry/api/log_routes.py\", \"routes\": 3, \"reason\": \"\u5e94\u7528\u65e5\u5fd7\u67e5\u8be2\", \"disposition\": \"observability \u53e6\u6848\"}, {\"module\": \"registry/api/m2m_management_routes.py\", \"routes\": 5, \"reason\": \"M2M \u5ba2\u6237\u7aef\u7ba1\u7406\", \"disposition\": \"\u968f\u5e95\u5ea7 Phase 6\"}, {\"module\": \"registry/api/okta_m2m_routes.py\", \"routes\": 4, \"reason\": \"Okta M2M \u7ba1\u7406\", \"disposition\": \"\u968f\u5e95\u5ea7 Phase 6\"}, {\"module\": \"registry/api/auth0_m2m_routes.py\", \"routes\": 4, \"reason\": \"Auth0 M2M \u7ba1\u7406\", \"disposition\": \"\u968f\u5e95\u5ea7 Phase 6\"}, {\"module\": \"registry/api/iam_user_groups_routes.py\", \"routes\": 6, \"reason\": \"\u7528\u6237-\u7ec4\u56de\u9000\u6ce8\u518c\", \"disposition\": \"\u968f\u5e95\u5ea7 Phase 6\"}, {\"module\": \"registry/api/patch_key_routes.py\", \"routes\": 3, \"reason\": \"\u63a7\u5236\u53f0 patch-key \u94f8\u9020\uff08U5 \u51ed\u636e\u9762\uff09\", \"disposition\": \"\u968f\u5e95\u5ea7\uff1b\u5148\u505a\u51ed\u636e\u5b9a\u4f4d\"}, {\"module\": \"registry/api/custom_entity_routes.py\", \"routes\": 8, \"reason\": \"\u81ea\u5b9a\u4e49\u5b9e\u4f53\u76ee\u5f55\", \"disposition\": \"\u968f\u5bbf\u4e3b\u6574\u4f53\u9000\u5f79\"}, {\"module\": \"registry/api/custom_type_routes.py\", \"routes\": 5, \"reason\": \"\u81ea\u5b9a\u4e49\u7c7b\u578b\", \"disposition\": \"\u968f\u5bbf\u4e3b\u6574\u4f53\u9000\u5f79\"}, {\"module\": \"registry/api/proxied_entities_routes.py\", \"routes\": 1, \"reason\": \"\u4ee3\u7406\u5b9e\u4f53\u53ea\u8bfb\u5217\u8868\", \"disposition\": \"\u968f\u5bbf\u4e3b\u6574\u4f53\u9000\u5f79\"}, {\"module\": \"registry/api/registry_management_routes.py\", \"routes\": 3, \"reason\": \"\u6ce8\u518c\u5904\u7ba1\u7406\", \"disposition\": \"\u968f\u5bbf\u4e3b\u6574\u4f53\u9000\u5f79\"}, {\"module\": \"registry/auth/routes.py\", \"routes\": 8, \"reason\": \"\u63a7\u5236\u53f0\u767b\u5f55/\u4f1a\u8bdd\", \"disposition\": \"\u968f\u5e95\u5ea7 Phase 6\"}, {\"module\": \"registry/health/routes.py\", \"routes\": 2, \"reason\": \"\u63a2\u9488\u9762\uff0c\u6309\u5b9a\u4e49\u4e0d\u8ba1\u6d3b\u4f53\", \"disposition\": \"\u4e0d\u53c2\u4e0e\u9000\u5f79\u5224\u5b9a\"}], \"base_teardown\": {\"decision\": \"hold\", \"reason\": \"3 \u9762 pending\uff08catalog/a2a/quota\uff09+ 1 \u9762 blocked\uff08egress\uff09+ 1 \u9762 active\uff08mcp-gateway\uff09+ audit \u8bd5\u70b9\uff1bauth-server \u627f\u8f7d /validate\u3001egress PAT \u6ce8\u5165\u4e0e quota \u6267\u884c\uff08F8+F11\uff09\", \"evidence\": {}}}",
  '```',
].join('\n');

const LEDGER_PRESENT = existsSync(LEDGER_ABS);
// "now" for every real-ledger test is the ledger's own collection date, not a
// hard-coded past date: v2 facts were re-measured on 2026-12-24, and pinning
// the old 2026-12-11 date checked freshness against a date BEFORE the
// measurement (future-dated facts have a negative age and could never trip
// E_STALE_FACT, so a stale v2 fact would have passed the gate unnoticed).
const LEDGER_DAY = (LEDGER_PRESENT && ledgerModel().collected_at) || '2026-12-11';
const LEDGER_NOW = new Date(`${LEDGER_DAY}T00:00:00Z`);

function readLedger() {
  return existsSync(LEDGER_ABS) ? readFileSync(LEDGER_ABS, 'utf8') : LEDGER_FIXTURE;
}

function ledgerModel() {
  const { json, error } = extractLedgerJson(readLedger());
  assert.equal(error, null, `machine block must parse: ${error}`);
  return json;
}

// Deep clone so a mutation in one case cannot leak into the next.
const clone = (value) => JSON.parse(JSON.stringify(value));

function codesFor(model, now = LEDGER_DAY) {
  return validateLedger(model, { now: new Date(`${now}T00:00:00Z`) }).errors.map((error) => error.code);
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_ABS, ...args], { encoding: 'utf8' });
}

test('the real ledger passes the gate at its collection date', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot (machine-block fixture still runs below)' }, () => {
  const { errors, stats } = checkLedgerText(readLedger(), { now: LEDGER_NOW });
  assert.deepEqual(errors, [], `real ledger must be clean: ${JSON.stringify(errors, null, 2)}`);
  // Spec Scenario「真台账机检 rc=0」：6 faces, 20 routes, 9 facts。
  assert.equal(stats.faces, REQUIRED_FACES.length);
  assert.equal(stats.routes, 20, `attributed routes recorded: ${stats.routes}`);
  assert.equal(stats.facts, 9, `facts recorded: ${stats.facts}`);

  // Spec Scenario「六面随宿主 decommissioned 且机检通过」：六面状态均为 decommissioned，
  // decommission.status=completed 且六个证据键齐备（蓝图 A3 的 then 子句）。
  const model = ledgerModel();
  assert.equal(model.schema, 'registry-retirement-ledger/v2');
  for (const face of model.faces) {
    assert.equal(face.status, 'decommissioned', `face ${face.id} must be decommissioned`);
    for (const key of DECOMMISSION_REQUIRED_GATES) {
      assert.equal(face.gates?.[key], true, `face ${face.id} required gate "${key}" must be true`);
    }
  }
  assert.equal(model.decommission?.status, 'completed');
  for (const key of DECOMMISSION_EVIDENCE_KEYS) {
    const value = model.decommission.evidence?.[key];
    assert.ok(
      typeof value === 'string' && value.trim() !== '',
      `decommission.evidence.${key} must be a non-empty string, got ${JSON.stringify(value)}`,
    );
  }
  // A3：旧 mongo 数据有导出 + sha256 + restore 演练 0 失败；拆底座三证与 decommission 证据同源。
  assert.equal(model.base_teardown?.decision, 'allowed');
  for (const key of ['mongo_export', 'mongo_sha256', 'restore_drill']) {
    assert.ok(model.base_teardown.evidence?.[key], `base_teardown.evidence.${key} must be recorded`);
  }
  assert.match(model.decommission.evidence.mongo_sha256, /^[0-9a-f]{64}$/);
  assert.equal(model.base_teardown.evidence.mongo_sha256, model.decommission.evidence.mongo_sha256);
  assert.match(model.decommission.evidence.restore_drill, /0\s*failed/i);

  // tasks 1.2：每条事实的 source 必须落到证据档案里真实存在的 F<n> 小节。
  const evidenceRel = 'docs/registry-retirement-evidence-2026-12-24.md';
  const evidencePath = join(ROOT, evidenceRel);
  assert.ok(existsSync(evidencePath), `evidence archive missing: ${evidenceRel}`);
  const evidence = readFileSync(evidencePath, 'utf8');
  const facts = ledgerModel().facts;
  const cited = new Set();
  for (const fact of facts) {
    const match = /^docs\/registry-retirement-evidence-2026-12-24\.md#(f\d+)$/i.exec(fact.source ?? '');
    assert.ok(match, `fact ${fact.id} source must point into ${evidenceRel}: ${fact.source}`);
    const section = match[1].slice(1);
    assert.match(evidence, new RegExp(`^##\\s+F${section}\\b`, 'mi'), `evidence archive has no section for fact ${fact.id}`);
    cited.add(section);
  }
  assert.equal(cited.size, facts.length, 'each fact must cite its own evidence section');

  // tasks 1.5 / D13：台账与证据档案都含节点名/tailnet IP，必须同时在公开快照排除表里
  //（否则禁品扫描红）。快照器本体在公开快照里也被排除（缺席即在此树不可判），守卫同 snapshot parity。
  const builderPath = join(ROOT, 'scripts/make-public-snapshot.mjs');
  if (existsSync(builderPath)) {
    const builderSrc = readFileSync(builderPath, 'utf8');
    for (const rel of [LEDGER_PATH, evidenceRel]) {
      assert.ok(builderSrc.includes(`"${rel}"`), `make-public-snapshot.mjs EXCLUDE_PATHS must list ${rel}`);
    }
  }
});

test('the real ledger names all six faces as table rows', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot (machine-block fixture still runs below)' }, () => {
  const { rows, error } = parseFaceTable(readLedger());
  assert.equal(error, null);
  const ids = rows.map((row) => row.id);
  for (const face of REQUIRED_FACES) {
    assert.ok(ids.includes(face), `table must have a row for ${face}`);
  }
  assert.equal(rows.length, REQUIRED_FACES.length);
});

// ── the five negative cases the change requires, each red on its own ────────

test('negative 1: a missing face is red and named', () => {
  const model = ledgerModel();
  model.faces = model.faces.filter((face) => face.id !== 'a2a_discovery');
  const errors = validateLedger(model, { now: LEDGER_NOW }).errors;
  const missing = errors.find((error) => error.code === 'E_FACE_MISSING');
  assert.ok(missing, 'E_FACE_MISSING expected');
  assert.match(missing.message, /a2a_discovery/);
});

test('negative 2: order inversion is red', () => {
  const model = ledgerModel();
  const catalog = model.faces.find((face) => face.id === 'catalog_read');
  const gateway = model.faces.find((face) => face.id === 'mcp_gateway');
  [catalog.rank, gateway.rank] = [gateway.rank, catalog.rank];
  const codes = codesFor(model);
  assert.ok(codes.includes('E_RANK_ORDER'), `E_RANK_ORDER expected, got ${codes.join(',')}`);
});

test('negative 3: a retired face with a gate item missing is red', () => {
  const model = ledgerModel();
  const catalog = model.faces.find((face) => face.id === 'catalog_read');
  catalog.status = 'retired';
  for (const key of GATE_KEYS) catalog.gates[key] = true;
  catalog.gates.seven_day_zero = false;
  const codes = codesFor(model);
  assert.ok(codes.includes('E_GATE_MISSING'), `E_GATE_MISSING expected, got ${codes.join(',')}`);
});

test('negative 4: a fact older than 7 days forces re-measurement', () => {
  const model = ledgerModel();
  model.facts[0].collected_at = '2026-11-01';
  const errors = validateLedger(model, { now: LEDGER_NOW }).errors;
  const stale = errors.find((error) => error.code === 'E_STALE_FACT');
  assert.ok(stale, 'E_STALE_FACT expected');
  assert.match(stale.message, new RegExp(model.facts[0].id));
});

test('negative 5: audit-ledger marked done is red (form pilot ≠ call-audit equivalent)', () => {
  const model = ledgerModel();
  const audit = model.faces.find((face) => face.id === 'audit_ledger');
  audit.status = 'retired';
  for (const key of GATE_KEYS) audit.gates[key] = true;
  audit.zero_use = { internal_timers_audited: true, seven_day_zero: true, consumers_zero: true };
  const codes = codesFor(model);
  assert.ok(codes.includes('E_AUDIT_NOT_EQUIVALENT'), `E_AUDIT_NOT_EQUIVALENT expected, got ${codes.join(',')}`);
});

// ── table ↔ machine drift (the 1.3 acceptance: delete one row -> red) ───────

test('deleting one table row is red (E_TABLE_ROW_MISSING)', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot (machine-block fixture still runs below)' }, () => {
  const text = readLedger()
    .split('\n')
    .filter((line) => !line.startsWith('| 5 | `mcp_gateway`'))
    .join('\n');
  const { errors } = checkLedgerText(text, { now: LEDGER_NOW });
  const drift = errors.find((error) => error.code === 'E_TABLE_ROW_MISSING');
  assert.ok(drift, `E_TABLE_ROW_MISSING expected, got ${errors.map((e) => e.code).join(',')}`);
  assert.match(drift.message, /mcp_gateway/);
});

test('a table rank or status that disagrees with the machine block is red', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const text = readLedger().replace('| 1 | `catalog_read`', '| 4 | `catalog_read`');
  const { errors } = checkLedgerText(text, { now: LEDGER_NOW });
  assert.ok(errors.some((error) => error.code === 'E_TABLE_RANK'));
  const statusText = readLedger().replace('| decommissioned | F3,F5 |', '| pending | F3,F5 |');
  assert.notEqual(statusText, readLedger(), 'ledger must contain the audit_ledger status cell');
  const statusErrors = checkLedgerText(statusText, { now: LEDGER_NOW }).errors;
  const drift = statusErrors.find((error) => error.code === 'E_TABLE_STATUS');
  assert.ok(drift, `E_TABLE_STATUS expected, got ${statusErrors.map((e) => e.code).join(',')}`);
  assert.match(drift.message, /audit_ledger/);
});

// ── the rest of the contract ───────────────────────────────────────────────

test('a route module pointing at an unknown face is an orphan', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  model.routes[0].face = 'not_a_face';
  assert.ok(codesFor(model).includes('E_ROUTE_ORPHAN'));
});

test('listing the same module twice is red', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  model.unattributed.push(clone(model.unattributed[0]));
  assert.ok(codesFor(model).includes('E_ROUTE_DUPLICATE'));
});

test('an inventory below 30 modules is not a pass', () => {
  const model = buildFixture();
  model.routes = model.routes.slice(0, 10);
  assert.ok(codesFor(model).includes('E_ROUTE_COUNT'));
});

test('zero-use removal without the three proofs is red', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  const a2a = model.faces.find((face) => face.id === 'a2a_discovery');
  a2a.status = 'zero_use_removal';
  for (const key of GATE_KEYS) a2a.gates[key] = true;
  a2a.zero_use = { internal_timers_audited: true, seven_day_zero: true, consumers_zero: false };
  assert.ok(codesFor(model).includes('E_ZERO_USE_THIN'));
});

test('quota cannot retire its management API while the inline execution face is unmigrated', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  const quota = model.faces.find((face) => face.id === 'quota_mgmt');
  quota.status = 'zero_use_removal';
  for (const key of GATE_KEYS) quota.gates[key] = true;
  quota.zero_use = { internal_timers_audited: true, seven_day_zero: true, consumers_zero: true };
  const codes = codesFor(model);
  assert.ok(codes.includes('E_INLINE_EXECUTION'), `E_INLINE_EXECUTION expected, got ${codes.join(',')}`);
});

test('base teardown is refused while any face is still open', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  // v2 收口后六面都是 decommissioned（closed）；要试「还有 open 面」得先把一面拉回 pending。
  model.faces.find((face) => face.id === 'catalog_read').status = 'pending';
  model.base_teardown = {
    decision: 'allowed',
    evidence: { mongo_export: 'dump.gz', mongo_sha256: 'abc', restore_drill: '2026-12-11' },
  };
  assert.ok(codesFor(model).includes('E_BASE_TEARDOWN'));
});

test('v2: a decommissioned face with an unwaived false gate is red', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  const catalog = model.faces.find((face) => face.id === 'catalog_read');
  catalog.gates_waived = []; // seven_day_zero=false 还在，但没给理由
  const errors = validateLedger(model, { now: LEDGER_NOW }).errors;
  const unwaived = errors.find((error) => error.code === 'E_DECOMMISSION_UNWAIVED');
  assert.ok(unwaived, `E_DECOMMISSION_UNWAIVED expected, got ${errors.map((e) => e.code).join(',')}`);
  assert.match(unwaived.message, /catalog_read/, 'the offending face must be named');
});

test('v2: a decommissioned face cannot waive the four evidence gates', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  const gateway = model.faces.find((face) => face.id === 'mcp_gateway');
  gateway.gates.capability_probe = false;
  gateway.gates_waived = [...(gateway.gates_waived ?? []), { gate: 'capability_probe', reason: '想省事' }];
  const errors = validateLedger(model, { now: LEDGER_NOW }).errors;
  const blocked = errors.find((error) => error.code === 'E_DECOMMISSION');
  assert.ok(blocked, `E_DECOMMISSION expected, got ${errors.map((e) => e.code).join(',')}`);
  assert.match(blocked.message, /mcp_gateway/);
  assert.match(blocked.message, /capability_probe/);
  // 同一 Scenario 的另一半：completed 的 decommission 少任一证据键 → E_DECOMMISSION_EVIDENCE（点名缺键）。
  const missingEvidence = ledgerModel();
  delete missingEvidence.decommission.evidence.rollback_anchor;
  const missingErrors = validateLedger(missingEvidence, { now: LEDGER_NOW }).errors;
  const evidenceError = missingErrors.find((error) => error.code === 'E_DECOMMISSION_EVIDENCE');
  assert.ok(evidenceError, `E_DECOMMISSION_EVIDENCE expected, got ${missingErrors.map((e) => e.code).join(',')}`);
  assert.match(evidenceError.message, /rollback_anchor/);
  // Spec Scenario「缺证据键被拒」：校验器非零退出并输出 E_DECOMMISSION_EVIDENCE（走 CLI 判事环）。
  const dir = mkdtempSync(join(tmpdir(), 'registry-retirement-'));
  const path = join(dir, 'ledger.md');
  const text = readLedger().replace('"rollback_anchor": "F8"', '"rollback_anchor": ""');
  assert.notEqual(text, readLedger(), 'fixture must contain the rollback_anchor evidence line');
  writeFileSync(path, text);
  const cli = runCli(['--ledger', path, '--now', LEDGER_DAY]);
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /E_DECOMMISSION_EVIDENCE/);
  assert.match(cli.stdout, /rollback_anchor/);
});

test('v2: decommissioned faces without a completed decommission block are red', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  const model = ledgerModel();
  delete model.decommission;
  const codes = codesFor(model);
  assert.ok(codes.includes('E_DECOMMISSION'), `E_DECOMMISSION expected, got ${codes.join(',')}`);
  // completed 块的 decided_at / summary / successor 缺一即红并点名该字段。
  for (const key of ['decided_at', 'summary', 'successor']) {
    const incomplete = ledgerModel();
    delete incomplete.decommission[key];
    const errors = validateLedger(incomplete, { now: LEDGER_NOW }).errors;
    assert.ok(
      errors.some((error) => error.code === 'E_DECOMMISSION' && new RegExp(key).test(error.message)),
      `completed decommission missing ${key} must be red and named: ${errors.map((e) => e.code).join(',')}`,
    );
  }
  // completed 的整栈 decommission 不允许还有未关闭面：拉一面回 pending 即红并点名该面。
  const openFace = ledgerModel();
  openFace.faces.find((face) => face.id === 'egress_auth').status = 'pending';
  const openErrors = validateLedger(openFace, { now: LEDGER_NOW }).errors;
  assert.ok(
    openErrors.some((error) => error.code === 'E_DECOMMISSION' && /egress_auth/.test(error.message)),
    `completed decommission with an open face must be red and named: ${openErrors.map((e) => e.code).join(',')}`,
  );
});

test('base teardown is refused without export evidence even when all faces are closed', { skip: !LEDGER_PRESENT && 'prose face absent from public snapshot' }, () => {
  // 正对照：真台账六面 decommissioned + completed decommission + base_teardown 三证齐备 → 无 E_BASE_TEARDOWN。
  const clean = validateLedger(ledgerModel(), { now: LEDGER_NOW }).errors;
  assert.equal(
    clean.filter((error) => error.code === 'E_BASE_TEARDOWN').length,
    0,
    `allowed teardown must be clean: ${JSON.stringify(clean)}`,
  );
  // Spec Scenario「允许拆底座前须有恢复三证」：只缺 restore_drill 一证即红并点名缺失字段。
  const model = ledgerModel();
  delete model.base_teardown.evidence.restore_drill;
  const errors = validateLedger(model, { now: LEDGER_NOW }).errors;
  const missing = errors.find((error) => error.code === 'E_BASE_TEARDOWN');
  assert.ok(missing, `E_BASE_TEARDOWN expected, got ${errors.map((e) => e.code).join(',')}`);
  assert.match(missing.message, /restore_drill/);
  // 三证全空同样被拒（三条 E_BASE_TEARDOWN，逐证点名）。
  const empty = ledgerModel();
  empty.base_teardown = { decision: 'allowed', evidence: {} };
  const emptyErrors = validateLedger(empty, { now: LEDGER_NOW }).errors.filter((error) => error.code === 'E_BASE_TEARDOWN');
  assert.equal(emptyErrors.length, 3, `three missing evidences must each be named: ${JSON.stringify(emptyErrors)}`);
});

// v2 证据值本身也要可判：占位值（abc / 没写 0 failed）与「拆底座引用另一份 dump」必须红。
// 不依赖真台账（真台账在公开快照里被排除），两种检出里都跑。
function buildV2CloseoutModel() {
  const day = '2026-12-24';
  const sha = 'b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6';
  const model = buildFixture();
  model.collected_at = day;
  for (const fact of model.facts) fact.collected_at = day;
  for (const face of model.faces) {
    face.status = 'decommissioned';
    face.gates = Object.fromEntries(GATE_KEYS.map((key) => [key, true]));
  }
  model.faces.find((face) => face.id === 'quota_mgmt').execution_face.gap_recorded = true;
  model.decommission = {
    status: 'completed',
    decided_at: day,
    summary: 'whole-stack decommission fixture',
    successor: 'fd-mcp-gateway',
    evidence: {
      cutover_probe: 'F2',
      consumers_scan: 'F4',
      mongo_export: 'mcp_registry-2026-12-24.archive.gz',
      mongo_sha256: sha,
      restore_drill: '2312451 document(s) restored successfully. 0 document(s) failed to restore.',
      rollback_anchor: 'F8',
    },
  };
  model.base_teardown = {
    decision: 'allowed',
    evidence: { mongo_export: 'dump.gz', mongo_sha256: sha, restore_drill: '2026-12-24: 0 failed' },
  };
  return model;
}

test('v2: closeout evidence must be checkable, not a placeholder', () => {
  const now = new Date('2026-12-24T00:00:00Z');
  assert.deepEqual(validateLedger(buildV2CloseoutModel(), { now }).errors, []);

  // 占位 sha256（非 64 位小写 hex）：decommission 证据与拆底座三证各自报红并点名字段。
  const placeholder = buildV2CloseoutModel();
  placeholder.decommission.evidence.mongo_sha256 = 'abc';
  placeholder.base_teardown.evidence.mongo_sha256 = 'abc';
  const shaErrors = validateLedger(placeholder, { now }).errors;
  assert.ok(shaErrors.some((e) => e.code === 'E_DECOMMISSION_EVIDENCE' && e.field === 'mongo_sha256'));
  assert.ok(shaErrors.some((e) => e.code === 'E_BASE_TEARDOWN' && e.field === 'mongo_sha256'));

  // restore_drill 没写 0 failed（或写了 "10 failed" 这种非零）：同样红。
  const noDrill = buildV2CloseoutModel();
  noDrill.decommission.evidence.restore_drill = 'F6: restored somehow';
  noDrill.base_teardown.evidence.restore_drill = '10 failed';
  const drillErrors = validateLedger(noDrill, { now }).errors;
  assert.ok(drillErrors.some((e) => e.code === 'E_DECOMMISSION_EVIDENCE' && e.field === 'restore_drill'));
  assert.ok(drillErrors.some((e) => e.code === 'E_BASE_TEARDOWN' && e.field === 'restore_drill'));

  // 拆底座引用的 dump 与 decommission 记录的不是同一份（sha256 不等）：红。
  const otherDump = buildV2CloseoutModel();
  otherDump.base_teardown.evidence.mongo_sha256 = 'f'.repeat(64);
  const mismatch = validateLedger(otherDump, { now }).errors;
  assert.ok(mismatch.some((e) => e.code === 'E_BASE_TEARDOWN' && /same dump/.test(e.message)));

  // 占位容器（{} / []）不是证据或摘要：同样红并点名字段。
  const emptyContainers = buildV2CloseoutModel();
  emptyContainers.decommission.evidence.cutover_probe = {};
  emptyContainers.decommission.evidence.mongo_export = [];
  emptyContainers.decommission.summary = {};
  emptyContainers.decommission.successor = {};
  const containerErrors = validateLedger(emptyContainers, { now }).errors;
  assert.ok(containerErrors.some((e) => e.code === 'E_DECOMMISSION_EVIDENCE' && e.field === 'cutover_probe'));
  assert.ok(containerErrors.some((e) => e.code === 'E_DECOMMISSION_EVIDENCE' && e.field === 'mongo_export'));
  assert.ok(containerErrors.some((e) => e.code === 'E_DECOMMISSION' && /summary/.test(e.message)));
  assert.ok(containerErrors.some((e) => e.code === 'E_DECOMMISSION' && /successor/.test(e.message)));

  // 未来日期的「事实」不会触发 E_STALE_FACT（负年龄），必须自己红并点名事实 id；
  // 1 天内的时区偏差不算未来（collected_at 是 date-only，now 可在任意时区）。
  const future = buildV2CloseoutModel();
  future.facts[0].collected_at = '2026-12-30';
  const futureErrors = validateLedger(future, { now }).errors;
  assert.ok(futureErrors.some((e) => e.code === 'E_FACT_FUTURE' && /F1/.test(e.message)));
  const skew = buildV2CloseoutModel();
  skew.facts[0].collected_at = '2026-12-25';
  assert.equal(validateLedger(skew, { now }).errors.filter((e) => e.code === 'E_FACT_FUTURE').length, 0);
});

test('a fact without a command or collection date is untraceable', () => {
  const model = ledgerModel();
  delete model.facts[0].command;
  delete model.facts[0].collected_at;
  const codes = codesFor(model);
  assert.equal(codes.filter((code) => code === 'E_FACT_UNTRACEABLE').length, 2);
});

test('an empty ledger is "cannot judge", not a pass', () => {
  const { json } = extractLedgerJson('## x\n\n```json registry-retirement-ledger\n{}\n```\n');
  assert.deepEqual(json, {});
  const { stats } = checkLedgerText('## x\n\n```json registry-retirement-ledger\n{}\n```\n');
  assert.equal(stats.faces, 0);
});

// ── CLI contract ───────────────────────────────────────────────────────────

test('CLI: real ledger exits 0', { skip: !LEDGER_PRESENT && 'CLI is pointed at the excluded internal doc' }, () => {
  const result = runCli(['--now', LEDGER_DAY]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // Spec Scenario「真台账机检 rc=0」：末行 [scan] 自报 6 faces, 20 routes, 9 facts。
  assert.match(result.stdout, /\[scan\].*6 faces, 20 routes, 9 facts/);
});

test('CLI: deleting one ledger row exits 1', { skip: !LEDGER_PRESENT && 'CLI is pointed at the excluded internal doc' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-retirement-'));
  const path = join(dir, 'ledger.md');
  const text = readLedger()
    .split('\n')
    .filter((line) => !line.startsWith('| 2 | `a2a_discovery`'))
    .join('\n');
  writeFileSync(path, text);
  const result = runCli(['--ledger', path, '--now', LEDGER_DAY]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /E_TABLE_ROW_MISSING/);
});

test('CLI: a missing ledger exits 2', () => {
  const result = runCli(['--ledger', join(tmpdir(), 'definitely-not-here', 'ledger.md')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read/);
});

test('CLI: --self-test passes', () => {
  const result = runCli(['--self-test']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok - valid fixture/);
});
