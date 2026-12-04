# add-legal-doc-entry-points

## Why

Three outward-facing web apps (facet / 萬星 / 壹座 platform) lack user
agreement and privacy policy entry points. Compliance material has been
logged but not surfaced.

## What

Add "用户协议" and "隐私政策" links to login page / footer of each web app.
Create placeholder pages (文案待法务出 — do NOT fabricate legal text).

### Changes

- **壹座 platform** (`web/`): Login page legal links + `/legal/terms` and
  `/legal/privacy` routes + `LegalPage` component
- **谦面 facet** (`facet/web/`): `FilingLine` footer legal links + `#/legal/terms`
  and `#/legal/privacy` hash routes + `LegalView` component
- **智语** (`site-zhiyu/`): Footer legal links + `legal.html` and `privacy.html`
- All five locales: `legal.terms.title`, `legal.terms.placeholder`,
  `legal.privacy.title`, `legal.privacy.placeholder`

## Impact

- `web/src/pages/LoginPage.tsx` — legal links added
- `web/src/pages/LegalPage.tsx` — new placeholder page
- `web/src/App.tsx` — two new routes
- `facet/web/src/PageFooter.tsx` — legal links in FilingLine
- `facet/web/src/LegalView.tsx` — new placeholder view
- `facet/web/src/App.tsx` — "legal" view type + hash routing
- `site-zhiyu/index.html` — footer legal links
- `site-zhiyu/legal.html` — new placeholder page
- `site-zhiyu/privacy.html` — new placeholder page
- `web/src/locales/{en,zh-CN,ja,fr,es}/common.json` — 4 new keys each