# Tasks

- [x] Add legal links to 壹座 platform LoginPage
- [x] Create LegalPage component (placeholder) + routes
- [x] Add legal links to facet FilingLine footer
- [x] Create LegalView component + hash routing
- [x] Add legal links to site-zhiyu footer
- [x] Create legal.html and privacy.html placeholder pages
- [x] Add `legal.terms.title`, `legal.terms.placeholder`, `legal.privacy.title`,
      `legal.privacy.placeholder` to all 5 locales
- [x] Run locale parity check — all 5 locales OK

## Implementation Evidence

**Commit:** `1120350dc`

**Key files:**
- `web/src/pages/LegalPage.tsx:10` — `LegalPage` placeholder component
- `web/src/pages/LoginPage.tsx:111` — legal links nav (terms + privacy)
- `web/src/App.tsx:595-597` — `/legal/terms` + `/legal/privacy` routes
- `facet/web/src/LegalView.tsx:10` — `LegalView` placeholder component
- `facet/web/src/App.tsx:114` — `#/legal/terms` + `#/legal/privacy` hash routes
- `facet/web/src/PageFooter.tsx:33-38` — legal links in FilingLine
- `site-zhiyu/index.html:242-244` — footer legal links
- `site-zhiyu/legal.html` — placeholder page
- `site-zhiyu/privacy.html` — placeholder page
- `web/src/locales/{en,zh-CN,ja,fr,es}/common.json` — 4 new keys each

**Test results:**
- `node scripts/check-locales.js` → 7 locale bundles OK (5307 keys each, consistent across all 5 web locales)
- All placeholder pages marked 「文案待法务出」— no fabricated legal text