# Third-party notices

## Speech models and runtime

| Component | Use | Licence and notes |
|---|---|---|
| Fish Audio Drama 3 (`fishaudio/drama-3`), served by vLLM-Omni | Main TTS (web and phone) | Fish Audio Community License v1.0. Research/non-commercial use free; commercial use limited by a revenue threshold; a "Hosted Service" (third parties generating their own speech) needs a separate licence. An assistant's own spoken replies are explicitly excluded from that definition. Weights are not redistributed. |
| Kyutai `tts-voices`: `unmute-prod-website/developer-1.mp3` | Reference voice cloned by Drama 3 | Kyutai's own recording, offered as CC0 in the repo README. |
| Groq-hosted `qwen/qwen3.8-27b` and `whisper-large-v3-turbo` | Intent model and phone speech recognition | Cloud APIs under Groq's terms; per-turn audio is sent once and not stored by Kin. |
| Piper voice `hi_IN-priyamvada-medium` (rhasspy/piper-voices, packaged by sherpa-onnx) | Hindi TTS | Model card: dataset licence **CC BY-NC-SA 4.0** (AI4Bharat IndicNLP corpus, trained by PravalX). **Non-commercial.** Replace or license before any commercial pilot. |
| Piper voice `en_GB-jenny_dioco-medium` | English TTS | Dataset: dioco-group/jenny-tts-dataset, custom licence ("see URL" on the model card). Review terms before commercial use. |
| sherpa-onnx / `sherpa-onnx-node` 1.13.8 | Runs the VITS voices in Node | Apache-2.0. The 1.x native build includes espeak-ng for phonemisation; **espeak-ng is GPL-3.0** and its `espeak-ng-data` ships with each voice. Confirm obligations before distributing images outside the team. |
| ONNX Runtime (bundled in `sherpa-onnx-linux-x64`) | Inference | MIT |

Voices are downloaded at build or setup time (`infra/download-voices.sh`) and are not committed.

## Handcart

No Handcart source was copied into this repository. Its audited behaviour informed regression tests
(lost edits, quantity reductions without a persistent discrepancy, missing prices becoming zero, bill
components not matching payable, confirmation bound only to an amount, unsafe retry). If code is ever
adapted, record source file, commit `46a765ede04180d5622b99dc98ccf5a24eda0430`, destination and
modification here and keep its MIT notice.

## Design kit

`apps/web/public/assets` contains the taste-skill 2.5.1 design kit used to build the public product page
(`apps/web/public/index.html`). Confirm the kit's licence terms before public distribution, and prune
unused parts (the folder is about 38 MB).

## Libraries

Runtime libraries are listed in each `package.json` and pinned in `pnpm-lock.yaml` (Next.js, React,
Zod, Drizzle ORM, node-postgres, Better Auth, pg-boss, Vercel AI SDK, MCP TypeScript client, Pino,
Tailwind CSS). Fonts: Instrument Sans, DM Mono and Noto Sans Devanagari (SIL Open Font License) via
`next/font/google`.
