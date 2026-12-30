# Automation Tool and GeoDraft Workbench

Keep both project folders together. [Automation Tool](automation_tool/README.md) provides the Python GIS engine, CLI, and its browser interface. [GeoDraft Workbench](geodraft-workbench/README.md) provides the React drafting interface and its API.

## Setup on Windows

Install Node.js 24 or newer. Setup installs uv (Python) and pnpm (Node) if they are missing; uv also fetches Python 3.12 when needed. From the root of the clone, run:

```powershell
.\run.cmd
```

`run.cmd` (or double-click it in Explorer) installs or updates dependencies and then starts everything. To do the steps separately, run `.\setup.ps1`, then `pnpm dev` from `geodraft-workbench`.

Setup runs `uv sync` to create the Python environment from `uv.lock`, runs `pnpm install` for the Workbench, and creates `automation_tool/.env` from the example if it is missing. Installation requires internet access.

Open [GeoDraft Workbench](http://127.0.0.1:5173) or the [Automation Tool browser interface](http://127.0.0.1:8000). The combined command also starts the Workbench API on port 4173. Press Ctrl+C to stop all three processes.

To launch just the Automation Tool, run this from the repository root:

```powershell
Set-Location .\automation_tool
.\.venv\Scripts\python.exe server.py
```

## Optional Google imagery and Claude

Add your keys to `automation_tool/.env` and restart the running services. See [the environment template](automation_tool/.env.example) for variable names. Google satellite imagery uses the Map Tiles API. Set a separate, referrer-restricted browser key for Maps JavaScript API and Street View. The Claude key is for plat PDF reading. Basic OpenStreetMap extraction and editing work with the template left blank.

The setup installs the standard Python and Node dependencies. Vision and curve-refinement packages are included by default. For SAM 2, run `.\setup.ps1 -Sam2` or `uv sync --group sam2` in `automation_tool/`. The Workbench can use its TypeScript geometry worker immediately. To enable the optional Rust worker, see the [Workbench setup](geodraft-workbench/README.md).