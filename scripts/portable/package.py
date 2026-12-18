import hashlib
import json
import os
import sys
from pathlib import Path
import re
import shutil
import zipfile

here = Path(__file__).resolve().parent
app = here.parents[1]
runtime = Path(shutil.which("node.exe")).resolve()
output = app.parent / (sys.argv[1] if len(sys.argv) > 1 else "行情终端-Windows-x64.zip")
prefix = sys.argv[2] if len(sys.argv) > 2 else "Vela-Windows-x64"
if not prefix.endswith("/"):
    prefix += "/"
checksums = {}
report_list = here / "reports.txt"
reports = (
    [line.strip() for line in report_list.read_text("utf-8").splitlines() if line.strip()]
    if report_list.exists()
    else ["ema-cross-full", "rsi-reversal-full"]
)


def include(name, data):
    if isinstance(data, Path):
        data = data.read_bytes()
    if isinstance(data, str):
        data = data.encode("utf-8")
    if name in checksums or ".." in Path(name).parts or Path(name).is_absolute():
        raise ValueError(name)
    archive.writestr(prefix + name, data)
    checksums[name] = hashlib.sha256(data).hexdigest()


def windows_text(text):
    return text.replace("\r\n", "\n").replace("\n", "\r\n")


def launcher(check=False):
    lines = [
        "@echo off",
        "setlocal DisableDelayedExpansion",
        "chcp 65001 >nul",
        'pushd "%~dp0" || (pause & exit /b 1)',
        'set "NODE_OPTIONS="',
        'set "NODE_PATH="',
        r'".\runtime\node.exe" ".\server.mjs"' + (" --check" if check else ""),
        'set "result=%errorlevel%"',
        "popd",
        'if not "%result%"=="0" echo Test failed. Please extract the complete ZIP first.',
        'if not "%result%"=="0" pause' if not check else "pause",
        "exit /b %result%",
    ]
    return "\r\n".join(lines) + "\r\n"


with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
    include("启动行情终端.cmd", launcher())
    include("运行自检.cmd", launcher(True))
    include("使用说明.txt", windows_text((here / "使用说明.txt").read_text("utf-8")).encode("utf-8-sig"))
    include("server.mjs", here / "server.mjs")
    include("runtime/node.exe", runtime)
    include("licenses/Node-LICENSE.txt", runtime.parent / "LICENSE")
    for rel in ["index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts",
                "scripts/check-history.mjs", "scripts/backtest.mjs", "scripts/gen-inputs.mjs", "scripts/start-local.mjs"]:
        include("app/" + rel, app / rel)
    for path in sorted((app / "src").rglob("*")):
        if path.is_file() and path.suffix in [".pine", ".json", ".ts", ".css"]:
            include("app/" + path.relative_to(app).as_posix(), path)
    for path in sorted((app / "dist" / "assets").iterdir()):
        if path.suffix in [".css", ".js"]:
            include("app/dist/assets/" + path.name, path)
    html = (app / "dist/index.html").read_text("utf-8")
    html = html.replace(r"D:\vela\README.md", "使用说明.txt")
    include("app/dist/index.html", html)
    for tf in ["1m", "5m"]:
        name = "BTCUSDT-" + tf + ".json"
        include("app/public/data/" + name, app / "dist" / "data" / name)
    for report in reports:
        for suffix in [".csv", ".json"]:
            include("reports/" + report + suffix, app / "scripts" / (report + suffix))
    for rel in ["package.json", "dist/pinets.min.es.js", "LICENSE"]:
        include("app/node_modules/pinets/" + rel, app / "node_modules/pinets" / rel)
    packages = json.loads((app / "package-lock.json").read_text("utf-8"))["packages"]
    notices = []
    for folder, package in packages.items():
        if not folder or package.get("dev"):
            continue
        source = app / folder
        name = folder.removeprefix("node_modules/")
        notices.append(name + " " + package["version"] + " " + package.get("license", ""))
        licenses = [entry for entry in source.iterdir() if re.match("license|notice|copying", entry.name, re.I) and entry.is_file()]
        if not licenses:
            raise FileNotFoundError(name)
        for entry in licenses:
            include("licenses/" + name.replace("/", "_") + "/" + entry.name, entry)
    include("licenses/packages.txt", "\r\n".join(notices) + "\r\n")
    archive.writestr(prefix + "checksums.json", json.dumps(checksums, indent=2, ensure_ascii=False))
with zipfile.ZipFile(output) as check:
    problem = check.testzip()
    if problem is not None:
        raise ValueError(problem)
    print(output, len(check.infolist()), "files", output.stat().st_size, "bytes compressed", sum(entry.file_size for entry in check.infolist()), "bytes extracted")
print(hashlib.sha256(output.read_bytes()).hexdigest())
