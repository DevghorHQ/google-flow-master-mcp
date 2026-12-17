# Credits

DevGhor Flow Master stands on the work of these open-source projects.

| Project | Stars (10 Dec 2026) | What Flow Master took |
|---|---|---|
| [miyakejima/google-flow-mcp](https://github.com/miyakejima/google-flow-mcp) | 34 | The whole browser engine: isolated multi-account profiles, login bridge, live capability inspection, exact-asset tracking, upscale, validated downloads |
| [abdureda1999-ai/google-flow-mcp](https://github.com/abdureda1999-ai/google-flow-mcp) | 95 | Idea: approve every charge on its own and report its cost |
| [Mitanshp5/Google-Flow_MCP](https://github.com/Mitanshp5/Google-Flow_MCP) | 27 | Ideas: prepare-only by default then confirm, credit budgets, FFmpeg contact-sheet review |

All three are MIT-licensed. Their copyright lines are kept in [LICENSE](LICENSE): miyakejima wrote the code this project is based on; Abdureda and Mitanshp5 inspired the approval, budget and review features; DevGhor wrote the safety layer and the changes listed below.

Changes in DevGhor Flow Master: `src/safety.ts`, `src/review.ts`, tools in `src/server.ts`, the connection supervisor in `src/index.ts`, rules in `src/agent-contract.ts`, a crash fix in `src/browser-manager.ts` (missing browser no longer kills the server), and tests `tests/safety.test.ts`, `tests/master-flow.test.ts`.

The DevGhor Flow Login Bridge extension uses the Google Flow icon only to show which service it connects to. Google, Google Flow and the Flow icon are trademarks of Google LLC; this project is unofficial and not endorsed by Google.
