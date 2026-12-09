# 7Star Labs — Portfolio & 9-Folder Consolidation Registry

This registry maps all **9 pre-existing workspace folders** into the single governed `7star-labs` monorepo. Live production folders remain untouched during the parallel Day 1–6 build and archive cleanly on Day 7 cutover.

| Legacy Folder | Classification | Target Destination in `7star-labs` | Cutover Disposition |
|---|---|---|---|
| `7star-ai-website` | **Company HQ Flagship** | `apps/hq-site` (`7starlabs.com`) | Migrate into typed HQ site; retire standalone folder on Day 7. |
| `7star-hospitality-os` | **Product #1 (LIVE PROD)** | `apps/hospitality-pwa`, `apps/edge-gateway`, `apps/core-api`, `packages/*` | **Keep live & untouched Days 1–6.** Migrate data + DNS on Day 7, then archive. |
| `kadi` | **Product #2 (`kadi_loyalty`)** | `apps/kadi-loyalty` + shared `@7star/payments` & Wallet Pass engine | Plug into shared Postgres + Auth/Billing core post-Hospitality cutover. |
| `solo-marketing-os` | **Product #3 (`marketing_os`)** | `apps/marketing-os` (Next.js + Gemini 7-department marketing OS) | Wire to `hq.clients` & `hq.subscriptions` for unified client billing. |
| `hookforge-studio` | **Product #4A (`media_studio`)** | `apps/media-studio` (Hook generation module) | Merge with `ai-film-studio` under `apps/media-studio`. |
| `ai-film-studio` | **Product #4B (`media_studio`)** | `apps/media-studio` (Video assembly & production pipeline) | Merge with `hookforge-studio` under `apps/media-studio`. |
| `loyalty-cards` | Superseded HTML Prototype | Superseded by `kadi` + RS256 Google Wallet passes | Move to `_archive/loyalty-cards` on Day 7. |
| `sonny-7star-website` | Superseded Legacy Brand Site | Superseded by `apps/hq-site` (`7starlabs.com`) | Move to `_archive/sonny-7star-website` on Day 7. |
| `sonny-sales-kit` | Legacy Commercial Collateral | Rebrand clean 7Star Labs playbooks into `docs/commercial-kit/` | Move raw `sonny-*` files to `_archive/sonny-sales-kit` on Day 7. |
