# Workspace design concept V2.1

Independent clickable design review for desktop V0.0.2. This is a **mock** workspace, not the native application or agent runtime. Chat, CLI setup, task status, assignments, permissions and responses use local fixtures only. Nothing invokes a provider, terminal, network API or real project. The sample project and host are deliberately generic.

The office uses independent muted screen previews and authored seated, travel, rest and exit clips; desk count follows the configured agents. Static scene caching, device-pixel-ratio rendering, visibility suspension and wheel contact shading preserve visual fidelity. The office can be docked, expanded, zoomed and hidden. Closed, unassigned agents leave; open idle agents take breaks; assigned or running agents work.

## Preview locally

This source-only review intentionally does not duplicate any runtime images, animation frames, video clips or authoring assets. Use an authorized local checkout of the production workspace draft at commit `98c8750` (PR #13). The lock file checks each required asset individually. The four matte plates are regenerated locally from their existing runtime images, without altering the input checkout.

The historical checkout at `98c8750` still uses `desktop/v0.0.1/frontend`; keep that input path for the locked assets. The current native source lives in `apps/desktop/`.

From this directory, with Python 3.9+ and Pillow 12.3.0 (libwebp 1.6.0 for reproducible lossless encoding):

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install Pillow==12.3.0
python materialize.py --runtime /path/to/authorized-checkout/desktop/v0.0.1/frontend
```

Open `preview/index.html` directly in a browser. The script fails on missing or mismatched inputs, duplicate manifest entries, unknown transformations or an existing output directory. Use `--output /path/to/new-directory` to create another preview. Generated output is local and ignored by Git; do not publish it or add it to a PR. No server, build of the native app, or API key is needed.

The fixture state is stored in browser local storage; clear site data to reset the demonstration. The reviewed artwork is used only from the authorized runtime checkout; the PR adds no new binary assets or footage.

## Review scope

- Workspace layout, agent and project configuration UI, onboarding and simulated provider setup.
- Dynamic office presence, leisure and real preview clips (simulated work only).
- This prototype is isolated from the native frontend, agent backend and deployed public demo.
- A separate integration can port approved design behavior into native V0.0.2 after review.

For the approved V2.1 artifact, all 180 runtime binaries materialize byte-for-byte from the locked inputs (including the four lossless matte derivatives). The exported review's sample project and host labels are generic. The standalone metadata dump from the private ZIP is omitted: the runtime metadata is already embedded in `office-v2.js`.
