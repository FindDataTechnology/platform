# Proposal

## Why

Authoring is still a textarea + preview, bulk operations are missing, and there is no scheduled backup/restore drill or knowledge metrics dashboard. These are operational gaps that show up once real content exists.

## What Changes

- Editor upgrade: a Markdown editor with link autocomplete and save-state, keeping Markdown as the truth (no block editor).
- Bulk operations: multi-select publish, tag/status updates, and safe batch review with a report.
- Scheduled bundle backup: export to object storage on a schedule, with a restore drill that imports into a scratch bundle and verifies checksum + concept count.
- Knowledge metrics dashboard: pages by trust/status, review latency, search usage/citation rate, failed attestations, shared vs own.

## Capabilities

### New Capabilities
- `knowledge-authoring-tools`: editor, bulk operations, and reporting.
- `knowledge-ops-backup`: scheduled backup, restore drill, and metrics.

### Modified Capabilities
- `knowledge-authoring`: editor and bulk actions extend the workspace.

## Impact

- **Code**: web editor/bulk UI, backup script + CronJob, metrics endpoint + dashboard.
- **External**: object storage credentials for backup.
- **Out of scope**: real-time collaboration, block editor.
