# English embedded frontend assets

`build.ps1` reproduces both embedded web frontends from pinned upstream commits with the local English patches. Run from the repository root:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File Build/EnglishWeb/build.ps1
```

Requires Git, Node.js, and npm. It uses clean npm installs and production builds, then writes:

- `Build/EnglishWeb/dist/Map/Editor/index.html`
- `Build/EnglishWeb/dist/Web/ScriptRepo/index.html`

Each run uses a fresh GUID-named temporary checkout under `Build/EnglishWeb/.work`. The builder never deletes existing work directories; remove a specific old run manually when no longer needed. `source.json` records source pins and known artifact metadata. The generated `dist` files are the inputs to the parent portable packaging script.

Open the script repository from BetterGI to browse the local catalog. The announcement button opens the original release notes. New versions leave the catalog visible at startup.

Both publishers check that the pages declare English and that the script browser can read the local repository. If that check fails, rebuild with `Build/EnglishWeb/build.ps1`. The builder sets `VITE_MODE=single` for the script browser and restores the previous value afterward.

Built-in controls and common map categories are in English. User-authored descriptions and file names retain their original spelling. The displayed region and floor names come from a separate dictionary, documented in [floor-name-notes.md](floor-name-notes.md). Changing a display label leaves stored script paths and game data intact.