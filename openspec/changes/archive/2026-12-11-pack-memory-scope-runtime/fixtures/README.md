# fixtures — the declaration this change asks the tide packs to carry

`tide-coding-roles/manifest.json` is a manifest-shaped TARGET STATE, not a second
source of truth. The real roles pack stays
`finddata/fleet-packs/tide/tide-coding-roles/manifest.json` (its six agents today
declare a persona and resources, and no memory block at all).

Why a copy at all: `validate_manifest.py --profile tide` must be runnable from
this repo alone — the pack repository is a sibling checkout that CI does not
have, and a gate that can only run on one developer's disk is not a gate. The
fixture is what "correct" looks like, so the failing run against the real tree
names exactly the delta instead of a vague "not declared".

The directory name matters: the gate derives the pack id (and therefore the
namespace `d/<pack>/<role>`) from the manifest's parent directory, because the
manifest carries a display name (`潮汐开发六岗岗位包`) and a cast-time packId —
neither is a namespace segment a lookup could reproduce.

Run both:

```bash
./validate_manifest.py --profile tide                        # this fixture: 0 fail
./validate_manifest.py --profile tide --discover              # the sibling tide tree: names the gap
./validate_manifest.py --profile tide ../fleet-packs/tide      # same, by explicit path
./validate_manifest.py --profile tide --print-declaration      # paste-ready patch
```
